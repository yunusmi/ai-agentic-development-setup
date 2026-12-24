import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as events from '../lib/events.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, '..', 'lib', 'events.mjs');
// Repository layout (harness/claude) or the installed one (.claude).
const HOOK = [join(HERE, '../../claude/hooks/lib/event-log.mjs'), join(HERE, '../../../.claude/hooks/lib/event-log.mjs')].find((p) => existsSync(p));
const hook = await import(pathToFileURL(HOOK).href);
const { appendEvent, readTail, redact, eventsPath, prevEventsPath, gitInfo, taskOfBranch, formatEvent, MAX_LINE_BYTES, MAX_FILE_BYTES } = events;

const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'events-')));
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};
const lines = (root) => readFileSync(eventsPath(root), 'utf8').split('\n').filter(Boolean);

test('appendEvent writes one JSON line; a long event stays within 4 KB', () => {
  const root = tmp();
  assert.equal(appendEvent(root, { type: 'a.b', task: 'T-1', skip: undefined }), true);
  appendEvent(root, { type: 'big', text: 'ы '.repeat(9000), list: Array.from({ length: 500 }, (_, i) => ({ name: `check ${i} `.repeat(20) })) });
  appendEvent(root, { type: 'wide', ...Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`f${i}`, 'x y '.repeat(30)])) });
  const got = lines(root);
  assert.equal(got.length, 3);
  for (const l of got) assert.ok(Buffer.byteLength(l) + 1 <= MAX_LINE_BYTES, String(Buffer.byteLength(l)));
  const first = JSON.parse(got[0]);
  assert.deepEqual([first.v, first.type, first.task, 'skip' in first], [1, 'a.b', 'T-1', false]);
  assert.ok(!Number.isNaN(Date.parse(first.ts)));
  assert.equal(JSON.parse(got[2]).truncated, true);
});

test('appendEvent never throws', () => {
  const root = tmp();
  writeFileSync(join(root, '.claude'), 'a file where the directory should be');
  assert.equal(appendEvent(root, { type: 'x' }), false);
  const loop = {}; loop.self = loop;
  for (const bad of [null, undefined, { type: 'x', n: 1n }, { type: 'x', loop }]) assert.doesNotThrow(() => appendEvent(tmp(), bad));
  assert.doesNotThrow(() => appendEvent(undefined, { type: 'x' }));
});

test('events from an agent worktree land in the main checkout', () => {
  const root = join(tmp(), 'main');
  mkdirSync(root);
  git(root, 'init', '-q');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'i');
  const wt = join(dirname(root), 'wt');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/T-021-cart', wt);
  mkdirSync(join(wt, 'deep/dir'), { recursive: true });
  for (const m of [events, hook]) {
    assert.equal(m.appendEvent(join(wt, 'deep/dir'), { type: 'from.worktree' }), true);
    const info = m.gitInfo(wt);
    assert.equal(realpathSync.native(info.root), root);
    assert.equal(info.branch, 'feat/T-021-cart');
  }
  assert.equal(existsSync(join(wt, '.claude')), false);
  assert.equal(lines(root).length, 2);
  assert.equal(readTail(wt).length, 2);
  assert.equal(gitInfo(root).root, root);
});

test('taskOfBranch', () => {
  assert.equal(taskOfBranch('feat/T-021-cart'), 'T-021');
  assert.equal(taskOfBranch('feat/D-5'), 'D-5');
  for (const b of ['main', 'fix/T-1-x', 'feat/cart', 'feat/T-1x', null]) assert.equal(taskOfBranch(b), null, String(b));
});

test('rotation: over 10 MB the file becomes events.1.jsonl and only one old part is kept', () => {
  const root = tmp();
  mkdirSync(join(root, '.claude/state'), { recursive: true });
  const fill = (tag) => writeFileSync(eventsPath(root), JSON.stringify({ v: 1, ts: '2026-01-01T00:00:00Z', type: tag }) + '\n' + ' '.repeat(MAX_FILE_BYTES) + '\n');
  fill('old-1'); appendEvent(root, { type: 'after-1' });
  assert.match(readFileSync(prevEventsPath(root), 'utf8').slice(0, 80), /old-1/);
  fill('old-2'); appendEvent(root, { type: 'after-2' });
  assert.match(readFileSync(prevEventsPath(root), 'utf8').slice(0, 80), /old-2/);
  assert.ok(statSync(eventsPath(root)).size < 1000);
  assert.deepEqual(readTail(root).map((e) => e.type), ['after-2']); // the old part starts outside the window
  assert.deepEqual(readTail(root, { maxBytes: 30 * 1024 * 1024 }).map((e) => e.type), ['old-2', 'after-2']);
});

test('readTail: reads from the end, skips broken lines, filters by time', () => {
  const root = tmp();
  assert.deepEqual(readTail(root), []);
  mkdirSync(join(root, '.claude/state'), { recursive: true });
  const ev = (i) => JSON.stringify({ v: 1, ts: `2026-01-01T00:00:0${i}.000Z`, type: 'событие', i });
  writeFileSync(eventsPath(root), [ev(1), '{"broken', 'null', '[]', '{"type":"no-ts"}', ev(2), ev(3), '{"cut":'].join('\n'));
  const ids = (o) => readTail(root, o).map((e) => e.i);
  assert.deepEqual(ids(), [1, 2, 3]);
  assert.deepEqual(ids({ since: '2026-01-01T00:00:02.000Z' }), [2, 3]);
  // every window size: whole lines only, never a half-parsed one
  const size = statSync(eventsPath(root)).size;
  for (let n = 1; n <= size + 5; n++) assert.ok([[], [3], [2, 3], [1, 2, 3]].some((x) => JSON.stringify(x) === JSON.stringify(ids({ maxBytes: n }))), String(n));
  const last = Buffer.byteLength(`${ev(3)}\n{"cut":`);
  assert.deepEqual(ids({ maxBytes: last }), [3]); // the window starts exactly at a line boundary
});

// Synthetic values only.
const S = 'S3cr3tValue';
const LEAKS = [
  `API_KEY=${S} node x.js`, `export DB_PASSWORD="${S} with space"`, `FOO='${S}' cmd`, `curl -H "Authorization: Bearer ${S}"`,
  `curl -H 'authorization: basic ${S}'`, `psql postgres://user:${S}@db.example.com/app`, `git clone https://x:${S}@example.com/r.git`,
  `redis://:${S}@host`, `{"password": "${S}"}`, `password: ${S}`, `mysql --password ${S}`, `tool --api-token=${S}`, `X-Harness-Token: ${S}`,
  `secret = '${S}'`, `-----BEGIN RSA PRIVATE KEY-----\n${S}\n-----END RSA PRIVATE KEY-----`, `-----BEGIN PRIVATE KEY-----\n${S}`,
  `cookie: ${S}`,
  // escaped characters inside the word
  `PASSWORD=ab\\$${S} x`, `PASSWORD=ab\\&${S}`, `password: ab\\${S}`, `--token ab\\ ${S}`, `PASSWORD=ab\\"${S}`, `{\\"password\\":\\"ab\\\\${S}\\"}`, `Authorization: ApiKey ab\\$${S}`,
  `PASSWORD=ab,${S}`, `postgres://u:p@${S}@host/db`, `https://${S}@github.com/x`, `curl -d "{\\"password\\": \\"${S}\\"}"`, `{\\"api_key\\":\\"${S}\\"}`,
  `curl -H "Authorization: token ${S}"`, `Authorization: Digest a=1, b=${S}`, `Authorization: ApiKey ${S}`, `Cookie: a=1; session=${S}`, `{"Authorization": "token ${S}"}`,
  `curl -u user:${S} https://example.com`, `curl --user=user:${S} x`, `mysql -u root -p${S} db`, `mysql -p${S}`, `docker login -u u -p ${S} reg`, `sshpass -p ${S} ls`, `echo ${'S3cr3tValue'.repeat(4)}`, `echo ${'S3cr3tValue/+'.repeat(4)}==`,
];
test('redact hides secrets in every fixture', () => {
  for (const text of LEAKS) for (const m of [events, hook]) assert.ok(!m.redact(text).includes(S), `${text} -> ${m.redact(text)}`);
  for (const v of ['deadbeef'.repeat(4), 'ab12'.repeat(16), 'ghp_abcdefgh1234', 'AKIAABCDEFGH1234', 'eyJhbGciOi.eyJzdWIi.c2ln', 'q1w2e3r4t5'.repeat(4)])
    assert.equal(redact(`x ${v} y`), 'x *** y');
});

test('redact keeps ordinary commands readable and is fast on hostile input', () => {
  for (const ok of ['cat .env', 'git push origin feat/T-019-catalog', 'docker stop postgres', 'rm -rf apps/web/src/components/shared/dialogs/index',
    'docker compose -f docker-compose.production.yml up', 'npm run test', '9c1ea07b5bd1', '/c/Projects/MyApp2/src/components/shared/dialogs', 'feat/D-050-Windows-gate-and-more-long-names', 'mkdir -p apps/web/src', 'cp -p a b', 'https://example.com/a:b/c'])
    assert.equal(redact(ok), ok);
  for (const evil of ['a:'.repeat(50000), 'key'.repeat(30000), 'A'.repeat(100000), '-'.repeat(100000), '"\\'.repeat(50000), 'x://'.repeat(30000), 'KEY=' + '\\'.repeat(50000), 'key: ' + '\\"'.repeat(50000), 'cookie:' + '\\'.repeat(50000)]) {
    const t0 = Date.now(); redact(evil);
    assert.ok(Date.now() - t0 < 200, evil.slice(0, 10));
  }
});

test('an event never carries a secret, whatever field it is in', () => {
  const line = formatEvent({ type: 'x', summary: LEAKS[0], nested: { list: LEAKS } });
  assert.ok(!line.includes(S), line);
  for (const o of [{ password: S }, { headers: { Authorization: S } }, { env: { API_KEY: S, n: 1 } }, { args: ['--password', S] }, { type: `token=${S}` }, { ts: S }, { secret: { value: S } }, { password: [S] }])
    assert.ok(!formatEvent({ type: 'x', ...o }).includes(S), JSON.stringify(o));
});

test('counters are not secrets', () => {
  const e = JSON.parse(formatEvent({ type: 'x', passed: 12, tokens: 1500, pin: 1, password: 1234 }));
  assert.deepEqual([e.passed, e.tokens, e.password], [12, 1500, '***']);
});

test('hostile fields: a long ts, thousands of fields, a line cut by a crash', () => {
  const root = tmp();
  assert.ok(Buffer.byteLength(formatEvent({ type: 'x'.repeat(9000), ts: '1'.repeat(9000) })) <= MAX_LINE_BYTES);
  const wide = { type: 'x', ...Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`f${i}`, 'a:'.repeat(2000)])) };
  const t0 = Date.now(); formatEvent(wide);
  assert.ok(Date.now() - t0 < 500, `${Date.now() - t0} ms`);
  appendEvent(root, { type: 'one' });
  writeFileSync(eventsPath(root), '{"v":1,"ts":"2026', { flag: 'a' });
  appendEvent(root, { type: 'two' });
  assert.deepEqual(readTail(root).map((e) => e.type), ['one', 'two']);
});

test('the hook module is standalone and writes the same format', () => {
  const text = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
  const block = (f) => /\/\/ --- shared: begin ---\n([\s\S]+)\n\/\/ --- shared: end ---/.exec(text(f))[1];
  assert.equal(block(HOOK), block(LIB));
  for (const m of text(HOOK).matchAll(/from '([^']+)'/g)) assert.match(m[1], /^node:/);
  const e = { type: 'guard.decision', ts: '2026-01-01T00:00:00.000Z', summary: LEAKS[3], n: 1 };
  assert.equal(hook.formatEvent(e), formatEvent(e));
});

test('8 parallel processes x 200 records: no interleaved lines', async () => {
  const root = tmp();
  const code = `import { appendEvent } from ${JSON.stringify(pathToFileURL(LIB).href)};
    for (let i = 0; i < 200; i++) if (!appendEvent(${JSON.stringify(root)}, { type: 'p', p: Number(process.argv[1]), i, pad: 'pad '.repeat(1 + (i % 90)) })) process.exitCode = 1;`;
  const codes = await Promise.all(Array.from({ length: 8 }, (_, p) => new Promise((done) => {
    spawn(process.execPath, ['--input-type=module', '-e', code, String(p)], { stdio: 'inherit' }).on('close', done);
  })));
  assert.deepEqual(codes, Array(8).fill(0));
  const seen = new Set(lines(root).map((l) => { const e = JSON.parse(l); return `${e.p}:${e.i}`; }));
  assert.equal(seen.size, 1600);
  assert.equal(lines(root).length, 1600);
});
