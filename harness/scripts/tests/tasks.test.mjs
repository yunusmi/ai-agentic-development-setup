import test from 'node:test';
process.env.HARNESS_ALLOW_CONFIG_OVERRIDE = '1'; // tests set HARNESS_CONFIG ad hoc (honoured only with this flag)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import * as core from '../lib/tasks-core.mjs';
import { configHash, projectConfigHash } from '../lib/config.mjs';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tasks.mjs');
const STATUSES = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED', 'CONFIGURED', 'BLOCKED', 'FAILED', 'NOT_APPLICABLE'];
const T = (id, o = {}) => ({ id, phase: 1, priority: 'P0', title: `Task ${id}`, agent: 'backend', model: 'sonnet',
  deps: [], owns: [`dir/${id}/**`], status: 'TODO', acceptance: [], evidence: [], review: null, blockers: [], retries: 0, claimedBy: null, claimedAt: null, ...o });
const D = (tasks, limits = {}) => ({ version: 1, name: 'Test', limits: { maxConcurrentAgents: 3, retryBudget: 2, ...limits }, statuses: STATUSES, tasks });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));
const write = (dir, data, name = 'roadmap.json') => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(data)); return f; };
const cli = (args, cwd) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', cwd });

test('a cycle is reported with its path', () => {
  const errs = core.validate(D([T('T-1', { deps: ['T-2'] }), T('T-2', { deps: ['T-1'] })]));
  assert.ok(errs.some((e) => /T-1 → T-2 → T-1|T-2 → T-1 → T-2/.test(e)), errs.join('\n'));
});

test('unknown dependency and empty owns', () => {
  const errs = core.validate(D([T('T-1', { deps: ['T-9'], owns: [] })]));
  assert.ok(errs.some((e) => e.includes('T-9')));
  assert.ok(errs.some((e) => e.includes('owns')));
});

test('ownership conflict of active tasks', () => {
  const ok = core.validate(D([T('T-1', { owns: ['a/**'] }), T('T-2', { owns: ['a/x.ts'], status: 'IN_PROGRESS' })]));
  assert.equal(ok.length, 0); // one TODO is not a conflict
  const bad = core.validate(D([T('T-1', { owns: ['a/**'], status: 'IN_REVIEW' }), T('T-2', { owns: ['a/x.ts'], status: 'IN_PROGRESS' })]));
  assert.ok(bad.some((e) => e.includes('Ownership conflict')));
});

test('ready respects deps, conflicts and the limit', () => {
  const d = D([
    T('T-1', { status: 'VERIFIED' }),
    T('T-2', { deps: ['T-1'] }),
    T('T-3', { deps: ['T-2'] }), // dep is not done
    T('T-4', { owns: ['x/**'], status: 'IN_PROGRESS' }),
    T('T-5', { owns: ['x/y/**'] }), // conflicts with T-4
    T('T-6'), T('T-7'),
  ], { maxConcurrentAgents: 3 });
  // 1 active -> 2 slots: T-2 and T-6
  assert.deepEqual(core.ready(d).map((t) => t.id), ['T-2', 'T-6']);
  d.limits.maxConcurrentAgents = 1;
  assert.deepEqual(core.ready(d), []);
});

test('claim: atomicity through the lock file and conflicts', () => {
  const dir = tmp();
  const f = write(dir, D([T('T-1', { owns: ['a/**'] }), T('T-2', { owns: ['a/b/**'] })]));
  const r1 = cli(['claim', 'T-1', '--agent', 'x', '--file', f]);
  assert.equal(r1.status, 0, r1.stderr);
  const saved = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(saved.tasks[0].status, 'IN_PROGRESS');
  assert.equal(saved.tasks[0].claimedBy, 'x');
  assert.ok(saved.tasks[0].claimedAt);
  const r2 = cli(['claim', 'T-2', '--agent', 'y', '--file', f]); // ownership conflict
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /ownership conflict/);
  // a fresh lock file (imitating a parallel claim) blocks the write
  const f2 = write(tmp(), D([T('T-1')]));
  fs.writeFileSync(f2 + '.lock', '');
  const r3 = cli(['claim', 'T-1', '--agent', 'z', '--file', f2]);
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /locked by/);
  assert.equal(JSON.parse(fs.readFileSync(f2, 'utf8')).tasks[0].status, 'TODO');
});

test('a stale lock is removed', () => {
  const f = write(tmp(), D([T('T-1')]));
  const lock = f + '.lock';
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(lock, old, old);
  assert.equal(cli(['claim', 'T-1', '--agent', 'x', '--file', f]).status, 0);
  assert.equal(fs.existsSync(lock), false);
});

test('retry budget and allowed transitions', () => {
  const d = D([T('T-1', { status: 'CHANGES_REQUESTED', retries: 1 })], { retryBudget: 2 });
  assert.ok(core.setStatus(d, 'T-1', 'IN_PROGRESS').ok);
  assert.equal(d.tasks[0].retries, 2);
  d.tasks[0].status = 'CHANGES_REQUESTED';
  const r = core.setStatus(d, 'T-1', 'IN_PROGRESS');
  assert.equal(r.ok, false);
  assert.match(r.error, /retry budget exhausted/);
  assert.equal(core.setStatus(D([T('T-2')]), 'T-2', 'VERIFIED').ok, false);
});

test('set writes evidence/review', () => {
  const d = D([T('T-1', { status: 'IN_PROGRESS' })]);
  assert.ok(core.setStatus(d, 'T-1', 'IN_REVIEW', { evidence: 'tests green', review: 'ok' }).ok);
  assert.deepEqual(d.tasks[0].evidence, ['tests green']);
  assert.equal(d.tasks[0].review, 'ok');
});

test('check-diff on a temporary git repo', () => {
  const dir = tmp();
  const g = (...a) => execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(dir, 'README'), 'x');
  g('add', '.'); g('commit', '-qm', 'init');
  g('switch', '-qc', 'work');
  fs.mkdirSync(path.join(dir, 'dir/T-1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dir/T-1/a.ts'), 'x');
  g('add', '.'); g('commit', '-qm', 'ok');
  const ext = write(tmp(), D([T('T-1')])); // roadmap outside the repo
  assert.equal(cli(['check-diff', 'T-1', '--base', 'base', '--file', ext], dir).status, 0);
  fs.writeFileSync(path.join(dir, 'stray.txt'), 'x'); // an untracked foreign file
  const bad = cli(['check-diff', 'T-1', '--base', 'base', '--file', ext], dir);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /stray\.txt/);
});

test('render: banner, legend, per-phase tables, deterministic, open scope and questions', () => {
  const d = D([T('T-1', { phase: 1, status: 'VERIFIED', evidence: ['e1', 'e-last'], verification: { gate: { fingerprint: 'x' }, waived: null, review: 'ok' } }),
    T('T-2', { phase: 2, deps: ['T-1'], blockers: ['waiting | on input'], status: 'BLOCKED' }), T('T-3', { phase: 1 })]);
  d.markdown = { path: 'TASKS.md', scope: 'open', phases: { 2: 'Second phase' } };
  d.questions = [{ id: 'Q-1', text: 'Which db?', status: 'open' }, { id: 'Q-2', text: 'Old', status: 'answered', answer: 'pg' }];
  const md = core.render(d);
  const lines = md.split('\n');
  assert.equal(lines[0], '> ⚠️ **Generated file — human-readable table only.** The source of truth is `.claude/tasks/roadmap.json`. Do not edit by hand: changes are overwritten and the gate turns red.');
  assert.equal(lines[1], '> Change tasks with `node scripts/harness/tasks.mjs claim|set|add …`; refresh this file with `node scripts/harness/tasks.mjs render --out TASKS.md`.');
  assert.match(md, /⬜ TODO · 🟡 IN_PROGRESS · 🔍 IN_REVIEW · ♻️ CHANGES_REQUESTED · ✅ VERIFIED · ⚙️ CONFIGURED · ⛔ BLOCKED · ❌ FAILED · ➖ NOT_APPLICABLE/);
  assert.match(md, /\| ID \| Task \| Agent \| Depends on \| Status \| Evidence \| Blocker \|/);
  assert.match(md, /## Phase 2 — Second phase/);
  assert.ok(md.includes('T-3') && md.includes('T-2') && !md.includes('| T-1 | Task T-1'));
  assert.ok(md.includes('Closed: 1 — `tasks.mjs render --scope all`'));
  assert.ok(md.includes('waiting \\| on input'));
  assert.ok(md.includes('**Q-1** Which db?') && !md.includes('Q-2'));
  assert.equal(core.render(JSON.parse(JSON.stringify(d))), md); // deterministic
  const all = core.render(d, { scope: 'all' });
  assert.ok(all.includes('| T-1 | Task T-1') && all.includes('e-last') && all.includes('gate green') && all.includes('answered: pg') && !all.includes('Closed:'));
});

test('graph: levels and the critical path', () => {
  const g = core.graph(D([T('T-1'), T('T-2', { deps: ['T-1'] }), T('T-3', { deps: ['T-1'] }), T('T-4', { deps: ['T-2'] }), T('T-5', { deps: ['T-3', 'T-4'] })]));
  assert.deepEqual(g.waves, [['T-1'], ['T-2', 'T-3'], ['T-4'], ['T-5']]);
  assert.deepEqual(g.critical, ['T-1', 'T-2', 'T-4', 'T-5']);
});

test('glob and owner', () => {
  assert.ok(core.matchGlob('apps/**/x.ts', 'apps/a/b/x.ts'));
  assert.ok(core.matchGlob('apps/**/x.ts', 'apps/x.ts'));
  assert.ok(!core.matchGlob('apps/*.ts', 'apps/a/b.ts'));
  assert.deepEqual(core.owners(D([T('T-1', { owns: ['a/**'] }), T('T-2')]), 'a/b/c').map((t) => t.id), ['T-1']);
});

test('limit: IN_REVIEW does not take a slot, CR->IN_PROGRESS checks the limit', () => {
  const d = D([T('T-1', { status: 'IN_REVIEW' }), T('T-2')], { maxConcurrentAgents: 1 });
  assert.equal(core.claim(d, 'T-2', 'x').ok, true);
  const d2 = D([T('T-1', { status: 'CHANGES_REQUESTED' }), T('T-2', { status: 'IN_PROGRESS' })], { maxConcurrentAgents: 1 });
  const r = core.setStatus(d2, 'T-1', 'IN_PROGRESS');
  assert.equal(r.ok, false);
  assert.match(r.error, /limit/);
  assert.equal(d2.tasks[0].retries, 0);
});

const gitRepo = () => {
  const dir = tmp();
  const g = (...a) => execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'base');
  fs.mkdirSync(path.join(dir, 'other'));
  fs.writeFileSync(path.join(dir, 'other/foreign.ts'), 'x');
  g('add', '.'); g('commit', '-qm', 'init');
  g('switch', '-qc', 'work');
  return { dir, g };
};

test('check-diff: renaming a foreign file into an owned path is a violation', () => {
  const { dir, g } = gitRepo();
  fs.mkdirSync(path.join(dir, 'dir/T-1'), { recursive: true });
  g('mv', 'other/foreign.ts', 'dir/T-1/foreign.ts');
  g('commit', '-qm', 'mv');
  const ext = write(tmp(), D([T('T-1')]));
  const r = cli(['check-diff', 'T-1', '--base', 'base', '--file', ext], dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /other\/foreign\.ts/);
  // and in the uncommitted state
  g('reset', '-q', '--hard', 'base');
  fs.mkdirSync(path.join(dir, 'dir/T-1'), { recursive: true });
  g('mv', 'other/foreign.ts', 'dir/T-1/foreign.ts');
  const r2 = cli(['check-diff', 'T-1', '--base', 'base', '--file', ext], dir);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /other\/foreign\.ts/);
});

test('check-diff: subdirectory and non-ASCII names; base from roadmap.branch', () => {
  const { dir } = gitRepo();
  fs.mkdirSync(path.join(dir, 'dir/T-1/sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dir/T-1/sub/f\u00e4ile.ts'), 'x');
  fs.writeFileSync(path.join(dir, 'foreign\u00e9.txt'), 'x');
  const ext = write(tmp(), { ...D([T('T-1')]), branch: 'base' });
  const r = cli(['check-diff', 'T-1', '--file', ext], path.join(dir, 'dir/T-1/sub'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^  foreign\u00e9\.txt$/m);
  assert.doesNotMatch(r.stderr, /f\u00e4ile\.ts/);
});

// CONFIGURED -> VERIFIED after a runtime check.
import { TRANSITIONS as TR } from '../lib/tasks-core.mjs';
import { fingerprint, changedFiles } from '../gate.mjs';
test('CONFIGURED -> VERIFIED is allowed', () => {
  assert.ok(TR.CONFIGURED.includes('VERIFIED'));
});

// ---------- BLOCKED after the budget and VERIFIED only with proofs ----------
test('BLOCKED: CHANGES_REQUESTED -> BLOCKED only with --blocker', () => {
  const d = D([T('T-1', { status: 'CHANGES_REQUESTED', retries: 2 })]);
  const r0 = core.setStatus(d, 'T-1', 'IN_PROGRESS');
  assert.match(r0.error, /retry budget exhausted.*BLOCKED --blocker/);
  assert.equal(core.setStatus(d, 'T-1', 'BLOCKED').ok, false);
  assert.equal(core.setStatus(d, 'T-1', 'BLOCKED', { blocker: '  ' }).ok, false);
  assert.equal(d.tasks[0].status, 'CHANGES_REQUESTED');
  assert.ok(core.setStatus(d, 'T-1', 'BLOCKED', { blocker: 'budget exhausted' }).ok);
  assert.deepEqual(d.tasks[0].blockers, ['budget exhausted']);
});

test('BLOCKED: IN_REVIEW -> BLOCKED', () => {
  const d = D([T('T-1', { status: 'IN_REVIEW' })]);
  assert.equal(core.setStatus(d, 'T-1', 'BLOCKED').ok, false);
  assert.ok(core.setStatus(d, 'T-1', 'BLOCKED', { blocker: 'waiting for a decision' }).ok);
});

test('BLOCKED -> IN_PROGRESS keeps retries, --reset-retries resets them', () => {
  const d = D([T('T-1', { status: 'BLOCKED', retries: 2 })]);
  assert.ok(core.setStatus(d, 'T-1', 'IN_PROGRESS').ok);
  assert.equal(d.tasks[0].retries, 2);
  const d2 = D([T('T-1', { status: 'BLOCKED', retries: 2 })]);
  assert.ok(core.setStatus(d2, 'T-1', 'IN_PROGRESS', { resetRetries: true }).ok);
  assert.equal(d2.tasks[0].retries, 0);
  assert.ok(d2.tasks[0].history.some((h) => /retries reset \(was 2\)/.test(h.note)));
  assert.deepEqual(d2.tasks[0].evidence, []); // a service record is not evidence
  // not from BLOCKED - refused
  const d3 = D([T('T-1', { status: 'CHANGES_REQUESTED', retries: 1 })]);
  assert.equal(core.setStatus(d3, 'T-1', 'IN_PROGRESS', { resetRetries: true }).ok, false);
  assert.equal(d3.tasks[0].retries, 1);
});

test('VERIFIED requires evidence, review and gate/waive', () => {
  const proof = { fingerprint: 'abc', head: 'h1', at: '2026-11-27T00:00:00Z' };
  let d = D([T('T-1', { status: 'IN_REVIEW' })]);
  assert.match(core.setStatus(d, 'T-1', 'VERIFIED', { review: 'ok', gateProof: proof }).error, /without evidence/);
  assert.match(core.setStatus(d, 'T-1', 'VERIFIED', { evidence: 'e', gateProof: proof }).error, /--review/);
  assert.match(core.setStatus(d, 'T-1', 'VERIFIED', { evidence: 'e', review: 'ok' }).error, /gate/);
  assert.equal(d.tasks[0].status, 'IN_REVIEW');
  assert.equal(d.tasks[0].verification, undefined);
  const now = new Date('2026-11-27T10:00:00Z');
  assert.ok(core.setStatus(d, 'T-1', 'VERIFIED', { evidence: 'e', review: 'ok', gateProof: proof, now }).ok);
  assert.deepEqual(d.tasks[0].verification, { gate: proof, waived: null, review: 'ok', skipped: [], at: now.toISOString() });
  // already recorded evidence counts, an old review does not (--review is needed in the same call)
  d = D([T('T-1', { status: 'IN_REVIEW', evidence: ['e'], review: 'changes needed' })]);
  assert.match(core.setStatus(d, 'T-1', 'VERIFIED', { gateProof: proof }).error, /--review/);
  assert.ok(core.setStatus(d, 'T-1', 'VERIFIED', { gateProof: proof, review: 'approve' }).ok);
  assert.equal(d.tasks[0].verification.review, 'approve');
});

test('--waive-gate requires a reason', () => {
  const d = D([T('T-1', { status: 'CONFIGURED', evidence: ['e'], review: 'ok' })]);
  assert.equal(core.setStatus(d, 'T-1', 'VERIFIED', { waiveGate: '', review: 'ok' }).ok, false);
  assert.equal(core.setStatus(d, 'T-1', 'VERIFIED', { waiveGate: '   ', review: 'ok' }).ok, false);
  assert.ok(core.setStatus(d, 'T-1', 'VERIFIED', { waiveGate: 'docs-only', review: 'ok', skipped: ['mobile: build'] }).ok);
  assert.deepEqual(d.tasks[0].verification.skipped, ['mobile: build']);
  assert.ok(core.render(d).includes('waive-gate: docs-only'));
  assert.equal(d.tasks[0].verification.gate, null);
  assert.equal(d.tasks[0].verification.waived, 'docs-only');
});

test('legacyVerified grandfathers old tasks without verification', () => {
  const d = D([T('T-old', { status: 'VERIFIED' })]);
  assert.ok(core.validate(d).some((e) => /T-old.*VERIFIED without verification/.test(e)));
  d.legacyVerified = ['T-old'];
  assert.deepEqual(core.validate(d), []);
  assert.ok(core.render(d).includes('T-old'));
  assert.ok(core.validate({ ...d, legacyVerified: 'T-old' }).some((e) => /legacyVerified must be an array/.test(e)));
  // direct JSON edit: VERIFIED without verification is a validate error
  const bad = D([T('T-950', { status: 'VERIFIED' })]);
  assert.ok(core.validate(bad).some((e) => /T-950.*VERIFIED without verification/.test(e)));
  bad.tasks[0].verification = { gate: null, waived: '', review: 'x' };
  assert.equal(core.validate(bad).length, 1);
  bad.tasks[0].verification = { gate: null, waived: 'docs-only', review: 'x' };
  assert.deepEqual(core.validate(bad), []);
  assert.equal(core.LEGACY_VERIFIED, undefined); // no frozen project-specific list
});

test('CLI: set VERIFIED checks the gate state', () => {
  const { dir, g } = gitRepo();
  fs.mkdirSync(path.join(dir, 'dir/T-1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dir/T-1/a.ts'), 'x');
  g('add', '.'); g('commit', '-qm', 'work');
  const ext = write(tmp(), D([T('T-1', { status: 'IN_REVIEW', evidence: ['e'], review: 'ok' })]));
  const state = path.join(dir, '.claude/state/gate.json');
  const setGate = (o) => { fs.mkdirSync(path.dirname(state), { recursive: true }); fs.writeFileSync(state, JSON.stringify(o)); };
  const fp = () => fingerprint(dir, changedFiles(dir));
  const run = () => cli(['set', 'T-1', 'VERIFIED', '--review', 'approve', '--file', ext], dir);
  const read = () => JSON.parse(fs.readFileSync(ext, 'utf8')).tasks[0];
  let r = run(); assert.equal(r.status, 1); assert.match(r.stderr, /gate\.mjs run/); // no gate.json
  setGate({ fingerprint: fp(), ok: false }); r = run();
  assert.equal(r.status, 1); assert.match(r.stderr, /red/);
  setGate({ fingerprint: fp(), ok: true, fake: true }); r = run();
  assert.equal(r.status, 1); assert.match(r.stderr, /fake/);
  setGate({ fingerprint: 'old', ok: true }); r = run();
  assert.equal(r.status, 1); assert.match(r.stderr, /stale/);
  assert.equal(read().status, 'IN_REVIEW');
  // a proof produced with a different (or unknown) config is refused
  for (const h of ['deadbeef', undefined]) {
    setGate({ fingerprint: fp(), ok: true, configHash: h, checks: [{ name: 'a', ok: true }] }); r = run();
    assert.equal(r.status, 1); assert.match(r.stderr, /different config/);
  }
  setGate({ fingerprint: fp(), ok: true, configHash: projectConfigHash(dir), head: 'h', at: '2026-11-27T00:00:00Z', checks: [{ name: 'a', ok: true }] }); r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read().status, 'VERIFIED');
  assert.equal(read().verification.gate.fingerprint, fp());
  assert.equal(read().verification.review, 'approve');
  // skipped in gate.json is refused, with a waive the list is recorded
  const ext2 = write(tmp(), D([T('T-1', { status: 'IN_REVIEW', evidence: ['e'] })]));
  setGate({ fingerprint: fp(), ok: true, configHash: projectConfigHash(dir), checks: [{ name: 'a', ok: true }, { name: 'mobile: build', ok: true, skipped: true, note: 'on a Mac' }] });
  const run2 = (...x) => cli(['set', 'T-1', 'VERIFIED', '--review', 'ok', ...x, '--file', ext2], dir);
  r = run2(); assert.equal(r.status, 1); assert.match(r.stderr, /gate skipped checks: mobile: build/);
  r = run2('--waive-gate', 'mobile is built by hand'); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(ext2, 'utf8')).tasks[0].verification.skipped, ['mobile: build (on a Mac)']);
  // zero checks with changed code is refused
  const ext3 = write(tmp(), D([T('T-1', { status: 'IN_REVIEW', evidence: ['e'] })]));
  setGate({ fingerprint: fp(), ok: true, configHash: projectConfigHash(dir), checks: [] });
  r = cli(['set', 'T-1', 'VERIFIED', '--review', 'ok', '--file', ext3], dir);
  assert.equal(r.status, 1); assert.match(r.stderr, /ran no checks/);
});

test('CLI: --waive-gate with and without a reason', () => {
  const { dir } = gitRepo();
  const ext = write(tmp(), D([T('T-1', { status: 'IN_REVIEW', evidence: ['e'], review: 'ok' })]));
  let r = cli(['set', 'T-1', 'VERIFIED', '--review', 'ok', '--waive-gate', '', '--file', ext], dir);
  assert.equal(r.status, 1); assert.match(r.stderr, /reason/);
  // a value starting with "--" is not a value
  r = cli(['set', 'T-1', 'VERIFIED', '--waive-gate', '--review', 'ok', '--file', ext], dir);
  assert.equal(r.status, 1); assert.match(r.stderr, /reason/);
  r = cli(['set', 'T-1', 'VERIFIED', '--review', 'ok', '--waive-gate', 'docs-only', '--file', ext], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(ext, 'utf8')).tasks[0].verification.waived, 'docs-only');
});

test('CLI: BLOCKED with --blocker and --reset-retries', () => {
  const ext = write(tmp(), D([T('T-1', { status: 'CHANGES_REQUESTED', retries: 2 })]));
  assert.equal(cli(['set', 'T-1', 'BLOCKED', '--file', ext]).status, 1);
  assert.equal(cli(['set', 'T-1', 'BLOCKED', '--blocker', 'budget', '--file', ext]).status, 0);
  assert.equal(cli(['set', 'T-1', 'IN_PROGRESS', '--reset-retries', '--file', ext]).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(ext, 'utf8')).tasks[0].retries, 0);
});

test('the shipped roadmap.json passes validate (skipped when absent)', () => {
  const here = path.dirname(CLI);
  // template layout: harness/scripts -> harness/claude/tasks; installed layout: scripts/harness -> .claude/tasks
  const road = [path.join(here, '..', 'claude', 'tasks', 'roadmap.json'), path.join(here, '..', '..', '.claude', 'tasks', 'roadmap.json')].find((f) => fs.existsSync(f));
  if (!road) return;
  assert.deepEqual(core.validate(core.loadData(road)), []);
});

// ---------- Markdown snapshot, add, legacyVerified checks ----------
function mdProject(extra = {}) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.claude/tasks'), { recursive: true });
  const file = path.join(dir, '.claude/tasks/roadmap.json');
  const data = { ...D([T('T-1'), T('T-2', { deps: ['T-1'] })]), markdown: { path: 'TASKS.md', scope: 'open', phases: { 1: 'First' } }, ...extra };
  fs.writeFileSync(file, JSON.stringify(data));
  const c = (...a) => spawnSync('node', [CLI, ...a], { encoding: 'utf8', cwd: dir });
  return { dir, file, c, md: path.join(dir, 'TASKS.md'), read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('render --out writes the snapshot; --scope validated', () => {
  const p = mdProject();
  assert.equal(p.c('render', '--out', 'TASKS.md').status, 0);
  assert.equal(fs.readFileSync(p.md, 'utf8'), core.render(p.read()));
  const all = p.c('render', '--scope', 'all');
  assert.equal(all.status, 0);
  assert.ok(!all.stdout.includes('Closed:'));
  assert.equal(p.c('render', '--scope', 'bogus').status, 1);
});

test('validate: the snapshot must exist and equal the render', () => {
  const p = mdProject();
  let r = p.c('validate');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TASKS\.md is missing — regenerate: node scripts\/harness\/tasks\.mjs render --out TASKS\.md/);
  p.c('render', '--out', 'TASKS.md');
  assert.equal(p.c('validate').status, 0);
  fs.appendFileSync(p.md, 'hand edit\n');
  r = p.c('validate');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TASKS\.md is stale or edited by hand — regenerate: node scripts\/harness\/tasks\.mjs render --out TASKS\.md/);
});

test('claim/set/add refresh the snapshot and print "TASKS.md updated"', () => {
  const p = mdProject();
  p.c('render', '--out', 'TASKS.md');
  let r = p.c('claim', 'T-1', '--agent', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /TASKS\.md updated/);
  assert.equal(fs.readFileSync(p.md, 'utf8'), core.render(p.read()));
  assert.match(fs.readFileSync(p.md, 'utf8'), /🟡 IN_PROGRESS/);
  r = p.c('set', 'T-1', 'IN_REVIEW');
  assert.match(r.stdout, /TASKS\.md updated/);
  assert.match(fs.readFileSync(p.md, 'utf8'), /🔍 IN_REVIEW/);
  r = p.c('add', 'T-3', '--title', 'Third | task', '--owns', 'x/**,y/**', '--deps', 'T-1,T-2', '--phase', '1', '--priority', 'P1', '--agent', 'qa', '--acceptance', 'a; b');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /TASKS\.md updated/);
  assert.match(fs.readFileSync(p.md, 'utf8'), /T-3/);
  assert.equal(p.c('validate').status, 0);
});

test('add: creates a TODO task with defaults; duplicate/unknown dep/no owns are errors', () => {
  const p = mdProject({ markdown: undefined });
  let r = p.c('add', 'T-9', '--title', 'New', '--owns', 'z/**');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.read().tasks.find((t) => t.id === 'T-9'), { id: 'T-9', phase: 1, priority: 'P2', title: 'New', agent: 'claude', model: 'sonnet', deps: [], owns: ['z/**'], status: 'TODO', acceptance: [], evidence: [], review: null, blockers: [], retries: 0, claimedBy: null, claimedAt: null });
  r = p.c('add', 'T-9', '--title', 'Again', '--owns', 'q/**');
  assert.equal(r.status, 1); assert.match(r.stderr, /Duplicate id: T-9/);
  r = p.c('add', 'T-10', '--title', 'X', '--owns', 'q/**', '--deps', 'T-404');
  assert.equal(r.status, 1); assert.match(r.stderr, /unknown dependency/);
  r = p.c('add', 'T-10', '--title', 'X');
  assert.equal(r.status, 1); assert.match(r.stderr, /--owns/);
  assert.equal(p.c('add', 'T-10').status, 1);
  assert.equal(p.read().tasks.length, 3);
});

test('validate: legacyVerified ids must exist and be VERIFIED; markdown/questions types', () => {
  const d = D([T('T-1', { status: 'VERIFIED' }), T('T-2')]);
  d.legacyVerified = ['T-1', 'T-2', 'T-404'];
  const errs = core.validate(d);
  assert.ok(errs.some((e) => /legacyVerified: T-2 is not VERIFIED/.test(e)));
  assert.ok(errs.some((e) => /legacyVerified: unknown task T-404/.test(e)));
  assert.ok(!errs.some((e) => /T-1.*VERIFIED without verification/.test(e)));
  const bad = D([T('T-1')]);
  bad.markdown = { path: '', scope: 'some', phases: { 1: 5 } };
  bad.questions = [{ id: 'Q', text: 't', status: 'maybe' }, 'x'];
  const e2 = core.validate(bad).join('\n');
  for (const re of [/markdown\.path/, /markdown\.scope/, /markdown\.phases/, /status must be "open" or "answered"/, /questions\[1\]/]) assert.match(e2, re);
  bad.markdown = []; bad.questions = {};
  assert.match(core.validate(bad).join('\n'), /markdown must be an object[\s\S]*questions must be an array/);
});

test('check-diff base: the configured integration branch wins, roadmap.branch is a fallback', () => {
  const { dir, g } = gitRepo();
  g('branch', 'development', 'base');
  fs.writeFileSync(path.join(dir, 'early.txt'), 'x'); // a violation made before the "mid" point
  g('add', '.'); g('commit', '-qm', 'early');
  g('branch', 'mid');
  fs.mkdirSync(path.join(dir, 'dir/T-1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dir/T-1/a.ts'), 'x');
  g('add', '.'); g('commit', '-qm', 'ok');
  const ext = write(tmp(), { ...D([T('T-1')]), branch: 'mid' });
  // development (config default) wins over roadmap.branch=mid: early.txt is in the diff -> violation
  let r = cli(['check-diff', 'T-1', '--file', ext], dir);
  assert.equal(r.status, 1); assert.match(r.stderr, /early\.txt/);
  // without development the roadmap branch is the fallback: only dir/T-1/a.ts is in the diff
  g('branch', '-D', 'development');
  r = cli(['check-diff', 'T-1', '--file', ext], dir);
  assert.equal(r.status, 0, r.stderr);
});

// ---------- Markdown path safety, config override proofs ----------
test('unsafe markdown.path: no write anywhere, validate rejects', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  const victim = path.join(outside, 'victim.md');
  fs.writeFileSync(victim, 'ORIGINAL');
  const cases = ['../zz-leak.md', path.join(outside, 'abs.md'), '.claude/settings.json', '.claude/NOTES.md', 'scripts/harness/gate.mjs', 'scripts/harness/NOTES.md', 'notes.txt', '.git/x.md', 'node_modules/x.md'];
  for (const bad of cases) {
    const p = mdProject({ markdown: { path: bad, scope: 'open' } });
    const before = JSON.stringify(p.read().tasks.map((t) => t.status));
    const r = p.c('claim', 'T-1', '--agent', 'x');
    assert.equal(r.status, 1, bad + ': ' + r.stdout);
    assert.equal(JSON.stringify(p.read().tasks.map((t) => t.status)), before, bad); // roadmap untouched too
    assert.equal(p.c('validate').status, 1, bad);
    for (const f of [path.join(p.dir, '.claude/settings.json'), path.join(p.dir, 'scripts/harness/gate.mjs'), path.join(p.dir, '..', 'zz-leak.md'), path.join(outside, 'abs.md')]) assert.equal(fs.existsSync(f), false, `${bad} wrote ${f}`);
  }
  // symlinked TASKS.md (pointing outside) is refused, the target stays intact
  const p = mdProject();
  fs.symlinkSync(victim, p.md);
  assert.equal(p.c('claim', 'T-1', '--agent', 'x').status, 1);
  assert.equal(p.c('validate').status, 1);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'ORIGINAL');
  // symlinked parent directory is refused too
  const q = mdProject({ markdown: { path: 'out/TASKS.md', scope: 'open' } });
  fs.symlinkSync(outside, path.join(q.dir, 'out'));
  assert.equal(q.c('claim', 'T-1', '--agent', 'x').status, 1);
  assert.equal(fs.existsSync(path.join(outside, 'TASKS.md')), false);
});

test('render --out: only safe in-repo .md paths; a foreign --file never auto-refreshes', () => {
  const p = mdProject();
  for (const out of ['../zz-render.md', '/tmp/zz-render-abs.md', '.claude/settings.json', 'scripts/harness/x.md', 'notes.txt']) {
    const r = p.c('render', '--out', out);
    assert.equal(r.status, 1, out);
  }
  assert.equal(fs.existsSync(path.join(p.dir, '..', 'zz-render.md')), false);
  assert.equal(p.c('render', '--out', 'sub/OUT.md').status, 0);
  assert.ok(fs.existsSync(path.join(p.dir, 'sub/OUT.md')));
  // foreign --file (not <root>/.claude/tasks/roadmap.json): claim works, nothing is written to the snapshot
  const dir = tmp();
  const foreign = write(tmp(), { ...D([T('T-1')]), markdown: { path: 'TASKS.md' } });
  const r = spawnSync('node', [CLI, 'claim', 'T-1', '--agent', 'x', '--file', foreign], { encoding: 'utf8', cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /updated/);
  assert.equal(fs.existsSync(path.join(dir, 'TASKS.md')), false);
  // stdout is always allowed
  assert.equal(spawnSync('node', [CLI, 'render', '--file', foreign], { encoding: 'utf8', cwd: dir }).status, 0);
});

test('VERIFIED refuses proofs made with a config override and uses the project config hash only', () => {
  const { dir, g } = gitRepo();
  fs.mkdirSync(path.join(dir, 'dir/T-1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dir/T-1/a.ts'), 'x');
  g('add', '.'); g('commit', '-qm', 'work');
  const ext = write(tmp(), D([T('T-1', { status: 'IN_REVIEW', evidence: ['e'] })]));
  const state = path.join(dir, '.claude/state/gate.json');
  const fp = fingerprint(dir, changedFiles(dir));
  const setGate = (o) => { fs.mkdirSync(path.dirname(state), { recursive: true }); fs.writeFileSync(state, JSON.stringify({ fingerprint: fp, ok: true, checks: [{ name: 'a', ok: true }], ...o })); };
  const run = (env = {}) => spawnSync('node', [CLI, 'set', 'T-1', 'VERIFIED', '--review', 'ok', '--file', ext], { encoding: 'utf8', cwd: dir, env: { ...process.env, ...env } });
  setGate({ configHash: projectConfigHash(dir), configOverride: true });
  let r = run(); assert.equal(r.status, 1); assert.match(r.stderr, /override/);
  // an override file whose hash was recorded does not match the project config
  const ov = path.join(tmp(), 'ov.json'); fs.writeFileSync(ov, '{"gate":{"noCheck":["**"]}}');
  setGate({ configHash: configHash(dir, ov) });
  r = run({ HARNESS_CONFIG: ov, HARNESS_ALLOW_CONFIG_OVERRIDE: '1' }); // env is ignored by tasks.mjs
  assert.equal(r.status, 1); assert.match(r.stderr, /different config/);
  setGate({ configHash: projectConfigHash(dir) });
  r = run({ HARNESS_CONFIG: ov, HARNESS_ALLOW_CONFIG_OVERRIDE: '1' });
  assert.equal(r.status, 0, r.stderr);
});

// Round 3 (pre-publication review): case variants of denied folders must be refused — macOS and Windows file
// systems are case-insensitive, so `.CLAUDE/rules/x.md` would land in `.claude/rules/x.md`.
test('markdownPathProblem: denied folders are matched case-insensitively', () => {
  for (const p of ['.CLAUDE/rules/x.md', '.Claude/agents/reviewer.md', 'Scripts/Harness/x.md', '.GIT/x.md', 'NODE_MODULES/a.md']) {
    assert.ok(core.markdownPathProblem(null, p), `${p} must be refused`);
  }
  assert.equal(core.markdownPathProblem(null, 'docs/Claude-notes.md'), null); // a name that merely contains "claude" is fine
});
