// Event journal of the harness (.claude/state/events.jsonl in the MAIN checkout): writing and reading.
// One JSON object per line: { v, ts, type, ...fields }. The block between the "shared" markers is copied verbatim into
// hooks/lib/event-log.mjs (hooks must not import from scripts/); events.test.mjs compares the two.

// --- shared: begin ---
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export const MAX_LINE_BYTES = 4096;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const eventsPath = (root) => join(root, '.claude', 'state', 'events.jsonl');
export const prevEventsPath = (root) => join(root, '.claude', 'state', 'events.1.jsonl');

/**
 * Repository facts read from the .git files, without starting git (the guard calls this on every tool use):
 * { top, root, branch }. root is the main checkout, also when cwd is inside an agent worktree. null outside a repository.
 */
export function gitInfo(cwd) {
  try {
    let top = resolve(cwd);
    while (!existsSync(join(top, '.git'))) {
      const up = dirname(top);
      if (up === top) return null;
      top = up;
    }
    let gitDir = join(top, '.git');
    if (statSync(gitDir).isFile()) gitDir = resolve(top, /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(gitDir, 'utf8'))[1]);
    let root = top;
    if (existsSync(join(gitDir, 'commondir'))) {
      const common = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim());
      if (basename(common) === '.git') root = dirname(common);
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    return { top, root, branch: head.startsWith('ref: refs/heads/') ? head.slice(16) : null };
  } catch { return null; }
}

/** Task id from an agent branch: feat/T-021-cart -> T-021; otherwise null. */
export const taskOfBranch = (branch) => /^feat\/([A-Za-z][A-Za-z0-9]*-\d+)(?![A-Za-z0-9])/.exec(branch || '')?.[1] ?? null;

const HIDDEN = '***';
const SECRET_WORD = '(?:key|token|secret|passw(?:or)?d|passwd|pwd|pass|credentials?|authorization|cookie|dsn)';
// "...", '...', \"...\" (JSON inside a shell string) or a bare shell word (a comma is an ordinary character there)
// (with its escaped characters: ab\$cd is one word)
const VALUE = '("(?:[^"\\\\]|\\\\.)*"?|\'[^\']*\'?|\\\\{1,3}["\'](?:\\\\{1,3}[^"\'\\\\]|[^"\'\\\\])*|(?:\\\\[\\s\\S]|[^\\s;&|"\')}\\\\])+)';
const QUOTE = '\\\\{0,3}["\']?';
// Every quantifier next to another one is bounded: the guard runs this on arbitrary agent input (no ReDoS).
const REDACTIONS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  // Authorization and Cookie: the whole header value, whatever the scheme is
  [new RegExp(`((?:authorization|cookie)${QUOTE}\\s{0,5}[:=]\\s{0,5}${QUOTE})(?:\\\\{1,3}[^"'\\n\\\\]|[^"'\\n\\\\])+`, 'gi'), `$1${HIDDEN}`],
  [/\b(Bearer|Basic)\s+[^\s"',;]+/gi, `$1 ${HIDDEN}`],
  // user:password@host (up to the last @) and token@host in any URL
  [/([a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]{0,200}):[^\s"']{1,1000}@/gi, `$1:${HIDDEN}@`],
  [/([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s:/@"']{1,1000}@/gi, `$1${HIDDEN}@`],
  // curl -u user:password, mysql -ppassword, docker login -p password, sshpass -p password
  [/((?:^|\s)(?:-u|--user|--proxy-user)[\s=]{0,3}["']?[^\s:"']{0,200}):[^\s"']+/g, `$1:${HIDDEN}`],
  [/(\b(?:mysql|mariadb)[\w-]{0,20}(?=\s)[^|;&\n]{0,300}?\s-p)[^\s]+/g, `$1${HIDDEN}`],
  [/(\b(?:login|sshpass)(?=\s)[^|;&\n]{0,300}?\s-p[\s=]{0,3})[^\s]+/g, `$1${HIDDEN}`],
  // KEY=value (environment style), then password: value / "token": "value" / --secret value in any case
  [new RegExp(`(^|[^A-Za-z0-9_])([A-Z][A-Z0-9_]*=)${VALUE}`, 'g'), `$1$2${HIDDEN}`],
  [new RegExp(`(${SECRET_WORD}[\\w.-]{0,40}${QUOTE}\\s{0,5}[:=]\\s{0,5})(?!Bearer |Basic )${VALUE}`, 'gi'), `$1${HIDDEN}`],
  [new RegExp(`((?:^|\\s)--?[\\w-]{0,40}${SECRET_WORD}[\\w-]{0,40}\\s{1,5})(?!-)${VALUE}`, 'gi'), `$1${HIDDEN}`],
  [/\b(?:gh[pousr]_|github_pat_|sk-|xox[a-z]-|AKIA|AIza|glpat-|npm_)[A-Za-z0-9_-]{8,}/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, HIDDEN],
];
// Long hex, or a long base64-like run; plain words and paths (no digits, one case) stay readable.
const wordy = (s) => s.split(/[/_-]/).every((w) => /^[A-Za-z]*\d{0,4}$/.test(w) && w.length <= 24);
const looksEncoded = (s) => /^[0-9a-f]{32,}$/i.test(s) || (!wordy(s) && ((/\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) || /^(?=.*\d)[a-z0-9]{32,}=*$/i.test(s)));

/** Hides secret values in a text. Heuristic and deliberately greedy: a lost detail is cheaper than a leaked secret. */
export function redact(text) {
  let s = String(text ?? '').slice(0, 4000);
  for (const [re, to] of REDACTIONS) s = s.replace(re, to);
  return s.replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, (m) => (looksEncoded(m) ? HIDDEN : m));
}

const SECRET_FIELD = new RegExp(SECRET_WORD, 'i');
const COUNTER = /(?:tokens|passed)$/i; // numbers such as { tokens: 1500, passed: 12 } are not secrets
const SECRET_FLAG = new RegExp(`^--?[\\w-]*${SECRET_WORD}[\\w-]*$`, 'i');
const clean = (v, maxStr, maxArr, depth = 0) => {
  if (typeof v === 'string') { const s = redact(v); return s.length > maxStr ? s.slice(0, maxStr - 1) + '…' : s; }
  if (Array.isArray(v)) return depth > 3 ? [] : v.slice(0, maxArr).map((x, i) => (i > 0 && typeof v[i - 1] === 'string' && SECRET_FLAG.test(v[i - 1]) ? HIDDEN : clean(x, maxStr, maxArr, depth + 1)));
  if (v && typeof v === 'object') return depth > 3 ? {} : Object.fromEntries(Object.entries(v).slice(0, 100).filter(([, x]) => x !== undefined)
    .map(([k, x]) => [k.slice(0, 60), x !== null && typeof x !== 'boolean' && SECRET_FIELD.test(k) && !(typeof x === 'number' && COUNTER.test(k)) ? HIDDEN : clean(x, maxStr, maxArr, depth + 1)]));
  return v;
};

/** One journal line (with the trailing newline), never longer than MAX_LINE_BYTES. */
export function formatEvent(event, now = new Date()) {
  const { type, ts, ...rest } = event;
  const t = new Date(ts ?? now);
  const head = { v: 1, ts: (Number.isNaN(t.getTime()) ? now : t).toISOString(), type: redact(type).slice(0, 80) };
  for (const [maxStr, maxArr] of [[400, 60], [120, 30], [40, 10]]) {
    const line = JSON.stringify({ ...head, ...clean(rest, maxStr, maxArr) }) + '\n';
    if (Buffer.byteLength(line) <= MAX_LINE_BYTES) return line;
  }
  return JSON.stringify({ ...head, truncated: true }) + '\n';
}

function rotate(root) {
  const file = eventsPath(root), lock = `${file}.rotate`;
  const size = () => { try { return statSync(file).size; } catch { return 0; } };
  if (size() <= MAX_FILE_BYTES) return;
  // Only one process rotates; the size is checked again under the lock, otherwise a second rename would drop the old part.
  let fd;
  try { fd = openSync(lock, 'wx'); } catch {
    try { if (Date.now() - statSync(lock).mtimeMs > 10000) unlinkSync(lock); } catch { /* already removed */ }
    return;
  }
  try { if (size() > MAX_FILE_BYTES) renameSync(file, prevEventsPath(root)); } finally { closeSync(fd); unlinkSync(lock); }
}

/** True when the last writer died in the middle of a line. */
function brokenTail(file) {
  let fd;
  try { fd = openSync(file, 'r'); } catch { return false; }
  try {
    const { size } = fstatSync(fd), last = Buffer.alloc(1);
    return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
  } finally { closeSync(fd); }
}

/**
 * Appends one event to the journal of the repository `root` belongs to. Returns true when written; NEVER throws:
 * the journal must not influence guard, gate or tracker decisions.
 */
export function appendEvent(root, event) {
  try {
    const main = gitInfo(root)?.root ?? root;
    const line = formatEvent(event);
    mkdirSync(join(main, '.claude', 'state'), { recursive: true });
    try { rotate(main); } catch { /* the file is busy: rotate next time */ }
    appendFileSync(eventsPath(main), brokenTail(eventsPath(main)) ? `\n${line}` : line);
    return true;
  } catch { return false; }
}
// --- shared: end ---

function tailOf(file, maxBytes) {
  let fd;
  try { fd = openSync(file, 'r'); } catch { return { text: '', size: 0 }; }
  try {
    const size = fstatSync(fd).size;
    // One extra byte tells whether the window starts exactly at a line boundary.
    const start = Math.max(0, size - maxBytes - 1);
    const buf = Buffer.alloc(size - start);
    const n = readSync(fd, buf, 0, buf.length, start);
    const body = buf.subarray(0, n);
    // Cut at a newline byte: never in the middle of a UTF-8 character.
    return { text: (start > 0 ? body.subarray(body.indexOf(10) + 1) : body).toString('utf8'), size };
  } finally { closeSync(fd); }
}

/**
 * The latest events, oldest first. Reads at most maxBytes from the end (the rotated part is used when the current one
 * is shorter); broken lines are skipped. since: ISO string, Date or ms.
 */
export function readTail(root, { maxBytes = 1024 * 1024, since } = {}) {
  const main = gitInfo(root)?.root ?? root;
  const cur = tailOf(eventsPath(main), maxBytes);
  const prev = cur.size < maxBytes ? tailOf(prevEventsPath(main), maxBytes - cur.size) : { text: '' };
  const from = since === undefined || since === null ? -Infinity : new Date(since).getTime();
  const out = [];
  for (const line of (prev.text + cur.text).split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e !== 'object' || typeof e.type !== 'string') continue;
    const t = Date.parse(e.ts);
    if (Number.isNaN(t) || t < from) continue;
    out.push(e);
  }
  return out;
}

export const journalExists = (root) => { const main = gitInfo(root)?.root ?? root; return existsSync(eventsPath(main)) || existsSync(prevEventsPath(main)); };
