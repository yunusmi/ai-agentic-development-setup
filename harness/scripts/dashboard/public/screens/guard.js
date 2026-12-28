// «Guard»: denials and questions of the guard hook. Secrets are removed before the journal is written.
import { h, patch } from '../lib/dom.js';
import { agentName, when } from '../lib/format.js';
import { empty, noJournal, table, taskLink, td, title } from '../lib/ui.js';

const LIMIT = 200;
const FILTERS = [['all', 'Все'], ['deny', 'Отказы'], ['ask', 'Спросил']];

/** { rows, counts, rules } for the chosen filters, the latest first. */
export function select(state, decision = 'all', rule = '') {
  const all = state.events.filter((e) => e.type === 'guard.decision').reverse();
  const inRule = rule ? all.filter((e) => e.rule === rule) : all;
  const pick = (d) => (d === 'all' ? inRule : inRule.filter((e) => e.decision === d));
  return { rows: pick(decision), counts: Object.fromEntries(FILTERS.map(([d]) => [d, pick(d).length])), rules: [...new Set(all.map((e) => e.rule).filter(Boolean))].sort() };
}

let decision = 'all', rule = '';
export const leave = () => { decision = 'all'; rule = ''; };

export function render(state, root, ctx) {
  if (state.eventsMissing) { patch(root, [title('Guard'), noJournal()]); return; }
  const now = Date.now(), s = select(state, decision, rule);
  patch(root, [
    title('Guard'),
    h('div', { class: 'btn-row', role: 'group', 'aria-label': 'Фильтры' },
      FILTERS.map(([id, label]) => h('button', { type: 'button', class: 'btn', 'aria-pressed': String(decision === id), onClick: () => { decision = id; ctx.update(); } }, `${label} · ${s.counts[id]}`)),
      h('label', null, h('span', { class: 'sr-only' }, 'Правило'), h('select', { class: 'field', value: rule, onChange: (e) => { rule = e.target.value; ctx.update(); } }, h('option', { value: '' }, 'Все правила'), s.rules.map((r) => h('option', { value: r }, r))))),
    s.rows.length
      ? table('Решения guard', ['Время', 'Агент', 'Задача', 'Решение', 'Правило', 'Что пытался сделать'], s.rows.slice(0, LIMIT).map((e, i) => ({ key: `${e.ts}-${e.rule}-${e.agentType ?? ''}-${e.summary ?? i}`, cells: [
        td('nowrap', when(e.ts, now)), td('', agentName(e.agentType)), td('', taskLink(e.task)), td(`strong nowrap tone-${e.decision === 'deny' ? 'blocked' : 'warn'}`, e.decision === 'deny' ? 'Отказ' : 'Спросил тебя'), td('mono nowrap', e.rule ?? '—'), td('', h('code', null, e.summary || e.tool || '—')),
      ] })))
      : empty(s.rules.length ? 'По этим фильтрам ничего нет.' : 'Guard ещё ничего не остановил.'),
    s.rows.length > LIMIT ? h('p', { class: 'muted small' }, `Показаны последние ${LIMIT} из ${s.rows.length}.`) : null,
    h('p', { class: 'muted small' }, 'Значения секретов в журнал не пишутся.'),
  ]);
}
