// «Gate»: the history of check runs, what fails most often, agents stopped by the Stop hook.
import { h, patch } from '../lib/dom.js';
import { agentName, checkName, duration, isToday, plural, when } from '../lib/format.js';
import { empty, stat, table, taskLink, td, title } from '../lib/ui.js';

const LIMIT = 100;

/** Runs, the latest first. Without a journal: the only run known from gate.json. */
export function runs(state) {
  const list = state.events.filter((e) => e.type === 'gate.run').reverse();
  if (list.length || !state.gate) return list;
  const g = state.gate;
  return [{ ts: g.at, ok: g.ok, fake: g.fake, checks: g.checks, durationMs: g.checks.reduce((s, c) => s + c.durationMs, 0), fingerprint: g.fingerprint, task: null }];
}

export function summary(state, now = Date.now()) {
  const today = state.events.filter((e) => isToday(e.ts, now));
  const run = today.filter((e) => e.type === 'gate.run');
  const fails = new Map();
  for (const r of run) for (const c of r.checks ?? []) if (!c.ok && !c.skipped) fails.set(checkName(c.name), (fails.get(checkName(c.name)) ?? 0) + 1);
  const [worst] = [...fails].sort((a, b) => b[1] - a[1]);
  return { total: run.length, red: run.filter((r) => !r.ok).length, worst: worst ? { name: worst[0], count: worst[1] } : null, blocks: today.filter((e) => e.type === 'gate.block').length };
}

/** A green run with skipped checks still needs a waiver of the owner. */
export const verdict = (r) => (!r.ok ? { text: 'красный', tone: 'blocked' } : (r.checks ?? []).some((c) => c.skipped) ? { text: 'нужен waive', tone: 'warn' } : { text: 'зелёный', tone: 'done' });

const chip = (c) => (c.skipped ? h('span', { class: 'chip tone-warn' }, `${checkName(c.name)} пропущен`) : h('span', { class: `chip tone-${c.ok ? 'done' : 'blocked'}` }, `${checkName(c.name)} ${c.ok ? '✓' : '✕'}`, h('span', { class: 'sr-only' }, c.ok ? ' прошла' : ' упала')));

export function render(state, root) {
  const now = Date.now(), list = runs(state), s = summary(state, now), journal = state.events.some((e) => e.type === 'gate.run');
  const who = (id) => { const t = state.tasks.find((x) => x.id === id); return t ? agentName(t.claimedBy ?? t.agent) : id ? '—' : 'главная сессия'; };
  patch(root, [
    title('Gate'),
    journal || s.blocks ? h('section', { class: 'stats', 'aria-label': 'Сегодня' },
      stat(0, 'Запусков сегодня', String(s.total)), stat(1, 'Красных', String(s.red), null, s.red ? 'blocked' : null),
      stat(2, 'Чаще всего падает', s.worst?.name ?? 'ничего', s.worst ? `${s.worst.count} ${plural(s.worst.count, 'раз', 'раза', 'раз')}` : s.total ? 'сегодня всё зелёное' : 'сегодня запусков не было'),
      stat(3, 'Stop-хук не отпустил агента', String(s.blocks), 'агент хотел закончить без зелёного gate')) : null,
    list.length
      ? table('Запуски gate', ['Время', 'Кто', 'Задача', 'Итог', 'Проверки', 'Длилось', 'Отпечаток'], list.slice(0, LIMIT).map((r) => {
        const v = verdict(r);
        return { key: `${r.ts}-${r.fingerprint}`, cells: [td('nowrap', when(r.ts, now)), td('', who(r.task)), td('', taskLink(r.task)), td(`strong nowrap tone-${v.tone}`, v.text, r.fake ? ' · тестовый' : ''), td('', h('div', { class: 'chips' }, r.checks?.length ? r.checks.map(chip) : h('span', { class: 'muted' }, 'проверять нечего'))), td('nowrap', duration(r.durationMs)), td('mono', r.fingerprint || '—')] };
      }))
      : empty('Gate ещё не запускали: ', h('code', null, 'node scripts/harness/gate.mjs run'), '.'),
    !journal && list.length ? empty('Это последний запуск из gate.json. История появится, когда gate начнёт писать журнал ', h('code', null, '.claude/state/events.jsonl'), '.') : null,
    h('p', { class: 'muted small' }, 'VERIFIED принимается только с зелёным запуском, чей отпечаток совпадает с текущим кодом.'),
  ]);
}
