import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDashboard } from '../server.mjs';
import { applySettings, checkChanges, planSettings, previewSettings, setJson, setModel, verifyWritten } from '../settings.mjs';
import { checkMarkdown, loadData, validate } from '../../lib/tasks-core.mjs';
import { loadConfig } from '../../lib/config.mjs';
import { readTail } from '../../lib/events.mjs';
import { makeDemo } from './fixtures/demo.mjs';

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dash-set-')));
const ROAD = '.claude/tasks/roadmap.json', CONF = '.claude/harness.config.json', BACK = '.claude/agents/backend.md';
let n = 0;
/** A project without git: enough for the functions of settings.mjs. */
const project = ({ eol = '\n' } = {}) => {
  const dir = join(base, `p${++n}`);
  const put = (p, text) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), text.replaceAll('\n', eol)); };
  const task = { id: 'T-1', title: 'Задача', status: 'TODO', deps: [], owns: ['a/**'], acceptance: [] };
  put(ROAD, `{\n  "version": 1,\n  "limits": { "maxConcurrentAgents": 4, "retryBudget": 2 },\n  "statuses": ["TODO"],\n  "markdown": { "path": "TASKS.md" },\n  "tasks": [\n    ${JSON.stringify(task)}\n  ]\n}\n`);
  put(CONF, '{\n  "project": {"name":  "Проект"},\n  "gate": {\n    "workspaceTasks": ["lint", "test"],\n    "noCheck": []\n  }\n}\n');
  put(BACK, '---\nname: backend\ndescription: сервер\nmodel: sonnet\n---\n\nmodel: sonnet\n');
  put('.claude/agents/qa.md', '---\nname: qa\n---\nbody\n');
  const read = (p) => readFileSync(join(dir, p), 'utf8');
  /** Every file with its bytes, without the journal. */
  const snapshot = () => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.endsWith('state')).map((e) => join(e.parentPath, e.name)).sort().map((p) => [p, readFileSync(p, 'latin1')]));
  return { dir, put, read, snapshot, save: (changes, opts) => applySettings(dir, { changes, revision: previewSettings(dir, { changes }).revision }, opts) };
};
const status = (code) => (e) => { assert.equal(e.status, code, `${e.status} ${e.message}`); return true; };

// ---------- the server ----------
const demo = join(base, 'demo', 'main');
let dash, port, readOnly;
const request = (path, { method = 'POST', headers = {}, body, to = port } = {}) => new Promise((done, failed) => {
  const req = http.request({ host: '127.0.0.1', port: to, path, method, headers: { Host: `127.0.0.1:${to}`, ...headers } }, (res) => {
    let text = '';
    res.setEncoding('utf8').on('data', (c) => { text += c; }).on('end', () => done({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
  });
  req.on('error', failed).end(typeof body === 'object' ? JSON.stringify(body) : body);
});
const good = (extra) => ({ Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', 'X-Harness-Token': dash.token, ...extra });
const without = (k) => { const x = good(); delete x[k]; return x; };

before(async () => {
  makeDemo(demo);
  const options = { root: demo, usageDir: join(base, 'none'), watchOptions: { useWatch: false } };
  dash = createDashboard({ ...options, allowWrites: true });
  readOnly = createDashboard(options);
  port = await dash.listen(0);
});
after(async () => { await dash.close(); await readOnly.close().catch(() => {}); rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });

test('access: origin, type, token and mode are checked, nothing is written', async () => {
  const files = [ROAD, CONF, BACK].map((p) => readFileSync(join(demo, p), 'utf8'));
  const changes = { models: { backend: 'opus' } };
  const revision = (await request('/api/settings/preview', { headers: good(), body: { changes } })).json().revision;
  const body = { changes, revision };
  const cases = [
    [403, without('Origin')], [403, good({ Origin: 'https://evil.example' })], [403, good({ Origin: 'null' })], [403, good({ Origin: `http://127.0.0.1:${port + 1}` })],
    [403, good({ Origin: `http://localhost:${port}` })], [403, good({ Origin: `https://127.0.0.1:${port}` })], [403, good({ Origin: `http://127.0.0.1:${port}.evil.example` })],
    [415, without('Content-Type')], [415, good({ 'Content-Type': 'text/plain' })], [415, good({ 'Content-Type': 'application/x-www-form-urlencoded' })], [415, good({ 'Content-Type': 'text/plain; application/json' })],
    [421, good({ Host: 'evil.example', Origin: 'http://evil.example' })],
  ];
  for (const path of ['/api/settings/preview', '/api/settings/apply']) for (const [code, headers] of cases) assert.equal((await request(path, { headers, body })).status, code, JSON.stringify(headers));
  for (const token of [undefined, '', 'x', dash.token.slice(1), `${dash.token}0`, '0'.repeat(64), dash.token.toUpperCase().replace(/^./, 'z'), 'é'.repeat(32)]) {
    const headers = without('X-Harness-Token');
    if (token !== undefined) headers['X-Harness-Token'] = token;
    for (const path of ['/api/settings/preview', '/api/settings/apply']) {
      const r = await request(path, { headers, body });
      assert.deepEqual([r.status, r.json().code], [401, 'token'], `${path} ${token}`);
    }
  }
  for (const method of ['GET', 'PUT', 'OPTIONS']) assert.equal((await request('/api/settings/apply', { method, headers: good() })).status, method === 'GET' ? 404 : 405);
  assert.deepEqual([ROAD, CONF, BACK].map((p) => readFileSync(join(demo, p), 'utf8')), files);
});

test('the token: 32 random bytes, never in an answer; without allowWrites there is none and both requests are refused', async () => {
  assert.match(dash.token, /^[0-9a-f]{64}$/);
  const state = await request('/api/state', { method: 'GET' });
  assert.equal(state.json().writable, true);
  assert.ok(!state.text.includes(dash.token));
  assert.equal(readOnly.token, null);
  for (const v of ['yes', 1, {}]) assert.equal(createDashboard({ root: demo, allowWrites: v }).token, null);
  const to = await readOnly.listen(0);
  const headers = { Origin: `http://127.0.0.1:${to}`, 'Content-Type': 'application/json' };
  assert.equal((await request('/api/state', { method: 'GET', to })).json().writable, false);
  for (const path of ['/api/settings/preview', '/api/settings/apply']) for (const t of [dash.token, 'null', '']) assert.equal((await request(path, { to, headers: { ...headers, 'X-Harness-Token': t }, body: {} })).status, 403);
});

test('the body: size, encoding and JSON', async () => {
  for (const [code, body] of [[413, `{"changes":"${'x'.repeat(17000)}"}`], [400, '{'], [400, ''], [400, '[]'], [400, 'null'], [400, Buffer.from([0x22, 0xff, 0x22]).toString('latin1')], [400, { changes: {}, path: '/etc/passwd' }]]) assert.equal((await request('/api/settings/preview', { headers: good(), body })).status, code, String(body).slice(0, 40));
  // Without Content-Length the limit works too.
  const code = await new Promise((done, failed) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/settings/preview', method: 'POST', headers: { ...good(), 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); done(res.statusCode); });
    req.on('error', failed);
    for (let i = 0; i < 5; i++) req.write('x'.repeat(4096));
    req.end();
  });
  assert.equal(code, 413);
});

test('preview and apply over HTTP: files, journal, state; the same revision works once', async () => {
  const changes = { models: { backend: 'opus' }, limits: { maxConcurrentAgents: 6 }, gate: { workspaceTasks: ['lint', 'test'] } };
  const p = (await request('/api/settings/preview', { headers: good(), body: { changes } })).json();
  assert.deepEqual(p.files.map((f) => [f.path, f.created, f.derived]), [[BACK, false, false], [CONF, false, false], [ROAD, false, false], ['TASKS.md', true, true]]);
  assert.deepEqual(p.files[0].fields, [{ field: 'model', before: 'sonnet', after: 'opus' }]);
  const r = await request('/api/settings/apply', { headers: good(), body: { changes, revision: p.revision } });
  assert.equal(r.status, 200, r.text);
  const s = (await request('/api/state', { method: 'GET' })).json();
  assert.deepEqual([s.roles.find((x) => x.name === 'backend').model, s.limits, s.settings.workspaceTasks], ['opus', { maxConcurrentAgents: 6, retryBudget: 2 }, ['lint', 'test']]);
  const e = s.events.at(-1);
  assert.equal(e.type, 'settings.change');
  assert.deepEqual(e.changes[0], { file: BACK, field: 'model', from: 'sonnet', to: 'opus' });
  assert.deepEqual([...validate(loadData(join(demo, ROAD))), ...checkMarkdown(loadData(join(demo, ROAD)), demo)], []);
  assert.equal((await request('/api/settings/apply', { headers: good(), body: { changes, revision: p.revision } })).status, 409);
});

// ---------- whitelist ----------
test('whitelist: any other field or value is a 400', () => {
  const { dir, snapshot } = project();
  const was = snapshot();
  const bad = [
    null, [], 'x', { other: 1 }, { models: [] }, { models: { backend: 'gpt' } }, { models: { backend: 'opus\nhooks: x' } }, { models: { backend: null } }, { models: { backend: ['opus'] } },
    { limits: { maxConcurrentAgents: 0 } }, { limits: { maxConcurrentAgents: 13 } }, { limits: { maxConcurrentAgents: 1.5 } }, { limits: { maxConcurrentAgents: '4' } }, { limits: { retryBudget: 6 } }, { limits: { retryBudget: -1 } }, { limits: { retryBudget: null } }, { limits: { other: 1 } }, { limits: null },
    { gate: {} }, { gate: { extraChecks: [] } }, { gate: { workspaceTasks: ['test'], packageManager: 'none' } }, { gate: { workspaceTasks: [] } }, { gate: { workspaceTasks: 'test' } }, { gate: { workspaceTasks: ['test', 'test'] } }, { gate: { workspaceTasks: [1] } },
    ...['--version', 'a b', 'a&calc', '"x"', '%PATH%', '../x', '', 'a\nb', '$(x)', 'x'.repeat(65)].map((x) => ({ gate: { workspaceTasks: [x] } })),
    { git: { protectedBranches: [] } }, JSON.parse('{"__proto__":{"models":{}}}'), JSON.parse('{"limits":{"__proto__":1}}'), { constructor: {} },
  ];
  for (const c of bad) assert.throws(() => checkChanges(c), status(400), JSON.stringify(c));
  for (const c of bad) assert.throws(() => applySettings(dir, { changes: c, revision: '0'.repeat(64) }), status(400), JSON.stringify(c));
  for (const body of [{ changes: {} }, { changes: {}, revision: 1 }, { changes: {}, revision: 'x' }, { changes: {}, revision: '0'.repeat(64), root: 'C:/' }]) assert.throws(() => applySettings(dir, body), status(400));
  assert.deepEqual(snapshot(), was);
});

test('a role is a name from the listing, never a path', () => {
  const { dir, put } = project();
  put('secret.md', '---\nname: x\nmodel: sonnet\n---\n');
  put('.claude/agents/evil.md', '---\nname: ../../secret\nmodel: sonnet\n---\n');
  put('.claude/agents/-rf $(x).md', '---\nname: shell\nmodel: sonnet\n---\n');
  put('.claude/agents/copy.md', '---\nname: qa\nmodel: sonnet\n---\n');
  for (const role of ['../../secret', 'backend.md', './backend', '..', '', '/etc/passwd', 'C:\\x', '__proto__', 'BACKEND', 'backend\0']) {
    const changes = JSON.parse(`{"models":{${JSON.stringify(role)}:"opus"}}`);
    // A malicious name inside a file still points only to that very file.
    if (role === '../../secret') assert.deepEqual(planSettings(dir, changes).files.map((f) => f.path), ['.claude/agents/evil.md']);
    else assert.throws(() => planSettings(dir, changes), status(400), role);
  }
  assert.throws(() => planSettings(dir, { models: { shell: 'opus' } }), status(400));
  assert.throws(() => planSettings(dir, { models: { qa: 'opus' } }), status(400)); // two files with one name
});

test('links are not followed', (t) => {
  const { dir, put, read } = project();
  put('outside/agents/x.md', '---\nname: x\nmodel: sonnet\n---\n');
  renameSync(join(dir, '.claude/agents'), join(dir, 'old'));
  symlinkSync(join(dir, 'outside/agents'), join(dir, '.claude/agents'), 'junction');
  assert.throws(() => planSettings(dir, { models: { x: 'opus' } }), status(422));
  assert.match(read('outside/agents/x.md'), /sonnet/);
  try { symlinkSync(join(dir, CONF), join(dir, 'conf.json')); } catch { t.diagnostic('file symlinks need extra rights on this Windows, only the junction is checked'); return; }
  const p = project();
  put('real.json', '{}');
  rmSync(join(p.dir, CONF)); symlinkSync(join(dir, 'real.json'), join(p.dir, CONF));
  assert.throws(() => planSettings(p.dir, { gate: { workspaceTasks: ['x'] } }), status(422));
});

// ---------- editing ----------
test('setModel: only the value changes', () => {
  const m = (text, model = 'opus') => setModel(text, model);
  assert.deepEqual(m('---\r\nname: a\r\nmodel: sonnet\r\ntools: Read\r\n---\r\nmodel: sonnet\r\n'), { text: '---\r\nname: a\r\nmodel: opus\r\ntools: Read\r\n---\r\nmodel: sonnet\r\n', before: 'sonnet' });
  assert.equal(m('---\r\nmodel: sonnet\r\n---\r\n').text, '---\r\nmodel: opus\r\n---\r\n');
  assert.deepEqual(m('---\nmodel:   "sonnet"  # cheap\n---'), { text: '---\nmodel:   opus  # cheap\n---', before: 'sonnet' });
  assert.deepEqual(m('---\nmodel:\nname: a\n---\n'), { text: '---\nmodel: opus\nname: a\n---\n', before: null });
  assert.deepEqual(m('---\r\nname: a\r\n---\r\nx'), { text: '---\r\nname: a\r\nmodel: opus\r\n---\r\nx', before: null });
  assert.equal(m('---\ndescription: |\n  model: x\nmodel: sonnet\n---\n').text, '---\ndescription: |\n  model: x\nmodel: opus\n---\n');
  for (const bad of ['', 'model: sonnet\n', '---\nmodel: sonnet\n', '---\nmodel: a\nmodel: b\n---\n', '---\nmodel: |\n  sonnet\n---\n', '---\nmodel: &x sonnet\n---\n', '---\n"model": sonnet\n---\n', '---\nmodel:\n- sonnet\n---\n']) assert.throws(() => m(bad), undefined, bad);
});

test('setJson: only the value changes, formatting and line endings stay', () => {
  assert.equal(setJson('{ "a" : {"b":1 , "c": [1,2]} }', ['a', 'b'], 22), '{ "a" : {"b":22 , "c": [1,2]} }');
  assert.equal(setJson('{\r\n\t"a": {\r\n\t\t"b": 1\r\n\t}\r\n}\r\n', ['a', 'c'], 2), '{\r\n\t"a": {\r\n\t\t"b": 1,\r\n\t\t"c": 2\r\n\t}\r\n}\r\n');
  assert.equal(setJson('{\n  "x": ["a"]\n}', ['x'], ['b', 'c']), '{\n  "x": ["b", "c"]\n}');
  assert.equal(setJson('{\r\n  "x": [\r\n    "a"\r\n  ]\r\n}', ['x'], ['b', 'c']), '{\r\n  "x": [\r\n    "b",\r\n    "c"\r\n  ]\r\n}');
  assert.equal(setJson('{}\n', ['a', 'b'], ['x']), '{\n  "a": {\n    "b": [\n      "x"\n    ]\n  }\n}\n');
  assert.equal(setJson('{"q":"}\\"{,","a":{}, "z":"\\\\"}', ['z'], 1), '{"q":"}\\"{,","a":{}, "z":1}');
  assert.equal(setJson('{"a":1,"\\u0061":2}', ['a'], 3), '{"a":1,"\\u0061":3}'); // the last duplicate is the one in force
  assert.equal(setJson('{"b":{"limits":1},"limits":{"x":1}}', ['limits', 'x'], 5), '{"b":{"limits":1},"limits":{"x":5}}');
  assert.throws(() => setJson('{"a":[1]}', ['a', 'b'], 1));
});

test('CRLF and unusual bytes survive', () => {
  const p = project({ eol: '\r\n' });
  writeFileSync(join(p.dir, BACK), Buffer.concat([Buffer.from(p.read(BACK)), Buffer.from([0xff, 0xfe, 0x00])]));
  const was = [BACK, CONF, ROAD].map((f) => readFileSync(join(p.dir, f), 'latin1'));
  p.save({ models: { backend: 'haiku' }, limits: { maxConcurrentAgents: 7, retryBudget: 0 }, gate: { workspaceTasks: ['build'] } });
  const now = [BACK, CONF, ROAD].map((f) => readFileSync(join(p.dir, f), 'latin1'));
  assert.equal(now[0], was[0].replace('model: sonnet', 'model: haiku'));
  assert.equal(now[1], was[1].replace('["lint", "test"]', '["build"]'));
  assert.equal(now[2], was[2].replace('"maxConcurrentAgents": 4, "retryBudget": 2', '"maxConcurrentAgents": 7, "retryBudget": 0'));
});

test('missing pieces are added: the config file, the model line, the limits', () => {
  const p = project();
  rmSync(join(p.dir, CONF));
  p.put(ROAD, '{ "statuses": [], "tasks": [] }\n');
  assert.deepEqual(previewSettings(p.dir, { changes: { gate: { workspaceTasks: ['lint', 'typecheck', 'test'] } } }).files, []); // the default already
  const saved = p.save({ models: { qa: 'inherit' }, limits: { retryBudget: 3 }, gate: { workspaceTasks: ['test'] } });
  assert.deepEqual(saved.files.map((f) => [f.path, f.created]), [['.claude/agents/qa.md', false], [CONF, true], [ROAD, false]]);
  assert.deepEqual(loadConfig(p.dir).gate.workspaceTasks, ['test']);
  assert.equal(loadData(join(p.dir, ROAD)).limits.retryBudget, 3);
  assert.equal(p.read('.claude/agents/qa.md'), '---\nname: qa\nmodel: inherit\n---\nbody\n');
});

test('values that are already in force change nothing', () => {
  const p = project();
  const changes = { models: { backend: 'sonnet' }, limits: { retryBudget: 2 }, gate: { workspaceTasks: ['lint', 'test'] } };
  const was = p.snapshot(), preview = previewSettings(p.dir, { changes });
  assert.deepEqual(preview.files, []);
  assert.throws(() => applySettings(p.dir, { changes, revision: preview.revision }), status(400));
  assert.deepEqual(p.snapshot(), was);
  assert.deepEqual(readTail(p.dir), []);
});

// ---------- conflicts, failures ----------
test('a file changed after the preview: 409, nothing is written', () => {
  const p = project();
  const changes = { models: { backend: 'opus' }, limits: { retryBudget: 1 } };
  const edits = [[BACK, (s) => `${s}more\n`], [ROAD, (s) => s.replace('Задача', 'Другая')], ['TASKS.md', () => 'by hand\n']];
  for (const [file, edit] of edits) {
    const { revision } = previewSettings(p.dir, { changes });
    p.put(file, edit(existsSync(join(p.dir, file)) ? p.read(file) : ''));
    const was = p.snapshot();
    assert.throws(() => applySettings(p.dir, { changes, revision }), status(409), file);
    assert.deepEqual(p.snapshot(), was);
  }
});

test('a failed check after writing restores every file and removes the created ones', () => {
  const p = project();
  rmSync(join(p.dir, CONF));
  const was = p.snapshot(), changes = { models: { backend: 'opus' }, limits: { retryBudget: 1 }, gate: { workspaceTasks: ['build'] } };
  let seen = null;
  assert.throws(() => p.save(changes, { verify: (root, files) => { verifyWritten(root, files); seen = files.map((f) => f.path); throw new Error('boom'); } }), (e) => e.code === 'failed' && /boom/.test(e.message));
  assert.deepEqual(seen, [BACK, CONF, ROAD, 'TASKS.md']);
  assert.deepEqual(p.snapshot(), was); // no temporary files and no lock either
  assert.deepEqual(readTail(p.dir), []);
  p.save(changes);
  assert.equal(readTail(p.dir).length, 1);
});

test('a file edited by someone else during saving is not overwritten by the rollback', () => {
  const p = project();
  assert.throws(() => p.save({ models: { backend: 'opus' }, limits: { retryBudget: 1 } }, { verify: (root, files) => { p.put(BACK, 'mine\n'); verifyWritten(root, files); } }), (e) => e.code === 'rollback' && e.message.includes(BACK));
  assert.equal(p.read(BACK), 'mine\n');
  assert.equal(loadData(join(p.dir, ROAD)).limits.retryBudget, 2);
});

test('a project that is already broken is not touched', () => {
  const change = { models: { backend: 'opus' } };
  for (const [file, text] of [[CONF, '{'], [CONF, '[]'], [CONF, '{"gate":{"extraChecks":1}}'], [ROAD, '{"tasks":{}}'], [ROAD, '{"statuses":[],"tasks":[{"id":"T-1","status":"X","owns":["a"]}]}'], [ROAD, '\ufeff{}']]) {
    const p = project();
    p.put(file, text);
    assert.throws(() => previewSettings(p.dir, { changes: change }), status(422), text);
  }
  const p = project();
  rmSync(join(p.dir, ROAD));
  assert.throws(() => previewSettings(p.dir, { changes: { limits: { retryBudget: 1 } } }), status(422));
  p.save(change); // models do not need a roadmap
  assert.match(p.read(BACK), /model: opus/);
  p.put(ROAD, '{"statuses":[],"tasks":[],"markdown":{"path":".claude/agents/x.md"}}');
  assert.throws(() => previewSettings(p.dir, { changes: { limits: { retryBudget: 1 } } }), status(422));
});

test('a busy tracker: 409, the foreign lock stays', () => {
  const p = project(), lock = join(p.dir, `${ROAD}.lock`);
  writeFileSync(lock, '');
  assert.throws(() => p.save({ models: { backend: 'opus' } }), (e) => e.status === 409 && e.code === 'locked');
  assert.ok(existsSync(lock));
  assert.match(p.read(BACK), /model: sonnet\n---/);
});

test('HARNESS_CONFIG with the override switch: refused, the check would read another file', () => {
  const p = project();
  Object.assign(process.env, { HARNESS_CONFIG: join(p.dir, 'other.json'), HARNESS_ALLOW_CONFIG_OVERRIDE: '1' });
  try { assert.throws(() => planSettings(p.dir, { models: { backend: 'opus' } }), (e) => e.code === 'override'); } finally { delete process.env.HARNESS_CONFIG; delete process.env.HARNESS_ALLOW_CONFIG_OVERRIDE; }
});
