// Local-only guards: QA must never run against production or a shared environment.
// Set E2E_ALLOW_REMOTE=1 only for a disposable remote sandbox.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', 'host.docker.internal']);

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost');
}

/** Throws if the URL is not local (unless E2E_ALLOW_REMOTE=1). */
export function assertLocalUrl(name: string, raw: string | undefined): string {
  if (!raw) throw new Error(`${name} is not set - refusing to guess a target`);
  const host = new URL(raw).hostname;
  if (!isLocalHost(host) && process.env.E2E_ALLOW_REMOTE !== '1') {
    throw new Error(`${name} points to non-local host "${host}" - refusing to run (set E2E_ALLOW_REMOTE=1 for a disposable sandbox)`);
  }
  return raw;
}

/** Same for a database URL; also requires "test" in the database name. */
export function assertTestDatabase(raw: string | undefined): void {
  const url = assertLocalUrl('DATABASE_URL', raw);
  const db = new URL(url).pathname.replace(/^\//, '');
  if (!/(^|[_-])(test|e2e|qa)([_-]|$)/.test(db)) {
    throw new Error(`database "${db}" does not look like a test database (name must contain test, e2e or qa)`);
  }
}
