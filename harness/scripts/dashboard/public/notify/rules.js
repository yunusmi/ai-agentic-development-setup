// When to notify. Pure functions: tested in Node.
import { agentName, clock, span } from '../lib/format.js';

export const RULES = [
  { id: 'blocker', label: 'Блокер', sub: 'бюджет переделок исчерпан или нужен доступ', on: true },
  { id: 'silent', label: 'Агент молчит', sub: 'нет сигнала дольше 10 минут', on: true },
  { id: 'review', label: 'Задача ждёт тебя', sub: 'вердикт ревью или решение владельца', on: true },
  { id: 'wave', label: 'Волна завершена', sub: 'все задачи волны на ревью или готовы', on: true },
  { id: 'verified', label: 'Задача проверена', sub: 'VERIFIED с доказательствами', on: false },
  { id: 'guard', label: 'Отказ guard', sub: 'по умолчанию только в журнале', on: false },
];
export const MERGE_MS = 60000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Settings from storage with every wrong value replaced by the default. */
export function normalize(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  return {
    enabled: s.enabled === true,
    rules: Object.fromEntries(RULES.map((r) => [r.id, typeof s.rules?.[r.id] === 'boolean' ? s.rules[r.id] : r.on])),
    quiet: { on: s.quiet?.on !== false, from: HHMM.test(s.quiet?.from) ? s.quiet.from : '23:00', to: HHMM.test(s.quiet?.to) ? s.quiet.to : '08:00' },
  };
}

/** Quiet hours may cross midnight; equal ends mean "never". */
export function isQuiet({ on, from, to }, now = new Date()) {
  const t = clock(now);
  return on && (from <= to ? t >= from && t < to : t >= from || t < to);
}

const settled = (state, id) => { const s = state.tasks.find((t) => t.id === id)?.status; return s === 'IN_REVIEW' || state.doneStatuses.includes(s); };
const waveDone = (state, wave) => wave.every((id) => settled(state, id));

/** What changed between two snapshots: [{ rule, key, title, body, href, short }]. The first snapshot is never news. */
export function changes(prev, next, now = Date.now()) {
  if (!prev) return [];
  const out = [], before = new Map(prev.tasks.map((t) => [t.id, t]));
  for (const t of next.tasks) {
    const was = before.get(t.id);
    if (!was) continue;
    const add = (rule, title, body, short) => out.push({ rule, key: `${rule}:${t.id}:${t.status}`, title, body, short, href: `#/tasks/${encodeURIComponent(t.id)}` });
    if (t.status !== was.status) {
      if (t.status === 'BLOCKED' || t.status === 'FAILED') add('blocker', `${t.status === 'FAILED' ? 'Провалена' : 'Блокер'}: ${t.id} ${t.title}`, t.blockers.at(-1) ?? 'Нужно твоё решение.', 'Блокер');
      else if (t.status === 'IN_REVIEW') add('review', `${t.id} ждёт ревью`, t.title, 'Ждёт ревью');
      else if (t.status === 'CHANGES_REQUESTED') add('review', `Ревью запросило правки: ${t.id}`, t.title, 'Нужны правки');
      else if (t.status === 'VERIFIED') add('verified', `${t.id} проверена`, t.title, 'Проверено');
    }
    if (t.silent && !was.silent) add('silent', `${agentName(t.claimedBy ?? t.agent)} молчит${t.lastSignalAt ? ` ${span(now - Date.parse(t.lastSignalAt))}` : ''}`, `${t.id} ${t.title}. Проверь сессию.`, 'Агент молчит');
  }
  const known = new Set(prev.questions.map((q) => q.id));
  for (const q of next.questions) if (!known.has(q.id)) out.push({ rule: 'review', key: `question:${q.id}`, title: `Вопрос ${q.id}`, body: q.text, short: 'Вопрос', href: '#/overview' });
  next.waves.forEach((wave, i) => {
    if (!waveDone(next, wave) || !wave.some((id) => before.has(id) && !settled(prev, id))) return;
    const review = wave.filter((id) => next.tasks.find((t) => t.id === id)?.status === 'IN_REVIEW').length;
    out.push({ rule: 'wave', key: `wave:${i}`, title: `Волна ${i + 1} завершена`, body: review ? `На ревью: ${review}. Остальное готово.` : 'Все задачи готовы.', short: 'Волна готова', href: '#/graph' });
  });
  return out;
}

export const guardNote = (e) => (e.type === 'guard.decision' && e.decision === 'deny'
  ? { rule: 'guard', key: `guard:${e.rule}:${e.agentType ?? ''}`, title: `Guard отказал: ${agentName(e.agentType)}`, body: `${e.rule}: ${e.summary || e.tool || 'действие'}`, short: 'Отказ guard', href: '#/guard' } : null);

/** Lets a note through once per minute for the same key. */
export function merger(ms = MERGE_MS) {
  const last = new Map();
  return (key, now = Date.now()) => {
    for (const [k, t] of last) if (now - t >= ms) last.delete(k);
    if (last.has(key)) return false;
    last.set(key, now);
    return true;
  };
}
