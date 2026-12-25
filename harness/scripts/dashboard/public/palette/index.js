// Ctrl K: a combobox in the shared <dialog>. Actions only copy text, nothing is ever run.
import { h, patch, svg } from '../lib/dom.js';
import { items, search } from './items.js';

export function open(dialog, ctx) {
  // groups: what is on the screen. A live update never changes the list under the hands of the user.
  let query = '', at = 0, groups = [];
  const input = h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Задача, агент, экран или действие', placeholder: 'Задача, агент, экран или действие' });
  const list = h('div', { class: 'palette-list', id: 'palette-list', role: 'listbox', 'aria-label': 'Результаты' });
  const find = () => { groups = search(items(ctx.state), query); at = 0; draw(); };
  const choose = (x) => { dialog.close(); if (x.copy) ctx.copy(x.copy); else ctx.navigate(x.href); };
  const draw = () => {
    const flat = groups.flatMap((g) => g.items);
    patch(list, flat.length ? groups.map((g) => h('div', { role: 'group', 'aria-label': g.name, key: g.name }, h('div', { class: 'palette-group', 'aria-hidden': 'true' }, g.name),
      g.items.map((x) => h('div', { class: 'palette-item', role: 'option', id: `p-${x.id}`, key: x.id, 'aria-selected': String(x === flat[at]), onClick: () => choose(x) },
        h('span', null, x.code ? h('span', { class: 'id' }, `${x.code} `) : null, x.label, x.sub ? h('span', { class: 'muted' }, ` ${x.sub}`) : null), x.kbd ? h('kbd', { class: 'key' }, x.kbd) : x.copy ? h('span', { class: 'muted caption' }, 'копирует') : null)))) : [h('p', { class: 'palette-group', role: 'status' }, 'Ничего не нашлось')]);
    if (flat.length) input.setAttribute('aria-activedescendant', `p-${flat[at].id}`); else input.removeAttribute('aria-activedescendant');
    list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { query = input.value; find(); });
  input.addEventListener('keydown', (e) => {
    const flat = groups.flatMap((g) => g.items), n = flat.length;
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' && n) at = (at + 1) % n;
    else if (e.key === 'ArrowUp' && n) at = (at - 1 + n) % n;
    else if (e.key === 'Enter' && n) { e.preventDefault(); choose(flat[at]); return; } else return;
    e.preventDefault();
    draw();
  });
  dialog.replaceChildren(
    h('label', { class: 'palette-input' }, svg('svg', { 'aria-hidden': 'true', width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' }, svg('circle', { cx: 11, cy: 11, r: 7 }), svg('path', { d: 'M 20 20 L 16 16' })),
      input, h('button', { type: 'button', class: 'key', 'aria-label': 'Закрыть', onClick: () => dialog.close() }, 'Esc')),
    list,
    h('div', { class: 'palette-foot' }, h('span', null, '↑↓ выбрать'), h('span', null, 'Enter открыть'), h('span', null, 'G потом O, T, F — переход между экранами')));
  find();
  input.focus();
}
