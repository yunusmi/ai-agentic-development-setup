// Words and numbers of the interface. Pure functions: also imported by the Node tests.

/** Task statuses: a word everywhere, the colour only helps. */
export const STATUS = {
  TODO: { label: 'ждёт', tone: 'todo' },
  IN_PROGRESS: { label: 'в работе', tone: 'progress' },
  IN_REVIEW: { label: 'на ревью', tone: 'review' },
  CHANGES_REQUESTED: { label: 'на переделке', tone: 'warn' },
  BLOCKED: { label: 'блокер', tone: 'blocked' },
  FAILED: { label: 'провалена', tone: 'blocked' },
  VERIFIED: { label: 'проверено', tone: 'done' },
  CONFIGURED: { label: 'настроено', tone: 'done' },
  NOT_APPLICABLE: { label: 'не нужна', tone: 'done' },
};
export const statusOf = (s) => STATUS[s] ?? { label: String(s), tone: 'todo' };

const pad = (n) => String(n).padStart(2, '0');
const date = (v) => { const d = new Date(v ?? NaN); return Number.isNaN(d.getTime()) ? null : d; };
export const clock = (v) => { const d = date(v); return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '—'; };
export const dayKey = (v) => { const d = date(v); return d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : ''; };
export const startOfDay = (v = Date.now()) => { const d = new Date(v); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const isToday = (v, now = Date.now()) => dayKey(v) === dayKey(now) && dayKey(v) !== '';
/** 17:51 today, 14.01 17:51 on other days. */
export const when = (v, now = Date.now()) => { const d = date(v); return !d ? '—' : isToday(v, now) ? clock(v) : `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${clock(v)}`; };
export const dayName = (key, now = Date.now()) => {
  if (key === dayKey(now)) return 'Сегодня';
  if (key === dayKey(startOfDay(now) - 12 * 3600 * 1000)) return 'Вчера';
  const [y, m, d] = key.split('-');
  return `${d}.${m}.${y}`;
};

/** Russian plural: plural(5, 'задача', 'задачи', 'задач') */
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many;
}

/** 45 с, 18 мин, 1 ч 05 мин, 2 дн */
export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин`;
  const hours = Math.floor(m / 60);
  return hours < 48 ? `${hours} ч ${pad(m % 60)} мин` : `${Math.floor(hours / 24)} дн`;
}
/** 1 мин 12 с — for check runs */
export function duration(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  return s < 60 ? `${s} с` : `${Math.floor(s / 60)} мин ${pad(s % 60)} с`;
}
export const ago = (v, now = Date.now()) => { const d = date(v); return d ? `${span(now - d.getTime())} назад` : 'нет сигналов'; };

/** 420, 96 тыс., 3,1 млн */
export function compact(n) {
  const x = Number(n) || 0;
  const cut = (v) => String(v < 10 ? Math.round(v * 10) / 10 : Math.round(v)).replace('.', ',');
  if (x < 1000) return String(x);
  if (x < 999500) return `${cut(x / 1000)} тыс.`;
  return x < 999.5e6 ? `${cut(x / 1e6)} млн` : `${cut(x / 1e9)} млрд`;
}
export const percent = (part, total) => (total > 0 ? Math.round((part / total) * 100) : 0);

export const agentName = (n) => (!n || n === 'main' ? 'главная сессия' : n);
export const runnerName = (r) => ({ claude: 'Claude Code', codex: 'Codex' })[r] ?? r ?? '—';
/** "npm run test (web)" -> "test (web)" */
export const checkName = (n) => String(n).replace(/^(?:npm|pnpm|yarn) run /, '');

/** One line of the event feed. */
export function describe(e) {
  const t = e.task ?? '';
  const of = t ? ` · ${t}` : '';
  switch (e.type) {
    case 'task.add': return `добавлена задача ${t}${e.title ? `: ${e.title}` : ''}`;
    case 'task.claim': return `${agentName(e.agent)} взял ${t}`;
    case 'task.status':
      switch (e.to) {
        case 'IN_REVIEW': return e.retries > 0 ? `${t} вернулась на ревью после правок` : `${t} отправлена на ревью`;
        case 'CHANGES_REQUESTED': return `ревью запросило правки по ${t}`;
        case 'IN_PROGRESS': return `${t} снова в работе`;
        case 'VERIFIED': return `${t} проверена`;
        case 'CONFIGURED': return `${t} настроена`;
        case 'BLOCKED': return `${t}: блокер, нужен владелец`;
        case 'FAILED': return `${t} провалена`;
        case 'NOT_APPLICABLE': return `${t} больше не нужна`;
        case 'TODO': return `${t} вернулась в очередь`;
        default: return `${t}: ${e.from ?? '?'} → ${e.to}`;
      }
    case 'gate.run': {
      const red = (e.checks ?? []).filter((c) => !c.ok).map((c) => checkName(c.name));
      return `gate ${e.ok ? 'зелёный' : 'красный'}${of}${red.length ? `: ${red.join(', ')}` : ''}`;
    }
    case 'gate.block': return `Stop-хук не отпустил ${agentName(e.agentType)}${of}: gate не пройден`;
    case 'agent.start': return `${agentName(e.agentType)} начал${of}`;
    case 'agent.stop': return `${agentName(e.agentType)} ${e.escalated ? 'остановлен после лимита попыток' : 'закончил'}${of}`;
    case 'guard.decision': return `guard ${e.decision === 'deny' ? 'отказал' : 'спросил тебя про'} ${agentName(e.agentType)}: ${e.summary || e.tool || e.rule}`;
    case 'settings.change': return 'изменены настройки харнесса';
    default: return `${e.type}${of}`;
  }
}
