import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { defaultPhase, layout, SIZE } from '../public/screens/graph.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

test('phase 2 with its dependencies: a column is a wave, rows keep the order of the roadmap', () => {
  const s = state(), g = layout(s, defaultPhase(s));
  assert.equal(defaultPhase(s), '2');
  assert.deepEqual(g.columns.map((c) => c.wave), [1, 2, 3, 4]);
  const node = (id) => g.nodes.find((n) => n.task.id === id);
  assert.equal(g.nodes.length, 9);
  assert.deepEqual([node('T-012').outside, node('T-018').outside], [true, false]);
  assert.ok(node('T-019').y < node('T-021').y && node('T-021').y < node('T-022').y);
  assert.equal(g.width, 4 * SIZE.w + 3 * SIZE.gapX);
  for (const e of g.edges) assert.ok(node(e.from).x < node(e.to).x, `${e.from} -> ${e.to}`);
  for (const a of g.nodes) for (const b of g.nodes) assert.ok(a === b || a.x !== b.x || Math.abs(a.y - b.y) >= SIZE.h);
});

test('the critical path is marked and drawn last', () => {
  const s = state(), g = layout(s, null);
  assert.deepEqual(g.edges.filter((e) => e.critical).map((e) => `${e.from} ${e.to}`).sort(), ['T-012 T-018', 'T-018 T-021', 'T-021 T-024']);
  assert.equal(g.edges.at(-1).critical, true);
  assert.equal(g.nodes.length, s.tasks.length);
});

test('no tasks, a finished project', () => {
  assert.deepEqual(layout({ tasks: [], waves: [], critical: [] }, null).nodes, []);
  assert.equal(defaultPhase({ phases: [{ id: '1', done: 1, total: 1 }, { id: '2', done: 1, total: 1 }] }), '2');
  assert.equal(defaultPhase({ phases: [] }), null);
});
