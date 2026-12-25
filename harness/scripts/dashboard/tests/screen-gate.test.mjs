import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { runs, summary, verdict } from '../public/screens/gate.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

test('the day of the mock-up', () => {
  assert.deepEqual(summary(state(), NOW), { total: 7, red: 3, worst: { name: 'typecheck', count: 2 }, blocks: 2 });
  assert.deepEqual(runs(state()).map((r) => verdict(r).text), ['красный', 'зелёный', 'красный', 'зелёный', 'нужен waive', 'зелёный', 'красный']);
});

test('without a journal: only the last run from gate.json', () => {
  const s = { ...state(), events: [] };
  const [r, ...rest] = runs(s);
  assert.deepEqual([rest.length, r.ok, r.fingerprint, r.durationMs, r.checks.length], [0, true, '4b7d00c1ee21', 60000, 3]);
  assert.deepEqual(runs({ events: [], gate: null }), []);
  assert.deepEqual(summary(s, NOW), { total: 0, red: 0, worst: null, blocks: 0 });
});
