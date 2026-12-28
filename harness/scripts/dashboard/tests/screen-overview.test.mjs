import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { alerts, counts, leftState, numbers } from '../public/screens/overview.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

test('the numbers of the mock-up', () => {
  const n = numbers(state(), NOW);
  assert.deepEqual([n.done, n.total, n.working, n.slots, n.silent, n.denied, n.rework], [8, 14, 2, 4, 1, 4, ['T-019']]);
  assert.deepEqual(counts(state()).map((c) => c.n), [8, 2, 1, 1, 2]);
  assert.equal(numbers(state(), NOW + 86400000).denied, 0); // only today
});

test('what needs the owner: a blocker, a silent agent, a review, a question', () => {
  const s = state(), list = alerts(s, NOW);
  assert.deepEqual(list.map((a) => [a.kind, a.id]), [['Блокер', 'T-017'], ['Агент молчит', 'T-022'], ['Ждёт ревью', 'T-019'], ['Вопрос', 'Q-1']]);
  assert.equal(list[1].note, 'Нет сигнала 12 мин. Проверь сессию.');
  assert.match(list[2].note, /Gate зелёный/);
  s.tasks.find((t) => t.id === 'T-017').blockers = [];
  assert.equal(alerts(s, NOW)[0].note, '2 попытки из 2 израсходованы. Нужно твоё решение.');
});

test('every unfinished status has words', () => {
  const s = state(), of = (id) => leftState(s.tasks.find((t) => t.id === id)).text;
  assert.deepEqual(['T-017', 'T-019', 'T-021', 'T-025'].map(of), ['блокер: нужен владелец', 'на ревью', 'в работе', 'ждёт T-021, T-022']);
  assert.equal(leftState({ status: 'TODO', waitsFor: [], ready: true }).text, 'можно брать');
  assert.equal(leftState({ status: 'TODO', waitsFor: [], ready: false }).text, 'ждёт слот или файлы');
});
