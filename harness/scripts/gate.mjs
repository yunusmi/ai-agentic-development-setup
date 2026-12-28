#!/usr/bin/env node
// Technical quality gate: a task is not "done" until the changed code has passed its checks.
//   node scripts/harness/gate.mjs run [--base <ref>] [--skip-native]
//   node scripts/harness/gate.mjs stop-hook        (Stop/SubagentStop, JSON on stdin)
//   node scripts/harness/gate.mjs subagent-start   (SubagentStart, JSON on stdin)
// Behaviour is driven by the "gate" and "git" sections of .claude/harness.config.json (see lib/config.mjs).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, configHash, overrideActive, ConfigError } from './lib/config.mjs';
import { matchGlob, markdownPathProblem } from './lib/tasks-core.mjs';
import { appendEvent, gitInfo, taskOfBranch } from './lib/events.mjs';

const BUDGET = 2;
const TOTAL_BUDGET = 4;
const DAY_MS = 24 * 3600 * 1000;
const TASKS_CLI = fileURLToPath(new URL('./tasks.mjs', import.meta.url));

const git = (root, args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

export function repoRoot(cwd) {
  const r = git(cwd, ['rev-parse', '--show-toplevel']);
  if (r.status !== 0) throw new Error('not a git repository: ' + cwd);
  return r.stdout.trim();
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbcf1b5f';
const revOk = (root, ref) => git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0;
const headOf = (root) => git(root, ['rev-parse', 'HEAD']).stdout.trim();
const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return d; } };

/**
 * Comparison base: { base, warning? }. Order: --base; the configured git.integrationBranch (origin/ first); the
 * roadmap.json `branch` (fallback only); then main/master; if we are on the base itself (merge-base == HEAD) —
 * @{upstream}, the last green head from gate.json, else HEAD~1 with a warning. "Could not determine" is not "no changes".
 */
export function resolveBase(root, explicit, cfg = loadConfig(root)) {
  if (explicit) return { base: explicit };
  const head = headOf(root);
  const cands = [];
  const road = readJson(join(root, '.claude', 'tasks', 'roadmap.json'), null);
  const integ = cfg.git.integrationBranch;
  cands.push(`origin/${integ}`, integ);
  if (road && typeof road.branch === 'string' && road.branch) cands.push(road.branch);
  cands.push('origin/main', 'main', 'origin/master', 'master');
  for (const ref of cands) {
    if (!revOk(root, ref)) continue;
    const m = git(root, ['merge-base', 'HEAD', ref]);
    const mb = m.status === 0 ? m.stdout.trim() : '';
    if (mb && mb !== head) return { base: mb };
  }
  // We are on the base itself (or there is none): look for another reference point.
  if (revOk(root, '@{upstream}')) return { base: '@{upstream}' };
  const gate = readJson(join(root, '.claude', 'state', 'gate.json'), null);
  if (gate && typeof gate.head === 'string' && revOk(root, gate.head)) return { base: gate.head };
  if (revOk(root, 'HEAD~1')) return { base: 'HEAD~1', warning: 'gate: base not determined (no integration branch/upstream/green run) — checking only HEAD~1..HEAD' };
  return { base: EMPTY_TREE, warning: 'gate: base not determined, single commit — checking the whole content' };
}

// Gate state is not a code change (otherwise gate.json would break the fingerprint).
const isStateFile = (p) => p.startsWith('.claude/state/');

/** Changed paths (relative to the root): commits since base + working tree + untracked. */
export function changedFiles(root, base, cfg) {
  const set = new Set();
  const add = (r) => {
    if (r.status !== 0) return;
    for (const p of r.stdout.split('\0')) if (p && !isStateFile(p)) set.add(p);
  };
  const b = resolveBase(root, base, cfg).base;
  add(git(root, b === EMPTY_TREE ? ['diff', '--name-only', '-z', b, 'HEAD'] : ['diff', '--name-only', '-z', `${b}...HEAD`]));
  add(git(root, ['diff', '--name-only', '-z', 'HEAD']));
  add(git(root, ['ls-files', '--others', '--exclude-standard', '-z']));
  return [...set].sort();
}

export function fingerprint(root, files, cfg = loadConfig(root)) {
  const h = createHash('sha256');
  // Docs and noCheck paths do not affect the fingerprint: editing a .md after a green gate must not block Stop again.
  // roadmap.json is tracker state, not code: tasks.mjs commands (claim/set) must not make the gate proof stale.
  for (const f of [...files].filter((x) => !isTrackerFile(root, x) && !isIgnoredPath(root, x, cfg)).sort()) {
    h.update(f + '\0');
    const abs = join(root, f);
    try {
      if (statSync(abs).isFile()) h.update(createHash('sha256').update(readFileSync(abs)).digest('hex'));
      else h.update('<not-a-file>');
    } catch {
      h.update('<deleted>');
    }
    h.update('\n');
  }
  return h.digest('hex');
}

export const isDocPath = (p) => /\.md$/i.test(p) || p.startsWith('.claude/tasks/');
const ROADMAP = '.claude/tasks/roadmap.json';
/** The generated Markdown snapshot of the roadmap (roadmap.json "markdown.path"), repo-relative with forward slashes; or null. */
export function markdownPath(root) {
  const road = readJson(join(root, ROADMAP), null);
  const p = road && road.markdown && typeof road.markdown.path === 'string' ? road.markdown.path : '';
  // Only a valid (safe) path is a tracker file; otherwise the file is classified like any other.
  return p && !markdownPathProblem(root, p) ? posix.normalize(p.replace(/\\/g, '/')) : null;
}
// Tracker state, not code: roadmap.json and its Markdown snapshot are checked by `tasks.mjs validate`, outside the fingerprint.
const isTrackerFile = (root, p) => p === ROADMAP || p === markdownPath(root);
// Harness definitions (agents, skills, rules, commands) are not documentation: they are fingerprinted and
// covered by the harness tests.
const HARNESS_DEFS = (p) => /^\.claude\/(agents|skills|rules|commands)\//.test(p);
const isHarnessPath = (p) => p.startsWith('.claude/hooks/') || p === '.claude/settings.json' || p === '.claude/harness.config.json'
  || p.startsWith('scripts/harness/') || HARNESS_DEFS(p);
const SCRIPT_EXT = /\.(mjs|cjs|js)$/;
const anyGlob = (globs, p) => globs.some((g) => matchGlob(g, p));

// ---------- package manager and workspaces ----------
const stripQuotes = (s) => s.trim().replace(/^['"]|['"]$/g, '');

function workspacePatterns(root) {
  const pats = [];
  try {
    const lines = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8').split(/\r?\n/);
    let inPk = false;
    for (const l of lines) {
      if (/^packages\s*:\s*$/.test(l)) { inPk = true; continue; }
      if (inPk) {
        const m = /^\s*-\s*(.+?)\s*(?:#.*)?$/.exec(l);
        if (m) pats.push(stripQuotes(m[1]));
        else if (l.trim() && !/^\s/.test(l)) inPk = false;
      }
    }
  } catch { /* no pnpm-workspace.yaml */ }
  const pkg = readJson(join(root, 'package.json'), null);
  const ws = pkg && (Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces && pkg.workspaces.packages);
  if (Array.isArray(ws)) for (const w of ws) if (typeof w === 'string') pats.push(w);
  return pats.map((p) => p.replace(/^\.\//, '').replace(/\/+$/, ''));
}

/** Resolved package manager: 'pnpm' | 'npm' | 'yarn' | 'none'. */
export function detectPackageManager(root, cfg) {
  const want = cfg.gate.packageManager;
  if (want !== 'auto') return want;
  if (existsSync(join(root, 'pnpm-lock.yaml')) || existsSync(join(root, 'pnpm-workspace.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'package-lock.json'))) return 'npm';
  const pkg = readJson(join(root, 'package.json'), null);
  if (pkg && typeof pkg.packageManager === 'string') {
    const n = pkg.packageManager.split('@')[0];
    if (['pnpm', 'npm', 'yarn'].includes(n)) return n;
  }
  return pkg ? 'npm' : 'none';
}

function wsContext(root, cfg) {
  const pm = detectPackageManager(root, cfg);
  const pats = pm === 'none' ? [] : workspacePatterns(root);
  return {
    pm,
    pos: pats.filter((p) => !p.startsWith('!')),
    neg: pats.filter((p) => p.startsWith('!')).map((p) => p.slice(1)),
    turbo: pm !== 'none' && existsSync(join(root, 'turbo.json')),
    // No workspaces declared, but a root package.json exists: the root package is the single workspace.
    single: pm !== 'none' && !pats.length && existsSync(join(root, 'package.json')),
  };
}

const isWorkspaceDir = (ctx, dir) => anyGlob(ctx.pos, dir) && !anyGlob(ctx.neg, dir);

function workspaceOf(root, file, ctx) {
  if (!ctx.pos.length) return null;
  let dir = posix.dirname(file);
  while (dir && dir !== '.') {
    if (isWorkspaceDir(ctx, dir) && existsSync(join(root, dir, 'package.json'))) {
      const pkg = readJson(join(root, dir, 'package.json'), null);
      if (!pkg) return null;
      return { dir, name: typeof pkg.name === 'string' && pkg.name ? pkg.name : dir };
    }
    dir = posix.dirname(dir);
  }
  return null;
}

/** All workspaces of the repo: [{ dir, name, scripts, deps }]. */
function allWorkspaces(root, ctx) {
  const out = [];
  if (!ctx.pos.length) return out;
  const walk = (rel, depth) => {
    if (depth > 5) return;
    let names;
    try { names = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const dir = rel ? `${rel}/${e.name}` : e.name;
      if (isWorkspaceDir(ctx, dir)) {
        const pkg = readJson(join(root, dir, 'package.json'), null);
        if (pkg) {
          out.push({
            dir, name: typeof pkg.name === 'string' && pkg.name ? pkg.name : dir, scripts: pkg.scripts || {},
            deps: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }),
          });
        }
      }
      walk(dir, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

/** A path the gate neither checks nor fingerprints: a doc or a configured noCheck path. */
export function isIgnoredPath(root, p, cfg = loadConfig(root)) {
  if (isTrackerFile(root, p) || isHarnessPath(p)) return false; // tracker files — `tasks.mjs validate`; harness definitions — harness tests
  return isDocPath(p) || anyGlob(cfg.gate.noCheck, p);
}

/**
 * Classification of changes: { docsOnly, rootConfig, workspaces:[names], harness, github:[files], roadmap,
 * extra:[indexes into gate.extraChecks], manual:[indexes into gate.manualChecks], scripts:[files], uncovered:[files] }.
 * uncovered — paths no category covers (fail-safe: they make the gate red).
 */
export function classify(root, files, cfg = loadConfig(root)) {
  const ctx = wsContext(root, cfg);
  const c = { docsOnly: false, rootConfig: false, workspaces: [], harness: false, github: [], roadmap: false, extra: [], manual: [], scripts: [], uncovered: [] };
  const ws = new Set(), extra = new Set(), manual = new Set();
  const code = files.filter((f) => !isIgnoredPath(root, f, cfg));
  c.docsOnly = code.length === 0;
  for (const f of code) {
    let covered = false;
    const mark = () => { covered = true; };
    if (isTrackerFile(root, f)) { c.roadmap = true; mark(); }
    if (ctx.pm !== 'none' && anyGlob(cfg.gate.rootConfigFiles, f)) { c.rootConfig = true; mark(); }
    if (isHarnessPath(f)) { c.harness = true; mark(); }
    if (f.startsWith('.github/') && /\.ya?ml$/.test(f)) { c.github.push(f); mark(); }
    cfg.gate.extraChecks.forEach((e, i) => { if (anyGlob(e.paths, f)) { extra.add(i); mark(); } });
    cfg.gate.manualChecks.forEach((e, i) => { if (anyGlob(e.paths, f)) { manual.add(i); mark(); } });
    const w = workspaceOf(root, f, ctx);
    if (w) { ws.add(w.name); mark(); }
    // Single-package repo: any other non-noCheck path belongs to the root package.
    if (!covered && ctx.single) { ws.add(rootName(root)); mark(); }
    // Scripts outside workspaces and outside already covered zones: syntax + nearby tests.
    if (!covered && SCRIPT_EXT.test(f)) { c.scripts.push(f); mark(); }
    if (!covered) c.uncovered.push(f);
  }
  c.workspaces = [...ws].sort();
  c.extra = [...extra].sort((a, b) => a - b);
  c.manual = [...manual].sort((a, b) => a - b);
  return c;
}

const rootName = (root) => { const p = readJson(join(root, 'package.json'), {}) || {}; return typeof p.name === 'string' && p.name ? p.name : 'root'; };

function testFiles(root, dir) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).filter((n) => n.endsWith('.test.mjs')).sort().map((n) => `${dir}/${n}`);
}

// On Windows package managers are .cmd shims: spawn() cannot start them without cmd.exe (ENOENT/EINVAL).
const WIN_SHIMS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'corepack']);
/** argv -> [file, args, spawnOptions] for spawnSync. Shims go through cmd.exe with every argument quoted; throws on what cannot be quoted. */
export function spawnSpec(argv, platform = process.platform) {
  if (platform !== 'win32' || !(WIN_SHIMS.has(argv[0]) || /\.(cmd|bat)$/i.test(argv[0]))) return [argv[0], argv.slice(1), {}];
  // " ends the quoting, %VAR% expands even inside quotes and a line break ends the command
  const bad = argv.find((a) => /["%\r\n]/.test(a));
  if (bad !== undefined) throw new Error(`cannot pass the argument to cmd.exe safely: ${JSON.stringify(bad)}`);
  const line = argv.map((a) => (/^[\w@.:=+/\\-]+$/.test(a) ? a : `"${a.replace(/\\+$/, '$&$&')}"`)).join(' '); // a trailing \ would escape the closing quote
  return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true }];
}

function spawnArgv(argv, opts) {
  const [file, args, extra] = spawnSpec(argv);
  return spawnSync(file, args, { ...opts, ...extra });
}

function hasBinary(cmd, args = ['--version']) {
  return spawnArgv([cmd, ...args], { encoding: 'utf8' }).status === 0;
}

/** Workspace task checks (turbo when turbo.json exists, else the package scripts of each affected workspace). */
function workspaceChecks(root, c, ctx, cfg) {
  const tasks = cfg.gate.workspaceTasks;
  const checks = [];
  if (ctx.single) {
    const scripts = (readJson(join(root, 'package.json'), {}) || {}).scripts || {};
    for (const t of tasks) if (typeof scripts[t] === 'string') checks.push({ name: `${ctx.pm} run ${t} (${rootName(root)})`, cmd: [ctx.pm, 'run', t], cwd: root });
    // Zero checks must not look green: say how to fix it.
    if (!checks.length) checks.push({ name: 'no checks for root package (add scripts or gate.extraChecks)', uncovered: true, ok: false, cwd: root, note: `package.json has none of the workspaceTasks scripts (${tasks.join(', ') || 'none configured'}) — add them or add gate.extraChecks` });
    return checks;
  }
  if (!tasks.length) return [];
  if (ctx.turbo) {
    const filters = c.rootConfig ? [] : c.workspaces.map((n) => `--filter=...${n}`);
    const turbo = { pnpm: ['pnpm', 'exec', 'turbo'], yarn: ['yarn', 'turbo'], npm: ['npm', 'exec', '--', 'turbo'] }[ctx.pm];
    checks.push({
      name: c.rootConfig ? 'turbo: everything (root config changed)' : `turbo: ${c.workspaces.join(', ')}`,
      cmd: [...turbo, 'run', ...tasks, ...filters], cwd: root,
    });
    return checks;
  }
  const all = allWorkspaces(root, ctx);
  let affected;
  if (c.rootConfig) affected = all;
  else {
    // The changed workspaces plus their (transitive) dependents.
    const names = new Set(c.workspaces);
    for (let grew = true; grew;) {
      grew = false;
      for (const w of all) if (!names.has(w.name) && w.deps.some((d) => names.has(d))) { names.add(w.name); grew = true; }
    }
    affected = all.filter((w) => names.has(w.name));
  }
  for (const w of affected) {
    for (const t of tasks) {
      if (!w.scripts || typeof w.scripts[t] !== 'string') continue; // skip workspaces without this script
      checks.push({ name: `${ctx.pm} run ${t} (${w.name})`, cmd: [ctx.pm, 'run', t], cwd: w.dir === '.' ? root : join(root, w.dir) });
    }
  }
  return checks;
}

/** Checks plan: [{ name, cmd, cwd, env?, skipped?, note? }] (synthetic checks may carry ok/uncovered). */
export function plan(root, files, opts = {}) {
  const cfg = opts.config || loadConfig(root);
  const c = classify(root, files, cfg);
  const ctx = wsContext(root, cfg);
  const checks = [];
  if (c.docsOnly) return { classification: c, checks };
  // Uncovered paths are a synthetic RED check: an empty plan must not produce GREEN (fail-safe).
  if (c.uncovered.length) {
    checks.push({
      name: 'uncovered paths', uncovered: true, ok: false, cwd: root,
      note: `no check covers: ${c.uncovered.join(', ')} — add gate.extraChecks (paths + cmd) for them in .claude/harness.config.json, or list them in gate.manualChecks / gate.noCheck, or verify by hand`,
    });
  }
  if (c.rootConfig || c.workspaces.length) checks.push(...workspaceChecks(root, c, ctx, cfg));
  if (c.github.length) {
    const existing = c.github.filter((f) => existsSync(join(root, f)));
    if (hasBinary('ruby', ['-v'])) {
      checks.push({ name: 'yaml: .github', cmd: ['ruby', '-ryaml', '-e', 'ARGV.each { |f| YAML.load_file(f) }', ...existing], cwd: root });
    } else if (hasBinary('python3', ['-c', 'import yaml'])) {
      checks.push({ name: 'yaml: .github', cmd: ['python3', '-c', 'import sys, yaml\nfor f in sys.argv[1:]: yaml.safe_load(open(f))', ...existing], cwd: root });
    } else {
      checks.push({ name: 'yaml: .github', cmd: [], cwd: root, skipped: true, note: 'neither ruby nor python3 with PyYAML found' });
    }
  }
  if (c.harness) {
    const t = [...testFiles(root, '.claude/hooks/tests'), ...testFiles(root, 'scripts/harness/tests')];
    if (t.length) checks.push({ name: 'node --test (harness)', cmd: [process.execPath, '--test', ...t], cwd: root });
  }
  if (c.roadmap) {
    checks.push({ name: 'tasks.mjs validate (roadmap.json)', cmd: [process.execPath, TASKS_CLI, 'validate'], cwd: root });
  }
  if (c.scripts.length) {
    const exist = c.scripts.filter((f) => existsSync(join(root, f)));
    // A deleted script cannot be checked: not green but skipped — references need a manual check.
    for (const f of c.scripts.filter((x) => !exist.includes(x))) {
      checks.push({ name: `deleted: ${f}`, cmd: [], cwd: root, skipped: true, note: 'deleted: check references by hand' });
    }
    for (const f of exist) checks.push({ name: `node --check ${f}`, cmd: [process.execPath, '--check', f], cwd: root });
    // Tests: the changed *.test.mjs itself, plus X.test.mjs next to X.mjs or in its tests/ directory.
    const tests = new Set();
    for (const f of exist) {
      if (/\.test\.mjs$/.test(f)) { tests.add(f); continue; }
      const dir = posix.dirname(f);
      const base = posix.basename(f).replace(/\.(mjs|cjs|js)$/, '');
      for (const t of [posix.join(dir, `${base}.test.mjs`), posix.join(dir, 'tests', `${base}.test.mjs`)]) {
        if (existsSync(join(root, t))) tests.add(t);
      }
    }
    if (tests.size) checks.push({ name: 'node --test (scripts)', cmd: [process.execPath, '--test', ...[...tests].sort()], cwd: root });
  }
  for (const i of c.extra) {
    const e = cfg.gate.extraChecks[i];
    checks.push({
      name: e.name, cmd: e.cmd, cwd: e.cwd ? join(root, e.cwd) : root, ...(e.env ? { env: e.env } : {}),
      ...(e.native && opts.skipNative ? { skipped: true, note: '--skip-native' } : {}),
    });
  }
  for (const i of c.manual) {
    const e = cfg.gate.manualChecks[i];
    checks.push({ name: e.name, cmd: [], cwd: root, skipped: true, note: e.note || 'manual check needed' });
  }
  return { classification: c, checks };
}

function execCheck(ch, fake) {
  const shown = (ch.cmd || []).join(' ');
  const t0 = Date.now();
  if (ch.skipped) return { name: ch.name, cmd: shown, ok: true, skipped: true, note: ch.note, durationMs: 0 };
  // Uncovered paths are always red — before the fake branch, the fake runner never greens them.
  if (ch.uncovered) return { name: ch.name, cmd: '', ok: false, note: ch.note, durationMs: 0 };
  if (fake) return { name: ch.name, cmd: shown, ok: fake === 'pass', durationMs: 0 };
  const env = { ...process.env, ...(ch.env || {}) };
  let full = ch.cmd;
  // pnpm may only be reachable through corepack.
  if (full[0] === 'pnpm' && !hasBinary('pnpm')) full = ['corepack', 'pnpm', ...full.slice(1)];
  let r;
  try { r = spawnArgv(full, { cwd: ch.cwd, env, stdio: 'inherit' }); } catch (e) { return { name: ch.name, cmd: shown, ok: false, note: e.message, durationMs: Date.now() - t0 }; }
  return { name: ch.name, cmd: shown, ok: r.status === 0, durationMs: Date.now() - t0 };
}

const stateDir = (root) => join(root, '.claude', 'state');
function writeJson(p, v) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); }

// Journal records are best effort (appendEvent never throws) and never influence the gate result or the hook decision.
const taskAt = (cwd) => taskOfBranch(gitInfo(cwd)?.branch) ?? undefined;
const agentFields = (input) => ({ agentType: input.agent_type || (input.agent_id ? 'subagent' : 'main'), agentId: input.agent_id, task: taskAt(input.cwd || process.cwd()), runner: 'claude' });

export function runGate(cwd, opts = {}) {
  const t0 = Date.now();
  const root = repoRoot(cwd);
  const cfg = loadConfig(root);
  const rb = resolveBase(root, opts.base, cfg);
  if (rb.warning) console.error(rb.warning);
  const files = changedFiles(root, opts.base, cfg);
  const fp = fingerprint(root, files, cfg);
  const { checks } = plan(root, files, { ...opts, config: cfg });
  const fake = process.env.GATE_FAKE_RUNNER;
  const results = checks.map((ch) => execCheck(ch, fake === 'pass' || fake === 'fail' ? fake : null));
  const fakeMode = fake === 'pass' || fake === 'fail';
  const ok = results.every((r) => r.ok);
  const result = { fingerprint: fp, base: rb.base, configHash: configHash(root), ...(overrideActive() ? { configOverride: true } : {}), ok, checks: results, at: new Date().toISOString(), ...(fakeMode ? { fake: true } : {}) };
  // head of the last green run — the base when we are checked out on the integration branch itself.
  // An explicit --base does not move the "green head": otherwise `--base HEAD` would make HEAD itself the default base.
  if (ok && !fakeMode && !opts.base) result.head = headOf(root);
  else { const prev = readJson(join(stateDir(root), 'gate.json'), null); if (prev && prev.head) result.head = prev.head; }
  writeJson(join(stateDir(root), 'gate.json'), result);
  appendEvent(root, {
    type: 'gate.run', ok, durationMs: Date.now() - t0, fingerprint: fp.slice(0, 12), files: files.length, task: taskAt(root), ...(fakeMode ? { fake: true } : {}),
    checks: results.map((r) => ({ name: r.name, ok: r.ok, ...(r.skipped ? { skipped: true } : {}) })),
  });
  return { result, files };
}

function printTable(result, files) {
  const out = [`gate: ${files.length} changed file(s)`];
  if (!result.checks.length) out.push('  (no checks needed)');
  for (const c of result.checks) {
    const st = c.skipped ? 'SKIPPED' : c.ok ? 'OK     ' : 'FAIL   ';
    out.push(`  ${st} ${c.name}${(c.skipped || !c.ok) && c.note ? ` — ${c.note}` : ''} (${c.durationMs} ms)`);
  }
  out.push(result.ok ? 'gate: GREEN' : 'gate: RED');
  console.log(out.join('\n'));
}

// Agents that do not change code (their cwd is the shared checkout with other people's edits): the gate does not apply.
const READ_ONLY_AGENTS = ['reviewer', 'Explore', 'Plan', 'claude-code-guide', 'web-fetch', 'statusline-setup'];

/** Pure stop-hook logic: { code, message? }. */
export function stopHookDecision(input) {
  const agentType = String(input.agent_type || '').split(':').pop();
  const root = (() => { try { return repoRoot(input.cwd || process.cwd()); } catch (e) { if (READ_ONLY_AGENTS.includes(agentType)) return null; throw e; } })();
  if (root === null) return { code: 0 };
  const cfg = loadConfig(root);
  if (READ_ONLY_AGENTS.includes(agentType) || (cfg.agents.reviewerType && agentType === cfg.agents.reviewerType)) return { code: 0 };
  // A subagent without isolation works in the main checkout next to other people's edits — the main session's Stop
  // checks those; a subagent must not be blocked for changes it did not make. Isolated ones (own worktree) are checked as usual.
  // roadmap.json and its Markdown snapshot (tracker state) do not hold Stop: `gate run` checks it through tasks.mjs validate.
  const files = changedFiles(root, undefined, cfg).filter((f) => !isTrackerFile(root, f));
  if (!files.length || classify(root, files, cfg).docsOnly) return { code: 0 };
  const fp = fingerprint(root, files, cfg);
  // A subagent without a worktree in the main checkout is released only if the code has not changed since its start
  // (snapshot taken by `gate.mjs subagent-start` on SubagentStart). No snapshot — checked as usual.
  if (input.agent_id && inMainCheckout(root)) {
    const start = readJson(join(stateDir(root), 'agent-start', `${safeId(input.agent_id)}.json`), null);
    if (start && start.fingerprint === fp) return { code: 0 };
  }
  const gate = readJson(join(stateDir(root), 'gate.json'), null);
  if (gate && gate.fake !== true && gate.fingerprint === fp && gate.ok === true) return { code: 0 };

  const stopsPath = join(stateDir(root), 'gate-stops.json');
  const now = Date.now();
  const stops = readJson(stopsPath, {});
  for (const k of Object.keys(stops)) if (!(now - (stops[k].ts || 0) < DAY_MS)) delete stops[k]; // drop entries older than 24 h
  const sid = input.session_id || 'nosession';
  // Blocks are counted separately for the main session and for each subagent (they share session_id).
  const who = input.agent_id ? `agent:${safeId(input.agent_id)}` : 'main';
  const key = `${sid}:${who}:${fp}`;
  const skey = `session:${sid}:${who}`;
  const entry = stops[key] || { blocks: 0 };
  const total = stops[skey] || { blocks: 0 };
  const escalate = (why) => {
    entry.escalated = true; entry.ts = now; stops[key] = entry;
    writeJson(stopsPath, stops);
    return { code: 0, message: `gate: ${why} — escalating to the orchestrator` };
  };
  // Budget exhausted (also with stop_hook_active) — do not lock the session.
  if (total.blocks >= TOTAL_BUDGET) return escalate(`session-wide block limit (${TOTAL_BUDGET}) exhausted`);
  if (entry.blocks >= BUDGET) return escalate(`retry budget (${BUDGET}) exhausted`);
  entry.blocks += 1; entry.ts = now; stops[key] = entry;
  total.blocks += 1; total.ts = now; stops[skey] = total;
  writeJson(stopsPath, stops);
  let msg = 'Code was changed but the quality gate has not passed for the current changes: run `node scripts/harness/gate.mjs run` and fix the failures.';
  if (gate && Array.isArray(gate.checks)) {
    const red = gate.checks.filter((c) => !c.ok).map((c) => c.name);
    if (red.length) msg += `\nRed checks (previous run): ${red.join('; ')}`;
    if (gate.fingerprint !== fp) msg += '\n(gate.json is stale: the code changed after the run)';
  }
  const skipped = plan(root, files, { config: cfg }).checks.filter((c) => c.skipped).map((c) => `${c.name}${c.note ? ` (${c.note})` : ''}`);
  if (skipped.length) msg += `\nSKIPPED (not verified automatically, manual check needed): ${skipped.join('; ')}`;
  return { code: 2, message: msg };
}

const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_');

function inMainCheckout(root) {
  const project = process.env.CLAUDE_PROJECT_DIR;
  if (!project) return false;
  try {
    return realpathSync(root) === realpathSync(repoRoot(project));
  } catch {
    return false;
  }
}

/** SubagentStart: snapshot of the main checkout's code fingerprint when a subagent without a worktree starts. */
export function subagentStart(input) {
  if (!input.agent_id) return;
  const root = repoRoot(input.cwd || process.cwd());
  if (!inMainCheckout(root)) return;
  const cfg = loadConfig(root);
  const fp = fingerprint(root, changedFiles(root, undefined, cfg), cfg);
  writeJson(join(stateDir(root), 'agent-start', `${safeId(input.agent_id)}.json`), { fingerprint: fp, at: new Date().toISOString() });
}

function readStdin() {
  try { return readFileSync(0, 'utf8'); } catch { return ''; }
}

function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === 'stop-hook') {
    // Deliberate fail-open: a Stop hook must not lock the session forever because of its own error.
    // An invalid config is different: it is reported as a hook error (exit 1) so it gets fixed.
    try {
      const raw = readStdin();
      const input = raw.trim() ? JSON.parse(raw) : {};
      const d = stopHookDecision(input);
      const cwd = input.cwd || process.cwd();
      if (!gitInfo(cwd)) { /* not a repository: nothing to journal, no folders are created */ }
      else if (d.code === 2) appendEvent(cwd, { type: 'gate.block', ...agentFields(input) });
      else if (input.agent_id) appendEvent(cwd, { type: 'agent.stop', ...agentFields(input), ...(d.message ? { escalated: true } : {}) });
      if (d.message) process.stderr.write(d.message + '\n');
      // Escalation (exit 0) goes through a visible message, not silently.
      if (d.code === 0 && d.message) process.stdout.write(JSON.stringify({ systemMessage: d.message }));
      return d.code;
    } catch (e) {
      if (e instanceof ConfigError) { process.stderr.write(`gate: invalid config: ${e.message}\n`); return 1; }
      process.stderr.write(`gate: internal stop-hook error (skipping): ${e && e.message}\n`);
      return 0;
    }
  }
  if (mode === 'subagent-start') {
    try {
      const raw = readStdin();
      const input = raw.trim() ? JSON.parse(raw) : {};
      if (input.agent_id && gitInfo(input.cwd || process.cwd())) appendEvent(input.cwd || process.cwd(), { type: 'agent.start', ...agentFields(input) });
      subagentStart(input);
    } catch (e) {
      process.stderr.write(`gate: subagent-start skipped: ${e && e.message}\n`);
    }
    return 0;
  }
  if (mode === 'run') {
    const opts = { skipNative: rest.includes('--skip-native') };
    const bi = rest.indexOf('--base');
    if (bi >= 0) opts.base = rest[bi + 1];
    try {
      const { result, files } = runGate(process.cwd(), opts);
      printTable(result, files);
      return result.ok ? 0 : 1;
    } catch (e) {
      console.error((e instanceof ConfigError ? 'gate: invalid config: ' : 'gate: error: ') + e.message);
      return 1;
    }
  }
  console.error('usage: gate.mjs run [--base <ref>] [--skip-native] | stop-hook | subagent-start');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
