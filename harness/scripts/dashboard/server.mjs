#!/usr/bin/env node
// Local dashboard server: node scripts/harness/dashboard/server.mjs [--port 4177] [--open] [--allow-writes]
// Listens on 127.0.0.1 only, no CORS. Serves public/, the project state and a live stream (SSE). Read-only, unless the owner
// starts it with --allow-writes: then the settings can be saved with the token printed to the terminal.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, lstatSync, statSync, watch } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildState } from './state.mjs';
import { applySettings, previewSettings, SettingsError } from './settings.mjs';
import { gitInfo } from '../lib/events.mjs';
import { aggregate, slugOf } from '../usage.mjs';

export const DEFAULT_PORT = 4177;
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-store',
};
const DEBOUNCE_MS = 150, POLL_MS = 2000, REFRESH_MS = 30000, USAGE_TTL_MS = 60000, MAX_BODY_BYTES = 16 * 1024;

/** Absolute path of a file in public/, or null: no "..", no dot files, no symlinks anywhere on the way, regular files only. */
export function staticFile(pathname, dir = PUBLIC) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  const parts = (rel === '/' ? '/index.html' : rel).split('/').slice(1);
  // Backslashes and colons: Windows separators, drives and NTFS streams.
  if (!parts.length || parts.some((p) => !p || p.startsWith('.') || /[\\:\0]/.test(p)) || !TYPES[extname(parts.at(-1))]) return null;
  let cur = dir;
  try {
    for (const p of parts) { cur = join(cur, p); if (lstatSync(cur).isSymbolicLink()) return null; }
    return lstatSync(cur).isFile() ? cur : null;
  } catch { return null; }
}

/** Calls onChange (debounced) when the roadmap, the gate result, the journal, the config or a branch changes. Returns stop(). */
export function watchProject(root, onChange, { debounceMs = DEBOUNCE_MS, pollMs = POLL_MS, useWatch = true } = {}) {
  const claude = join(root, '.claude');
  const files = [join(claude, 'tasks', 'roadmap.json'), join(claude, 'state', 'events.jsonl'), join(claude, 'state', 'gate.json'), join(claude, 'harness.config.json'), join(claude, 'agents'),
    join(root, '.git', 'HEAD'), join(root, '.git', 'index'), join(root, '.git', 'logs', 'HEAD'), join(root, '.git', 'worktrees')];
  const stamp = () => files.map((f) => { try { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
  let last = stamp(), timer = null;
  // Comparing stamps keeps lock files and other noise in the watched folders from causing updates.
  const check = () => { const now = stamp(); if (now !== last) { last = now; onChange(); } };
  const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; check(); }, debounceMs); };
  const watchers = new Map();
  // Folders may appear later (state/ is created by the first event), so missing watchers are retried on every poll.
  const attach = () => {
    if (!useWatch) return;
    for (const dir of [join(claude, 'tasks'), join(claude, 'state'), join(claude, 'agents')]) {
      if (watchers.has(dir)) continue;
      try {
        const w = watch(dir, soon);
        w.on('error', () => { w.close(); watchers.delete(dir); });
        watchers.set(dir, w);
      } catch { /* not there yet: the poll covers it */ }
    }
  };
  attach();
  const poll = setInterval(() => { attach(); check(); }, pollMs);
  return () => { clearInterval(poll); clearTimeout(timer); for (const w of watchers.values()) w.close(); };
}

/** The JSON body of a request, at most MAX_BODY_BYTES. */
async function readJsonBody(req) {
  const large = () => new SettingsError(413, 'large', 'the request is too large');
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) throw large();
  const chunks = [];
  let size = 0;
  await new Promise((done, failed) => {
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY_BYTES) { chunks.length = 0; failed(large()); } else chunks.push(c); });
    req.on('end', done).on('error', failed).on('close', () => failed(new SettingsError(400, 'invalid', 'the request was cut')));
  });
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { throw new SettingsError(400, 'invalid', 'the body must be JSON'); }
}

/** Creates (does not start) the server. Resolves nothing outside root and public/. token is null without allowWrites. */
export function createDashboard({ root, usageDir, watchOptions, allowWrites = false } = {}) {
  const writable = allowWrites === true;
  // Lives in this process only: never written to disk, sent to a client or put into an address.
  const token = writable ? randomBytes(32).toString('hex') : null;
  const main = gitInfo(root)?.root ?? resolve(root);
  const transcripts = usageDir ?? join(homedir(), '.claude', 'projects', slugOf(main));
  const clients = new Set();
  let cached = null, stop = null, refresh = null, seen = null;

  const state = () => (cached ??= { ...buildState(main), writable });
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const key = (e) => JSON.stringify(e);
  const broadcast = () => {
    cached = null;
    // Whoever connects later gets the records written until then with the state: they are not news.
    if (!clients.size) { seen = null; return; }
    let s;
    try { s = state(); } catch (e) { console.error(`dashboard: ${e.message}`); return; }
    // New journal records are sent one by one (toasts, notifications), then the whole state.
    const fresh = seen ? s.events.filter((e) => !seen.has(key(e))) : [];
    seen = new Set(s.events.map(key));
    for (const res of clients) { for (const e of fresh.slice(-50)) send(res, 'event', e); send(res, 'state', s); }
  };

  const usage = new Map();
  const usageFor = (since) => {
    const hit = usage.get(since);
    if (hit && Date.now() - hit.at < USAGE_TTL_MS) return hit.data;
    const opts = { projectDir: transcripts, since: since || undefined };
    const data = { since: since || null, byAgent: aggregate({ ...opts, by: 'agent' }), byModel: aggregate({ ...opts, by: 'model' }) };
    if (usage.size > 20) usage.clear();
    usage.set(since, { at: Date.now(), data });
    return data;
  };

  const reply = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers }); res.end(JSON.stringify(body)); };
  const tokenMatches = (given) => {
    const a = Buffer.from(String(given ?? '')), b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  /** POST /api/settings/preview (writes nothing) and /api/settings/apply. Access is checked before the body is read. */
  const settings = async (req, res, apply) => {
    try {
      // Host is already known to be ours, so this is the exact origin of the page: other sites and other local ports are refused.
      if (req.headers.origin !== `http://${req.headers.host}`) throw new SettingsError(403, 'origin', 'foreign origin');
      if (!/^application\/json\s*(?:;\s*charset=utf-8\s*)?$/i.test(req.headers['content-type'] ?? '')) throw new SettingsError(415, 'type', 'Content-Type must be application/json');
      if (!writable) throw new SettingsError(403, 'readonly', 'the server runs without --allow-writes');
      if (!tokenMatches(req.headers['x-harness-token'])) throw new SettingsError(401, 'token', 'wrong token');
      const body = await readJsonBody(req);
      if (!apply) return reply(res, 200, previewSettings(main, body));
      const saved = applySettings(main, body);
      broadcast();
      return reply(res, 200, saved);
    } catch (e) {
      const known = e instanceof SettingsError;
      if (!known) console.error(`dashboard: ${e.message}`);
      if (res.headersSent || res.destroyed) return res.destroy();
      // The body may be unread: do not reuse the connection.
      return reply(res, known ? e.status : 500, { error: known ? e.message : 'internal error', code: known ? e.code : 'failed' }, { Connection: 'close' });
    }
  };
  const handle = (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    const { port } = server.address();
    // DNS rebinding: a foreign site resolved to 127.0.0.1 still sends its own Host.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return reply(res, 421, { error: 'unknown host' });
    const url = new URL(req.url.startsWith('/') ? `http://127.0.0.1${req.url.replace(/^\/+/, '/')}` : 'http://127.0.0.1/%00');
    const path = url.pathname;
    if (req.method === 'POST' && (path === '/api/settings/preview' || path === '/api/settings/apply')) return settings(req, res, path === '/api/settings/apply');
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
    // Other sites cannot read the answers, but could keep the server busy.
    if (path.startsWith('/api/') && !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])) return reply(res, 403, { error: 'foreign origin' });
    if (path === '/api/state') return reply(res, 200, state());
    if (path === '/api/usage') {
      const since = url.searchParams.get('since') ?? '';
      if (since && Number.isNaN(Date.parse(since))) return reply(res, 400, { error: 'since must be an ISO date' });
      return reply(res, 200, usageFor(since));
    }
    if (path === '/api/stream') {
      if (req.method === 'HEAD') return res.end();
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('retry: 2000\n\n');
      const s = state();
      seen ??= new Set(s.events.map(key));
      send(res, 'state', s);
      clients.add(res);
      res.on('close', () => clients.delete(res));
      return undefined;
    }
    const file = path.startsWith('/api/') ? null : staticFile(path);
    if (!file) return reply(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] });
    if (req.method === 'HEAD') return res.end();
    return createReadStream(file).on('error', () => res.destroy()).pipe(res);
  };
  const server = http.createServer((req, res) => {
    try { handle(req, res); } catch (e) {
      console.error(`dashboard: ${e.message}`);
      if (res.headersSent) res.destroy(); else reply(res, 500, { error: 'internal error' });
    }
  });

  return {
    server, token,
    listen: (port = DEFAULT_PORT) => new Promise((done, failed) => {
      server.once('error', failed);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', failed);
        stop = watchProject(main, broadcast, watchOptions);
        // Silence and "last signal" change with time, not with files.
        refresh = setInterval(broadcast, REFRESH_MS);
        done(server.address().port);
      });
    }),
    close: () => new Promise((done) => {
      stop?.(); clearInterval(refresh);
      for (const res of clients) res.destroy();
      server.close(done);
      server.closeAllConnections?.();
    }),
  };
}

export function parseArgs(argv) {
  const o = { port: DEFAULT_PORT, open: false, allowWrites: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].split(/=(.*)/s);
    if (name === '--port') {
      const v = inline ?? argv[++i];
      if (!/^\d{1,5}$/.test(v ?? '') || Number(v) < 1 || Number(v) > 65535) throw new Error('--port: a number from 1 to 65535 is expected');
      o.port = Number(v);
    } else if (argv[i] === '--open') o.open = true;
    else if (argv[i] === '--allow-writes') o.allowWrites = true;
    else if (argv[i] === '-h' || argv[i] === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return o;
}

/** token is null in the read-only mode. */
export const startupMessage = (url, token) => (token
  ? `Dashboard: ${url} (settings can be changed, Ctrl+C to stop)\nToken for saving settings: ${token}\nPaste it on the settings screen. It works until this server stops; do not give it to agents.`
  : `Dashboard: ${url} (read-only, Ctrl+C to stop)`);

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => console.error(`Open ${url} in a browser`)).unref();
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (o.help) { console.log(`server.mjs [--port ${DEFAULT_PORT}] [--open] [--allow-writes]`); return; }
  const dash = createDashboard({ root: process.cwd(), allowWrites: o.allowWrites });
  try { await dash.listen(o.port); } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `Port ${o.port} is already in use: stop the other server or pass --port <number>` : `Cannot start the dashboard: ${e.message}`);
    process.exit(1);
  }
  const url = `http://127.0.0.1:${o.port}/`;
  console.log(startupMessage(url, dash.token));
  if (o.open) openBrowser(url);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
