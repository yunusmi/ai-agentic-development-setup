// What the Ctrl K search finds. Pure functions: tested in Node.
import { agentName, statusOf } from '../lib/format.js';
import { SCREENS } from '../lib/router.js';

const SUB = { timeline: 'и повтор волны', files: 'кто что держит', guard: 'журнал отказов', usage: 'токены', settings: 'модели и лимиты' };
const LIMIT = 8; // per group while something is typed; without a query the groups are short anyway

/** Text of the briefing for an agent. */
export const brief = (t) => [
  `Задача ${t.id}: ${t.title}`,
  t.deps.length ? `Зависит от: ${t.deps.join(', ')}` : null,
  `Меняй только: ${t.owns.join(', ') || 'owns не задан'}`,
  'Критерии приёмки:', ...(t.acceptance.length ? t.acceptance.map((a) => `- ${a}`) : ['- не заданы']),
].filter(Boolean).join('\n');

// Ids and roles come from a file: only plain names go into a command that a person pastes into a terminal.
const safe = (s) => /^[\w.-]+$/.test(s ?? '');

/** Groups of { id, label, code?, sub?, kbd?, href? | copy? }: an item either opens a page or copies a text. */
export function items(state) {
  const task = (t) => `#/tasks/${encodeURIComponent(t.id)}`;
  const open = state?.tasks.filter((t) => !state.doneStatuses.includes(t.status)) ?? [], done = state?.tasks.filter((t) => state.doneStatuses.includes(t.status)) ?? [];
  const todo = open.filter((t) => t.status === 'TODO').sort((a, b) => b.ready - a.ready);
  return [
    { name: 'Экраны', items: SCREENS.map((s) => ({ id: `s-${s.name}`, label: s.label, sub: SUB[s.name], kbd: s.key ? `G ${s.key.toUpperCase()}` : null, href: `#/${s.name}` })) },
    { name: 'Задачи', items: [...open, ...done].map((t) => ({ id: `t-${t.id}`, code: t.id, label: t.title, sub: `· ${statusOf(t.status).label}`, href: task(t) })) },
    { name: 'Агенты', items: (state?.agents ?? []).map((a, i) => ({ id: `a-${i}`, label: agentName(a.name), sub: `· ${a.task ? `сейчас ${a.task}` : 'без задачи'}${a.silent ? ', молчит' : ''}`, href: a.task ? `#/tasks/${encodeURIComponent(a.task)}` : '#/overview' })) },
    { name: 'Действия', items: [
      ...todo.filter((t) => safe(t.id)).flatMap((t) => [
        { id: `b-${t.id}`, label: 'Скопировать бриф для агента', sub: t.id, copy: brief(t) },
        { id: `c-${t.id}`, label: 'Скопировать команду claim', sub: t.id, copy: `node scripts/harness/tasks.mjs claim ${t.id} --agent ${safe(t.agent) ? t.agent : '<роль>'}` },
      ]),
      { id: 'x-gate', label: 'Скопировать команду запуска gate', copy: 'node scripts/harness/gate.mjs run' },
      { id: 'x-guard', label: 'Показать отказы guard', href: '#/guard' },
      { id: 'x-replay', label: 'Повтор волны', href: '#/timeline' },
    ] },
  ];
}

/** Every word of the query must be somewhere in the item. */
export function search(groups, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (x) => { const text = `${x.code ?? ''} ${x.label} ${x.sub ?? ''}`.toLowerCase(); return words.every((w) => text.includes(w)); };
  return groups.map((g) => ({ name: g.name, items: g.items.filter(hit).slice(0, words.length ? LIMIT : g.name === 'Экраны' ? 10 : 6) })).filter((g) => g.items.length);
}
