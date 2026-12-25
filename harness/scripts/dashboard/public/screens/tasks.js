// «Задачи»: a board by status and the card of the chosen task.
import { flip, h, patch } from '../lib/dom.js';
import { agentName, plural, span, statusOf, when } from '../lib/format.js';
import { empty, status, taskLink, title } from '../lib/ui.js';

const SHOWN = 5; // finished tasks before «показать все»
const COLUMNS = [
  { key: 'todo', name: 'Осталось', has: ['TODO'] },
  { key: 'progress', name: 'В работе', has: ['IN_PROGRESS', 'CHANGES_REQUESTED'] },
  { key: 'review', name: 'Ревью', has: ['IN_REVIEW'] },
  { key: 'blocked', name: 'Блокер', has: ['BLOCKED', 'FAILED'] },
  { key: 'done', name: 'Готово', has: null },
];

export function columns(state) {
  return COLUMNS.map((c) => {
    const tasks = state.tasks.filter((t) => (c.has ? c.has.includes(t.status) : state.doneStatuses.includes(t.status)));
    // The latest finished task first.
    return { ...c, tasks: c.has ? tasks : tasks.sort((a, b) => String(b.verifiedAt ?? '').localeCompare(String(a.verifiedAt ?? ''))) };
  });
}

/** The line under the title of a card. */
export function meta(t, now = Date.now()) {
  switch (t.status) {
    case 'TODO': return t.waitsFor.length ? `ждёт ${t.waitsFor.join(', ')}` : t.ready ? 'можно брать' : 'ждёт слот или файлы';
    case 'IN_PROGRESS': return `${agentName(t.claimedBy ?? t.agent)} · ${t.silent ? (t.lastSignalAt ? `нет сигнала ${span(now - Date.parse(t.lastSignalAt))}` : 'нет сигналов') : t.claimedAt ? span(now - Date.parse(t.claimedAt)) : 'в работе'}`;
    case 'CHANGES_REQUESTED': return 'ревью запросило правки';
    case 'IN_REVIEW': return t.gate ? `gate ${t.gate.ok ? 'зелёный' : 'красный'}` : 'ждёт ревьюера';
    case 'BLOCKED': return 'нужен владелец';
    default: return statusOf(t.status).label;
  }
}

/** The task of the address (null when there is no such task); without one the first in work, otherwise the first. */
export const chosen = (state, id) => (id ? state.tasks.find((t) => t.id === id) ?? null : state.tasks.find((t) => t.status === 'IN_PROGRESS') ?? state.tasks[0]);

let all = false, opened; // opened: the task of the address at the last render
export const leave = () => { all = false; opened = undefined; };

const lines = (items) => (items.length ? h('ul', null, items.map((x) => h('li', null, x))) : 'Пока нет');
const half = (name, ...value) => h('div', null, h('dt', null, name), h('dd', null, ...value));
const field = (name, ...value) => h('div', { class: 'wide' }, h('dt', null, name), h('dd', null, ...value));

function detail(t, state, ctx, close) {
  const budget = state.limits.retryBudget, open = `detail${ctx.params[0] ? ' open' : ''}`;
  const button = h('button', { type: 'button', class: 'btn detail-close', onClick: close }, 'Закрыть');
  if (!t) return h('aside', { class: open, 'aria-label': `Задача ${ctx.params[0]}` }, h('div', null, h('div', { class: 'id caption' }, ctx.params[0]), h('h2', null, 'Такой задачи нет'), h('p', { class: 'muted small' }, 'В roadmap.json её нет: возможно, её удалили или переименовали.')), button);
  const links = (ids) => (ids.length ? ids.map((d, i) => [i ? ', ' : '', state.tasks.some((x) => x.id === d) ? taskLink(d) : d]) : 'нет');
  return h('aside', { class: open, 'aria-label': `Задача ${t.id}` },
    h('div', null, h('div', { class: 'id caption' }, t.id), h('h2', null, t.title), h('div', { class: 'small' }, status(t.status), h('span', { class: 'muted' }, ` · ${meta(t)}`))),
    h('dl', null,
      half('Зависит от', links(t.deps)), half('Попытки исправления', budget === null ? String(t.retries) : `${t.retries} из ${budget}`),
      half('Исполнитель', agentName(t.claimedBy ?? t.agent), t.model ? ` · ${t.model}` : ''), half('Держит задачи', links(state.tasks.filter((x) => x.deps.includes(t.id)).map((x) => x.id))),
      field('Зона файлов (owns)', t.owns.length ? h('ul', null, t.owns.map((g) => h('li', null, h('code', null, g)))) : 'не задана'),
      field('Критерии приёмки', lines(t.acceptance)),
      t.blockers.length ? field('Блокеры', lines(t.blockers)) : null,
      field('Доказательства', lines([...t.evidence, ...(t.waived ? [`gate не требовался: ${t.waived}`] : [])])),
      t.review ? field('Вердикт ревью', t.review) : null,
      t.branch ? field('Ветка', h('code', null, t.branch)) : null,
      t.verifiedAt ? field('Проверена', when(t.verifiedAt)) : null),
    button);
}

export function render(state, root, ctx) {
  if (!state.tasks.length) { patch(root, [title('Задачи'), empty('Задач пока нет.')]); return; }
  const now = Date.now(), sel = chosen(state, ctx.params[0]);
  const pick = (id) => ctx.navigate(`#/tasks/${encodeURIComponent(id)}`);
  const close = () => { const id = ctx.params[0]; ctx.navigate('#/tasks'); document.getElementById(`task-${id}`)?.focus(); };
  const focusedId = document.activeElement?.id;
  // Cards glide to the new column when a status changes.
  flip(root, () => patch(root, [title('Задачи'), h('div', { class: 'cols', onKeydown: (e) => { if (e.key === 'Escape' && ctx.params[0]) close(); } },
    h('div', { class: 'board-wrap', tabindex: 0, role: 'region', 'aria-label': 'Доска задач' }, h('div', { class: 'board' }, columns(state).map((c) => {
      const cut = c.key === 'done' && !all && c.tasks.length > SHOWN + 1;
      const shown = cut ? c.tasks.filter((t, i) => i < SHOWN || t.id === ctx.params[0]) : c.tasks;
      const rest = c.tasks.length - shown.length;
      return h('section', { class: `board-col c-${c.key}`, key: c.key }, h('h2', null, `${c.name} · ${c.tasks.length}`),
        shown.map((t) => h('button', { type: 'button', class: 'task', id: `task-${t.id}`, key: t.id, 'data-flip': t.id, 'aria-pressed': String(t.id === sel?.id), onClick: () => pick(t.id) },
          h('span', { class: 'id' }, t.id), h('span', { class: 'strong' }, t.title), h('span', { class: `meta ${t.silent ? 'tone-warn' : 'muted'}` }, meta(t, now)))),
        !c.tasks.length ? h('p', { class: 'muted caption', key: 'none' }, 'пусто') : null,
        rest > 0 ? h('button', { type: 'button', class: 'linklike', key: 'more', onClick: () => { all = true; ctx.update(); } }, `и ещё ${rest} ${plural(rest, 'задача', 'задачи', 'задач')}`) : null);
    }))),
    detail(sel, state, ctx, close))]));
  // A card that went to another column is a new element.
  if (focusedId && document.activeElement?.id !== focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
  // On a narrow screen the card of the task is a sheet over the board: the focus goes into it.
  if (ctx.params[0] !== opened) {
    opened = ctx.params[0];
    if (opened) requestAnimationFrame(() => { const b = document.querySelector('.detail-close'); if (b?.getClientRects().length) b.focus({ preventScroll: true }); });
  }
}
