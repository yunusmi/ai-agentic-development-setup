import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { chosen, columns, meta } from '../public/screens/tasks.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

test('columns by status, every task is in exactly one', () => {
  const s = state(), c = columns(s);
  assert.deepEqual(c.map((x) => [x.name, x.tasks.length]), [['Осталось', 2], ['В работе', 2], ['Ревью', 1], ['Блокер', 1], ['Готово', 8]]);
  assert.equal(c[4].tasks[0].id, 'T-018'); // the latest one first
  const all = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED', 'CONFIGURED', 'BLOCKED', 'FAILED', 'NOT_APPLICABLE'];
  const every = { ...s, tasks: all.map((status, i) => ({ id: String(i), status })) };
  assert.equal(columns(every).flatMap((x) => x.tasks).length, all.length);
});

test('the line of a card', () => {
  const s = state(), of = (id) => meta(s.tasks.find((t) => t.id === id), NOW);
  assert.deepEqual(['T-024', 'T-021', 'T-022', 'T-019', 'T-017', 'T-018'].map(of), ['ждёт T-021', 'backend · 18 мин', 'frontend · нет сигнала 12 мин', 'gate зелёный', 'нужен владелец', 'проверено']);
});

test('the chosen task: from the address, otherwise the first one in work', () => {
  const s = state();
  assert.equal(chosen(s, 'T-017').id, 'T-017');
  assert.equal(chosen(s, undefined).id, 'T-021');
  assert.equal(chosen(s, 'T-404'), null); // never the card of another task
  assert.equal(chosen({ tasks: [{ id: 'a', status: 'TODO' }] }).id, 'a');
});
