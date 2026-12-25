import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { bars, day, days, workingAt } from '../public/screens/timeline.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

const at = (h, m) => new Date(2026, 0, 15, h, m).getTime();

test('bars of the mock-up: work, rework, review, QA, a blocker, unfinished work', () => {
  const list = bars(state(), NOW), of = (lane) => list.filter((b) => b.lane === lane).map((b) => [b.task, b.kind, b.open]);
  assert.deepEqual(of('backend'), [['T-018', 'work', false], ['T-019', 'work', false], ['T-019', 'rework', false], ['T-021', 'work', true]]);
  assert.deepEqual(of('implementer'), [['T-017', 'blocked', false]]);
  assert.deepEqual(of('reviewer'), [['T-018', 'review', false], ['T-019', 'review', false]]);
  assert.deepEqual(of('qa'), [['T-020', 'qa', false]]);
  assert.deepEqual(of('frontend'), [['T-020', 'work', false], ['T-022', 'work', true]]);
});

test('a day: whole hours, who worked at a moment', () => {
  const view = day(bars(state(), NOW), '2026-01-15');
  assert.deepEqual([view.from, view.to], [at(14, 0), at(18, 0)]);
  assert.deepEqual(workingAt(view, at(15, 20)).sort(), ['backend · T-019', 'frontend · T-020', 'implementer · T-017', 'reviewer · T-018']);
  assert.deepEqual(workingAt(view, NOW), ['backend · T-021', 'frontend · T-022']);
  assert.equal(day([], '2026-01-15'), null);
});

test('work over midnight belongs to both days; parallel tasks of one role take two rows', () => {
  const b = { lane: 'x', task: 'T-1', kind: 'work', open: false };
  const list = [{ ...b, from: at(23, 0), to: at(25, 0) }, { ...b, task: 'T-2', from: at(23, 30), to: at(23, 50) }];
  assert.deepEqual(days(list, at(26, 0)), ['2026-01-16', '2026-01-15']);
  const [lane] = day(list, '2026-01-15').lanes;
  assert.deepEqual([lane.rows, lane.bars.map((x) => x.row), lane.bars[0].to], [2, [0, 1], at(24, 0)]);
  assert.equal(day(list, '2026-01-16').from, at(24, 0));
});

test('work in progress without its claim in the journal starts at the claim time', () => {
  const s = state();
  s.events = s.events.filter((e) => e.task !== 'T-022');
  const view = day(bars(s, NOW), '2026-01-15');
  assert.deepEqual(workingAt(view, NOW), ['backend · T-021', 'frontend · T-022']);
});

test('a journal that starts in the middle of the work uses the claim time; an agent start does not double its claim', () => {
  const ev = (h, m, e) => ({ ts: new Date(at(h, m)).toISOString(), ...e });
  const s = { tasks: [{ id: 'T-1', status: 'IN_REVIEW', claimedAt: new Date(at(10, 0)).toISOString() }], agents: [], events: [
    ev(10, 1, { type: 'agent.start', agentType: 'backend', agentId: 'a', task: 'T-1' }), ev(10, 50, { type: 'agent.stop', agentId: 'a' }), ev(11, 0, { type: 'task.status', task: 'T-1', from: 'IN_PROGRESS', to: 'IN_REVIEW', agent: 'backend' })] };
  assert.deepEqual(bars(s, NOW).map((b) => [b.lane, b.from, b.to]), [['backend', at(10, 0), at(11, 0)]]);
});
