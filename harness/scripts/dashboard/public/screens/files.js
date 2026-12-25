// «Файлы»: which task holds which files.
import { h, patch } from '../lib/dom.js';
import { plural } from '../lib/format.js';
import { empty, taskLink, title } from '../lib/ui.js';

/** What a row of the map says: { text, tone }. */
export function hold(row) {
  if (row.dir) return { text: '', tone: 'todo' };
  if (!row.tasks.length) return { text: 'без владельца', tone: 'warn' };
  switch (row.status) {
    case 'IN_PROGRESS': return { text: 'держит · в работе', tone: 'progress' };
    case 'IN_REVIEW': return { text: 'держит · ревью', tone: 'review' };
    case 'CHANGES_REQUESTED': return { text: 'держит · переделка', tone: 'warn' };
    case 'BLOCKED': return { text: 'блокер', tone: 'blocked' };
    case 'TODO': return { text: 'будет держать', tone: 'todo' };
    default: return { text: 'свободно · сделано', tone: 'done' };
  }
}

const LEGEND = [['progress', 'держит сейчас'], ['review', 'держит на ревью'], ['blocked', 'блокер'], ['todo', 'будет держать'], ['done', 'свободно, сделано'], ['warn', 'без владельца или на переделке']];
const UNOWNED = 30;

export function render(state, root) {
  const { rows, truncated, unowned, overlaps } = state.files;
  const name = (id) => state.tasks.find((t) => t.id === id)?.title ?? '';
  if (!rows.length) { patch(root, [title('Файлы'), empty('В репозитории пока нет файлов под git.')]); return; }
  patch(root, [
    title('Файлы'),
    h('p', { class: 'muted' }, 'Кто какие файлы держит. Файлы держат только активные задачи: в работе, на ревью и на переделке.'),
    h('div', { class: 'cols' },
      h('div', { class: 'col-main' },
        h('ul', { class: 'tree', 'aria-label': 'Карта файлов' }, rows.map((r) => {
          const s = hold(r);
          return h('li', { key: r.path, class: null }, h('span', { class: `path d${Math.min(r.depth, 5)}${r.dir ? ' dir' : ''}`, title: r.path }, r.name),
            r.dir ? null : [h('span', { class: 'who' }, r.tasks.map((id, i) => [i ? ', ' : '', taskLink(id)])), h('span', { class: `what tone-${s.tone}` }, s.text, r.planned ? ' · файлов ещё нет' : '')]);
        })),
        truncated ? h('p', { class: 'muted small' }, `Показаны первые ${rows.length} строк.`) : null),
      h('div', { class: 'col-side' },
        h('section', { class: `panel${overlaps.length ? ' panel-danger' : ''}` }, h('h2', null, 'Пересечение'), overlaps.length
          ? overlaps.map((o) => h('div', { key: `${o.a}-${o.b}` },
            h('p', null, taskLink(o.b), ` ${name(o.b)} хочет `, h('code', null, o.bGlob)),
            h('p', { class: 'muted small' }, 'Это перекрывает ', h('code', null, o.aGlob), ` у ${o.a}. tasks.mjs не даст взять ${o.b}, пока ${o.a} активна.`)))
          : h('p', { class: 'muted' }, 'Активные задачи никому не мешают.')),
        h('section', { class: 'panel' }, h('h2', null, 'Без владельца'), unowned.length
          ? [h('p', { class: 'muted small' }, 'Изменения тут не попадут ни в одну задачу, и check-diff их отклонит.'), h('ul', null, unowned.slice(0, UNOWNED).map((p) => h('li', null, h('code', null, p)))),
            unowned.length > UNOWNED ? h('p', { class: 'muted small' }, `и ещё ${unowned.length - UNOWNED} ${plural(unowned.length - UNOWNED, 'строка', 'строки', 'строк')} в карте`) : null]
          : h('p', { class: 'muted' }, 'У каждого файла есть задача.')),
        h('div', { class: 'legend' }, LEGEND.map(([tone, text]) => h('span', null, h('i', { class: `bg-${tone}`, 'aria-hidden': 'true' }), text))))),
  ]);
}
