import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildState, fileMap } from '../state.mjs';
import * as core from '../../lib/tasks-core.mjs';
import { makeDemo } from './fixtures/demo.mjs';

const NOW = Date.UTC(2026, 0, 15, 14, 52);
const base = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'dash-')));
const demo = (o) => makeDemo(join(base(), 'main'), { now: NOW, ...o });
const byId = (s, id) => s.tasks.find((t) => t.id === id);
const T = (id, owns, status = 'TODO', o = {}) => ({ id, title: id, owns, status, deps: [], ...o });

test('the demo project: tasks, waves, critical path, ready, phases, gate, roles and worktrees', () => {
  const { dir, roadmap } = demo();
  const s = buildState(dir, { now: NOW });
  assert.equal(s.project.name, 'Moment Notes');
  assert.equal(s.project.branch, 'development');
  assert.deepEqual({ waves: s.waves, critical: s.critical }, core.graph(roadmap));
  assert.deepEqual(s.critical, ['T-012', 'T-018', 'T-021', 'T-024']);
  assert.deepEqual(s.ready, core.ready(roadmap).map((t) => t.id));
  assert.deepEqual(s.phases, [{ id: '1', name: 'Основа', total: 6, done: 6 }, { id: '2', name: 'Заказы', total: 8, done: 2 }]);
  assert.deepEqual([s.gate.ok, s.gate.fingerprint, s.gate.checks.length], [true, '4b7d00c1ee21', 3]);
  assert.equal(s.roles.find((r) => r.name === 'reviewer').model, 'opus');
  assert.equal(s.roles.length, 7);
  assert.deepEqual(s.worktrees.map((w) => w.task), [null, 'T-021', 'T-022']);
  assert.deepEqual(byId(s, 'T-025').waitsFor, ['T-021', 'T-022']);
  assert.match(byId(s, 'T-025').notReady, /dependencies not done: T-021, T-022/);
  assert.deepEqual(byId(s, 'T-019').gate.ok, true);
  assert.equal(s.eventsMissing, false);
  assert.ok(s.events.length > 20 && !s.events.some((e) => e.type === 'agent.heartbeat'));
  assert.deepEqual(s.questions, [{ id: 'Q-1', text: roadmap.questions[0].text }]);
});

test('building the state writes nothing', () => {
  const { dir } = demo();
  const files = ['.claude/tasks/roadmap.json', '.claude/state/events.jsonl', '.claude/state/gate.json', '.git/index', '.git/worktrees/wt-T-021/index'].map((f) => join(dir, f));
  const snap = () => files.map((f) => [statSync(f).mtimeMs, readFileSync(f, 'latin1')]);
  // A touched file makes a plain git status rewrite the index.
  const touched = join(dir, '..', 'wt-T-021', 'apps/api/src/cart/cart.ts');
  utimesSync(touched, new Date(NOW), new Date(NOW));
  const before = snap();
  buildState(dir, { now: NOW });
  assert.deepEqual(snap(), before);
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).stdout, '');
});

test('agents: runner, model, branch and silence', () => {
  const { dir } = demo();
  const [backend, frontend] = buildState(dir, { now: NOW }).agents;
  assert.deepEqual([backend.name, backend.task, backend.runner, backend.model, backend.branch, backend.silent], ['backend', 'T-021', 'claude', 'sonnet', 'feat/T-021-cart', false]);
  assert.equal(NOW - Date.parse(backend.lastSignalAt), 20000);
  assert.deepEqual([frontend.runner, frontend.model, frontend.silent, NOW - Date.parse(frontend.lastSignalAt)], ['codex', null, true, 12 * 60000]);
});

test('silence: exactly 10 minutes is not silent; an edited file or a commit in the branch is a signal', () => {
  const { dir } = demo();
  const wt = join(dir, '..', 'wt-T-022');
  const silent = (now) => byId(buildState(dir, { now }), 'T-022').silent;
  const last = NOW - 12 * 60000;
  assert.equal(silent(last + 600000), false);
  assert.equal(silent(last + 600001), true);
  const file = join(wt, 'apps/web/src/frames/New.tsx');
  writeFileSync(file, '//');
  utimesSync(file, new Date(NOW - 60000), new Date(NOW - 60000));
  assert.equal(silent(NOW), false);
  rmSync(file);
  assert.equal(silent(NOW), true);
  const date = new Date(NOW - 120000).toISOString();
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: wt, env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } });
  assert.equal(silent(NOW), false);
});

test('signals: a branch without a worktree, a late file among many, the task branch in the main checkout', () => {
  const git = (cwd, ...a) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, env: { ...process.env, GIT_COMMITTER_DATE: new Date(NOW - 60000).toISOString() } }).status, 0, a.join(' '));
  const silent = (dir) => byId(buildState(dir, { now: NOW }), 'T-022').silent;
  {
    const { dir } = demo(), wt = join(dir, '..', 'wt-T-022');
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'x');
    git(dir, 'worktree', 'remove', '--force', wt);
    assert.equal(silent(dir), false);
  }
  const old = new Date(NOW - 3600000), fresh = new Date(NOW - 60000);
  {
    const { dir } = demo(), wt = join(dir, '..', 'wt-T-022');
    for (let i = 0; i < 600; i++) { const f = join(wt, `f${String(i).padStart(3, '0')}`); writeFileSync(f, ''); utimesSync(f, old, old); }
    assert.equal(silent(dir), true);
    utimesSync(join(wt, 'f599'), fresh, fresh);
    assert.equal(silent(dir), false);
  }
  {
    const { dir } = demo(), wt = join(dir, '..', 'wt-T-022'), f = join(dir, 'new.ts');
    git(dir, 'worktree', 'remove', '--force', wt);
    git(dir, 'switch', '-q', 'feat/T-022-frames');
    assert.equal(silent(dir), true);
    writeFileSync(f, ''); utimesSync(f, fresh, fresh);
    assert.equal(silent(dir), false);
  }
});

test('a helper agent without a claimed task is visible until it stops', () => {
  const { dir } = demo();
  const journal = join(dir, '.claude/state/events.jsonl');
  const ev = (type, s) => writeFileSync(journal, JSON.stringify({ v: 1, ts: new Date(NOW - s * 1000).toISOString(), type, agentType: 'reviewer', agentId: 'r9', task: 'T-019' }) + '\n', { flag: 'a' });
  ev('agent.start', 90);
  const helper = () => buildState(dir, { now: NOW }).agents.find((a) => a.helper);
  assert.deepEqual([helper().name, helper().task, helper().model], ['reviewer', 'T-019', 'opus']);
  ev('agent.stop', 10);
  assert.equal(helper(), undefined);
});

test('without a journal the state is built, events are empty and marked as missing', () => {
  const { dir } = demo({ journal: false });
  const s = buildState(dir, { now: NOW });
  assert.deepEqual([s.events, s.eventsMissing], [[], true]);
  assert.equal(s.tasks.length, 14);
  assert.equal(s.gate.ok, true);
  assert.equal(byId(s, 'T-021').silent, true); // only claimedAt is left, 18 minutes ago
});

test('broken inputs: no roadmap, invalid JSON, wrong types, a cycle, an invalid config, no git', () => {
  const { dir } = demo();
  const road = join(dir, '.claude/tasks/roadmap.json');
  const st = (text) => { writeFileSync(road, text); return buildState(dir, { now: NOW }); };
  assert.match(st('{').roadmapError, /invalid JSON/);
  assert.match(st('{"tasks":[1]}').roadmapError, /tasks must be/);
  const odd = st(JSON.stringify({ tasks: [{ id: 'T-1', status: 'IN_PROGRESS', deps: 'T-2', owns: null, title: { toString: 1 }, evidence: [1, 'ok'] }] }));
  assert.deepEqual([odd.tasks[0].deps, odd.tasks[0].owns, odd.tasks[0].evidence, odd.tasks[0].silent], [[], [], ['ok'], true]);
  const cyc = st(JSON.stringify({ tasks: [T('T-1', ['a'], 'TODO', { deps: ['T-2'] }), T('T-2', ['b'], 'TODO', { deps: ['T-1'] })] }));
  assert.ok(cyc.cycle.length);
  assert.deepEqual(cyc.waves, []);
  writeFileSync(join(dir, '.claude/harness.config.json'), '{"gate": 5}');
  rmSync(road);
  const none = buildState(dir, { now: NOW });
  assert.equal(none.roadmapError, 'missing');
  assert.ok(none.configError);
  const empty = base();
  assert.equal(buildState(empty, { now: NOW }).roadmapError, 'missing');
});

test('works from a worktree: the state of the main checkout is shown', () => {
  const { dir } = demo();
  assert.equal(buildState(join(dir, '..', 'wt-T-021'), { now: NOW }).tasks.length, 14);
});

test('file map: owners, statuses, planned zones, unowned folders and overlaps of the demo', () => {
  const { dir } = demo();
  const { rows, unowned, overlaps } = buildState(dir, { now: NOW }).files;
  const row = (p) => rows.find((r) => r.path === p);
  assert.deepEqual([row('apps/api/src/cart/**').tasks, row('apps/api/src/cart/**').status], [['T-021'], 'IN_PROGRESS']);
  assert.equal(row('apps/api/src/catalog/**').status, 'IN_REVIEW');
  assert.equal(row('apps/api/src/payments/**').status, 'BLOCKED');
  assert.deepEqual([row('apps/api/src/mail/**').status, row('apps/api/src/mail/**').planned], ['TODO', true]);
  assert.equal(row('apps/api/prisma/**').status, 'VERIFIED');
  assert.equal(row('apps/web/src/frames/**').tasks[0], 'T-022'); // the active owner wins over the future one
  assert.equal(row('apps/web/src/shared/**').tasks[0], 'T-025');
  assert.ok(row('apps/api/').dir);
  assert.ok(unowned.includes('packages/**'));
  assert.deepEqual(overlaps, [{ a: 'T-022', b: 'T-025', aGlob: 'apps/web/src/frames/**', bGlob: 'apps/web/src/**' }]);
});

test('file map: single files, a mixed folder and released files', () => {
  const m = fileMap(['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js', 'x/y/z.js'], [T('T-1', ['src/a.js'], 'IN_PROGRESS'), T('T-2', ['src/b.js'], 'VERIFIED'), T('T-3', ['src/b.js'], 'VERIFIED'), T('T-4', ['src/a.js'], 'FAILED')]);
  assert.deepEqual(m.rows.map((r) => [r.path, r.depth, r.tasks.join(), r.count]), [['src/', 0, '', 4], ['src/a.js', 1, 'T-1', 1], ['src/b.js', 1, 'T-3', 1], ['src/*', 1, '', 2], ['x/**', 0, '', 1]]);
  assert.deepEqual(m.unowned, ['src/*', 'x/**']);
  assert.deepEqual(fileMap([], []).rows, []);
});

test('file map: a big repository stays fast and bounded', () => {
  const files = Array.from({ length: 20000 }, (_, i) => `d${i % 40}/e${i % 400}/f${i}.js`);
  const tasks = Array.from({ length: 200 }, (_, i) => T(`T-${i}`, [`d${i % 40}/e${i}/**`], i % 3 ? 'TODO' : 'VERIFIED'));
  const t0 = Date.now();
  const m = fileMap(files, tasks);
  assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
  assert.ok(m.rows.length <= 600);
});
