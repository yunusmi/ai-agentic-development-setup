import { test } from 'node:test';
process.env.HARNESS_ALLOW_CONFIG_OVERRIDE = '1'; // tests set HARNESS_CONFIG ad hoc (honoured only with this flag)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classify, plan, changedFiles, repoRoot, fingerprint, stopHookDecision as decideStop } from '../gate.mjs';

// Windows TEMP may be an 8.3 short path (RUNNER~1), while git prints the long one.
const tmpdir = () => realpathSync.native(osTmpdir());
const changedFilesOf = (dir) => changedFiles(repoRoot(dir));
const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'gate.mjs');
const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const NODE = process.execPath;

// Test config: an extraCheck for a native app and a manualCheck for deploy files. Applied through HARNESS_CONFIG.
const BASE_CFG = {
  git: { integrationBranch: 'development' },
  gate: {
    extraChecks: [{ name: 'mobile: unit tests', paths: ['apps/mobile/**'], cmd: [NODE, '-e', '0'], native: true }],
    manualChecks: [{ name: 'deploy: manual review', paths: ['deploy/**'], note: 'review deploy files by hand' }],
  },
};
const cfgDir = mkdtempSync(join(tmpdir(), 'gate-cfg-'));
let cfgN = 0;
function useConfig(obj) {
  const f = join(cfgDir, `c${cfgN++}.json`);
  writeFileSync(f, JSON.stringify(obj));
  process.env.HARNESS_CONFIG = f;
  return f;
}
function withConfig(obj, fn) {
  const prev = process.env.HARNESS_CONFIG;
  useConfig(obj);
  try { return fn(); } finally { process.env.HARNESS_CONFIG = prev; }
}
useConfig(BASE_CFG);

function repo(name = 'my repo', files = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), 'gate-')), name);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'trunk');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  const w = (p, c) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); };
  w('package.json', '{"name":"root"}');
  w('pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
  w('pnpm-lock.yaml', '');
  w('turbo.json', '{}');
  w('apps/api/package.json', '{"name":"@x/api","dependencies":{"@x/shared":"workspace:*"}}');
  w('apps/web/package.json', '{"name":"@x/web"}');
  w('packages/shared/package.json', '{"name":"@x/shared"}');
  w('README.md', '#');
  for (const [p, c] of Object.entries(files)) w(p, c);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'init');
  sh(dir, 'branch', 'development');
  sh(dir, 'switch', '-qc', 'work');
  return { dir, w };
}
const run = (dir, fake, extra = []) => spawnSync(NODE, [GATE, 'run', ...extra], { cwd: dir, encoding: 'utf8', env: { ...process.env, GATE_FAKE_RUNNER: fake } });
// Fake run + removing the fake mark: imitates a real green gate.json (tests only).
const green = (dir) => {
  const r = run(dir, 'pass');
  const p = join(dir, '.claude/state/gate.json');
  const g = JSON.parse(readFileSync(p, 'utf8'));
  delete g.fake;
  writeFileSync(p, JSON.stringify(g));
  return r;
};
const stop = (dir, sid = 's1', extra = {}) =>
  spawnSync(NODE, [GATE, 'stop-hook'], { cwd: dir, encoding: 'utf8', input: JSON.stringify({ cwd: dir, session_id: sid, ...extra }) });

test('docs-only: stop-hook allows, run needs no checks', () => {
  const { dir, w } = repo();
  w('docs/a.md', 'x'); w('.claude/tasks/T.json', '{}');
  assert.equal(stop(dir).status, 0);
  const r = run(dir, 'fail');
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8')).checks, []);
});

test('no changes -> 0', () => {
  const { dir } = repo();
  assert.equal(stop(dir).status, 0);
});

test('code without gate.json -> 2; after run pass -> 0; edit after -> 2', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  const s1 = stop(dir);
  assert.equal(s1.status, 2);
  assert.match(s1.stderr, /quality gate has not passed/);
  assert.equal(green(dir).status, 0);
  assert.equal(stop(dir).status, 0); // gate.json itself does not change the fingerprint
  w('apps/web/src/a.ts', '2');
  assert.equal(stop(dir, 's2').status, 2);
});

test('run fail -> exit 1, stop-hook 2 with red checks', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  assert.equal(run(dir, 'fail').status, 1);
  const s = stop(dir);
  assert.equal(s.status, 2);
  assert.match(s.stderr, /Red checks/);
});

test('budget: the 3rd block of the same fingerprint -> 0 escalated', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  assert.equal(stop(dir).status, 2);
  assert.equal(stop(dir, 's1', { stop_hook_active: true }).status, 2);
  const s3 = stop(dir, 's1', { stop_hook_active: true });
  assert.equal(s3.status, 0);
  assert.match(s3.stderr, /retry budget \(2\) exhausted/);
  const st = JSON.parse(readFileSync(join(dir, '.claude/state/gate-stops.json'), 'utf8'));
  assert.ok(Object.values(st).some((e) => e.escalated === true));
  assert.equal(stop(dir, 'other').status, 2); // another session has its own counter
});

test('internal stop-hook error -> fail-open 0', () => {
  const t = mkdtempSync(join(tmpdir(), 'nogit-'));
  const r = spawnSync(NODE, [GATE, 'stop-hook'], { cwd: t, encoding: 'utf8', input: JSON.stringify({ cwd: t }) });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /internal stop-hook error/);
  const r2 = spawnSync(NODE, [GATE, 'stop-hook'], { cwd: t, encoding: 'utf8', input: '{not json' });
  assert.equal(r2.status, 0);
});

test('non-ASCII in file and repo names', () => {
  const { dir, w } = repo('日本語 dir (x)');
  w('apps/web/src/über file.ts', '1');
  assert.equal(stop(dir).status, 2);
  assert.equal(green(dir).status, 0);
  assert.equal(stop(dir).status, 0);
});

test('a deleted file changes the fingerprint', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'a');
  w('apps/web/src/a.ts', '2');
  green(dir);
  assert.equal(stop(dir).status, 0);
  rmSync(join(dir, 'apps/web/src/a.ts'));
  assert.equal(stop(dir, 's9').status, 2);
});

test('classification of workspaces and root config files; turbo plan with filters', () => {
  const { dir } = repo();
  let c = classify(dir, ['apps/web/src/a.ts', 'packages/shared/x.css']);
  assert.deepEqual(c.workspaces, ['@x/shared', '@x/web']);
  assert.equal(c.rootConfig, false);
  const p = plan(dir, ['apps/web/src/a.ts'], {});
  assert.deepEqual(p.checks[0].cmd, ['pnpm', 'exec', 'turbo', 'run', 'lint', 'typecheck', 'test', '--filter=...@x/web']);
  for (const f of ['package.json', 'pnpm-lock.yaml', 'turbo.json', 'tsconfig.base.json', '.prettierrc.json', '.prettierignore', 'pnpm-workspace.yaml']) {
    const pc = plan(dir, [f], {});
    assert.equal(classify(dir, [f]).rootConfig, true, f);
    assert.ok(!pc.checks[0].cmd.some((a) => a.startsWith('--filter')), f);
  }
  c = classify(dir, ['docs/x.ts', 'a.md']);
  assert.equal(c.docsOnly, true);
  assert.equal(plan(dir, ['a.md'], {}).checks.length, 0);
});

test('workspaceTasks from config end up in the turbo command', () => {
  const { dir } = repo();
  withConfig({ gate: { workspaceTasks: ['build'] } }, () => {
    assert.deepEqual(plan(dir, ['apps/web/a.ts'], {}).checks[0].cmd.slice(-3), ['run', 'build', '--filter=...@x/web']);
  });
});

test('harness paths -> node --test of the harness test files', () => {
  const { dir, w } = repo();
  w('scripts/harness/tests/a.test.mjs', ''); w('.claude/hooks/tests/b.test.mjs', '');
  for (const f of ['scripts/harness/x.mjs', '.claude/hooks/g.mjs', '.claude/settings.json']) {
    const p = plan(dir, [f], {});
    assert.equal(p.checks.length, 1, f);
    assert.ok(p.checks[0].cmd.includes('scripts/harness/tests/a.test.mjs') && p.checks[0].cmd.includes('.claude/hooks/tests/b.test.mjs'), f);
  }
});

test('extraChecks: covered, run in the config cwd/env, native skipped with --skip-native', () => {
  const { dir } = repo();
  const f = 'apps/mobile/app/X.java';
  assert.deepEqual(classify(dir, [f]).uncovered, []);
  const a = plan(dir, [f], { skipNative: true });
  assert.equal(a.checks.length, 1);
  assert.equal(a.checks[0].skipped, true);
  assert.equal(a.checks[0].note, '--skip-native');
  const a2 = plan(dir, [f, 'apps/mobile/Y.kt'], {});
  assert.equal(a2.checks.length, 1); // one check per extraCheck, not per file
  assert.equal(a2.checks[0].skipped, undefined);
  assert.deepEqual(a2.checks[0].cmd, [NODE, '-e', '0']);
  withConfig({ gate: { extraChecks: [{ name: 'lint py', paths: ['tools/**/*.py'], cmd: ['ruff', 'check'], cwd: 'tools', env: { A: '1' } }] } }, () => {
    const p = plan(dir, ['tools/x/a.py'], { skipNative: true });
    assert.equal(p.checks[0].skipped, undefined); // not native: --skip-native does not apply
    assert.equal(p.checks[0].cwd, join(dir, 'tools'));
    assert.deepEqual(p.checks[0].env, { A: '1' });
  });
});

test('extraChecks run for real: a green and a red command', () => {
  const { dir, w } = repo();
  w('apps/mobile/a.txt', '1');
  assert.equal(run(dir, '').status, 0);
  withConfig({ gate: { extraChecks: [{ name: 'always red', paths: ['apps/mobile/**'], cmd: [NODE, '-e', 'process.exit(3)'] }] } }, () => {
    const r = run(dir, '');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL\s+always red/);
  });
});

test('manualChecks: reported as SKIPPED with the note, covered, stop-hook lists them', () => {
  const { dir, w } = repo();
  const p = plan(dir, ['deploy/prod.yml'], {});
  assert.deepEqual(p.classification.uncovered, []);
  assert.equal(p.checks.length, 1);
  assert.equal(p.checks[0].skipped, true);
  assert.equal(p.checks[0].note, 'review deploy files by hand');
  w('deploy/prod.yml', '1');
  const s = stop(dir);
  assert.equal(s.status, 2);
  assert.match(s.stderr, /SKIPPED[^\n]*deploy: manual review/);
  const r = run(dir, '');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /SKIPPED deploy: manual review — review deploy files by hand/);
});

// Read-only agents work in the shared checkout with other people's edits — the gate does not hold them.
test('stop-hook: reviewer/Explore are not blocked by other people\'s changes', () => {
  for (const agent_type of ['reviewer', 'Explore', 'plugin:reviewer'])
    assert.equal(decideStop({ agent_type, cwd: process.cwd(), session_id: 's' }).code, 0);
});

test('a fake gate.json (fake:true) is rejected by stop-hook', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  assert.equal(run(dir, 'pass').status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8')).fake, true);
  assert.equal(stop(dir).status, 2);
});

test('base: on the roadmap.json integration branch committed code is checked', () => {
  const { dir, w } = repo();
  w('.claude/tasks/roadmap.json', '{"branch":"feat/int"}');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'roadmap');
  sh(dir, 'switch', '-qc', 'feat/int');
  w('apps/web/src/a.ts', '1');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'code');
  // We stand on the integration branch itself: merge-base == HEAD, but development lags -> the code is visible.
  assert.equal(stop(dir).status, 2);
  assert.ok(changedFilesOf(dir).includes('apps/web/src/a.ts'));
});

test('base: HEAD on the base itself, no upstream -> HEAD~1..HEAD, not "no changes"', () => {
  const { dir, w } = repo();
  sh(dir, 'switch', '-q', 'development');
  w('apps/web/src/a.ts', '1');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'code');
  assert.ok(changedFilesOf(dir).includes('apps/web/src/a.ts'));
  assert.equal(stop(dir).status, 2);
  const r = run(dir, 'pass');
  assert.match(r.stderr, /base not determined/);
});

test('base: the configured integrationBranch is used, with main/master as a fallback', () => {
  const { dir, w } = repo();
  sh(dir, 'branch', 'integ', 'trunk');
  sh(dir, 'branch', '-D', 'development');
  w('apps/web/src/a.ts', '1');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'code');
  // no "development" -> HEAD~1 fallback (warning)
  assert.match(run(dir, 'pass').stderr, /base not determined/);
  withConfig({ git: { integrationBranch: 'integ' } }, () => {
    assert.equal(run(dir, 'pass').stderr, '');
    assert.equal(JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8')).base, sh(dir, 'rev-parse', 'integ').stdout.trim());
  });
  // main/master fallback
  sh(dir, 'branch', 'main', 'trunk');
  assert.equal(run(dir, 'pass').stderr, '');
});

test('base: the green head from gate.json serves as the base on the base itself', () => {
  const { dir, w } = repo();
  sh(dir, 'switch', '-q', 'development');
  w('apps/web/src/a.ts', '1');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'one');
  const head = sh(dir, 'rev-parse', 'HEAD').stdout.trim();
  w('apps/web/src/b.ts', '2');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'two');
  w('.claude/state/gate.json', JSON.stringify({ head })); // service file is not code
  const f = changedFilesOf(dir);
  assert.ok(f.includes('apps/web/src/b.ts') && !f.includes('apps/web/src/a.ts'));
});

test('session-wide block cap (4) and cleanup of old entries', () => {
  const { dir, w } = repo();
  for (let i = 0; i < 4; i++) { w('apps/web/src/a.ts', String(i)); assert.equal(stop(dir, 'S').status, 2, 'block ' + i); }
  w('apps/web/src/a.ts', 'x');
  const s5 = stop(dir, 'S', { stop_hook_active: true });
  assert.equal(s5.status, 0);
  assert.match(s5.stderr, /session-wide block limit/);
  const p = join(dir, '.claude/state/gate-stops.json');
  const st = JSON.parse(readFileSync(p, 'utf8'));
  assert.ok(Object.values(st).some((e) => e.escalated === true));
  st['old:key'] = { blocks: 1, ts: Date.now() - 25 * 3600 * 1000 };
  writeFileSync(p, JSON.stringify(st));
  stop(dir, 'T');
  assert.equal(JSON.parse(readFileSync(p, 'utf8'))['old:key'], undefined);
});

test('stop-hook lists SKIPPED checks (native extraCheck cannot be skipped there, manualCheck can)', () => {
  const { dir, w } = repo();
  w('deploy/a.yml', '1');
  const s = stop(dir);
  assert.equal(s.status, 2);
  assert.match(s.stderr, /SKIPPED[^\n]*deploy/);
});

test('.github yaml -> a yaml check (or skipped when no parser)', () => {
  const { dir, w } = repo();
  w('.github/workflows/ci.yml', 'a: 1');
  const pg = plan(dir, ['.github/workflows/ci.yml'], {});
  assert.equal(pg.checks.length, 1);
  assert.ok(pg.checks[0].skipped === true || ['ruby', 'python3'].includes(pg.checks[0].cmd[0]));
  if (!pg.checks[0].skipped) assert.ok(pg.checks[0].cmd.includes('.github/workflows/ci.yml'));
});

// A path with no category must not give an empty GREEN.
test('a root *.mjs -> node --check (+ the neighbouring test)', () => {
  const { dir, w } = repo();
  w('tool.mjs', 'export {};'); w('tool.test.mjs', '');
  const p = plan(dir, ['tool.mjs'], {});
  assert.deepEqual(p.classification.uncovered, []);
  assert.deepEqual(p.checks[0].cmd.slice(1), ['--check', 'tool.mjs']);
  assert.ok(p.checks[1].cmd.includes('tool.test.mjs'));
});

test('scripts/foo.mjs is covered', () => {
  const { dir, w } = repo();
  w('scripts/foo.mjs', 'export {};'); w('scripts/tests/foo.test.mjs', '');
  const p = plan(dir, ['scripts/foo.mjs'], {});
  assert.deepEqual(p.classification.uncovered, []);
  assert.ok(p.checks.some((c) => c.cmd.includes('--check')));
  assert.ok(p.checks.some((c) => c.cmd.includes('scripts/tests/foo.test.mjs')));
});

test('noCheck defaults: png, .md, docs, dot-files -> no checks; custom noCheck replaces them', () => {
  const { dir } = repo();
  for (const f of ['logo.png', 'a/b.svg', 'README.md', 'docs/a.html', 'design/x.css', '.editorconfig', '.gitattributes', '.dockerignore', '.gitignore', '.vscode/settings.json'])
    assert.deepEqual(plan(dir, [f], {}).checks.map((c) => c.name), [], f);
  withConfig({ gate: { noCheck: ['mockups/**'] } }, () => {
    assert.deepEqual(plan(dir, ['mockups/a.html'], {}).checks, []);
    assert.equal(plan(dir, ['logo.png'], {}).checks[0].uncovered, true);
  });
});

test('an unknown path -> RED, the fake pass does not green it', () => {
  const { dir, w } = repo();
  w('weird/file.xyz', '1');
  const p = plan(dir, ['weird/file.xyz'], {});
  assert.equal(p.checks[0].name, 'uncovered paths');
  assert.equal(p.checks[0].ok, false);
  const r = run(dir, 'pass');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /gate: RED/);
  assert.match(r.stdout, /weird\/file\.xyz/);
  assert.equal(stop(dir).status, 2);
});

test('roadmap.json -> tasks.mjs validate; other .claude/tasks files are docs', () => {
  const { dir } = repo();
  const pr = plan(dir, ['.claude/tasks/roadmap.json'], {});
  assert.equal(pr.checks.length, 1);
  assert.ok(pr.checks[0].cmd[1].endsWith('tasks.mjs') && pr.checks[0].cmd[2] === 'validate');
  assert.deepEqual(plan(dir, ['.claude/tasks/other.json'], {}).checks, []);
});

test('roadmap.json is outside the fingerprint; only it changed -> stop-hook does not block, code still does', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  const root = repoRoot(dir);
  const before = fingerprint(root, ['apps/web/src/a.ts']);
  w('.claude/tasks/roadmap.json', '{"a":1}');
  assert.equal(fingerprint(root, ['apps/web/src/a.ts', '.claude/tasks/roadmap.json']), before);
  w('.claude/tasks/roadmap.json', '{"a":2}');
  assert.equal(fingerprint(root, ['apps/web/src/a.ts', '.claude/tasks/roadmap.json']), before);
  assert.equal(stop(dir).status, 2); // code without gate — block
  green(dir);
  w('.claude/tasks/roadmap.json', '{"a":3}');
  assert.equal(stop(dir).status, 0); // a tracker edit does not stale the proof
});

test('stop-hook: only roadmap.json changed -> 0', () => {
  const { dir, w } = repo();
  w('.claude/tasks/roadmap.json', '{"a":1}');
  assert.equal(stop(dir).status, 0);
});

test('harness definitions (.claude/agents|skills|rules|commands) are not docs: harness tests and fingerprint', () => {
  const { dir, w } = repo();
  w('scripts/harness/tests/a.test.mjs', '');
  const root = repoRoot(dir);
  for (const f of ['.claude/agents/x.md', '.claude/skills/s/SKILL.md', '.claude/rules/r.md', '.claude/commands/a/b.md']) {
    const p = plan(dir, [f], {});
    assert.equal(p.classification.docsOnly, false, f);
    assert.equal(p.classification.harness, true, f);
    assert.ok(p.checks[0].cmd.includes('scripts/harness/tests/a.test.mjs'), f);
    w(f, 'a'); const a = fingerprint(root, [f]);
    w(f, 'b'); assert.notEqual(fingerprint(root, [f]), a, f);
  }
  assert.equal(plan(dir, ['README.md', 'docs/x.md'], {}).checks.length, 0);
});

test('a deleted script outside workspaces -> skipped with a note, not a green check', () => {
  const { dir } = repo();
  const p = plan(dir, ['gone.mjs'], {});
  assert.equal(p.checks.length, 1);
  assert.equal(p.checks[0].skipped, true);
  assert.match(p.checks[0].note, /deleted: check references by hand/);
  assert.deepEqual(p.classification.uncovered, []);
});

test('gate.json: base and checks {name, ok, skipped}; an explicit --base does not move head', () => {
  const { dir, w } = repo();
  w('tool.mjs', 'export {};');
  const gj = () => JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8'));
  const headNow = sh(dir, 'rev-parse', 'HEAD').stdout.trim();
  assert.equal(run(dir, '').status, 0);
  let g = gj();
  assert.equal(g.ok, true);
  assert.ok(g.base && g.head === headNow);
  assert.ok(g.checks.every((c) => typeof c.name === 'string' && typeof c.ok === 'boolean'));
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'tool');
  const r = run(dir, '', ['--base', 'HEAD']);
  assert.equal(r.status, 0);
  g = gj();
  assert.equal(g.base, 'HEAD');
  assert.equal(g.head, headNow); // head unchanged, not the new HEAD
  w('del.mjs', 'x'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'del'); sh(dir, 'rm', '-q', 'del.mjs');
  run(dir, '');
  assert.ok(gj().checks.some((c) => c.skipped === true && /del\.mjs/.test(c.name)));
});

test('stop-hook: png/noCheck changes do not block', () => {
  const { dir, w } = repo();
  w('logo.png', 'x'); w('design/b.html', '<p>');
  assert.equal(stop(dir).status, 0);
});

// ---------- package managers without turbo, packageManager: none ----------
const npmFiles = {
  'turbo.json': null,
  'pnpm-workspace.yaml': null,
  'pnpm-lock.yaml': null,
  'package-lock.json': '{}',
  'package.json': JSON.stringify({ name: 'root', workspaces: ['apps/*', 'packages/*'] }),
  'apps/api/package.json': JSON.stringify({ name: '@x/api', scripts: { lint: 'x', test: 'x' }, dependencies: { '@x/shared': '*' } }),
  'apps/web/package.json': JSON.stringify({ name: '@x/web', scripts: { typecheck: 'x' } }),
  'packages/shared/package.json': JSON.stringify({ name: '@x/shared', scripts: { test: 'x' } }),
};
function npmRepo(manager = 'npm') {
  const { dir, w } = repo();
  for (const [p, c] of Object.entries(npmFiles)) {
    if (c === null) { rmSync(join(dir, p), { force: true }); continue; }
    w(p, c);
  }
  if (manager === 'yarn') { rmSync(join(dir, 'package-lock.json')); w('yarn.lock', ''); }
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'npm');
  sh(dir, 'branch', '-f', 'development');
  return { dir, w };
}

test('npm workspaces without turbo: per-workspace scripts, missing scripts skipped, dependents included', () => {
  const { dir } = npmRepo('npm');
  const p = plan(dir, ['packages/shared/x.ts'], {});
  assert.deepEqual(p.classification.workspaces, ['@x/shared']);
  // shared has "test"; api depends on shared and has lint+test; web does not depend on it
  assert.deepEqual(p.checks.map((c) => c.name).sort(), ['npm run lint (@x/api)', 'npm run test (@x/api)', 'npm run test (@x/shared)']);
  assert.deepEqual(p.checks.find((c) => /shared/.test(c.name)).cmd, ['npm', 'run', 'test']);
  assert.equal(p.checks.find((c) => /shared/.test(c.name)).cwd, join(dir, 'packages/shared'));
  // root config -> every workspace
  const all = plan(dir, ['package.json'], {});
  assert.equal(all.checks.length, 4);
  assert.ok(all.checks.some((c) => c.name === 'npm run typecheck (@x/web)'));
});

test('yarn workspaces without turbo', () => {
  const { dir } = npmRepo('yarn');
  const p = plan(dir, ['apps/web/a.ts'], {});
  assert.deepEqual(p.checks.map((c) => c.cmd), [['yarn', 'run', 'typecheck']]);
});

test('turbo with yarn/npm uses the matching launcher', () => {
  const { dir, w } = npmRepo('npm');
  w('turbo.json', '{}');
  assert.deepEqual(plan(dir, ['apps/web/a.ts'], {}).checks[0].cmd.slice(0, 5), ['npm', 'exec', '--', 'turbo', 'run']);
  withConfig({ gate: { packageManager: 'yarn' } }, () => {
    assert.deepEqual(plan(dir, ['apps/web/a.ts'], {}).checks[0].cmd.slice(0, 3), ['yarn', 'turbo', 'run']);
  });
});

test('packageManager none: no workspaces, root config files are not a category, sources are uncovered', () => {
  const { dir } = repo();
  withConfig({ gate: { ...BASE_CFG.gate, packageManager: 'none' } }, () => {
    const p = plan(dir, ['apps/web/src/a.ts', 'package.json'], {});
    assert.deepEqual(p.classification.workspaces, []);
    assert.equal(p.classification.rootConfig, false);
    assert.deepEqual(p.classification.uncovered, ['apps/web/src/a.ts', 'package.json']);
    assert.equal(p.checks.length, 1);
    assert.equal(p.checks[0].uncovered, true);
    // extraChecks still work
    assert.equal(plan(dir, ['apps/mobile/x.kt'], {}).checks[0].name, 'mobile: unit tests');
  });
});

test('auto package manager detection from lockfiles', async () => {
  const { detectPackageManager } = await import('../gate.mjs');
  const { loadConfig } = await import('../lib/config.mjs');
  const { dir } = npmRepo('yarn');
  assert.equal(detectPackageManager(dir, loadConfig(dir)), 'yarn');
  const { dir: d2 } = npmRepo('npm');
  assert.equal(detectPackageManager(d2, loadConfig(d2)), 'npm');
  const { dir: d3 } = repo();
  assert.equal(detectPackageManager(d3, loadConfig(d3)), 'pnpm');
});

// ---------- config errors ----------
test('invalid config: gate run and stop-hook report a clear error and exit non-zero', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  const bad = join(cfgDir, 'bad.json');
  const spawn = (args, input) => spawnSync(NODE, [GATE, ...args], { cwd: dir, encoding: 'utf8', input, env: { ...process.env, HARNESS_CONFIG: bad } });
  writeFileSync(bad, '{ not json');
  let r = spawn(['run']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /invalid config.*invalid JSON/s);
  writeFileSync(bad, JSON.stringify({ gate: { packageManager: 'bazel' } }));
  r = spawn(['run']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /gate\.packageManager.*auto\|pnpm\|npm\|yarn\|none/);
  writeFileSync(bad, JSON.stringify({ gate: { extraChecks: [{ name: 'x', paths: ['a'], cmd: 'not-an-array' }] } }));
  r = spawn(['stop-hook'], JSON.stringify({ cwd: dir, session_id: 's' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /gate\.extraChecks\[0\]\.cmd/);
});

test('a missing config file means defaults', () => {
  const { dir } = repo();
  const prev = process.env.HARNESS_CONFIG;
  process.env.HARNESS_CONFIG = join(cfgDir, 'does-not-exist.json');
  try {
    assert.equal(plan(dir, ['apps/web/a.ts'], {}).checks[0].cmd[0], 'pnpm');
    assert.equal(plan(dir, ['apps/mobile/a.kt'], {}).checks[0].uncovered, true); // no extraChecks in defaults
  } finally { process.env.HARNESS_CONFIG = prev; }
});

test('config in <root>/.claude/harness.config.json is used when HARNESS_CONFIG is unset', () => {
  const { dir, w } = repo();
  w('.claude/harness.config.json', JSON.stringify({ gate: { noCheck: ['weird/**'] } }));
  const prev = process.env.HARNESS_CONFIG;
  delete process.env.HARNESS_CONFIG;
  try {
    assert.deepEqual(plan(dir, ['weird/file.xyz'], {}).checks, []);
  } finally { process.env.HARNESS_CONFIG = prev; }
});

// ---------- config override guard, configHash ----------
test('HARNESS_CONFIG is ignored without HARNESS_ALLOW_CONFIG_OVERRIDE=1', () => {
  const { dir, w } = repo();
  w('weird/file.xyz', '1');
  const lax = join(cfgDir, 'lax.json');
  writeFileSync(lax, JSON.stringify({ gate: { noCheck: ['weird/**'] } }));
  const env = { ...process.env, HARNESS_CONFIG: lax, GATE_FAKE_RUNNER: 'pass' };
  delete env.HARNESS_ALLOW_CONFIG_OVERRIDE;
  const r = spawnSync(NODE, [GATE, 'run'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 1); // the lax config was NOT applied: the path is uncovered
  assert.match(r.stdout, /uncovered paths/);
  const r2 = spawnSync(NODE, [GATE, 'run'], { cwd: dir, encoding: 'utf8', env: { ...env, HARNESS_ALLOW_CONFIG_OVERRIDE: '1' } });
  assert.equal(r2.status, 0);
});

test('gate.json records configHash: "defaults" without a file, sha256 of the file otherwise', async () => {
  const { configHash } = await import('../lib/config.mjs');
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  const gj = () => JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8'));
  const prev = process.env.HARNESS_CONFIG;
  process.env.HARNESS_CONFIG = join(cfgDir, 'nope.json');
  try {
    run(dir, 'pass');
    assert.equal(gj().configHash, 'defaults');
  } finally { process.env.HARNESS_CONFIG = prev; }
  run(dir, 'pass');
  assert.match(gj().configHash, /^[0-9a-f]{64}$/);
  assert.equal(gj().configHash, configHash(dir));
});

// ---------- single-package repos ----------
function singleRepo(files) {
  const dir = join(mkdtempSync(join(tmpdir(), 'gate1-')), 'single');
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'trunk');
  sh(dir, 'config', 'user.email', 't@t'); sh(dir, 'config', 'user.name', 't');
  const w = (p, c) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); };
  for (const [p, c] of Object.entries(files)) w(p, c);
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'init');
  return { dir, w };
}

test('single-package npm repo: the root package is the only workspace and covers src/', () => {
  const { dir } = singleRepo({ 'package.json': JSON.stringify({ name: 'solo', scripts: { lint: 'x', test: 'x' } }), 'package-lock.json': '{}' });
  const p = plan(dir, ['src/x.ts'], {});
  assert.deepEqual(p.classification.uncovered, []);
  assert.deepEqual(p.classification.workspaces, ['solo']);
  assert.deepEqual(p.checks.map((c) => c.cmd), [['npm', 'run', 'lint'], ['npm', 'run', 'test']]); // typecheck has no script
  assert.equal(p.checks[0].cwd, dir);
  // root config files run the same tasks
  assert.equal(plan(dir, ['package.json'], {}).checks.length, 2);
  // other categories still win: manual/extra paths and noCheck
  assert.deepEqual(plan(dir, ['docs/a.html', 'logo.png'], {}).checks, []);
  assert.equal(plan(dir, ['deploy/a.yml'], {}).checks[0].name, 'deploy: manual review');
});

test('single-package repo without package.json: no JS checks, uncovered message says how to fix', () => {
  const { dir } = singleRepo({ 'main.py': 'print(1)' });
  const p = plan(dir, ['src/x.py'], {});
  assert.deepEqual(p.classification.uncovered, ['src/x.py']);
  assert.equal(p.checks[0].uncovered, true);
  assert.match(p.checks[0].note, /gate\.extraChecks/);
  // an extraCheck makes it green-able
  withConfig({ gate: { extraChecks: [{ name: 'pytest', paths: ['**/*.py'], cmd: ['pytest'] }] } }, () => {
    assert.deepEqual(plan(dir, ['src/x.py'], {}).checks.map((c) => c.name), ['pytest']);
  });
  // packageManager none with a package.json keeps meaning "no JS checks"
  const { dir: d2 } = singleRepo({ 'package.json': '{"name":"s","scripts":{"test":"x"}}' });
  withConfig({ gate: { packageManager: 'none' } }, () => {
    assert.equal(plan(d2, ['src/x.ts'], {}).checks[0].uncovered, true);
  });
});

// ---------- base precedence ----------
test('base: the configured integrationBranch wins over roadmap.json branch (fallback only)', () => {
  const { dir, w } = repo();
  sh(dir, 'branch', 'rm-branch');
  w('docs/early.md', '1'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'early');
  sh(dir, 'branch', '-f', 'rm-branch');
  w('.claude/tasks/roadmap.json', '{"branch":"rm-branch"}');
  w('apps/web/src/a.ts', '1'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'code');
  const root = repoRoot(dir);
  const init = sh(dir, 'rev-parse', 'development').stdout.trim();
  assert.equal(run(dir, 'pass').status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8')).base, init); // development, not rm-branch
  sh(dir, 'branch', '-D', 'development');
  run(dir, 'pass');
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8')).base, sh(dir, 'rev-parse', 'rm-branch').stdout.trim());
  assert.ok(root);
});

// ---------- Markdown snapshot of the roadmap ----------
test('TASKS.md change -> tasks.mjs validate check, outside the fingerprint; hand edits turn the gate red', () => {
  const { dir, w } = repo();
  const road = { version: 1, name: 'R', statuses: ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED', 'CONFIGURED', 'BLOCKED', 'FAILED', 'NOT_APPLICABLE'],
    markdown: { path: 'TASKS.md', scope: 'open' }, tasks: [{ id: 'T-1', phase: 1, title: 'x', agent: 'a', model: 'm', deps: [], owns: ['a/**'], status: 'TODO' }] };
  w('.claude/tasks/roadmap.json', JSON.stringify(road));
  const TASKS = join(dirname(GATE), 'tasks.mjs');
  assert.equal(spawnSync(NODE, [TASKS, 'render', '--out', 'TASKS.md'], { cwd: dir }).status, 0);
  const p = plan(dir, ['TASKS.md'], {});
  assert.equal(p.classification.docsOnly, false);
  assert.equal(p.checks.length, 1);
  assert.ok(p.checks[0].cmd[1].endsWith('tasks.mjs') && p.checks[0].cmd[2] === 'validate');
  const root = repoRoot(dir);
  assert.equal(fingerprint(root, ['apps/web/a.ts', 'TASKS.md']), fingerprint(root, ['apps/web/a.ts']));
  assert.equal(stop(dir).status, 0); // only tracker files changed -> Stop is not held
  assert.equal(run(dir, '').status, 0); // fresh snapshot: validate is green
  writeFileSync(join(dir, 'TASKS.md'), readFileSync(join(dir, 'TASKS.md'), 'utf8') + 'hand edit\n');
  const r = run(dir, '');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL\s+tasks\.mjs validate/);
});

// ---------- override marker, unsafe markdown.path, single package without scripts ----------
test('gate.json carries configOverride:true only when HARNESS_CONFIG was honoured', () => {
  const { dir, w } = repo();
  w('apps/web/src/a.ts', '1');
  const gj = () => JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8'));
  run(dir, 'pass');
  assert.equal(gj().configOverride, true); // the test environment sets HARNESS_CONFIG + ALLOW
  const env = { ...process.env, GATE_FAKE_RUNNER: 'pass' };
  delete env.HARNESS_CONFIG; delete env.HARNESS_ALLOW_CONFIG_OVERRIDE;
  spawnSync(NODE, [GATE, 'run'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(gj().configOverride, undefined);
});

test('an unsafe markdown.path is not a tracker file: the file is classified normally', () => {
  const { dir, w } = repo();
  const road = (p) => JSON.stringify({ markdown: { path: p } });
  for (const bad of ['../x.md', 'src/notes.txt', '.claude/NOTES.md', 'scripts/harness/N.md']) {
    w('.claude/tasks/roadmap.json', road(bad));
    const f = bad.startsWith('..') ? 'x.md' : bad;
    const p = plan(dir, [f], {});
    assert.ok(!p.checks.some((c) => /tasks\.mjs validate/.test(c.name)) || bad === '.claude/NOTES.md' || bad === 'scripts/harness/N.md', bad);
  }
  // a code file named as markdown.path stays a code file
  w('.claude/tasks/roadmap.json', road('src/notes.txt'));
  assert.equal(plan(dir, ['src/notes.txt'], {}).checks[0].uncovered, true);
});

test('a symlinked TASKS.md is not a tracker file', (t) => {
  const { dir, w } = repo();
  w('.claude/tasks/roadmap.json', JSON.stringify({ markdown: { path: 'TASKS.md' } }));
  writeFileSync(join(dir, 'real.md'), 'x');
  try { symlinkSync('real.md', join(dir, 'TASKS.md')); } catch (e) {
    if (e.code !== 'EPERM') throw e;
    return t.skip('symlinks need extra rights on this Windows');
  }
  assert.equal(plan(dir, ['TASKS.md'], {}).classification.docsOnly, true);
});

test('single-package root without any workspaceTasks script -> red check, not zero checks', () => {
  const { dir } = singleRepo({ 'package.json': '{"name":"solo","scripts":{"start":"x"}}', 'package-lock.json': '{}' });
  const p = plan(dir, ['src/x.ts'], {});
  assert.equal(p.checks.length, 1);
  assert.equal(p.checks[0].name, 'no checks for root package (add scripts or gate.extraChecks)');
  assert.equal(p.checks[0].ok, false);
});
