// «Граф»: tasks of a phase with their direct dependencies. A column is a wave, rows keep the order of roadmap.json.
import { h, patch, svg } from '../lib/dom.js';
import { statusOf } from '../lib/format.js';
import { empty, title } from '../lib/ui.js';

export const SIZE = { w: 220, h: 64, gapX: 60, gapY: 28, top: 32 };

/** The first phase with unfinished tasks, otherwise the last one. */
export const defaultPhase = (state) => (state.phases.find((p) => p.done < p.total) ?? state.phases.at(-1))?.id ?? null;

/** { nodes: [{ task, x, y, outside }], edges: [{ from, to, critical, d }], columns: [{ wave, x }], width, height } */
export function layout(state, phase) {
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  const own = state.tasks.filter((t) => phase === null || String(t.phase ?? '-') === phase);
  const ids = new Set(own.map((t) => t.id));
  for (const t of own) for (const d of t.deps) if (byId.has(d)) ids.add(d);
  const inPhase = new Set(own.map((t) => t.id));
  const nodes = [], columns = [], at = new Map();
  state.waves.forEach((wave, i) => {
    const here = wave.filter((id) => ids.has(id));
    if (!here.length) return;
    const x = columns.length * (SIZE.w + SIZE.gapX);
    columns.push({ wave: i + 1, x });
    here.forEach((id, row) => { const n = { task: byId.get(id), x, y: SIZE.top + row * (SIZE.h + SIZE.gapY), outside: !inPhase.has(id) }; nodes.push(n); at.set(id, n); });
  });
  const next = new Map(state.critical.slice(1).map((id, i) => [id, state.critical[i]]));
  const edges = nodes.flatMap(({ task }) => task.deps.filter((d) => at.has(d)).map((d) => {
    const a = at.get(d), b = at.get(task.id);
    const x1 = a.x + SIZE.w, y1 = a.y + SIZE.h / 2, x2 = b.x - 8, y2 = b.y + SIZE.h / 2, bend = Math.min(40, (x2 - x1) / 2);
    return { from: d, to: task.id, critical: next.get(task.id) === d, d: y1 === y2 ? `M ${x1} ${y1} L ${x2} ${y2}` : `M ${x1} ${y1} C ${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, x2, y2 };
  }));
  const rows = Math.max(0, ...nodes.map((n) => n.y + SIZE.h));
  // Critical arrows are drawn last, over the others.
  return { nodes, edges: edges.sort((a, b) => a.critical - b.critical), columns, width: columns.length ? columns.at(-1).x + SIZE.w : 0, height: rows };
}

let phase; // undefined = the default one
export const leave = () => { phase = undefined; };

export function render(state, root, ctx) {
  if (state.cycle) { patch(root, [title('Граф'), empty(`Граф не построить, пока в зависимостях цикл: ${state.cycle.join(' → ')}.`)]); return; }
  if (!state.tasks.length) { patch(root, [title('Граф'), empty('Задач пока нет.')]); return; }
  const cur = phase === undefined ? defaultPhase(state) : phase;
  const g = layout(state, cur);
  const pick = (id, label) => h('button', { type: 'button', class: 'btn', 'aria-pressed': String(cur === id), onClick: () => { phase = id; ctx.update(); } }, label);
  patch(root, [
    title('Граф'),
    h('div', { class: 'btn-row', role: 'group', 'aria-label': 'Фаза' }, state.phases.map((p) => pick(p.id, `Фаза ${p.id}${p.name ? ` · ${p.name}` : ''}`)), state.phases.length > 1 ? pick(null, 'Все') : null),
    h('p', { class: 'muted' }, `${cur === null ? 'Все задачи' : `Фаза ${cur} и её зависимости`}. Оранжевым — критический путь${state.critical.length ? `: ${state.critical.join(' → ')}` : ' (его нет)'}.`),
    h('div', { class: 'graph-wrap', tabindex: 0, role: 'region', 'aria-label': 'Граф задач' },
      h('div', { class: 'graph', key: `g-${cur}`, style: { width: `${g.width}px`, height: `${g.height}px` } },
        svg('svg', { role: 'img', 'aria-label': `Зависимости: ${g.edges.length ? g.edges.map((e) => `от ${e.from} к ${e.to}${e.critical ? ' (критический путь)' : ''}`).join(', ') : 'нет'}`, width: g.width, height: g.height, viewBox: `0 0 ${g.width} ${g.height}` },
          g.edges.map((e) => [svg('path', { class: `edge${e.critical ? ' critical' : ''}`, d: e.d }), svg('path', { class: `edge-head${e.critical ? ' critical' : ''}`, d: `M ${e.x2 - 2} ${e.y2 - 5} L ${e.x2 + 6} ${e.y2} L ${e.x2 - 2} ${e.y2 + 5} Z` })])),
        g.columns.map((c) => h('div', { class: 'wave-title', key: `w-${c.wave}`, style: { left: `${c.x}px` } }, `Волна ${c.wave}`)),
        g.nodes.map(({ task: t, x, y }) => { const s = statusOf(t.status); return h('a', { class: `node n-${s.tone}`, key: t.id, href: `#/tasks/${encodeURIComponent(t.id)}`, title: t.title, style: { left: `${x}px`, top: `${y}px` } }, h('b', null, t.id), h('span', { class: `small tone-${s.tone}` }, ` · ${s.label}`), h('span', { class: 't' }, t.title)); }))),
  ]);
}
