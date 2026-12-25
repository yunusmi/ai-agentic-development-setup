// Hash routes and keyboard shortcuts. Pure logic, tested in Node.

export const SCREENS = [
  { name: 'overview', label: 'Обзор', key: 'o' }, { name: 'tasks', label: 'Задачи', key: 't' }, { name: 'graph', label: 'Граф' }, { name: 'timeline', label: 'Таймлайн' },
  { name: 'files', label: 'Файлы', key: 'f' }, { name: 'gate', label: 'Gate' }, { name: 'guard', label: 'Guard' }, { name: 'usage', label: 'Расход' },
  { name: 'notify', label: 'Уведомления' }, { name: 'settings', label: 'Настройки' },
];

/** '#/tasks/T-021' -> { name: 'tasks', params: ['T-021'] }; anything unknown -> overview */
export function parseRoute(hash) {
  const [name, ...rest] = String(hash ?? '').replace(/^#\/?/, '').split('/');
  if (!SCREENS.some((s) => s.name === name)) return { name: 'overview', params: [] };
  return { name, params: rest.filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } }) };
}

/** Physical keys (e.code), so that G T works in any keyboard layout. */
export function shortcuts(now = () => Date.now(), windowMs = 1200) {
  let armed = -Infinity;
  /** Returns 'palette', 'help', a screen name or null. */
  return (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK') { armed = -Infinity; return 'palette'; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.inField) { armed = -Infinity; return null; }
    if (e.key === '?') { armed = -Infinity; return 'help'; }
    if (now() - armed < windowMs) {
      armed = -Infinity;
      const s = SCREENS.find((x) => x.key && e.code === `Key${x.key.toUpperCase()}`);
      if (s) return s.name;
    }
    if (e.code === 'KeyG') armed = now();
    return null;
  };
}

/** When the intro may close: not earlier than 2 s, as soon as the data is there, not later than 4 s. */
export const introDelay = (elapsedMs, ready, { min = 2000, max = 4000 } = {}) => Math.max(0, (ready ? min : max) - elapsedMs);
