// «Расход»: tokens of Claude Code by agent and by model.
import { h, patch } from '../lib/dom.js';
import { agentName, compact, percent, startOfDay } from '../lib/format.js';
import { empty, section, table, td, title } from '../lib/ui.js';

const PERIODS = [['today', 'Сегодня', 0], ['week', '7 дней', 6], ['all', 'Всё время', null]];

/** ISO start of a period, '' = everything. */
export function since(period, now = Date.now()) {
  const back = PERIODS.find(([id]) => id === period)?.[2] ?? null;
  if (back === null) return '';
  const d = new Date(startOfDay(now));
  d.setDate(d.getDate() - back);
  return d.toISOString();
}

/** Rows with their share of all tokens, the biggest first. Input includes what was written to the cache. */
export const shares = (res) => [...res.rows].sort((a, b) => b.total - a.total).map((r) => ({
  key: r.key, calls: r.calls, input: r.input + r.cache_create, output: r.output, cache: r.cache_read, share: percent(r.total, res.total.total),
}));

const view = (label, first, res, name) => section(label, table(label, [first, 'Вызовы', 'Вход', 'Выход', 'Из кэша', { label: 'Доля всех токенов', width: '30%' }], shares(res).map((r) => ({ key: r.key, cells: [
  td('strong', name(r.key)), td('', String(r.calls)), td('nowrap', compact(r.input)), td('nowrap', compact(r.output)), td('nowrap', compact(r.cache)),
  td('', h('div', { class: 'share' }, h('div', { class: 'share-track', 'aria-hidden': 'true' }, h('div', { style: { width: `${r.share}%` } })), h('span', null, `${r.share}%`))),
] })), 'w720'));

let period = 'today';
export const leave = () => { period = 'today'; };

export function render(state, root, ctx) {
  const u = ctx.usage(since(period));
  const body = !u ? h('div', { class: 'skeleton tall', role: 'status', 'aria-label': 'Считаю токены', key: 'wait' })
    : !u.data ? empty('Не удалось посчитать токены. Подробности в терминале сервера.')
      : !u.data.byAgent.rows.length ? empty('За этот период вызовов Claude Code не было.')
        : [view('По агентам', 'Агент', u.data.byAgent, agentName), view('По моделям', 'Модель', u.data.byModel, (m) => m)];
  patch(root, [
    title('Расход'),
    h('div', { class: 'btn-row', role: 'group', 'aria-label': 'Период' }, PERIODS.map(([id, label]) => h('button', { type: 'button', class: 'btn', 'aria-pressed': String(period === id), onClick: () => { period = id; ctx.update(); } }, label))),
    h('p', { class: 'muted' }, 'Только Claude Code. Агенты Codex сюда не попадают.'),
    body,
  ]);
}
