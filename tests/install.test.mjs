import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL = path.join(ROOT, 'bin', 'install.mjs');

function makeRepo(files = {}, { branch } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-install-'));
  const repo = path.join(dir, 'my-app');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  if (branch) execFileSync('git', ['checkout', '-q', '-b', branch], { cwd: repo });
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  }
  return repo;
}

function run(repo, ...args) {
  const r = spawnSync(process.execPath, [INSTALL, '--target', repo, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const read = (repo, rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const exists = (repo, rel) => fs.existsSync(path.join(repo, rel));
const readJson = (repo, rel) => JSON.parse(read(repo, rel));

function listFiles(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full));
  }
  return out.sort();
}

test('fails on a target that is not a git repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-nogit-'));
  const r = run(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a git repository/);
});

test('defaults --target to the current directory (git top level) and rejects unknown flags', () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-nogit-'));
  assert.equal(spawnSync(process.execPath, [INSTALL], { cwd: plain, encoding: 'utf8' }).status, 1);
  const top = makeRepo();
  fs.mkdirSync(path.join(top, 'sub', 'dir'), { recursive: true });
  const sub = spawnSync(process.execPath, [INSTALL], { cwd: path.join(top, 'sub', 'dir'), encoding: 'utf8' });
  assert.equal(sub.status, 0, sub.stderr);
  assert.ok(exists(top, '.claude/settings.json'));
  assert.ok(!exists(top, 'sub/dir/.claude'));
  const viaFlag = makeRepo();
  fs.mkdirSync(path.join(viaFlag, 'pkg'));
  assert.equal(run(path.join(viaFlag, 'pkg')).code, 0);
  assert.ok(exists(viaFlag, '.claude/settings.json'));
  const repo = makeRepo();
  const r = run(repo, '--bogus');
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown argument/);
});

test('maps harness/** into the project layout', () => {
  const repo = makeRepo();
  const r = run(repo);
  assert.equal(r.code, 0, r.err);
  for (const f of [
    '.claude/settings.json',
    '.claude/harness.config.json',
    '.claude/hooks/guard.mjs',
    '.claude/hooks/lib/policy.mjs',
    '.claude/agents/reviewer.md',
    '.claude/skills/orchestrate/SKILL.md',
    '.claude/rules/backend.md',
    '.claude/tasks/roadmap.json',
    'scripts/harness/gate.mjs',
    'scripts/harness/tasks.mjs',
    'CLAUDE.md',
  ]) assert.ok(exists(repo, f), `missing ${f}`);
  assert.ok(!exists(repo, 'harness'), 'harness/ must not be copied verbatim');
  assert.ok(!exists(repo, '.github'), 'no CI without --with-ci');
  assert.ok(!exists(repo, 'e2e') && !exists(repo, 'qa'), 'no QA without --with-qa');
  assert.match(r.out, /Next steps/);
});

test('does not overwrite without --force, reports skipped files; --force overwrites', () => {
  const repo = makeRepo();
  run(repo);
  const guard = '.claude/hooks/guard.mjs';
  fs.writeFileSync(path.join(repo, guard), '// local edit\n');
  const second = run(repo);
  assert.equal(read(repo, guard), '// local edit\n');
  assert.match(second.out, /Skipped/);
  assert.match(second.out, /guard\.mjs/);
  const third = run(repo, '--force');
  assert.notEqual(read(repo, guard), '// local edit\n');
  assert.match(third.out, /Overwritten/);
});

test('--dry-run writes nothing', () => {
  const repo = makeRepo({ 'package.json': '{\n  "name": "x"\n}\n', '.gitignore': 'dist\n' });
  const before = listFiles(repo).map((f) => [f, read(repo, f)]);
  const r = run(repo, '--dry-run', '--with-ci', '--with-qa=web');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Would create/);
  const after = listFiles(repo).map((f) => [f, read(repo, f)]);
  assert.deepEqual(after, before);
});

test('generates config with detected values (pnpm, development branch, repo name)', () => {
  const repo = makeRepo({ 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
  execFileSync('git', ['checkout', '-q', '-b', 'development'], { cwd: repo });
  run(repo);
  const cfg = readJson(repo, '.claude/harness.config.json');
  assert.equal(cfg.project.name, 'my-app');
  assert.equal(cfg.git.integrationBranch, 'development');
  assert.deepEqual(cfg.git.protectedBranches, ['main', 'master', 'release/*']);
  assert.equal(cfg.gate.packageManager, 'pnpm');
});

test('package manager detection: yarn, npm, none; integration branch falls back to current branch', () => {
  const yarn = makeRepo({ 'yarn.lock': '' }, { branch: 'trunk' });
  run(yarn);
  assert.equal(readJson(yarn, '.claude/harness.config.json').gate.packageManager, 'yarn');
  assert.equal(readJson(yarn, '.claude/harness.config.json').git.integrationBranch, 'trunk');
  const npm = makeRepo({ 'package-lock.json': '{}' });
  run(npm);
  assert.equal(readJson(npm, '.claude/harness.config.json').gate.packageManager, 'npm');
  const none = makeRepo();
  run(none);
  assert.equal(readJson(none, '.claude/harness.config.json').gate.packageManager, 'auto');
});

test('flags override detection: --project-name, --integration-branch, --protected', () => {
  const repo = makeRepo();
  run(repo, '--project-name', 'Acme', '--integration-branch', 'next', '--protected', 'main,prod/*');
  const cfg = readJson(repo, '.claude/harness.config.json');
  assert.equal(cfg.project.name, 'Acme');
  assert.equal(cfg.git.integrationBranch, 'next');
  assert.deepEqual(cfg.git.protectedBranches, ['main', 'prod/*']);
  assert.match(read(repo, 'CLAUDE.md'), /^# CLAUDE\.md - Acme/);
});

test('CLAUDE.md: placeholder filled when absent', () => {
  const repo = makeRepo();
  run(repo);
  const md = read(repo, 'CLAUDE.md');
  assert.ok(!md.includes('{{PROJECT_NAME}}'));
  assert.match(md, /my-app/);
});

test('CLAUDE.md: existing file kept, template written to CLAUDE.harness.md', () => {
  const repo = makeRepo({ 'CLAUDE.md': '# mine\n' });
  const r = run(repo);
  assert.equal(read(repo, 'CLAUDE.md'), '# mine\n');
  assert.ok(exists(repo, 'CLAUDE.harness.md'));
  assert.ok(!read(repo, 'CLAUDE.harness.md').includes('{{PROJECT_NAME}}'));
  assert.match(r.out, /CLAUDE\.harness\.md/);
});

test('settings.json: existing file kept, fallback to settings.harness.json with instructions', () => {
  const repo = makeRepo({ '.claude/settings.json': '{"mine":true}\n' });
  const r = run(repo);
  assert.equal(read(repo, '.claude/settings.json'), '{"mine":true}\n');
  assert.ok(exists(repo, '.claude/settings.harness.json'));
  assert.match(r.out, /merge/i);
  const forced = run(repo, '--force');
  assert.equal(forced.code, 0);
  assert.notEqual(read(repo, '.claude/settings.json'), '{"mine":true}\n');
});

test('package.json: test:harness added once, formatting preserved, idempotent', () => {
  const original = '{\n    "name": "x",\n    "scripts": {\n        "test": "echo ok"\n    }\n}\n';
  const repo = makeRepo({ 'package.json': original });
  run(repo);
  const first = read(repo, 'package.json');
  const pkg = JSON.parse(first);
  assert.equal(pkg.scripts.test, 'echo ok');
  assert.equal(pkg.scripts['test:harness'], 'node --test .claude/hooks/tests/*.test.mjs scripts/harness/tests/*.test.mjs');
  assert.match(first, /^ {4}"name"/m, 'indent preserved');
  assert.ok(first.endsWith('\n'));
  run(repo);
  assert.equal(read(repo, 'package.json'), first);
});

test('package.json: existing test:harness script is never replaced; missing package.json is fine', () => {
  const repo = makeRepo({ 'package.json': '{"scripts":{"test:harness":"custom"}}' });
  run(repo);
  assert.equal(readJson(repo, 'package.json').scripts['test:harness'], 'custom');
  const bare = makeRepo();
  assert.equal(run(bare).code, 0);
  assert.ok(!exists(bare, 'package.json'));
});

test('.gitignore: entries added once', () => {
  const repo = makeRepo({ '.gitignore': 'dist' });
  run(repo);
  run(repo);
  const lines = read(repo, '.gitignore').split('\n');
  assert.ok(lines.includes('dist'));
  assert.equal(lines.filter((l) => l === '.claude/state/').length, 1);
  assert.equal(lines.filter((l) => l === '.claude/settings.local.json').length, 1);
  const fresh = makeRepo();
  run(fresh);
  assert.match(read(fresh, '.gitignore'), /\.claude\/state\//);
});

test('--with-ci installs workflows', () => {
  const repo = makeRepo();
  run(repo, '--with-ci');
  assert.ok(exists(repo, '.github/workflows/harness.yml'));
  assert.ok(exists(repo, '.github/workflows/claude-review.yml'));
});

const DASHBOARD = 'scripts/harness/dashboard';
const DASHBOARD_SRC = path.join(ROOT, 'harness', 'scripts', 'dashboard');
const shipped = () => listFiles(DASHBOARD_SRC).filter((f) => !f.startsWith('tests' + path.sep));

test('the dashboard is not installed by default', () => {
  const repo = makeRepo();
  const r = run(repo);
  assert.equal(r.code, 0, r.err);
  assert.ok(!exists(repo, DASHBOARD));
  assert.ok(exists(repo, 'scripts/harness/lib/tasks-core.mjs'), 'the other scripts are still installed');
  assert.doesNotMatch(r.out, /Dashboard installed|dashboard was not touched/);
});

test('--with-dashboard installs the dashboard without its tests, byte for byte, and it starts', () => {
  const repo = makeRepo();
  const r = run(repo, '--with-dashboard');
  assert.equal(r.code, 0, r.err);
  const files = shipped();
  assert.ok(files.includes('server.mjs'));
  assert.ok(files.some((f) => f.endsWith('.woff2')), 'binary fonts are part of the check');
  assert.deepEqual(listFiles(path.join(repo, DASHBOARD)), files);
  for (const f of files) {
    const same = fs.readFileSync(path.join(DASHBOARD_SRC, f)).equals(fs.readFileSync(path.join(repo, DASHBOARD, f)));
    assert.ok(same, `${f} differs from the source`);
  }
  // --help loads every server-side import, including the shared harness scripts.
  const server = spawnSync(process.execPath, [`${DASHBOARD}/server.mjs`, '--help'], { cwd: repo, encoding: 'utf8' });
  assert.equal(server.status, 0, server.stderr);
  assert.match(server.stdout, /--port/);
  assert.match(run(repo, '--help').out, /--with-dashboard/);
});

test('--with-dashboard --dry-run lists the files and writes nothing', () => {
  const repo = makeRepo();
  const r = run(repo, '--dry-run', '--with-dashboard');
  assert.equal(r.code, 0, r.err);
  const created = r.out.split('Would create')[1].split('\n').map((l) => l.trim());
  for (const f of shipped()) assert.ok(created.includes(path.join(DASHBOARD, f)), `${f} is not in the plan`);
  assert.deepEqual(listFiles(repo), []);
});

test('--with-dashboard re-run: unchanged files stay, local edits need --force', () => {
  const repo = makeRepo();
  run(repo, '--with-dashboard');
  const css = `${DASHBOARD}/public/styles.css`;
  const original = read(repo, css);
  const again = run(repo, '--with-dashboard');
  assert.equal(again.code, 0, again.err);
  assert.doesNotMatch(again.out, /Skipped|Created|Overwritten/);
  fs.writeFileSync(path.join(repo, css), '/* local edit */\n');
  const kept = run(repo, '--with-dashboard');
  assert.equal(read(repo, css), '/* local edit */\n');
  assert.match(kept.out, /Skipped[\s\S]*styles\.css/);
  assert.doesNotMatch(kept.out, /dashboard imports them/);
  run(repo, '--with-dashboard', '--force');
  assert.equal(read(repo, css), original);
});

test('a later run without --with-dashboard keeps the installed dashboard as is, also with --force', () => {
  const repo = makeRepo();
  run(repo, '--with-dashboard');
  fs.writeFileSync(path.join(repo, DASHBOARD, 'public', 'styles.css'), '/* local edit */\n');
  const snapshot = () => listFiles(path.join(repo, DASHBOARD)).map((f) => [f, read(repo, `${DASHBOARD}/${f}`)]);
  const before = snapshot();
  for (const extra of [[], ['--force']]) {
    const r = run(repo, ...extra);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(snapshot(), before);
    assert.match(r.out, /dashboard was not touched/);
  }
});

test('--with-dashboard warns when kept harness scripts differ from this version', () => {
  const repo = makeRepo({ 'scripts/harness/lib/config.mjs': '// older copy\n' });
  const r = run(repo, '--with-dashboard');
  assert.equal(r.code, 0, r.err);
  assert.equal(read(repo, 'scripts/harness/lib/config.mjs'), '// older copy\n');
  assert.match(r.out, /dashboard imports them/);
});

test('--with-qa auto-detects platforms from markers', () => {
  const repo = makeRepo({
    'package.json': '{}',
    'ios/App.xcodeproj/project.pbxproj': '',
    'android/app/build.gradle': '',
  });
  run(repo, '--with-qa');
  assert.ok(exists(repo, 'e2e/playwright.config.ts'));
  assert.ok(exists(repo, 'qa/ios/simulator-matrix.sh'));
  assert.ok(exists(repo, 'qa/android/emulator-matrix.sh'));
});

test('--with-qa auto-detect installs only what the project uses', () => {
  const repo = makeRepo({ 'Package.swift': '' });
  run(repo, '--with-qa');
  assert.ok(exists(repo, 'qa/ios/SmokeUITests.swift'));
  assert.ok(!exists(repo, 'e2e'));
  assert.ok(!exists(repo, 'qa/android'));
});

test('--with-qa explicit list and --qa-dir', () => {
  const repo = makeRepo({ 'package.json': '{}' });
  run(repo, '--with-qa=web,android', '--qa-dir', 'tests-e2e');
  assert.ok(exists(repo, 'tests-e2e/playwright.config.ts'));
  assert.ok(exists(repo, 'qa/android/SmokeTest.java'));
  assert.ok(!exists(repo, 'qa/ios'));
  assert.ok(!exists(repo, 'e2e'));
  const bad = run(repo, '--with-qa=windows');
  assert.equal(bad.code, 1);
});

test('executable bit is kept on *.sh', { skip: process.platform === 'win32' }, () => {
  const repo = makeRepo();
  run(repo, '--with-qa=ios,android');
  for (const f of ['qa/ios/simulator-matrix.sh', 'qa/android/emulator-matrix.sh']) {
    assert.ok(fs.statSync(path.join(repo, f)).mode & 0o100, `${f} not executable`);
  }
});

test('end to end: installed harness tests pass and the guard works', () => {
  const repo = makeRepo({ 'package.json': '{"name":"e2e-app"}\n' });
  execFileSync('git', ['checkout', '-q', '-b', 'development'], { cwd: repo });
  assert.equal(run(repo).code, 0);

  const files = ['.claude/hooks/tests', 'scripts/harness/tests'].flatMap((d) =>
    fs.readdirSync(path.join(repo, d)).filter((f) => f.endsWith('.test.mjs')).map((f) => `${d}/${f}`));
  // The child must not inherit the parent runner context, otherwise it skips the files.
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const tests = spawnSync(process.execPath, ['--test', ...files], { cwd: repo, encoding: 'utf8', env: childEnv });
  assert.equal(tests.status, 0, tests.stdout.slice(-3000) + tests.stderr.slice(-1000));
  const pass = Number((tests.stdout.match(/^[#ℹ] pass (\d+)/mu) || [])[1]);
  assert.ok(pass > 0, `installed harness tests did not run:\n${tests.stdout.slice(-1500)}`);
  assert.match(tests.stdout, /^[#ℹ] fail 0/mu);

  const guard = (command) => spawnSync(process.execPath, ['.claude/hooks/guard.mjs'], {
    cwd: repo,
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
    encoding: 'utf8',
  });
  const push = guard('git push origin main');
  assert.equal(push.status, 2);
  assert.match(push.stderr, /G-PUSH-PROT/);
  assert.equal(guard('cat .env').status, 2);

  const validate = spawnSync(process.execPath, ['scripts/harness/tasks.mjs', 'validate'], { cwd: repo, encoding: 'utf8' });
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
  assert.match(validate.stdout, /valid/i);
});

test('integration branch is written to the installed roadmap', () => {
  const repo = makeRepo({}, { branch: 'develop' });
  run(repo);
  assert.equal(readJson(repo, '.claude/tasks/roadmap.json').branch, 'develop');
  const other = makeRepo();
  run(other, '--integration-branch', 'next');
  assert.equal(readJson(other, '.claude/tasks/roadmap.json').branch, 'next');
});

test('no lockfile: gate.packageManager is "auto"', () => {
  const repo = makeRepo();
  run(repo);
  assert.equal(readJson(repo, '.claude/harness.config.json').gate.packageManager, 'auto');
});

test('TASKS.md: generated when absent, roadmap points at it', () => {
  const repo = makeRepo();
  const r = run(repo);
  const md = readJson(repo, '.claude/tasks/roadmap.json').markdown;
  assert.equal(md.path, 'TASKS.md');
  assert.equal(md.scope, 'open');
  assert.equal(typeof md.phases, 'object'); // phase names from the skeleton are kept
  assert.ok(exists(repo, 'TASKS.md'), r.out);
  assert.match(read(repo, 'TASKS.md'), /source of truth is `\.claude\/tasks\/roadmap\.json`/);
});

test('TASKS.md: existing file is never overwritten, markdown stays unset, migration printed', () => {
  const repo = makeRepo({ 'TASKS.md': '# my tasks\n' });
  const r = run(repo, '--force');
  assert.equal(read(repo, 'TASKS.md'), '# my tasks\n');
  assert.equal(readJson(repo, '.claude/tasks/roadmap.json').markdown, undefined);
  assert.match(r.out, /tasks\.mjs add/);
  assert.match(r.out, /render/);
});

test('re-run is idempotent: CLAUDE.md template not duplicated, no CLAUDE.harness.md', () => {
  const repo = makeRepo();
  run(repo);
  const md = read(repo, 'CLAUDE.md');
  const r = run(repo);
  assert.equal(read(repo, 'CLAUDE.md'), md);
  assert.ok(!exists(repo, 'CLAUDE.harness.md'));
  assert.match(r.out, /already contains the harness template/);
  // CLAUDE.harness.md identical on a second run -> unchanged
  const other = makeRepo({ 'CLAUDE.md': '# mine\n' });
  run(other);
  const r2 = run(other);
  assert.match(r2.out, /Unchanged[\s\S]*CLAUDE\.harness\.md/);
});

test('symlinks: refuses dangling symlink, symlink to outside (also with --force), and parent symlinks', { skip: process.platform === 'win32' }, () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-outside-'));
  const victim = path.join(outside, 'victim.txt');
  fs.writeFileSync(victim, 'keep');

  const dangling = makeRepo();
  fs.symlinkSync(path.join(outside, 'missing'), path.join(dangling, 'CLAUDE.md'));
  let r = run(dangling);
  assert.equal(r.code, 1);
  assert.match(r.err, /symlink/);
  assert.ok(!exists(dangling, '.claude/settings.json'), 'nothing written before validation');

  const linked = makeRepo();
  fs.symlinkSync(victim, path.join(linked, 'CLAUDE.md'));
  for (const extra of [[], ['--force']]) {
    r = run(linked, ...extra);
    assert.equal(r.code, 1);
    assert.match(r.err, /symlink/);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
  }

  const parent = makeRepo();
  fs.symlinkSync(outside, path.join(parent, '.claude'));
  r = run(parent, '--force');
  assert.equal(r.code, 1);
  assert.match(r.err, /outside|symlink/);
  assert.deepEqual(fs.readdirSync(outside).sort(), ['victim.txt']);
});

test('--qa-dir must be relative and inside the target', () => {
  const repo = makeRepo({ 'package.json': '{}' });
  for (const bad of ['../x', '/tmp/x', 'a/../../x', '.']) {
    const r = run(repo, '--with-qa=web', '--qa-dir', bad);
    assert.equal(r.code, 1, bad);
    assert.match(r.err, /--qa-dir/);
  }
  assert.ok(!exists(repo, '.claude'));
  assert.equal(run(repo, '--with-qa=web', '--qa-dir', 'tests/e2e').code, 0);
  assert.ok(exists(repo, 'tests/e2e/playwright.config.ts'));
});

test('--force keeps an existing roadmap with tasks; --force-roadmap replaces it', () => {
  const mine = { version: 1, name: 'mine', branch: 'main', tasks: [{ id: 'X-1', title: 'mine' }] };
  const repo = makeRepo({ '.claude/tasks/roadmap.json': JSON.stringify(mine) });
  const r = run(repo, '--force');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readJson(repo, '.claude/tasks/roadmap.json'), mine);
  assert.match(r.out, /--force-roadmap/);
  const r2 = run(repo, '--force-roadmap');
  assert.equal(r2.code, 0, r2.err);
  assert.notEqual(readJson(repo, '.claude/tasks/roadmap.json').name, 'mine');
  assert.match(run(repo, '--help').out, /--force-roadmap/);
});

test('re-run keeps installer-owned markdown block and refreshes TASKS.md without the migration note', () => {
  const repo = makeRepo();
  run(repo);
  const before = readJson(repo, '.claude/tasks/roadmap.json');
  assert.equal(before.markdown.path, 'TASKS.md');
  fs.writeFileSync(path.join(repo, 'TASKS.md'), 'stale\n');
  const r = run(repo);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readJson(repo, '.claude/tasks/roadmap.json'), before);
  assert.doesNotMatch(r.out, /already exists and was not touched/);
  assert.match(read(repo, 'TASKS.md'), /source of truth is `\.claude\/tasks\/roadmap\.json`/);
  const forced = run(repo, '--force');
  assert.equal(readJson(forced.code === 0 ? repo : repo, '.claude/tasks/roadmap.json').markdown.path, 'TASKS.md');
});

test('render uses the template tasks.mjs, not a pre-existing script in the target', () => {
  const repo = makeRepo({ 'scripts/harness/tasks.mjs': 'process.exit(7);\n' });
  const r = run(repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(read(repo, 'scripts/harness/tasks.mjs'), 'process.exit(7);\n', 'existing script skipped');
  assert.match(read(repo, 'TASKS.md'), /source of truth is `\.claude\/tasks\/roadmap\.json`/);
});
