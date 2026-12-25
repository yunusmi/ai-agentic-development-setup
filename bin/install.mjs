#!/usr/bin/env node
// Installer of the AI agentic development harness.
//
//   node bin/install.mjs --target <repo> [options]
//   npx github:yunusmi/ai-agentic-development-setup --target <repo> [options]
//
// Copies harness/** from this package into a target git repository (see usage()).
// Never overwrites existing files unless --force. Zero dependencies, Node >= 18.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS = path.join(PKG_ROOT, 'harness');
const TEST_HARNESS_SCRIPT =
  'node --test .claude/hooks/tests/*.test.mjs scripts/harness/tests/*.test.mjs';
const DASHBOARD_DEST = path.join('scripts', 'harness', 'dashboard');
const GITIGNORE_ENTRIES = ['.claude/state/', '.claude/settings.local.json'];
const DEFAULT_PROTECTED = ['main', 'master', 'release/*'];
const QA_PLATFORMS = ['web', 'ios', 'android'];
const SKIP_NAMES = new Set(['.DS_Store', 'Thumbs.db']);
const SCAN_SKIP_DIRS = new Set([
  'node_modules', '.git', 'Pods', 'build', 'dist', '.gradle', '.next', 'DerivedData', 'vendor', '.claude',
]);

function usage() {
  return `Usage: install.mjs --target <repo> [options]

Options:
  --target <dir>               target git repository (default: current directory; resolved to its git top level)
  --force                      overwrite existing files (never an existing roadmap that contains tasks)
  --force-roadmap              also replace an existing .claude/tasks/roadmap.json that contains tasks (destroys its tasks)
  --dry-run                    print the plan, write nothing
  --with-ci                    also install .github/workflows/*
  --with-dashboard             also install the local dashboard into scripts/harness/dashboard
  --with-qa[=web,ios,android]  also install QA starter kits (auto-detect when no list)
  --qa-dir <dir>               directory for the web QA kit (default: e2e)
  --project-name <name>        project name (default: target directory name)
  --integration-branch <name>  integration branch (default: development/develop if present, else current branch)
  --protected <list>           comma-separated protected branch globs (default: ${DEFAULT_PROTECTED.join(',')})
  -h, --help                   show this help
`;
}

// ---------- arguments ----------

export function parseArgs(argv) {
  const opts = {
    target: null, force: false, forceRoadmap: false, dryRun: false, withCi: false, withDashboard: false,
    withQa: false, qaList: null,
    qaDir: 'e2e', projectName: null, integrationBranch: null, protectedBranches: null, help: false,
  };
  const valueFlags = {
    '--target': 'target', '--qa-dir': 'qaDir', '--project-name': 'projectName',
    '--integration-branch': 'integrationBranch', '--protected': 'protectedBranches',
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) {
      inline = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (arg in valueFlags) {
      const value = inline !== null ? inline : argv[++i];
      if (value === undefined || value === '') throw new Error(`${arg} requires a value`);
      opts[valueFlags[arg]] = value;
    } else if (arg === '--force') opts.force = true;
    else if (arg === '--force-roadmap') opts.forceRoadmap = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--with-ci') opts.withCi = true;
    else if (arg === '--with-dashboard') opts.withDashboard = true;
    else if (arg === '--with-qa') {
      opts.withQa = true;
      if (inline !== null) {
        const list = inline.split(',').map((s) => s.trim()).filter(Boolean);
        for (const p of list) {
          if (!QA_PLATFORMS.includes(p)) throw new Error(`unknown QA platform "${p}" (expected: ${QA_PLATFORMS.join(', ')})`);
        }
        opts.qaList = list;
      }
    } else if (arg === '-h' || arg === '--help') opts.help = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (opts.protectedBranches) {
    opts.protectedBranches = opts.protectedBranches.split(',').map((s) => s.trim()).filter(Boolean);
    if (opts.protectedBranches.length === 0) opts.protectedBranches = null;
  }
  return opts;
}

// ---------- helpers ----------

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

function sameContent(a, b) {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

function detectPackageManager(target) {
  const has = (f) => fs.existsSync(path.join(target, f));
  if (has('pnpm-lock.yaml')) return 'pnpm';
  if (has('yarn.lock')) return 'yarn';
  if (has('package-lock.json')) return 'npm';
  return 'none';
}

function detectIntegrationBranch(target) {
  for (const name of ['development', 'develop']) {
    if (git(target, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null) return name;
  }
  return git(target, ['symbolic-ref', '--short', 'HEAD']) || 'main';
}

// Finds QA platforms by marker files (depth <= 3, heavy directories skipped).
export function detectQaPlatforms(target) {
  const found = new Set();
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const n = e.name;
      if (e.isFile()) {
        if (n === 'package.json') found.add('web');
        else if (n === 'Package.swift' || n === 'project.yml') found.add('ios');
        else if (/^(build|settings)\.gradle(\.kts)?$/.test(n)) found.add('android');
      } else if (e.isDirectory()) {
        if (n.endsWith('.xcodeproj') || n.endsWith('.xcworkspace')) found.add('ios');
        else if (depth < 3 && !SCAN_SKIP_DIRS.has(n)) visit(path.join(dir, n), depth + 1);
      }
    }
  };
  visit(target, 0);
  return QA_PLATFORMS.filter((p) => found.has(p));
}

// ---------- planning ----------

// An action is { dest (relative), kind: 'copy'|'write', src?, content?, note? }.
// skipDir: name of a top-level subdirectory of srcDir to leave out.
function planCopyTree(srcDir, destRel, actions, skipDir = null) {
  if (!fs.existsSync(srcDir)) return;
  for (const file of walk(srcDir)) {
    const rel = path.relative(srcDir, file);
    if (skipDir && rel.startsWith(skipDir + path.sep)) continue;
    actions.push({ kind: 'copy', src: file, dest: path.join(destRel, rel) });
  }
}

function buildConfig(opts, target) {
  const base = JSON.parse(fs.readFileSync(path.join(HARNESS, 'claude', 'harness.config.json'), 'utf8'));
  base.project = { ...(base.project || {}), name: opts.projectName || path.basename(target) };
  base.git = {
    ...(base.git || {}),
    integrationBranch: opts.integrationBranch || detectIntegrationBranch(target),
    protectedBranches: opts.protectedBranches || DEFAULT_PROTECTED,
  };
  const pm = detectPackageManager(target);
  base.gate = { ...(base.gate || {}), packageManager: pm === 'none' ? 'auto' : pm };
  return JSON.stringify(base, null, 2) + '\n';
}

function readRoadmap(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function buildRoadmap(opts, target, withMarkdown) {
  const base = JSON.parse(fs.readFileSync(path.join(HARNESS, 'claude', 'tasks', 'roadmap.json'), 'utf8'));
  base.branch = opts.integrationBranch || detectIntegrationBranch(target);
  // The skeleton ships a "markdown" block; keep it (with its phases) only when we own TASKS.md.
  // An adopter's existing TASKS.md must not be declared a generated snapshot, or validate/gate would turn red.
  if (withMarkdown) base.markdown = { phases: {}, ...(base.markdown || {}), path: 'TASKS.md', scope: 'open' };
  else delete base.markdown;
  return JSON.stringify(base, null, 2) + '\n';
}

// Path safety: nothing is ever written through a symlink or outside the target.
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertSafeDest(targetReal, rel) {
  const abs = path.resolve(targetReal, rel);
  if (!isInside(targetReal, abs)) throw new Error(`refusing to write outside the target: ${rel}`);
  let st = null;
  try {
    st = fs.lstatSync(abs);
  } catch {
    // does not exist yet
  }
  if (st && st.isSymbolicLink()) throw new Error(`refusing to write through a symlink: ${rel}`);
  // Nearest existing ancestor (lstat sees dangling symlinks too) must resolve inside the target.
  let anc = path.dirname(abs);
  for (;;) {
    try {
      fs.lstatSync(anc);
      break;
    } catch {
      anc = path.dirname(anc);
    }
  }
  let real;
  try {
    real = fs.realpathSync(anc);
  } catch {
    throw new Error(`refusing to write: a parent of ${rel} is a dangling symlink`);
  }
  if (!isInside(targetReal, real)) throw new Error(`refusing to write outside the target: a parent of ${rel} resolves outside`);
}

function validateQaDir(dir) {
  const norm = path.normalize(dir);
  if (path.isAbsolute(dir) || norm === '.' || norm.split(/[\\/]/).includes('..')) {
    throw new Error(`--qa-dir must be a relative path inside the target: ${dir}`);
  }
  return norm;
}

function fillPlaceholders(text, projectName) {
  return text.replace(/\{\{PROJECT_NAME\}\}/g, projectName);
}

// ---------- applying ----------

function applyActions(actions, target, opts, report) {
  for (const a of actions) {
    const destAbs = path.join(target, a.dest);
    const exists = fs.existsSync(destAbs);
    const content = a.kind === 'write' ? a.content : null;
    const identical = exists && (a.kind === 'write'
      ? fs.readFileSync(destAbs, 'utf8') === content
      : sameContent(a.src, destAbs));
    if (identical) {
      report.unchanged.push(a.dest);
      continue;
    }
    if (exists && !opts.force && !a.force) {
      report.skipped.push(a.dest);
      continue;
    }
    (exists ? report.overwritten : report.created).push(a.dest);
    if (opts.dryRun) continue;
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    if (a.kind === 'write') fs.writeFileSync(destAbs, content);
    else fs.copyFileSync(a.src, destAbs);
    if (destAbs.endsWith('.sh')) fs.chmodSync(destAbs, 0o755);
  }
}

function updatePackageJson(target, opts, report) {
  const file = path.join(target, 'package.json');
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8');
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch {
    report.notes.push('package.json is not valid JSON: add the "test:harness" script manually.');
    return;
  }
  if (pkg.scripts && Object.hasOwn(pkg.scripts, 'test:harness')) {
    report.unchanged.push('package.json (test:harness already present)');
    return;
  }
  const indentMatch = raw.match(/^([ \t]+)"/m);
  const indent = indentMatch ? indentMatch[1] : 2;
  pkg.scripts = { ...(pkg.scripts || {}), 'test:harness': TEST_HARNESS_SCRIPT };
  report.edited.push('package.json (+ scripts.test:harness)');
  if (opts.dryRun) return;
  const eol = raw.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(file, JSON.stringify(pkg, null, indent) + eol);
}

function updateGitignore(target, opts, report) {
  const file = path.join(target, '.gitignore');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
  const missing = GITIGNORE_ENTRIES.filter((e) => !lines.has(e) && !lines.has('/' + e));
  if (missing.length === 0) {
    report.unchanged.push('.gitignore (entries present)');
    return;
  }
  report.edited.push(`.gitignore (+ ${missing.join(', ')})`);
  if (opts.dryRun) return;
  const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(file, existing + sep + '# AI agentic harness (local state)\n' + missing.join('\n') + '\n');
}

// Generates/refreshes the TASKS.md snapshot with the TEMPLATE's tasks.mjs (never a script already in the target).
function renderTasksMd(target, st, opts, report) {
  if (!st.roadmapDest) return;
  if (st.hasTasksMd && !st.owned) {
    report.notes.push(
      'TASKS.md already exists and was not touched ("markdown" is unset in the installed roadmap). To migrate: add your tasks with\n' +
      '  node scripts/harness/tasks.mjs add ...\n' +
      '  then set "markdown": {"path": "TASKS.md", "scope": "open"} in .claude/tasks/roadmap.json and run\n' +
      '  node scripts/harness/tasks.mjs render --out TASKS.md'
    );
    return;
  }
  if (!st.owned) return;
  const label = st.hasTasksMd ? 'TASKS.md (refreshed from the roadmap)' : 'TASKS.md (rendered from the roadmap)';
  if (opts.dryRun) {
    (st.hasTasksMd ? report.edited : report.created).push(label);
    return;
  }
  const script = path.join(HARNESS, 'scripts', 'tasks.mjs');
  const r = spawnSync(
    process.execPath,
    [script, 'render', '--file', path.join(target, st.roadmapDest), '--out', 'TASKS.md'],
    { cwd: target, encoding: 'utf8' },
  );
  if (r.status === 0) (st.hasTasksMd ? report.edited : report.created).push(label);
  else report.notes.push(`Could not render TASKS.md: ${(r.stderr || r.stdout || '').trim()}\n  Run: node scripts/harness/tasks.mjs render --out TASKS.md`);
}

// ---------- main ----------

export function install(opts, log = console.log) {
  const given = path.resolve(opts.target || process.cwd());
  if (!fs.existsSync(given) || !fs.statSync(given).isDirectory()) {
    throw new Error(`target is not a directory: ${given}`);
  }
  const top = git(given, ['rev-parse', '--show-toplevel']);
  if (top === null) throw new Error(`target is not a git repository: ${given} (run "git init" first)`);
  const target = fs.realpathSync(top);
  if (!fs.existsSync(HARNESS)) throw new Error(`harness directory not found: ${HARNESS}`);
  opts = { ...opts, qaDir: validateQaDir(opts.qaDir) };

  const projectName = opts.projectName || path.basename(target);
  const report = { created: [], overwritten: [], skipped: [], unchanged: [], edited: [], notes: [] };
  const actions = [];

  // .claude/**: the config is generated, settings.json may be redirected.
  const st = { hasTasksMd: fs.existsSync(path.join(target, 'TASKS.md')), roadmapDest: null, owned: false };
  const claudeDir = path.join(HARNESS, 'claude');
  for (const file of fs.existsSync(claudeDir) ? walk(claudeDir) : []) {
    const rel = path.relative(claudeDir, file);
    const dest = path.join('.claude', rel);
    if (rel === 'harness.config.json') {
      actions.push({ kind: 'write', dest, content: buildConfig({ ...opts, projectName }, target) });
    } else if (rel === path.join('tasks', 'roadmap.json')) {
      st.roadmapDest = dest;
      const existingRoadmap = readRoadmap(path.join(target, dest));
      const hasTasks = existingRoadmap && Array.isArray(existingRoadmap.tasks) && existingRoadmap.tasks.length > 0;
      if (hasTasks && !opts.forceRoadmap) {
        // Adopter data: keep it. A previous run that owns TASKS.md is refreshed below.
        st.owned = !!(existingRoadmap.markdown && existingRoadmap.markdown.path === 'TASKS.md');
        report.unchanged.push(`${dest} (contains tasks, kept)`);
        if (opts.force) report.notes.push(`${dest} contains tasks and was kept even with --force; use --force-roadmap to replace it.`);
      } else {
        st.owned = !st.hasTasksMd || (!!existingRoadmap && !!existingRoadmap.markdown && existingRoadmap.markdown.path === 'TASKS.md' && !opts.forceRoadmap);
        actions.push({ kind: 'write', dest, content: buildRoadmap(opts, target, st.owned), force: !!(hasTasks && opts.forceRoadmap) });
      }
    } else if (rel === 'settings.json') {
      const existing = fs.existsSync(path.join(target, dest));
      if (existing && !opts.force && !sameContent(file, path.join(target, dest))) {
        actions.push({ kind: 'copy', src: file, dest: path.join('.claude', 'settings.harness.json') });
        report.notes.push(
          'Existing .claude/settings.json kept. The harness settings were written to .claude/settings.harness.json:\n' +
          '  merge its "permissions" and "hooks" sections into .claude/settings.json (or re-run with --force to replace it).'
        );
      } else {
        actions.push({ kind: 'copy', src: file, dest });
      }
    } else {
      actions.push({ kind: 'copy', src: file, dest });
    }
  }

  planCopyTree(path.join(HARNESS, 'scripts'), path.join('scripts', 'harness'), actions, 'dashboard');

  // The dashboard is opt-in. Its tests cover the package itself and are not installed.
  if (opts.withDashboard) {
    const src = path.join(HARNESS, 'scripts', 'dashboard');
    if (!fs.existsSync(src)) throw new Error(`dashboard not found in this package: ${src}`);
    planCopyTree(src, DASHBOARD_DEST, actions, 'tests');
  } else if (fs.existsSync(path.join(target, DASHBOARD_DEST))) {
    report.notes.push(`Existing ${DASHBOARD_DEST} was not touched; pass --with-dashboard to update it together with the harness scripts.`);
  }

  // CLAUDE.md
  const claudeMd = path.join(HARNESS, 'CLAUDE.md');
  if (fs.existsSync(claudeMd)) {
    const content = fillPlaceholders(fs.readFileSync(claudeMd, 'utf8'), projectName);
    const mdPath = path.join(target, 'CLAUDE.md');
    const exists = fs.existsSync(mdPath);
    if (exists && fs.readFileSync(mdPath, 'utf8').includes(content.trim())) {
      report.unchanged.push('CLAUDE.md (already contains the harness template)');
    } else if (exists && !opts.force) {
      actions.push({ kind: 'write', dest: 'CLAUDE.harness.md', content });
      report.notes.push('Existing CLAUDE.md kept. The harness template was written to CLAUDE.harness.md: merge the parts you need into CLAUDE.md, then delete it.');
    } else {
      actions.push({ kind: 'write', dest: 'CLAUDE.md', content });
    }
  }

  if (opts.withCi) planCopyTree(path.join(HARNESS, 'github', 'workflows'), path.join('.github', 'workflows'), actions);

  const platforms = [];
  if (opts.withQa) {
    const list = opts.qaList || detectQaPlatforms(target);
    if (list.length === 0) report.notes.push('--with-qa: no platform detected; pass --with-qa=web,ios,android to choose explicitly.');
    for (const p of list) {
      platforms.push(p);
      const dest = p === 'web' ? opts.qaDir : path.join('qa', p);
      planCopyTree(path.join(HARNESS, 'qa', p), dest, actions);
    }
  }

  for (const a of actions) assertSafeDest(target, a.dest);
  for (const f of ['package.json', '.gitignore', 'TASKS.md', 'CLAUDE.md']) assertSafeDest(target, f);
  applyActions(actions, target, opts, report);
  // The dashboard imports the harness scripts next to it: kept older or edited copies may not match it.
  const inDir = (file, dir) => file.startsWith(dir + path.sep);
  if (opts.withDashboard && report.skipped.some((f) => inDir(f, path.join('scripts', 'harness')) && !inDir(f, DASHBOARD_DEST))) {
    report.notes.push('Some harness scripts differ from this version and were kept. The dashboard imports them: if it does not start, merge the skipped files or re-run with --force.');
  }
  renderTasksMd(target, st, opts, report);
  updatePackageJson(target, opts, report);
  updateGitignore(target, opts, report);

  const tag = opts.dryRun ? '[dry-run] ' : '';
  log(`${tag}Installing the AI agentic harness into ${target}`);
  const section = (title, items) => {
    if (items.length === 0) return;
    log(`\n${tag}${title} (${items.length}):`);
    for (const i of items) log(`  ${i}`);
  };
  section(opts.dryRun ? 'Would create' : 'Created', report.created);
  section(opts.dryRun ? 'Would overwrite' : 'Overwritten', report.overwritten);
  section(opts.dryRun ? 'Would edit' : 'Edited', report.edited);
  section('Skipped, already exists (use --force to overwrite)', report.skipped);
  section('Unchanged', report.unchanged);
  for (const n of report.notes) log(`\nNOTE: ${n}`);

  if (!opts.dryRun) {
    log(`
Next steps:
  1. Review .claude/harness.config.json (project name, branches, production hosts, gate checks).
  2. Start a NEW Claude Code session in the repo: agents and skills load at session start.
  3. Run the harness tests:  ${fs.existsSync(path.join(target, 'package.json')) ? 'npm run test:harness  (or: ' : ''}${TEST_HARNESS_SCRIPT}${fs.existsSync(path.join(target, 'package.json')) ? ')' : ''}
  4. Try the guard:  echo '{"tool_name":"Bash","tool_input":{"command":"git push origin main"}}' | node .claude/hooks/guard.mjs  (expect exit code 2)
  5. Fill in CLAUDE.md and read the docs: https://github.com/yunusmi/ai-agentic-development-setup`);
    if (opts.withDashboard) log('  Dashboard installed: node scripts/harness/dashboard/server.mjs');
    for (const p of platforms) {
      const where = p === 'web' ? opts.qaDir : `qa/${p}`;
      log(`  QA kit "${p}" installed in ${where}/: read ${where}/README.md for setup.`);
    }
  }
  return { target, report, platforms };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(usage());
    } else {
      install(opts);
    }
  } catch (err) {
    process.stderr.write(`error: ${err.message}\n\n${usage()}`);
    process.exit(1);
  }
}
