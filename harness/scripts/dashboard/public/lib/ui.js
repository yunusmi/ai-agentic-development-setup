// Building blocks shared by the screens.
import { h, svg } from './dom.js';
import { statusOf } from './format.js';

export const title = (text) => h('h2', { class: 'sr-only' }, text);
export const section = (head, ...body) => h('section', { class: 'section', key: head }, h('h2', null, head), ...body);
export const empty = (...text) => h('p', { class: 'empty' }, ...text);
export const stat = (i, label, value, sub, tone) => h('div', { class: 'stat', key: `stat-${label}`, style: { 'animation-delay': `${60 + i * 70}ms` } },
  h('div', null, label), h('div', { class: `stat-value${tone ? ` tone-${tone}` : ''}` }, value), sub ? h('div', null, sub) : null);
export const status = (s) => h('span', { class: `state tone-${statusOf(s).tone}` }, statusOf(s).label);
export const taskLink = (id) => (id ? h('a', { class: 'id', href: `#/tasks/${encodeURIComponent(id)}` }, id) : '—');

/** columns: [title or { label, width }]; rows: [{ key, cells }]. The wrapper is focusable: it scrolls sideways. */
export const table = (label, columns, rows, min = 'w900') => h('div', { class: 'table-wrap', tabindex: 0, role: 'region', 'aria-label': label },
  h('table', { class: min },
    h('thead', null, h('tr', null, columns.map((c) => h('th', { scope: 'col', style: c.width ? { width: c.width } : {} }, c.label ?? c)))),
    h('tbody', null, rows.map((r) => h('tr', { key: r.key }, r.cells)))));
export const td = (cls, ...children) => h('td', { class: cls || null }, ...children);

export const noJournal = () => empty('Журнала событий пока нет. Он появится сам, когда сработает хук, запустится gate или изменится задача: ', h('code', null, '.claude/state/events.jsonl'), '.');

export const logo = (size = 18) => svg('svg', { 'aria-hidden': 'true', width: size, height: size, viewBox: '0 0 18 18' },
  svg('path', { d: 'M 1 4 L 7 4 C 10 4 10 9 13 9 M 1 9 L 13 9 M 1 14 L 7 14 C 10 14 10 9 13 9', fill: 'none', stroke: '#3d8bfd', 'stroke-width': 1.8, 'stroke-linecap': 'round' }),
  svg('circle', { cx: 15, cy: 9, r: 2, fill: '#3d8bfd' }));

export const themeIcon = (light) => svg('svg', { 'aria-hidden': 'true', width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
  svg('path', { d: light ? 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z' : 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' }));

const TOAST_MS = 8000;
/** A message in the corner for 8 s; stays while it is hovered or focused. */
export function toast({ kind, tone = 'blocked', text, href, link }) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: 'toast' }, h('span', { class: `card-kind tone-${tone}` }, kind), h('span', null, text), href ? h('a', { href }, link ?? 'Открыть') : null);
  while (box.children.length >= 3) box.firstElementChild.remove();
  box.append(el);
  const arm = () => setTimeout(() => el.remove(), TOAST_MS);
  let timer = arm();
  for (const t of ['pointerenter', 'focusin']) el.addEventListener(t, () => clearTimeout(timer));
  for (const t of ['pointerleave', 'focusout']) el.addEventListener(t, () => { clearTimeout(timer); timer = arm(); });
}

export async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast({ kind: 'Скопировано', tone: 'done', text }); } catch { toast({ kind: 'Не удалось скопировать', tone: 'warn', text }); }
}
