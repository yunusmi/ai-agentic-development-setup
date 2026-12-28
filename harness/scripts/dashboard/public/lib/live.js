// Data from the server: the first /api/state, the live stream with reconnection, token usage with a small cache.

/** Connects to /api/stream. onState(state), onEvent(event), onStatus(live: boolean). Returns stop(). */
export function connect({ onState, onEvent, onStatus }, { Source = EventSource, retryMs = 2000 } = {}) {
  let source = null, timer = null, stopped = false;
  const open = () => {
    source = new Source('/api/stream');
    source.addEventListener('state', (e) => { onStatus(true); onState(JSON.parse(e.data)); });
    source.addEventListener('event', (e) => onEvent(JSON.parse(e.data)));
    source.onerror = () => {
      onStatus(false);
      // The browser retries dropped connections itself; a refused one (server restarting) is closed for good.
      if (source.readyState === 2 && !stopped) { clearTimeout(timer); timer = setTimeout(open, retryMs); }
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); source.close(); };
}

export async function fetchState(signal) {
  const r = await fetch('/api/state', { signal });
  if (!r.ok) throw new Error(`/api/state: ${r.status}`);
  return r.json();
}

/** usage(sinceIso) returns what is known now ({ data, error } or null while loading) and calls onChange when it arrives. */
export function usageCache(onChange, ttlMs = 60000) {
  const cache = new Map();
  return (since = '') => {
    const hit = cache.get(since);
    if (!hit || (!hit.loading && Date.now() - hit.at > ttlMs)) {
      const entry = { ...hit, loading: true, at: Date.now() };
      cache.set(since, entry);
      fetch(`/api/usage${since ? `?since=${encodeURIComponent(since)}` : ''}`)
        .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); entry.data = await r.json(); entry.error = null; })
        .catch((e) => { entry.error = e.message; })
        .finally(() => { entry.loading = false; entry.at = Date.now(); onChange(); });
    }
    const now = cache.get(since);
    return now.data || now.error ? { data: now.data ?? null, error: now.error ?? null } : null;
  };
}
