import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { changes, guardNote, isQuiet, merger, normalize, RULES } from '../public/notify/rules.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

const change = (edit) => { const next = state(); edit(next, (id) => next.tasks.find((t) => t.id === id)); return changes(state(), next, NOW); };

test('defaults: verified tasks and guard denials are off; broken settings become defaults', () => {
  assert.deepEqual(RULES.filter((r) => !r.on).map((r) => r.id), ['verified', 'guard']);
  const d = normalize(null);
  assert.deepEqual([d.enabled, d.rules.blocker, d.quiet], [false, true, { on: true, from: '23:00', to: '08:00' }]);
  assert.deepEqual(normalize({ enabled: 'yes', rules: { blocker: false, guard: 1 }, quiet: { from: '99:00', to: '07:30' } }), { ...d, rules: { ...d.rules, blocker: false }, quiet: { on: true, from: '23:00', to: '07:30' } });
});

test('a blocker, silence, a review, a verified task, a question', () => {
  assert.deepEqual(changes(null, state()), []);
  assert.deepEqual(change(() => {}), []);
  const [b] = change((s, t) => { Object.assign(t('T-021'), { status: 'BLOCKED', blockers: ['Нет доступа'] }); });
  assert.deepEqual([b.rule, b.title, b.body, b.href], ['blocker', 'Блокер: T-021 API корзины', 'Нет доступа', '#/tasks/T-021']);
  assert.equal(change((s, t) => { t('T-021').silent = true; })[0].rule, 'silent');
  assert.equal(change((s, t) => { t('T-021').status = 'IN_REVIEW'; })[0].rule, 'review');
  assert.equal(change((s, t) => { t('T-019').status = 'VERIFIED'; })[0].rule, 'verified');
  assert.equal(change((s) => { s.questions.push({ id: 'Q-9', text: '?' }); })[0].rule, 'review');
});

test('a wave is announced once, when its last task is on review or done', () => {
  assert.ok(!change((s, t) => { t('T-021').status = 'IN_REVIEW'; }).some((n) => n.rule === 'wave'));
  const both = (s, t) => { t('T-021').status = 'IN_REVIEW'; t('T-022').status = 'VERIFIED'; };
  const [w] = change(both).filter((n) => n.rule === 'wave');
  assert.deepEqual([w.title, w.body], ['Волна 3 завершена', 'На ревью: 2. Остальное готово.']);
  const done = state(); both(done, (id) => done.tasks.find((t) => t.id === id));
  assert.deepEqual(changes(done, structuredClone(done), NOW), []);
});

test('quiet hours over midnight and within a day', () => {
  const t = (h, m = 0) => new Date(2026, 0, 15, h, m), night = { on: true, from: '23:00', to: '08:00' };
  assert.deepEqual([22, 23, 3, 8].map((h) => isQuiet(night, t(h))), [false, true, true, false]);
  assert.deepEqual([12, 13, 14].map((h) => isQuiet({ on: true, from: '13:00', to: '14:00' }, t(h))), [false, true, false]);
  assert.equal(isQuiet({ ...night, on: false }, t(3)), false);
  assert.equal(isQuiet({ on: true, from: '10:00', to: '10:00' }, t(10)), false);
});

test('equal events within a minute are merged', () => {
  const fresh = merger();
  assert.deepEqual([fresh('a', 0), fresh('a', 59999), fresh('b', 59999), fresh('a', 60000)], [true, false, true, true]);
});

test('a review request and its verdict within a minute are different events', () => {
  const fresh = merger(), [a] = change((s, t) => { t('T-021').status = 'IN_REVIEW'; }), [b] = change((s, t) => { t('T-021').status = 'CHANGES_REQUESTED'; });
  assert.deepEqual([a.rule, b.rule, fresh(a.key, 0), fresh(b.key, 1), fresh(b.key, 2)], ['review', 'review', true, true, false]);
});

test('only a denial of the guard makes a note', () => {
  assert.equal(guardNote({ type: 'guard.decision', decision: 'ask' }), null);
  assert.equal(guardNote({ type: 'guard.decision', decision: 'deny', rule: 'G-SECRET', agentType: 'backend', summary: 'cat .env' }).body, 'G-SECRET: cat .env');
});
