// Pure logic of the roadmap.json task tracker (no I/O except locking).
import fs from 'node:fs';
import path from 'node:path';

export const ACTIVE = ['IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED'];
export const DONE = ['VERIFIED', 'CONFIGURED', 'NOT_APPLICABLE'];

export const TRANSITIONS = {
  TODO: ['IN_PROGRESS', 'BLOCKED', 'NOT_APPLICABLE'],
  IN_PROGRESS: ['IN_REVIEW', 'BLOCKED', 'FAILED', 'CONFIGURED', 'NOT_APPLICABLE'],
  IN_REVIEW: ['VERIFIED', 'CHANGES_REQUESTED', 'BLOCKED', 'CONFIGURED', 'NOT_APPLICABLE'],
  // BLOCKED — after the retryBudget is exhausted (escalation), with a mandatory --blocker.
  CHANGES_REQUESTED: ['IN_PROGRESS', 'BLOCKED', 'NOT_APPLICABLE'],
  BLOCKED: ['TODO', 'IN_PROGRESS', 'NOT_APPLICABLE'],
  FAILED: ['NOT_APPLICABLE'],
  VERIFIED: ['NOT_APPLICABLE'],
  // Configured -> confirmed by observation at runtime (or a repeated review).
  CONFIGURED: ['VERIFIED', 'IN_REVIEW', 'NOT_APPLICABLE'],
  NOT_APPLICABLE: [],
};

// ---------- glob ----------
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}
export const matchGlob = (glob, p) => globToRegex(glob).test(p);
export const staticPrefix = (g) => { const i = g.indexOf('*'); return i < 0 ? g : g.slice(0, i); };

// Conservative intersection of two globs
export function globsOverlap(a, b) {
  if (a === b || matchGlob(a, b) || matchGlob(b, a)) return true;
  const pa = staticPrefix(a), pb = staticPrefix(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}
export function ownsOverlap(t1, t2) {
  for (const a of t1.owns || []) for (const b of t2.owns || []) if (globsOverlap(a, b)) return [a, b];
  return null;
}

// ---------- graph ----------
export function findCycle(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map(); // 1 - on the stack, 2 - done
  const stack = [];
  const dfs = (id) => {
    state.set(id, 1); stack.push(id);
    for (const d of byId.get(id)?.deps || []) {
      if (!byId.has(d)) continue;
      if (state.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d];
      if (!state.has(d)) { const r = dfs(d); if (r) return r; }
    }
    stack.pop(); state.set(id, 2);
    return null;
  };
  for (const t of tasks) if (!state.has(t.id)) { const r = dfs(t.id); if (r) return r; }
  return null;
}

export function validate(data) {
  const errors = [];
  const tasks = data.tasks || [];
  const statuses = data.statuses || [];
  // Optional grandfathering: tasks that became VERIFIED before verification proofs existed.
  const legacyList = Array.isArray(data.legacyVerified) ? data.legacyVerified : [];
  if (data.legacyVerified !== undefined && (!Array.isArray(data.legacyVerified) || legacyList.some((x) => typeof x !== 'string'))) errors.push('legacyVerified must be an array of task id strings');
  const legacy = new Set(legacyList);
  for (const id of legacyList) {
    const lt = tasks.find((t) => t.id === id);
    if (!lt) errors.push(`legacyVerified: unknown task ${id}`);
    else if (lt.status !== 'VERIFIED') errors.push(`legacyVerified: ${id} is not VERIFIED (status ${lt.status})`);
  }
  errors.push(...validateMarkdownMeta(data));
  const ids = new Set();
  for (const t of tasks) {
    if (ids.has(t.id)) errors.push(`Duplicate id: ${t.id}`);
    ids.add(t.id);
  }
  for (const t of tasks) {
    if (!statuses.includes(t.status)) errors.push(`${t.id}: unknown status "${t.status}"`);
    for (const d of t.deps || []) if (!ids.has(d)) errors.push(`${t.id}: unknown dependency ${d}`);
    if (t.status === 'VERIFIED' && !legacy.has(t.id)) {
      const v = t.verification;
      if (!v || typeof v !== 'object' || (!v.gate && !(typeof v.waived === 'string' && v.waived.trim()))) {
        errors.push(`${t.id}: VERIFIED without verification (gate proof or waived) — set the status only through tasks.mjs set`);
      }
    }
    if (!Array.isArray(t.owns) || t.owns.length === 0 || t.owns.some((g) => typeof g !== 'string' || !g)) {
      errors.push(`${t.id}: owns must be a non-empty array of glob strings`);
    }
  }
  const cyc = findCycle(tasks);
  if (cyc) errors.push(`Dependency cycle: ${cyc.join(' → ')}`);
  const act = tasks.filter((t) => ACTIVE.includes(t.status) && Array.isArray(t.owns));
  for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
    const o = ownsOverlap(act[i], act[j]);
    if (o) errors.push(`Ownership conflict: ${act[i].id} (${o[0]}) and ${act[j].id} (${o[1]}) are active at the same time`);
  }
  return errors;
}

// Waves (levels) and the critical path; assumes there are no cycles
export function graph(data) {
  const byId = new Map(data.tasks.map((t) => [t.id, t]));
  const level = new Map(), best = new Map(); // best: chain length and the previous task
  const visit = (id) => {
    if (level.has(id)) return;
    let l = 0, len = 1, prev = null;
    for (const d of byId.get(id).deps || []) {
      if (!byId.has(d)) continue;
      visit(d);
      l = Math.max(l, level.get(d) + 1);
      if (best.get(d).len + 1 > len) { len = best.get(d).len + 1; prev = d; }
    }
    level.set(id, l); best.set(id, { len, prev });
  };
  data.tasks.forEach((t) => visit(t.id));
  const waves = [];
  for (const t of data.tasks) (waves[level.get(t.id)] ||= []).push(t.id);
  let end = null;
  for (const t of data.tasks) if (!end || best.get(t.id).len > best.get(end).len) end = t.id;
  const critical = [];
  for (let c = end; c; c = best.get(c).prev) critical.unshift(c);
  return { waves, critical };
}

export function mermaid(data) {
  const lines = ['```mermaid', 'graph TD'];
  const n = (id) => id.replace(/\W/g, '_');
  for (const t of data.tasks) lines.push(`  ${n(t.id)}["${t.id}: ${t.title.replace(/"/g, "'")}"]`);
  for (const t of data.tasks) for (const d of t.deps || []) lines.push(`  ${n(d)} --> ${n(t.id)}`);
  lines.push('```');
  return lines.join('\n');
}

// ---------- readiness ----------
const statusOf = (data, id) => data.tasks.find((x) => x.id === id)?.status;
const depsDone = (data, t) => (t.deps || []).every((d) => DONE.includes(statusOf(data, d)));
const activeTasks = (data) => data.tasks.filter((t) => ACTIVE.includes(t.status));
// An agent slot is taken only by a task in progress; IN_REVIEW/CHANGES_REQUESTED hold files (ownership) but not an executor.
const runningTasks = (data) => data.tasks.filter((t) => t.status === 'IN_PROGRESS');

// The reason a task cannot be taken, or null
export function notReadyReason(data, t) {
  if (t.status !== 'TODO') return `status ${t.status}, TODO expected`;
  const pending = (t.deps || []).filter((d) => !DONE.includes(statusOf(data, d)));
  if (pending.length) return `dependencies not done: ${pending.join(', ')}`;
  const act = activeTasks(data);
  const max = data.limits?.maxConcurrentAgents ?? Infinity;
  if (runningTasks(data).length >= max) return `parallel agent limit reached (${max})`;
  for (const a of act) { const o = ownsOverlap(t, a); if (o) return `ownership conflict with ${a.id} (${o[0]} ∩ ${o[1]})`; }
  return null;
}

export function ready(data) {
  const max = data.limits?.maxConcurrentAgents ?? Infinity;
  let slots = max - runningTasks(data).length;
  const act = activeTasks(data);
  const picked = [];
  for (const t of data.tasks) {
    if (slots <= 0) break;
    if (t.status !== 'TODO' || !depsDone(data, t)) continue;
    if (act.some((a) => ownsOverlap(t, a))) continue;
    if (picked.some((p) => ownsOverlap(t, p))) continue; // no overlaps between themselves either
    picked.push(t); slots--;
  }
  return picked;
}

// ---------- mutations (the caller writes the file) ----------
export function claim(data, id, agent, now = new Date()) {
  const t = data.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: `Task ${id} not found` };
  const why = notReadyReason(data, t);
  if (why) return { ok: false, error: `Cannot claim ${id}: ${why}` };
  t.status = 'IN_PROGRESS'; t.claimedBy = agent; t.claimedAt = now.toISOString();
  return { ok: true };
}

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

// opts: evidence, blocker, review; gateProof {fingerprint, head, at} — proof of a green gate;
// waiveGate — the reason the gate is not required (docs-only, runtime observation); resetRetries — only BLOCKED → IN_PROGRESS.
export function setStatus(data, id, status, { evidence, blocker, review, gateProof, waiveGate, skipped, resetRetries, now = new Date() } = {}) {
  const t = data.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: `Task ${id} not found` };
  if (!(data.statuses || []).includes(status)) return { ok: false, error: `Unknown status ${status}` };
  if (!(TRANSITIONS[t.status] || []).includes(status)) return { ok: false, error: `Transition ${t.status} → ${status} is not allowed` };
  if (status === 'BLOCKED' && !nonEmpty(blocker)) return { ok: false, error: `${id}: a reason is required to move to BLOCKED: --blocker "..."` };
  if (resetRetries && !(t.status === 'BLOCKED' && status === 'IN_PROGRESS')) {
    return { ok: false, error: `${id}: --reset-retries is allowed only for BLOCKED → IN_PROGRESS` };
  }
  let verification = null;
  if (status === 'VERIFIED') {
    // Evidence is counted together with what is passed in this very call.
    const evCount = (t.evidence || []).length + (evidence ? 1 : 0);
    if (evCount === 0) return { ok: false, error: `${id}: VERIFIED without evidence — add --evidence "..."` };
    // The review counts only from this call: an old (possibly negative) verdict does not.
    const rev = review;
    if (!nonEmpty(rev)) return { ok: false, error: `${id}: VERIFIED requires --review "..." (the reviewer verdict) in the same call` };
    if (waiveGate !== undefined && waiveGate !== null && !nonEmpty(waiveGate)) {
      return { ok: false, error: `${id}: --waive-gate requires a non-empty reason` };
    }
    if (!gateProof && !nonEmpty(waiveGate)) {
      return { ok: false, error: `${id}: VERIFIED without gate proof — run "node scripts/harness/gate.mjs run" (green, fresh fingerprint) or pass --waive-gate "reason"` };
    }
    verification = {
      gate: gateProof ? { fingerprint: gateProof.fingerprint, head: gateProof.head ?? null, at: gateProof.at ?? null } : null,
      waived: gateProof ? null : waiveGate.trim(),
      review: rev,
      skipped: gateProof ? [] : (Array.isArray(skipped) ? skipped : []),
      at: now.toISOString(),
    };
  }
  if (t.status === 'CHANGES_REQUESTED' && status === 'IN_PROGRESS') {
    const budget = data.limits?.retryBudget ?? 0;
    if ((t.retries || 0) + 1 > budget) return { ok: false, error: `${id}: retry budget exhausted — escalate to the orchestrator: set ${id} BLOCKED --blocker "..."` };
    const max = data.limits?.maxConcurrentAgents ?? Infinity;
    if (runningTasks(data).length >= max) return { ok: false, error: `Cannot move ${id} to IN_PROGRESS: parallel agent limit reached (${max})` };
    t.retries = (t.retries || 0) + 1;
  } else if (!ACTIVE.includes(t.status) && status === 'IN_PROGRESS') {
    const why = notReadyReason(data, { ...t, status: 'TODO' });
    if (why) return { ok: false, error: `Cannot move ${id} to IN_PROGRESS: ${why}` };
  }
  if (resetRetries) {
    // retries are not reset on leaving BLOCKED by themselves; an explicit reset is kept in the history.
    (t.history ||= []).push({ at: now.toISOString(), note: `retries reset (was ${t.retries || 0}) on leaving BLOCKED` });
    t.retries = 0;
  }
  t.status = status;
  if (evidence) (t.evidence ||= []).push(evidence);
  if (blocker) (t.blockers ||= []).push(blocker);
  if (review) t.review = review;
  if (verification) t.verification = verification;
  if (status === 'TODO') { t.claimedBy = null; t.claimedAt = null; }
  return { ok: true };
}

export const owners = (data, p) => data.tasks.filter((t) => (t.owns || []).some((g) => matchGlob(g, p)));

export const diffViolations = (task, files) => files.filter((f) => !(task.owns || []).some((g) => matchGlob(g, f)));

// ---------- render ----------
const ICONS = { TODO: '⬜', IN_PROGRESS: '🟡', IN_REVIEW: '🔍', CHANGES_REQUESTED: '♻️', VERIFIED: '✅', CONFIGURED: '⚙️', BLOCKED: '⛔', FAILED: '❌', NOT_APPLICABLE: '➖' };
export const BANNER = [
  '> ⚠️ **Generated file — human-readable table only.** The source of truth is `.claude/tasks/roadmap.json`. Do not edit by hand: changes are overwritten and the gate turns red.',
  '> Change tasks with `node scripts/harness/tasks.mjs claim|set|add …`; refresh this file with `node scripts/harness/tasks.mjs render --out TASKS.md`.',
];
const CLOSED = ['VERIFIED', 'NOT_APPLICABLE'];

/** Type validation of the optional top-level "markdown" and "questions" fields. */
export function validateMarkdownMeta(data) {
  const errors = [];
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const m = data.markdown;
  if (m !== undefined) {
    if (!isObj(m)) errors.push('markdown must be an object');
    else {
      const prob = markdownPathProblem(null, m.path);
      if (prob) errors.push(`markdown.path: ${prob}`);
      if (m.scope !== undefined && !['open', 'all'].includes(m.scope)) errors.push('markdown.scope must be "open" or "all"');
      if (m.phases !== undefined && (!isObj(m.phases) || !Object.values(m.phases).every((v) => typeof v === 'string'))) errors.push('markdown.phases must be an object of strings');
    }
  }
  const q = data.questions;
  if (q !== undefined) {
    if (!Array.isArray(q)) errors.push('questions must be an array');
    else q.forEach((x, i) => {
      if (!isObj(x) || typeof x.id !== 'string' || !x.id || typeof x.text !== 'string' || !x.text) errors.push(`questions[${i}]: id and text must be non-empty strings`);
      else if (!['open', 'answered'].includes(x.status)) errors.push(`questions[${i}] (${x.id}): status must be "open" or "answered"`);
      else if (x.answer !== undefined && typeof x.answer !== 'string') errors.push(`questions[${i}] (${x.id}): answer must be a string`);
    });
  }
  return errors;
}

/** Deterministic Markdown snapshot of the roadmap (no timestamps). opts.scope: 'open' | 'all'. */
export function render(data, opts = {}) {
  const scope = opts.scope || data.markdown?.scope || 'all';
  const cell = (s, max = 200) => {
    let t = String(s ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
    if (t.length > max) t = t.slice(0, max - 1) + '…';
    return t;
  };
  const shown = data.tasks.filter((t) => scope === 'all' || !CLOSED.includes(t.status));
  const closed = data.tasks.length - shown.length;
  const out = [...BANNER, '', `# ${data.name || 'Roadmap'}`, ''];
  out.push('**Status legend:** ' + Object.entries(ICONS).map(([k, v]) => `${v} ${k}`).join(' · '), '');
  const phases = [];
  for (const t of shown) { const k = String(t.phase ?? '-'); if (!phases.includes(k)) phases.push(k); }
  phases.sort((a, b) => (isNaN(a) || isNaN(b) ? a.localeCompare(b) : Number(a) - Number(b)));
  for (const ph of phases) {
    const name = data.markdown?.phases?.[ph];
    out.push(`## Phase ${ph}${name ? ` — ${name}` : ''}`, '');
    out.push('| ID | Task | Agent | Depends on | Status | Evidence | Blocker |', '|---|---|---|---|---|---|---|');
    for (const t of shown.filter((x) => String(x.phase ?? '-') === ph)) {
      const ev = (t.evidence || []).length ? t.evidence[t.evidence.length - 1] : '';
      const v = t.verification;
      const proof = v ? (v.waived ? `waive-gate: ${v.waived}` : v.gate ? 'gate green' : '') : '';
      const evidence = [ev, proof].filter(Boolean).join(' · ');
      const blocker = (t.blockers || []).length ? t.blockers[t.blockers.length - 1] : '';
      const row = [t.id, t.title, t.agent, (t.deps || []).join(', '), `${ICONS[t.status] || ''} ${t.status}`.trim(), evidence, blocker];
      out.push(`| ${row.map((c) => cell(c)).join(' | ')} |`);
    }
    out.push('');
  }
  if (!shown.length) out.push('No open tasks.', '');
  if (scope === 'open') out.push(`Closed: ${closed} — \`tasks.mjs render --scope all\``, '');
  const qs = (data.questions || []).filter((x) => scope === 'all' || x.status === 'open');
  out.push('## Open questions', '');
  if (!qs.length) out.push('None.');
  for (const x of qs) out.push(`- **${cell(x.id)}** ${cell(x.text, 400)}${x.status === 'answered' ? ` — answered: ${cell(x.answer ?? '', 400)}` : ''}`);
  out.push('');
  return out.join('\n');
}

/** Adds a TODO task. fields: id, title, agent, model, phase, priority, deps[], owns[], acceptance[]. */
export function addTask(data, f) {
  if (!f.id || typeof f.id !== 'string') return { ok: false, error: 'add: a task id is required' };
  if (!nonEmpty(f.title)) return { ok: false, error: `${f.id}: --title is required` };
  if (data.tasks.some((t) => t.id === f.id)) return { ok: false, error: `Duplicate id: ${f.id}` };
  if (!(data.statuses || []).includes('TODO')) return { ok: false, error: 'roadmap has no TODO status' };
  const owns = f.owns || [];
  if (!owns.length) return { ok: false, error: `${f.id}: --owns "glob,glob" is required (owns must be non-empty)` };
  const known = new Set(data.tasks.map((t) => t.id));
  const bad = (f.deps || []).filter((d) => !known.has(d));
  if (bad.length) return { ok: false, error: `${f.id}: unknown dependency ${bad.join(', ')}` };
  const phase = f.phase === undefined || f.phase === '' ? 1 : (isNaN(f.phase) ? f.phase : Number(f.phase));
  data.tasks.push({
    id: f.id, phase, priority: f.priority || 'P2', title: f.title.trim(), agent: f.agent || 'claude', model: f.model || 'sonnet',
    deps: f.deps || [], owns, status: 'TODO', acceptance: f.acceptance || [], evidence: [], review: null, blockers: [], retries: 0, claimedBy: null, claimedAt: null,
  });
  return { ok: true };
}

const DENIED_DIRS = ['.git', '.claude', 'scripts/harness', 'node_modules'];
// Case-insensitive on purpose: macOS (default APFS) and Windows file systems ignore case, so `.CLAUDE/rules/x.md`
// would otherwise slip past the ban and land in `.claude/`. realpathSync keeps the caller's case, not the disk's.
const underDenied = (rel) => {
  const r = rel.toLowerCase();
  return DENIED_DIRS.some((d) => r === d || r.startsWith(d + '/'));
};

/**
 * Shared safety check for the Markdown snapshot path (used by validate, writeMarkdown, render --out and the gate).
 * Returns a problem description, or null when `rel` is safe. With root === null only the syntax is checked.
 * Rules: relative, ends with .md, stays inside the git toplevel (realpath of the parent), the target is not a symlink,
 * and it is not under .git/, .claude/, scripts/harness/ or node_modules/.
 */
export function markdownPathProblem(root, rel) {
  if (typeof rel !== 'string' || !rel.trim()) return 'must be a non-empty string';
  if (path.isAbsolute(rel) || path.win32.isAbsolute(rel)) return 'must be relative to the project root';
  const norm = path.posix.normalize(rel.replace(/\\/g, '/'));
  if (norm === '..' || norm.startsWith('../')) return 'must stay inside the project root';
  if (!/\.md$/i.test(norm)) return 'must end with .md';
  if (underDenied(norm)) return `must not be under ${DENIED_DIRS.join('/, ')}/`;
  if (root === null) return null;
  let realRoot;
  try { realRoot = fs.realpathSync(root); } catch { return 'project root is not accessible'; }
  const abs = path.resolve(realRoot, norm);
  // realpath of the nearest existing ancestor of the parent directory, then the missing tail appended
  let dir = path.dirname(abs); const tail = [];
  while (!fs.existsSync(dir) && dir !== path.dirname(dir)) { tail.unshift(path.basename(dir)); dir = path.dirname(dir); }
  let realParent;
  try { realParent = path.join(fs.realpathSync(dir), ...tail); } catch { return 'parent directory is not accessible'; }
  const relReal = path.relative(realRoot, path.join(realParent, path.basename(abs))).split(path.sep).join('/');
  if (relReal === '' || relReal.startsWith('..') || path.isAbsolute(relReal)) return 'must resolve inside the project root';
  if (underDenied(relReal)) return `must not be under ${DENIED_DIRS.join('/, ')}/`;
  try { if (fs.lstatSync(abs).isSymbolicLink()) return 'must not be a symlink'; } catch { /* does not exist yet */ }
  return null;
}

/** Errors for the Markdown snapshot: missing or not equal to the render. root — project root. */
export function checkMarkdown(data, root) {
  const rel = data.markdown?.path;
  if (typeof rel !== 'string' || !rel.trim()) return [];
  const prob = markdownPathProblem(root, rel);
  if (prob) return [`markdown.path ${rel}: ${prob}`];
  const abs = path.resolve(root, rel);
  const fix = 'regenerate: node scripts/harness/tasks.mjs render --out TASKS.md';
  let cur;
  try { cur = fs.readFileSync(abs, 'utf8'); } catch { return [`${rel} is missing — ${fix}`]; }
  // core.autocrlf checks the snapshot out with CRLF: line endings are not an edit
  return cur.replaceAll('\r\n', '\n') === render(data) ? [] : [`${rel} is stale or edited by hand — ${fix}`];
}

/** Writes `text` to a repo-relative Markdown path after the shared safety check; throws on an unsafe path. */
export function writeSafeMarkdown(root, rel, text) {
  const prob = markdownPathProblem(root, rel);
  if (prob) throw new Error(`refusing to write ${rel}: ${prob}`);
  const abs = path.resolve(fs.realpathSync(root), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

/** Rewrites the snapshot when markdown.path is set (safe paths only). Returns the path written or null. */
export function writeMarkdown(data, root) {
  const rel = data.markdown?.path;
  if (typeof rel !== 'string' || !rel.trim()) return null;
  writeSafeMarkdown(root, rel, render(data));
  return rel;
}

// ---------- file and lock ----------
export const loadData = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export function saveData(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// Lock through an O_EXCL file; a stale one (>60 s) is removed by an atomic rename to a temporary name
export function withLock(file, fn, { staleMs = 60000, retries = 20, delayMs = 50 } = {}) {
  const lock = `${file}.lock`;
  let fd = null;
  for (let i = 0; i <= retries && fd === null; i++) {
    try { fd = fs.openSync(lock, 'wx'); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = false;
      try { stale = Date.now() - fs.statSync(lock).mtimeMs > staleMs; } catch { continue; /* already removed */ }
      if (stale) {
        const aside = `${lock}.stale.${process.pid}.${Math.random().toString(36).slice(2)}`;
        try { fs.renameSync(lock, aside); } catch { continue; /* another process already removed it */ }
        let fresh = false;
        try { fresh = Date.now() - fs.statSync(aside).mtimeMs <= staleMs; } catch { /* ignore */ }
        // we took someone else's fresh lock (it was re-created) — put it back if the place is free
        if (fresh) { try { fs.linkSync(aside, lock); } catch { /* taken by a new one */ } }
        try { fs.unlinkSync(aside); } catch { /* ignore */ }
        continue;
      }
      if (i === retries) throw new Error(`File is locked by ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
  if (fd === null) throw new Error(`File is locked by ${lock}`);
  try { return fn(); } finally { fs.closeSync(fd); try { fs.unlinkSync(lock); } catch { /* ignore */ } }
}
