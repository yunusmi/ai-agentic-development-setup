// «Обзор»: key numbers, progress, what needs the owner, agents, what is left, the event feed.
import { h, patch } from '../lib/dom.js';
import { ago, agentName, clock, compact, describe, isToday, percent, plural, runnerName, span, startOfDay, when } from '../lib/format.js';
import { empty, noJournal, section, stat, table, taskLink, td, title } from '../lib/ui.js';

const FEED = 12;
const ACTIVE = ['IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED'];
const GROUPS = [
  { key: 'done', tone: 'done', has: (s, done) => done.includes(s), word: (n) => `${n} готово` },
  { key: 'progress', tone: 'progress', has: (s) => s === 'IN_PROGRESS' || s === 'CHANGES_REQUESTED', word: (n) => `${n} в работе` },
  { key: 'review', tone: 'review', has: (s) => s === 'IN_REVIEW', word: (n) => `${n} на ревью` },
  { key: 'blocked', tone: 'blocked', has: (s) => s === 'BLOCKED' || s === 'FAILED', word: (n) => `${n} ${plural(n, 'блокер', 'блокера', 'блокеров')}` },
  { key: 'todo', tone: 'todo', has: (s) => s === 'TODO', word: (n) => `${n} ${plural(n, 'ждёт', 'ждут', 'ждут')}` },
];

export const counts = (state) => GROUPS.map((g) => ({ ...g, n: state.tasks.filter((t) => g.has(t.status, state.doneStatuses)).length }));

/** The numbers of the first row. */
export function numbers(state, now = Date.now()) {
  const done = state.tasks.filter((t) => state.doneStatuses.includes(t.status));
  const working = state.tasks.filter((t) => t.status === 'IN_PROGRESS');
  return {
    done: done.length, total: state.tasks.length, doneToday: done.filter((t) => isToday(t.verifiedAt, now)).length,
    working: working.length, slots: state.limits.maxConcurrentAgents, silent: working.filter((t) => t.silent).length,
    denied: state.events.filter((e) => e.type === 'guard.decision' && e.decision === 'deny' && isToday(e.ts, now)).length,
    rework: state.tasks.filter((t) => ACTIVE.includes(t.status) && t.retries > 0).map((t) => t.id),
  };
}

/** What waits for the owner, the most urgent first. */
export function alerts(state, now = Date.now()) {
  const budget = state.limits.retryBudget;
  const of = (f, make) => state.tasks.filter(f).map((t) => ({ id: t.id, title: `${t.id} ${t.title}`, href: `#/tasks/${encodeURIComponent(t.id)}`, ...make(t) }));
  return [
    ...of((t) => t.status === 'BLOCKED' || t.status === 'FAILED', (t) => ({
      kind: t.status === 'FAILED' ? 'Провалена' : 'Блокер', tone: 'blocked',
      note: t.blockers.at(-1) ?? (budget !== null && t.retries >= budget ? `${t.retries} ${plural(t.retries, 'попытка', 'попытки', 'попыток')} из ${budget} израсходованы. Нужно твоё решение.` : 'Нужно твоё решение.'),
    })),
    ...of((t) => t.silent, (t) => ({ kind: 'Агент молчит', tone: 'warn', note: t.lastSignalAt ? `Нет сигнала ${span(now - Date.parse(t.lastSignalAt))}. Проверь сессию.` : 'Сигналов не было. Проверь сессию.' })),
    ...of((t) => t.status === 'IN_REVIEW', (t) => ({ kind: 'Ждёт ревью', tone: 'review', note: `${t.gate ? `Gate ${t.gate.ok ? 'зелёный' : 'красный'}` : 'Запусков gate в журнале нет'}, вердикта ревьюера ещё нет.` })),
    ...state.questions.map((q) => ({ id: q.id, kind: 'Вопрос', tone: 'warn', title: q.id, note: q.text, href: null })),
  ];
}

/** The state of an unfinished task in words. */
export function leftState(t) {
  if (t.status === 'BLOCKED') return { text: 'блокер: нужен владелец', tone: 'blocked' };
  if (t.status === 'FAILED') return { text: 'провалена', tone: 'blocked' };
  if (t.status === 'IN_PROGRESS') return { text: 'в работе', tone: 'progress' };
  if (t.status === 'IN_REVIEW') return { text: 'на ревью', tone: 'review' };
  if (t.status === 'CHANGES_REQUESTED') return { text: 'на переделке', tone: 'warn' };
  if (t.waitsFor.length) return { text: `ждёт ${t.waitsFor.join(', ')}`, tone: 'todo' };
  return t.ready ? { text: 'можно брать', tone: 'done' } : { text: 'ждёт слот или файлы', tone: 'todo' };
}

function tokens(ctx) {
  const u = ctx.usage(new Date(startOfDay()).toISOString());
  if (!u) return ['…', 'считаю'];
  if (!u.data) return ['—', 'не удалось посчитать'];
  const t = u.data.byAgent.total;
  return [compact(t.total), t.total && t.cache_read / t.total > 0.5 ? 'сегодня, в основном из кэша' : 'сегодня, Claude Code'];
}

export function render(state, root, ctx) {
  const now = Date.now();
  if (!state.tasks.length) { patch(root, [title('Обзор'), empty('Задач пока нет. Добавь первую: ', h('code', null, 'tasks.mjs add'), '.')]); return; }
  const n = numbers(state, now), parts = counts(state), left = state.tasks.filter((t) => !state.doneStatuses.includes(t.status)), need = alerts(state, now);
  const [tok, tokNote] = tokens(ctx);
  const feed = state.events.slice(-FEED).reverse();
  patch(root, [
    title('Обзор'),
    h('section', { class: 'stats', 'aria-label': 'Главные цифры', key: 'stats' },
      stat(0, 'Готово', `${n.done} из ${n.total}`, `за сегодня +${n.doneToday}`),
      stat(1, 'Агенты', n.slots ? `${n.working} из ${n.slots}` : String(n.working), n.silent ? `${n.silent} ${plural(n.silent, 'молчит', 'молчат', 'молчат')}` : n.working ? 'все на связи' : 'никто не работает'),
      stat(2, 'Отказы guard', String(n.denied), 'сегодня'),
      stat(3, 'Переделки', String(n.rework.length), n.rework.slice(0, 3).join(', ') + (n.rework.length > 3 ? '…' : '') || 'нет'),
      stat(4, 'Токены', tok, tokNote)),
    h('section', { class: 'section', key: 'progress' },
      h('div', { class: 'section-head' }, h('h2', null, `Готово ${n.done} из ${n.total} ${plural(n.total, 'задачи', 'задач', 'задач')}`), h('div', { class: 'muted small' }, parts.slice(1).filter((p) => p.n).map((p) => p.word(p.n)).join(' · ') || 'всё сделано')),
      h('div', { class: 'bar', role: 'img', 'aria-label': parts.filter((p) => p.n).map((p) => p.word(p.n)).join(', ') }, parts.slice(0, 4).map((p) => h('div', { class: `bg-${p.tone}`, style: { width: `${(p.n / n.total) * 100}%` } }))),
      h('div', { class: 'phases' }, state.phases.map((p) => h('span', null, `Фаза ${p.id}${p.name ? ` · ${p.name}` : ''} — ${p.done} из ${p.total} (${percent(p.done, p.total)}%)`)))),
    section('Требует тебя', need.length
      ? h('div', { class: 'cards' }, need.map((a) => h(a.href ? 'a' : 'div', { class: 'card', href: a.href, key: `${a.kind}-${a.id}` }, h('span', { class: `card-kind tone-${a.tone}` }, a.kind), h('span', { class: 'strong' }, a.title), h('span', { class: 'muted small' }, a.note))))
      : empty('Ничего не требует твоего решения.')),
    section(`Агенты${n.slots ? ` · ${n.working} из ${n.slots} слотов` : ''}`, state.agents.length
      ? table('Агенты', ['Агент', 'Исполнитель', 'Задача', 'Worktree / ветка', 'В работе', 'Последний сигнал'], state.agents.map((a, i) => ({ key: `${a.name}-${a.task ?? ''}-${a.helper ? i : ''}`, cells: [
        td('strong', agentName(a.name), h('div', { class: 'sub' }, a.runner === 'codex' ? 'модель из Codex' : a.model ?? 'модель сессии')),
        td('', runnerName(a.runner)),
        td('', a.task ? [taskLink(a.task), ` ${a.title ?? ''}`] : '—'),
        td('mono', a.branch ?? a.worktree ?? '—'),
        td('nowrap', a.startedAt ? span(now - Date.parse(a.startedAt)) : '—'),
        td(`nowrap tone-${a.silent ? 'warn' : 'done'}`, h('span', { class: `dot${a.silent ? ' still' : ''}`, 'aria-hidden': 'true' }), ago(a.lastSignalAt, now), a.silent ? ' · молчит' : ''),
      ] })))
      : empty('Сейчас никто не работает.')),
    section('Что осталось', left.length
      ? h('div', { class: 'rows' }, left.map((t) => { const s = leftState(t); return h('a', { class: 'row', href: `#/tasks/${encodeURIComponent(t.id)}`, key: t.id }, h('span', { class: 'id' }, t.id), h('span', { class: 'grow' }, t.title), h('span', { class: `state tone-${s.tone}` }, s.text)); }))
      : empty('Все задачи сделаны.')),
    section('Лента событий', state.eventsMissing ? noJournal() : feed.length
      ? h('div', { class: 'rows feed' }, feed.map((e, i) => h('div', { class: 'feed-item', key: `${e.ts}-${e.type}-${e.task ?? ''}-${e.summary ?? e.to ?? ''}`, style: { 'animation-delay': `${Math.min(500 + i * 60, 1200)}ms` } }, h('time', { datetime: e.ts, title: when(e.ts, now) }, isToday(e.ts, now) ? clock(e.ts) : when(e.ts, now)), h('span', null, describe(e)))))
      : empty('Событий пока нет.')),
  ]);
}

/** Toast for a guard denial and a new blocker. */
export function onEvent(e, state, ctx) {
  if (e.type === 'guard.decision' && e.decision === 'deny') ctx.toast({ kind: `Guard · ${clock(e.ts)}`, text: `${agentName(e.agentType)}: ${e.summary || e.tool || 'действие'} — отказано правилом ${e.rule}`, href: '#/guard', link: 'Открыть журнал' });
  else if (e.type === 'task.status' && e.to === 'BLOCKED') ctx.toast({ kind: `Блокер · ${clock(e.ts)}`, text: `${e.task} ${state.tasks.find((t) => t.id === e.task)?.title ?? ''}`, href: `#/tasks/${encodeURIComponent(e.task)}`, link: 'Открыть задачу' });
}
