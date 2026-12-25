import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIMITS, MODELS, changesOf, diffText, emptyDraft, explain, parseChecks, plainModel, shortJob } from '../public/screens/settings.js';
import * as server from '../settings.mjs';

const state = () => ({
  roles: [{ file: 'backend.md', name: 'backend', model: 'sonnet' }, { file: 'qa.md', name: 'qa', model: null }, { file: 'x.md', name: '__proto__', model: 'opus' }],
  limits: { maxConcurrentAgents: 4, retryBudget: 2 }, settings: { workspaceTasks: ['lint', 'test'] },
});
const draft = ({ models = {}, ...d }) => { const x = { ...emptyDraft(), ...d }; for (const [k, v] of Object.entries(models)) x.models[k] = v; return x; };
/** As the server gets it. */
const sent = (r) => JSON.parse(JSON.stringify(r));

test('the screen and the server have the same whitelist', () => {
  assert.deepEqual(MODELS, server.MODELS);
  assert.deepEqual(Object.fromEntries(LIMITS.map((l) => [l.key, [l.min, l.max]])), server.LIMITS);
});

test('changesOf: only real differences, and the server accepts them', () => {
  const none = { changes: {}, errors: {}, count: 0 };
  assert.deepEqual(changesOf(state(), emptyDraft()), none);
  assert.deepEqual(changesOf(state(), draft({ models: { backend: 'sonnet' }, limits: { retryBudget: '2', maxConcurrentAgents: '04' }, checks: ' lint,test, ' })), none);
  const r = changesOf(state(), draft({ models: { backend: 'opus', qa: 'inherit' }, limits: { maxConcurrentAgents: '12' }, checks: 'lint, build' }));
  assert.deepEqual(sent(r), { changes: { models: { backend: 'opus', qa: 'inherit' }, limits: { maxConcurrentAgents: 12 }, gate: { workspaceTasks: ['lint', 'build'] } }, errors: {}, count: 4 });
  server.checkChanges(sent(r).changes);
  // A role that is gone from the project is not sent.
  assert.deepEqual(changesOf(state(), draft({ models: { gone: 'opus' } })), none);
  assert.equal(JSON.stringify(changesOf(state(), draft({ models: JSON.parse('{"__proto__":"haiku"}') })).changes), '{"models":{"__proto__":"haiku"}}');
});

test('changesOf: a draft follows a live change of the project', () => {
  const d = draft({ models: { backend: 'opus' } }), s = state();
  s.roles[0].model = 'opus';
  assert.equal(changesOf(s, d).count, 0);
});

test('changesOf: half-typed values are errors and are never sent', () => {
  for (const v of ['', '0', '13', '-1', '1.5', '?', '1e1']) {
    const r = changesOf(state(), draft({ limits: { maxConcurrentAgents: v } }));
    assert.ok(r.errors.maxConcurrentAgents, v);
    assert.deepEqual(r.changes, {});
  }
  assert.deepEqual(changesOf(state(), draft({ limits: { retryBudget: '0' } })).changes, { limits: { retryBudget: 0 } });
  for (const v of ['', ' , ', 'a b', '--x', 'test; rm', Array.from({ length: 21 }, (_, i) => `t${i}`).join()]) assert.ok(changesOf(state(), draft({ checks: v })).errors.checks, v);
});

test('small text helpers', () => {
  assert.deepEqual(['sonnet', '"opus"', "'opus' # x", 'haiku  # cheap', null, ''].map(plainModel), ['sonnet', 'opus', 'opus', 'haiku', null, null]);
  assert.deepEqual(parseChecks('a, b ,,a'), ['a', 'b']);
  assert.equal(shortJob('First thing. Second thing.'), 'First thing');
  assert.equal(shortJob('поиск по коду'), 'поиск по коду');
  assert.equal(shortJob('x'.repeat(300)).length, 120);
  assert.equal(shortJob(null), '');
});

test('diffText: like in the mock-up; values from files cannot fake a line', () => {
  const file = (path, fields, extra) => ({ path, created: false, derived: false, fields, ...extra });
  assert.equal(diffText([
    file('.claude/agents/backend.md', [{ field: 'model', before: 'sonnet', after: 'opus' }]),
    file('.claude/harness.config.json', [{ field: 'gate.workspaceTasks', before: ['a\n+ b'], after: ['lint'] }], { created: true }),
    file('.claude/tasks/roadmap.json', [{ field: 'limits.retryBudget', before: null, after: 0 }]),
    file('TASKS.md', [], { derived: true }),
  ]), [
    '.claude/agents/backend.md\n- model: sonnet\n+ model: opus',
    '.claude/harness.config.json (новый файл)\n- gate.workspaceTasks: ["a\\n+ b"]\n+ gate.workspaceTasks: ["lint"]',
    '.claude/tasks/roadmap.json\n+ limits.retryBudget: 0',
    'TASKS.md\n  обновится сам: это таблица из roadmap.json',
  ].join('\n\n'));
});

test('explain: every code of the server has a Russian text', () => {
  const codes = ['server.mjs', 'settings.mjs'].flatMap((f) => [...readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').matchAll(/new SettingsError\(\d+, '(\w+)'/g)].map((m) => m[1]));
  assert.ok(codes.includes('token') && codes.includes('conflict'));
  for (const code of new Set(codes)) assert.match(explain({ code, error: 'x' }), /[а-я]/);
  assert.match(explain({ code: 'token' }), /Токен не подошёл/);
});

test('the source follows the CSP: no markup from data, no inline styles, the token is not stored', () => {
  const src = readFileSync(new URL('../public/screens/settings.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|document\.cookie|style:/);
});
