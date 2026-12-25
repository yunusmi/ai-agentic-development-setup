// Read-only snapshot of the project for the dashboard: roadmap, agents, gate, journal, worktrees and file ownership.
// Tracker rules are never re-implemented here: waves, readiness and overlaps come from lib/tasks-core.mjs.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as core from '../lib/tasks-core.mjs';
import { loadConfig, DEFAULTS } from '../lib/config.mjs';
import { gitInfo, journalExists, readTail, taskOfBranch } from '../lib/events.mjs';

export const SILENT_MS = 10 * 60 * 1000;
const MAX_EVENTS = 1500; // without heartbeats: they are only used as signals
const MAX_ROWS = 600;
const MAX_CHANGED = 20000;
const TAIL_BYTES = 4 * 1024 * 1024;

// GIT_OPTIONAL_LOCKS=0: git status must not refresh the index of an agent, its own git commands would fail on the lock.
const git = (cwd, args) => {
  const r = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return r.status === 0 ? r.stdout : '';
};
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const ms = (v) => { const t = Date.parse(v); return Number.isNaN(t) ? null : t; };
const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString());
const list = (v) => (Array.isArray(v) ? v : []);
const strings = (v) => list(v).filter((x) => typeof x === 'string');

// ---------- roadmap ----------
function readRoadmap(root) {
  const file = join(root, '.claude', 'tasks', 'roadmap.json');
  const empty = { name: null, limits: {}, tasks: [] };
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return { data: empty, error: 'missing' }; }
  let data;
  try { data = JSON.parse(text); } catch (e) { return { data: empty, error: `invalid JSON: ${e.message}` }; }
  if (!data || !Array.isArray(data.tasks) || data.tasks.some((t) => !t || typeof t.id !== 'string')) return { data: empty, error: 'tasks must be an array of objects with an id' };
  // The views rely on arrays: a hand-edited field of a wrong type must not take the dashboard down.
  const tasks = data.tasks.map((t) => ({ ...t, title: typeof t.title === 'string' ? t.title : t.id, deps: strings(t.deps), owns: strings(t.owns), acceptance: strings(t.acceptance), evidence: strings(t.evidence), blockers: strings(t.blockers) }));
  return { data: { ...data, tasks }, error: null };
}

// ---------- agents/*.md ----------
/** Roles with their models from the frontmatter of .claude/agents/*.md. */
export function readRoles(root) {
  const dir = join(root, '.claude', 'agents');
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.md')).sort(); } catch { return []; }
  return names.map((file) => {
    let head = '';
    try { head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, file), 'utf8'))?.[1] ?? ''; } catch { /* unreadable: listed without details */ }
    const field = (k) => new RegExp(`^${k}:[ \\t]*(.*?)[ \\t]*$`, 'm').exec(head)?.[1].replace(/\r$/, '') || null;
    return { file, name: field('name') ?? file.slice(0, -3), model: field('model'), description: field('description') };
  });
}

// ---------- git ----------
/** git worktree list: [{ path, branch, task, main }]. */
export function readWorktrees(root) {
  return git(root, ['worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/).filter((b) => b.trim()).map((block, i) => {
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1].trim() ?? null;
    return { path: /^worktree (.+)$/m.exec(block)?.[1].trim() ?? '', branch, task: taskOfBranch(branch), main: i === 0 };
  }).filter((w) => w.path);
}

function branchCommits(root) {
  const out = new Map();
  for (const line of git(root, ['for-each-ref', 'refs/heads/feat', '--format=%(committerdate:unix) %(refname:short)']).split(/\r?\n/)) {
    const m = /^(\d+) (.+)$/.exec(line);
    if (m) out.set(m[2], Number(m[1]) * 1000);
  }
  return out;
}

/** The newest mtime of files changed in a worktree, or null. */
function lastEdit(dir) {
  let last = null;
  for (const e of git(dir, ['status', '--porcelain', '-z', '--no-renames', '-uall']).split('\0').slice(0, MAX_CHANGED)) {
    if (e.length < 4) continue;
    try { last = Math.max(last ?? 0, statSync(join(dir, e.slice(3))).mtimeMs); } catch { /* deleted */ }
  }
  return last;
}

// ---------- file map ----------
const RANK = (s) => (core.ACTIVE.includes(s) ? 0 : s === 'BLOCKED' ? 1 : s === 'TODO' ? 2 : s === 'VERIFIED' || s === 'CONFIGURED' ? 3 : null);

/**
 * Ownership map of the repository. A folder whose files all have the same owner is one row (`cart/**`), otherwise it is
 * opened. Globs of open tasks that match nothing yet are shown as future files.
 * rows: [{ path, name, depth, dir, tasks: [ids], status, count, planned }]; unowned: [paths]; overlaps: [{ a, b, aGlob, bGlob }].
 */
export function fileMap(files, tasks) {
  const globs = tasks.flatMap((t) => (RANK(t.status) === null ? [] : t.owns.map((g) => ({ g, re: core.globToRegex(g), pre: core.staticPrefix(g), t, rank: RANK(t.status) }))));
  const ownersOf = (p) => {
    let best = [], rank = 9;
    for (const x of globs) {
      if (x.rank > rank || !p.startsWith(x.pre) || !x.re.test(p)) continue;
      if (x.rank < rank) { rank = x.rank; best = []; }
      if (!best.includes(x.t)) best.push(x.t);
    }
    // Finished tasks release their files: only the latest one is worth naming.
    return rank === 3 ? best.slice(-1) : best;
  };
  const tree = { dirs: new Map(), files: [] };
  const add = (p, planned) => {
    const parts = p.split('/').filter(Boolean);
    if (!parts.length) return;
    const name = parts.pop();
    let node = tree;
    for (const d of parts) { if (!node.dirs.has(d)) node.dirs.set(d, { dirs: new Map(), files: [] }); node = node.dirs.get(d); }
    const owners = ownersOf(p);
    node.files.push({ name, owners, key: owners.map((t) => t.id).join(), planned });
  };
  for (const f of files) add(f, false);
  for (const x of globs) if (x.rank < 3 && !files.some((f) => f.startsWith(x.pre) && x.re.test(f))) add(x.g, true);

  // Aggregate bottom-up: the single owner key of the subtree (or null when mixed), number of files, all planned.
  const measure = (n) => {
    const parts = [...n.files.map((f) => ({ key: f.key, count: f.planned ? 0 : 1, owners: f.owners })), ...[...n.dirs.values()].map(measure)];
    n.key = parts.length && parts.every((x) => x.key === parts[0].key) ? parts[0].key : null;
    n.owners = parts[0]?.owners ?? [];
    n.count = parts.reduce((s, x) => s + x.count, 0);
    return n;
  };
  measure(tree);

  const rows = [], unowned = [];
  const push = (path, name, depth, x) => {
    const row = { path, name, depth, dir: false, tasks: x.owners.map((t) => t.id), status: x.owners[0]?.status ?? null, count: x.count, planned: x.count === 0 };
    rows.push(row);
    if (!row.tasks.length) unowned.push(path);
  };
  const byName = (a, b) => (a < b ? -1 : 1);
  const emit = (node, prefix, depth) => {
    for (const first of [...node.dirs.keys()].sort(byName)) {
      let name = first, d = node.dirs.get(first);
      while (d.key === null && !d.files.length && d.dirs.size === 1) { const [k, v] = [...d.dirs][0]; name += `/${k}`; d = v; }
      const path = `${prefix}${name}/`;
      if (d.key !== null) push(`${path}**`, `${name}/**`, depth, d);
      else { rows.push({ path, name: `${name}/`, depth, dir: true, tasks: [], status: null, count: d.count, planned: false }); emit(d, path, depth + 1); }
    }
    const free = node.files.filter((f) => !f.owners.length);
    for (const f of node.files.filter((x) => x.owners.length).sort((a, b) => byName(a.name, b.name))) push(prefix + f.name, f.name, depth, { ...f, count: f.planned ? 0 : 1 });
    if (free.length === 1) push(prefix + free[0].name, free[0].name, depth, { owners: [], count: 1 });
    else if (free.length) push(`${prefix}*`, '*', depth, { owners: [], count: free.length });
  };
  emit(tree, '', 0);

  const overlaps = [];
  const open = tasks.filter((t) => RANK(t.status) !== null && RANK(t.status) < 3);
  for (const a of open.filter((t) => core.ACTIVE.includes(t.status))) {
    for (const b of open) {
      if (b === a || (core.ACTIVE.includes(b.status) && tasks.indexOf(b) < tasks.indexOf(a))) continue;
      const o = core.ownsOverlap(a, b);
      if (o) overlaps.push({ a: a.id, b: b.id, aGlob: o[0], bGlob: o[1] });
    }
  }
  return { rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS, unowned, overlaps };
}

// ---------- state ----------
/** Everything the dashboard shows. root — any directory of the repository; now — for tests. Never writes. */
export function buildState(root, { now = Date.now() } = {}) {
  const info = gitInfo(root);
  const main = info?.root ?? resolve(root);
  const { data, error } = readRoadmap(main);
  const { tasks } = data;
  let cfg = DEFAULTS, configError = null;
  try { cfg = loadConfig(main); } catch (e) { configError = e.message; }

  const cycle = core.findCycle(tasks);
  const { waves, critical } = cycle || !tasks.length ? { waves: [], critical: [] } : core.graph(data);
  const readyIds = core.ready(data).map((t) => t.id);
  const roles = readRoles(main);
  const all = readTail(main, { maxBytes: TAIL_BYTES });
  const events = all.filter((e) => e.type !== 'agent.heartbeat').slice(-MAX_EVENTS);
  const worktrees = readWorktrees(main);
  const commits = tasks.some((t) => t.status === 'IN_PROGRESS') ? branchCommits(main) : new Map();

  const lastEvent = new Map(), runnerOf = new Map(), gateOf = new Map(), agents = new Map();
  for (const e of all) {
    const t = ms(e.ts);
    if (e.task) {
      lastEvent.set(e.task, Math.max(lastEvent.get(e.task) ?? 0, t));
      if (e.type === 'agent.heartbeat' && e.runner) runnerOf.set(e.task, e.runner);
      if (e.type === 'gate.run' && !e.fake) gateOf.set(e.task, { ok: e.ok === true, at: e.ts });
    }
    if (e.agentId) {
      const a = agents.get(e.agentId) ?? { id: e.agentId, name: e.agentType ?? 'subagent', since: t };
      agents.set(e.agentId, { ...a, task: e.task ?? a.task ?? null, last: t, stopped: e.type === 'agent.stop' });
    }
  }

  const viewTasks = tasks.map((t) => {
    const branchTree = worktrees.find((w) => w.task === t.id) ?? null;
    const out = {
      id: t.id, title: t.title, phase: t.phase ?? null, priority: t.priority ?? null, agent: t.agent ?? null, model: t.model ?? null, deps: t.deps, owns: t.owns, status: t.status,
      acceptance: t.acceptance, evidence: t.evidence, blockers: t.blockers, review: typeof t.review === 'string' ? t.review : null, retries: Number(t.retries) || 0,
      claimedBy: t.claimedBy ?? null, claimedAt: t.claimedAt ?? null,
      verifiedAt: t.verification?.at ?? null, waived: t.verification?.waived ?? null,
      waitsFor: t.deps.filter((d) => !core.DONE.includes(tasks.find((x) => x.id === d)?.status)),
      ready: readyIds.includes(t.id), notReady: t.status === 'TODO' ? core.notReadyReason(data, t) : null,
      gate: gateOf.get(t.id) ?? null, branch: branchTree?.branch ?? null, lastSignalAt: null, silent: false,
    };
    if (t.status === 'IN_PROGRESS') {
      // The branch counts without a worktree too; a checkout on the branch of the task is its workplace, also the main one.
      const pushed = [...commits].filter(([b]) => taskOfBranch(b) === t.id).map(([, at]) => at);
      const signals = [ms(t.claimedAt), lastEvent.get(t.id), ...pushed, branchTree && lastEdit(branchTree.path)].filter((x) => typeof x === 'number');
      const last = signals.length ? Math.min(now, Math.max(...signals)) : null;
      out.lastSignalAt = iso(last);
      out.silent = last === null || now - last > SILENT_MS;
    }
    return out;
  });

  const workers = viewTasks.filter((t) => t.status === 'IN_PROGRESS').map((t) => {
    const runner = runnerOf.get(t.id) ?? (/codex/i.test(t.claimedBy ?? '') ? 'codex' : 'claude');
    const wt = worktrees.find((w) => w.task === t.id);
    return {
      name: t.claimedBy ?? t.agent, task: t.id, title: t.title, runner, model: runner === 'claude' ? roles.find((r) => r.name === t.agent)?.model ?? t.model : null,
      branch: t.branch, worktree: wt ? basename(wt.path) : null, startedAt: t.claimedAt, lastSignalAt: t.lastSignalAt, silent: t.silent,
    };
  });
  // Agents without a task of their own (reviewer, Explore, qa): visible while they send signals.
  const helpers = [...agents.values()].filter((a) => !a.stopped && now - a.last <= SILENT_MS && !workers.some((w) => w.task === a.task)).map((a) => ({
    name: a.name, task: a.task, title: tasks.find((t) => t.id === a.task)?.title ?? null, runner: 'claude', model: roles.find((r) => r.name === a.name)?.model ?? null,
    branch: null, worktree: null, startedAt: iso(a.since), lastSignalAt: iso(a.last), silent: false, helper: true,
  }));

  const phaseIds = [...new Set(tasks.map((t) => String(t.phase ?? '-')))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const g = readJson(join(main, '.claude', 'state', 'gate.json'));
  return {
    generatedAt: iso(now),
    project: { name: cfg.project?.name && cfg.project.name !== DEFAULTS.project.name ? cfg.project.name : data.name || basename(main), branch: gitInfo(main)?.branch ?? null, integrationBranch: cfg.git.integrationBranch },
    roadmapError: error, cycle, configError,
    limits: { maxConcurrentAgents: data.limits?.maxConcurrentAgents ?? null, retryBudget: data.limits?.retryBudget ?? null },
    tasks: viewTasks,
    phases: phaseIds.map((id) => {
      const own = tasks.filter((t) => String(t.phase ?? '-') === id);
      return { id, name: data.markdown?.phases?.[id] ?? null, total: own.length, done: own.filter((t) => core.DONE.includes(t.status)).length };
    }),
    doneStatuses: core.DONE,
    waves, critical, ready: readyIds,
    questions: list(data.questions).filter((q) => q && q.status === 'open').map((q) => ({ id: String(q.id), text: String(q.text) })),
    agents: [...workers, ...helpers],
    roles,
    gate: g && typeof g === 'object' ? {
      ok: g.ok === true, at: g.at ?? null, fake: g.fake === true, fingerprint: String(g.fingerprint ?? '').slice(0, 12),
      checks: list(g.checks).map((c) => ({ name: String(c?.name), ok: c?.ok === true, skipped: c?.skipped === true, note: typeof c?.note === 'string' ? c.note : null, durationMs: Number(c?.durationMs) || 0 })),
    } : null,
    events, eventsMissing: !journalExists(main),
    worktrees: worktrees.map((w) => ({ name: basename(w.path), branch: w.branch, task: w.task, main: w.main })),
    files: fileMap(git(main, ['ls-files', '-z']).split('\0').filter(Boolean), tasks),
    settings: { workspaceTasks: cfg.gate.workspaceTasks, protectedBranches: cfg.git.protectedBranches, productionHosts: strings(cfg.production?.hosts) },
  };
}
