// «Таймлайн»: who worked on what during a day, and the replay (4 hours in 8 seconds).
import { h, patch, reducedMotion } from '../lib/dom.js';
import { agentName, clock, dayKey, dayName, startOfDay } from '../lib/format.js';
import { empty, noJournal, title } from '../lib/ui.js';

const HOUR = 3600e3;
const SPEED = (4 * HOUR) / 8000; // journal milliseconds per real millisecond
const KIND = { work: { tone: 'progress', label: 'работа' }, review: { tone: 'review', label: 'ревью' }, rework: { tone: 'warn', label: 'переделка' }, qa: { tone: 'done', label: 'живой QA' }, blocked: { tone: 'blocked', label: 'кончилась блокером' } };
const helperKind = (name) => (/review/i.test(name) ? 'review' : /^qa/i.test(name) ? 'qa' : 'work');

/** Work intervals from the journal: [{ lane, task, from, to, kind, open }]; to = now while the work goes on. */
export function bars(state, now = Date.now()) {
  const out = [], work = new Map(), helpers = new Map();
  const claimedAt = (id) => { const t = Date.parse(state.tasks.find((x) => x.id === id)?.claimedAt ?? ''); return Number.isNaN(t) ? null : t; };
  const close = (map, key, to, over = {}) => { const b = map.get(key); if (b) { out.push({ ...b, to, open: false, ...over }); map.delete(key); } };
  for (const e of state.events) {
    const t = Date.parse(e.ts);
    if (e.type === 'task.claim') { close(work, e.task, t); work.set(e.task, { lane: agentName(e.agent), task: e.task, from: t, kind: 'work' }); }
    else if (e.type === 'task.status') {
      if (e.to === 'IN_PROGRESS') { close(work, e.task, t); work.set(e.task, { lane: agentName(e.agent), task: e.task, from: t, kind: e.retries > 0 ? 'rework' : 'work' }); continue; }
      // The journal may start in the middle of the work.
      if (e.from === 'IN_PROGRESS' && !work.has(e.task)) { const c = claimedAt(e.task); if (c !== null && c < t) work.set(e.task, { lane: agentName(e.agent), task: e.task, from: c, kind: 'work' }); }
      close(work, e.task, t, e.to === 'BLOCKED' || e.to === 'FAILED' ? { kind: 'blocked' } : {});
    } else if (e.type === 'agent.start') helpers.set(e.agentId, { lane: agentName(e.agentType), task: e.task ?? null, from: t, kind: helperKind(e.agentType ?? '') });
    else if (e.type === 'agent.stop') close(helpers, e.agentId, t);
  }
  // Claimed before the journal existed, or its start is already rotated out.
  for (const t of state.tasks) if (t.status === 'IN_PROGRESS' && !work.has(t.id) && claimedAt(t.id) !== null) work.set(t.id, { lane: agentName(t.claimedBy ?? t.agent), task: t.id, from: claimedAt(t.id), kind: t.retries > 0 ? 'rework' : 'work' });
  const live = new Set(state.agents.map((a) => `${agentName(a.name)} ${a.task ?? ''}`));
  for (const b of work.values()) if (state.tasks.find((t) => t.id === b.task)?.status === 'IN_PROGRESS') out.push({ ...b, to: now, open: true });
  for (const b of helpers.values()) if (live.has(`${b.lane} ${b.task ?? ''}`)) out.push({ ...b, to: now, open: true });
  // The start of an implementer is already covered by the claim of its task.
  const claims = out.filter((b) => b.kind !== 'review' && b.kind !== 'qa' && b.task);
  return out.filter((b) => !(b.kind === 'work' && [...claims].some((c) => c !== b && c.lane === b.lane && c.task === b.task && c.from <= b.from && c.to >= b.to && c.to - c.from > b.to - b.from)))
    .sort((a, b) => a.from - b.from);
}

/** Days with work, the latest first. */
export function days(list, now = Date.now()) {
  const keys = new Set([dayKey(now)]);
  for (const b of list) for (let t = startOfDay(b.from); t <= b.to; t = startOfDay(t + 36 * HOUR)) keys.add(dayKey(t));
  return [...keys].sort().reverse();
}

/** One day: { from, to, lanes: [{ name, rows, bars: [{ ..., row }] }] } or null when nobody worked. */
export function day(list, key) {
  const [y, m, d] = key.split('-').map(Number);
  const start = new Date(y, m - 1, d).getTime(), end = new Date(y, m - 1, d + 1).getTime();
  const mine = list.filter((b) => b.from < end && b.to >= start).map((b) => ({ ...b, from: Math.max(b.from, start), to: Math.min(b.to, end) }));
  if (!mine.length) return null;
  const from = new Date(Math.min(...mine.map((b) => b.from))).setMinutes(0, 0, 0);
  const last = Math.max(...mine.map((b) => b.to));
  const to = Math.min(end, Math.max(from + HOUR, from + Math.ceil((last - from) / HOUR) * HOUR));
  const lanes = [];
  for (const b of mine) {
    let lane = lanes.find((l) => l.name === b.lane);
    if (!lane) lanes.push(lane = { name: b.lane, ends: [], bars: [] });
    // Parallel tasks of one role are drawn under each other.
    let row = lane.ends.findIndex((x) => x <= b.from);
    if (row < 0) row = lane.ends.length;
    lane.ends[row] = b.to;
    lane.bars.push({ ...b, row });
  }
  return { from, to, last, lanes: lanes.map(({ name, ends, bars: own }) => ({ name, rows: ends.length, bars: own })) };
}

export const workingAt = (view, t) => view.lanes.flatMap((l) => l.bars.filter((b) => b.from <= t && (t < b.to || (b.open && t >= b.to))).map((b) => `${l.name}${b.task ? ` · ${b.task}` : ''}`));

let picked = null, pos = null, playing = false, frame = 0;
const stop = () => { playing = false; cancelAnimationFrame(frame); };
export const leave = () => { stop(); picked = null; pos = null; };

export function render(state, root, ctx) {
  if (state.eventsMissing) { patch(root, [title('Таймлайн'), noJournal()]); return; }
  const list = bars(state), all = days(list);
  if (!all.includes(picked)) picked = all.find((k) => day(list, k)) ?? all[0];
  const view = day(list, picked);
  const select = h('label', null, h('span', { class: 'sr-only' }, 'День'), h('select', { class: 'field', value: picked, onChange: (e) => { stop(); picked = e.target.value; pos = null; ctx.update(); } }, all.map((k) => h('option', { value: k }, dayName(k)))));
  if (!view) { patch(root, [title('Таймлайн'), h('div', { class: 'player' }, select), empty('В этот день никто не работал.')]); return; }
  const len = view.to - view.from, t = pos === null ? view.last : Math.min(view.to, Math.max(view.from, pos));
  const pct = (x) => `${((x - view.from) / len) * 100}%`;
  const play = () => {
    if (playing) { stop(); ctx.update(); return; }
    if (reducedMotion()) { pos = null; ctx.update(); return; }
    playing = true;
    if (pos === null || pos >= view.last) pos = view.from;
    let before = performance.now();
    const step = (now) => {
      pos += (now - before) * SPEED; before = now;
      if (pos >= view.last) { stop(); pos = null; } else frame = requestAnimationFrame(step);
      ctx.update();
    };
    frame = requestAnimationFrame(step);
    ctx.update();
  };
  const hours = Math.round(len / HOUR), every = Math.ceil(hours / 12), busy = workingAt(view, t);
  patch(root, [
    title('Таймлайн'),
    h('div', { class: 'player' },
      h('button', { type: 'button', class: 'btn btn-primary', onClick: play }, playing ? 'Пауза' : 'Повтор волны'), select,
      h('label', { class: 'scrub' }, h('output', { 'aria-live': 'off' }, clock(t)), h('input', { type: 'range', min: 0, max: Math.ceil((view.last - view.from) / 60000), step: 1, value: String(Math.round((t - view.from) / 60000)), 'aria-label': 'Момент дня', 'aria-valuetext': clock(t), onInput: (e) => { stop(); pos = view.from + Number(e.target.value) * 60000; ctx.update(); } }))),
    h('div', { class: 'legend' }, h('span', null, `${dayName(picked)}, ${clock(view.from)}–${clock(view.to)}`), Object.values(KIND).map((k) => h('span', null, h('i', { class: `bg-${k.tone}`, 'aria-hidden': 'true' }), k.label))),
    h('div', { class: 'lanes-wrap', tabindex: 0, role: 'region', 'aria-label': 'Полосы работы агентов' }, h('div', { class: 'lanes', key: picked },
      h('div', { class: 'hours', 'aria-hidden': 'true' }, Array.from({ length: Math.ceil(hours / every) }, (_, i) => h('span', { style: { left: `${((i * every) / hours) * 100}%` } }, clock(view.from + i * every * HOUR)))),
      view.lanes.map((l) => h('div', { class: 'lane', key: l.name }, h('div', { class: 'lane-name' }, l.name),
        h('div', { class: 'lane-track', style: { height: `${l.rows * 34 + 10}px` } },
          l.bars.map((b) => { const tip = `${b.task ?? 'без задачи'}: ${b.open ? `с ${clock(b.from)}` : `${clock(b.from)}–${clock(b.to)}`}, ${KIND[b.kind].label}`; return h('div', { class: `lane-bar bg-${KIND[b.kind].tone}`, key: `${b.task}-${b.from}`, role: 'img', title: tip, 'aria-label': tip, style: { left: pct(b.from), width: `${(Math.max(0, Math.min(b.to, t) - b.from) / len) * 100}%`, top: `${8 + b.row * 34}px` } }, b.task ?? ''); }),
          h('div', { class: 'lane-cursor', key: 'cursor', 'aria-hidden': 'true', style: { left: pct(t) } })))))),
    h('div', { class: 'panel' }, h('h2', null, `В ${clock(t)} работали`), h('p', null, busy.length ? busy.join(' · ') : 'никто')),
  ]);
}
