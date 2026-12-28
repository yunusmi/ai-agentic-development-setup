import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDashboard, parseArgs, startupMessage, staticFile, watchProject } from '../server.mjs';
import { makeDemo } from './fixtures/demo.mjs';

const SERVER = fileURLToPath(new URL('../server.mjs', import.meta.url));
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dash-srv-')));
const dir = join(base, 'main'), usageDir = join(base, 'usage');
let dash, port;

const request = (path, { method = 'GET', headers = {}, host = `127.0.0.1:${port}`, body } = {}) => new Promise((done, failed) => {
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, (res) => {
    let text = '';
    res.setEncoding('utf8').on('data', (c) => { text += c; }).on('end', () => done({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
  });
  req.on('error', failed).end(body);
});
/** Opens the stream; next(type) resolves with the next message of that type. */
const stream = () => new Promise((done) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/stream' }, (res) => {
    let buf = '';
    const got = [], waiting = [];
    const flush = () => { for (const w of [...waiting]) { const i = got.findIndex((m) => m.type === w.type); if (i >= 0) { waiting.splice(waiting.indexOf(w), 1); clearTimeout(w.timer); w.done(got.splice(i, 1)[0].data); } } };
    res.setEncoding('utf8').on('data', (c) => {
      buf += c;
      const parts = buf.split('\n\n'); buf = parts.pop();
      for (const p of parts) { const m = /^event: (\w+)\ndata: (.*)$/s.exec(p); if (m) got.push({ type: m[1], data: JSON.parse(m[2]) }); }
      flush();
    });
    done({ headers: res.headers, close: () => req.destroy(), next: (type, ms = 6000) => new Promise((ok, no) => { waiting.push({ type, done: ok, timer: setTimeout(() => no(new Error(`no "${type}" in ${ms} ms`)), ms) }); flush(); }) });
  });
});

before(async () => {
  makeDemo(dir);
  mkdirSync(usageDir);
  const line = (id, model, input) => JSON.stringify({ type: 'assistant', timestamp: '2026-01-10T10:00:00Z', message: { id, model, usage: { input_tokens: input, output_tokens: 1 } } });
  writeFileSync(join(usageDir, 's1.jsonl'), `${line('m1', 'opus', 10)}\n${line('m2', 'sonnet', 5)}\n`);
  dash = createDashboard({ root: dir, usageDir });
  port = await dash.listen(0);
});
after(() => dash.close());

test('GET /api/state', async () => {
  const r = await request('/api/state');
  assert.equal(r.status, 200);
  assert.equal(r.json().tasks.length, 14);
});

test('security headers on every answer, no CORS', async () => {
  for (const path of ['/api/state', '/nope', '/api/nope']) {
    const { headers } = await request(path, { headers: { Origin: 'https://evil.example' } });
    assert.match(headers['content-security-policy'], /^default-src 'self'/);
    assert.doesNotMatch(headers['content-security-policy'], /unsafe|\*/);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(Object.keys(headers).filter((h) => h.startsWith('access-control')), []);
  }
});

test('a foreign Host gets 421', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `localhost.evil.example:${port}`, `127.0.0.1:${port}.evil.example`])
    for (const path of ['/api/state', '/', '/api/stream']) assert.equal((await request(path, { host })).status, 421, host);
  assert.equal((await request('/api/state', { host: `localhost:${port}` })).status, 200);
});

test('the API refuses requests of other sites', async () => {
  for (const [site, code] of [['cross-site', 403], ['same-site', 403], ['same-origin', 200], ['none', 200]]) assert.equal((await request('/api/state', { headers: { 'Sec-Fetch-Site': site } })).status, code, site);
  assert.equal((await request('/', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status === 403, false);
});

test('records written while nobody was connected are not sent as news', async () => {
  const journal = join(dir, '.claude/state/events.jsonl');
  const add = (summary) => appendFileSync(journal, `${JSON.stringify({ v: 1, ts: new Date().toISOString(), type: 'guard.decision', decision: 'deny', rule: 'G-SECRET', summary })}\n`);
  const first = await stream();
  await first.next('state');
  first.close();
  await new Promise((r) => { setTimeout(r, 300); });
  for (let i = 0; i < 5; i++) add(`old ${i}`);
  for (let i = 0; i < 40 && (await request('/api/state')).json().events.at(-1).summary !== 'old 4'; i++) await new Promise((r) => { setTimeout(r, 100); });
  const second = await stream();
  assert.equal((await second.next('state')).events.at(-1).summary, 'old 4');
  add('new');
  assert.equal((await second.next('event')).summary, 'new');
  second.close();
});

test('listens on 127.0.0.1 only', async (t) => {
  assert.equal(dash.server.address().address, '127.0.0.1');
  const other = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
  if (!other) return t.skip('no external interface');
  const open = await new Promise((done) => { const s = net.connect({ host: other, port, timeout: 1500 }, () => { s.destroy(); done(true); }); s.on('error', () => done(false)).on('timeout', () => { s.destroy(); done(false); }); });
  assert.equal(open, false);
});

test('static files: only public/, traversal and symlinks are refused', async (t) => {
  for (const p of ['/../state.mjs', '/..%2fstate.mjs', '/%2e%2e/state.mjs', '/..%5cstate.mjs', '/..\\state.mjs', '/lib/../../state.mjs', '//etc/passwd', '/C:/Windows/win.ini', '/%00', '/%', '/.git/config', '/lib/', '/index.html::$DATA'])
    assert.equal((await request(p)).status, 404, p);
  const pub = join(base, 'public');
  mkdirSync(join(pub, 'lib'), { recursive: true });
  writeFileSync(join(pub, 'lib/a.js'), '1'); writeFileSync(join(pub, 'x.exe'), '1'); writeFileSync(join(base, 'secret.js'), '1');
  assert.equal(staticFile('/lib/a.js', pub), join(pub, 'lib', 'a.js'));
  assert.equal(staticFile('/x.exe', pub), null);
  assert.equal(staticFile('/lib', pub), null);
  try { symlinkSync(join(base, 'secret.js'), join(pub, 'link.js')); symlinkSync(base, join(pub, 'dir'), 'junction'); } catch (e) {
    if (e.code !== 'EPERM') throw e;
    symlinkSync(base, join(pub, 'dir'), 'junction');
    t.diagnostic('file symlinks need extra rights on this Windows, only the junction is checked');
  }
  assert.equal(staticFile('/link.js', pub), null);
  assert.equal(staticFile('/dir/secret.js', pub), null);
});

test('settings cannot be saved by default, other methods are refused', async () => {
  assert.equal((await request('/api/state')).json().writable, false);
  const headers = { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' };
  const apply = await request('/api/settings/apply', { method: 'POST', headers, body: '{}' });
  assert.deepEqual([apply.status, apply.json().code, dash.token], [403, 'readonly', null]);
  assert.equal((await request('/api/settings/other', { method: 'POST', headers, body: '{}' })).status, 405);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) assert.equal((await request('/api/state', { method })).status, 405, method);
});

test('GET /api/usage: aggregation, since and the 60 s cache', async () => {
  const all = (await request('/api/usage')).json();
  assert.deepEqual([all.byAgent.total.calls, all.byModel.rows.map((r) => r.key)], [2, ['opus', 'sonnet']]);
  assert.equal((await request('/api/usage?since=2026-01-11T00:00:00Z')).json().byAgent.total.calls, 0);
  assert.equal((await request('/api/usage?since=yesterday')).status, 400);
  appendFileSync(join(usageDir, 's1.jsonl'), readFileSync(join(usageDir, 's1.jsonl'), 'utf8').replace('m1', 'm3'));
  assert.equal((await request('/api/usage')).json().byAgent.total.calls, 2); // cached
});

test('SSE: the state at once, then new events and the state after a change', async () => {
  const s = await stream();
  assert.match(s.headers['content-type'], /text\/event-stream/);
  assert.equal((await s.next('state')).tasks.length, 14);
  const ev = { v: 1, ts: new Date().toISOString(), type: 'guard.decision', decision: 'deny', rule: 'G-TEST', summary: 'x' };
  appendFileSync(join(dir, '.claude/state/events.jsonl'), JSON.stringify(ev) + '\n');
  assert.deepEqual(await s.next('event'), ev);
  assert.equal((await s.next('state')).events.at(-1).rule, 'G-TEST');
  const road = join(dir, '.claude/tasks/roadmap.json');
  const data = JSON.parse(readFileSync(road, 'utf8'));
  data.tasks.find((t) => t.id === 'T-021').status = 'IN_REVIEW';
  writeFileSync(road, JSON.stringify(data));
  assert.equal((await s.next('state')).tasks.find((t) => t.id === 'T-021').status, 'IN_REVIEW');
  s.close();
});

test('watchProject: a burst of writes is one update; polling alone is enough; noise is ignored', async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const root = join(base, 'watch');
  mkdirSync(join(root, '.claude/state'), { recursive: true });
  const file = join(root, '.claude/state/events.jsonl');
  let n = 0;
  let stop = watchProject(root, () => { n++; }, { debounceMs: 150, pollMs: 60000 });
  for (let i = 0; i < 20; i++) appendFileSync(file, 'x\n');
  await wait(700);
  assert.equal(n, 1);
  writeFileSync(join(root, '.claude/state/other.lock'), 'x');
  await wait(400);
  assert.equal(n, 1);
  stop();
  stop = watchProject(root, () => { n++; }, { useWatch: false, pollMs: 100 });
  appendFileSync(file, 'y\n');
  await wait(500);
  assert.equal(n, 2);
  stop();
  rmSync(root, { recursive: true, force: true });
});

test('CLI: arguments and a busy port', () => {
  assert.deepEqual(parseArgs([]), { port: 4177, open: false, allowWrites: false, help: false });
  assert.deepEqual(parseArgs(['--port', '5000', '--open']), { port: 5000, open: true, allowWrites: false, help: false });
  assert.equal(parseArgs(['--allow-writes']).allowWrites, true);
  assert.match(startupMessage('http://x/', null), /read-only/);
  assert.match(startupMessage('http://x/', 'abc'), /settings can be changed.*\n.*abc/);
  assert.equal(parseArgs(['--port=5001']).port, 5001);
  for (const bad of [['--port'], ['--port', 'x'], ['--port', '0'], ['--port', '70000'], ['--host', '0.0.0.0'], ['--allow-writes=1']]) assert.throws(() => parseArgs(bad), undefined, bad.join(' '));
  const r = spawnSync(process.execPath, [SERVER, '--port', String(port)], { cwd: dir, encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`Port ${port} is already in use`));
});
