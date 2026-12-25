import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildState } from '../state.mjs';
import { makeDemo } from './fixtures/demo.mjs';
import { brief, items, search } from '../public/palette/items.js';

const NOW = new Date(2026, 0, 15, 17, 52).getTime();
const state = () => structuredClone(demo);
const demo = buildState(makeDemo(join(mkdtempSync(join(tmpdir(), 'dash-')), 'main'), { now: NOW }).dir, { now: NOW });

const flat = (g) => g.flatMap((x) => x.items);

test('screens, tasks, agents and actions; every word of the query must match', () => {
  const g = items(state());
  assert.deepEqual(g.map((x) => x.name), ['Экраны', 'Задачи', 'Агенты', 'Действия']);
  assert.deepEqual(search(g, 'T-02').map((x) => x.name), ['Задачи', 'Агенты', 'Действия']);
  assert.deepEqual(flat(search(g, 'корзины api')).map((x) => x.id), ['t-T-021']);
  assert.deepEqual(search(g, 'ничего такого'), []);
  assert.equal(search(g, '')[0].items.length, 10);
});

test('an item either opens a page of the dashboard or copies a text', () => {
  for (const x of flat(items(state()))) {
    assert.equal(Boolean(x.href) !== Boolean(x.copy), true, x.id);
    if (x.href) assert.match(x.href, /^#\//);
  }
  assert.equal(flat(items(state())).find((x) => x.id === 'c-T-024').copy, 'node scripts/harness/tasks.mjs claim T-024 --agent backend');
  assert.match(brief(state().tasks.find((t) => t.id === 'T-024')), /Меняй только: apps\/api\/src\/mail\/\*\*/);
});

test('a hostile id or role never becomes a part of a command', () => {
  const s = state(), t = s.tasks.find((x) => x.id === 'T-024');
  t.agent = 'x; rm -rf /';
  assert.match(flat(items(s)).find((x) => x.id === 'c-T-024').copy, /--agent <роль>$/);
  t.id = 'T-1; rm -rf /';
  assert.ok(!flat(items(s)).some((x) => x.copy?.includes('rm -rf')));
});

test('works before the state is loaded', () => assert.equal(items(null)[1].items.length, 0));
