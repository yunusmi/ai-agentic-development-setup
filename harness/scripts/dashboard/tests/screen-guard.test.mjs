import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { select } from '../public/screens/guard.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

test('filters by decision and rule, the latest first', () => {
  const s = state(), all = select(s);
  assert.deepEqual(all.counts, { all: 6, deny: 4, ask: 2 });
  assert.equal(all.rows[0].rule, 'G-SECRET');
  assert.equal(select(s, 'ask').rows.length, 2);
  const one = select(s, 'deny', 'G-PROD');
  assert.deepEqual([one.rows.length, one.counts, one.rules.length], [1, { all: 1, deny: 1, ask: 0 }, 6]);
  assert.deepEqual(select({ events: [] }), { rows: [], counts: { all: 0, deny: 0, ask: 0 }, rules: [] });
});
