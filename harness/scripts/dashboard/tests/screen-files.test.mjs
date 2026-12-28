import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { hold } from '../public/screens/files.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

test('rows of the demo say who holds the files', () => {
  const of = (p) => hold(state().files.rows.find((r) => r.path === p)).text;
  assert.deepEqual(['apps/api/src/cart/**', 'apps/api/src/catalog/**', 'apps/api/src/payments/**', 'apps/api/src/mail/**', 'apps/api/prisma/**', 'packages/**', 'apps/api/'].map(of),
    ['держит · в работе', 'держит · ревью', 'блокер', 'будет держать', 'свободно · сделано', 'без владельца', '']);
  assert.equal(hold({ dir: false, tasks: ['T-1'], status: 'CHANGES_REQUESTED' }).text, 'держит · переделка');
});
