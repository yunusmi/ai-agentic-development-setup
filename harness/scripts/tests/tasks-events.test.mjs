import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'tasks.mjs');
const STATUSES = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED', 'CONFIGURED', 'BLOCKED', 'FAILED', 'NOT_APPLICABLE'];

function repo() {
  const dir = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'tasks-ev-'))), 'main');
  mkdirSync(join(dir, '.claude/tasks'), { recursive: true });
  const git = (...a) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir }).status, 0);
  const roadmap = join(dir, '.claude/tasks/roadmap.json');
  writeFileSync(roadmap, JSON.stringify({ version: 1, name: 'R', limits: { maxConcurrentAgents: 2, retryBudget: 2 }, statuses: STATUSES, tasks: [{ id: 'T-1', phase: 1, title: 'x', agent: 'backend', model: 'sonnet', deps: [], owns: ['a/**'], status: 'TODO' }] }));
  git('init', '-q', '-b', 'development');
  git('add', '-A');
  git('commit', '-qm', 'i');
  const cli = (args, cwd = dir) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  const journal = join(dir, '.claude/state/events.jsonl');
  const events = () => (existsSync(journal) ? readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, git, cli, events, journal, roadmap };
}
const ok = (r) => assert.equal(r.status, 0, r.stdout + r.stderr);

test('add, claim and status changes are recorded', () => {
  const { cli, events } = repo();
  ok(cli(['add', 'T-2', '--title', 'New', '--owns', 'b/**']));
  ok(cli(['claim', 'T-1', '--agent', 'backend']));
  ok(cli(['set', 'T-1', 'BLOCKED', '--blocker', 'needs access to the billing cabinet']));
  assert.deepEqual(events().map(({ v, ts, ...e }) => e), [
    { type: 'task.add', task: 'T-2', title: 'New' },
    { type: 'task.claim', task: 'T-1', agent: 'backend' },
    { type: 'task.status', task: 'T-1', from: 'IN_PROGRESS', to: 'BLOCKED', agent: 'backend', retries: 0 },
  ]);
});

test('a refused mutation leaves no event', () => {
  const { cli, events, roadmap } = repo();
  assert.equal(cli(['claim', 'T-9', '--agent', 'x']).status, 1);
  assert.equal(cli(['set', 'T-1', 'IN_REVIEW']).status, 1);
  assert.equal(cli(['add', 'T-1', '--title', 'dup', '--owns', 'c/**']).status, 1);
  writeFileSync(`${roadmap}.lock`, '');
  assert.equal(cli(['claim', 'T-1', '--agent', 'x']).status, 1); // the lock is taken
  assert.deepEqual(events(), []);
});

test('a roadmap elsewhere (--file) does not write to this journal', () => {
  const { cli, events, dir, roadmap } = repo();
  const other = join(dirname(dir), 'other.json');
  writeFileSync(other, readFileSync(roadmap));
  ok(cli(['claim', 'T-1', '--agent', 'x', '--file', other]));
  assert.deepEqual(events(), []);
});

test('ping writes a heartbeat to the main checkout and does not touch roadmap.json', () => {
  const { cli, events, roadmap, git, dir } = repo();
  const before = readFileSync(roadmap, 'utf8');
  const wt = join(dirname(dir), 'wt');
  git('worktree', 'add', '-q', '-b', 'feat/T-1-x', wt);
  ok(cli(['ping', 'T-1', '--agent', 'codex-backend', '--runner', 'codex'], wt));
  ok(cli(['ping', 'T-1', '--agent', 'backend']));
  assert.deepEqual(events().map(({ v, ts, ...e }) => e), [
    { type: 'agent.heartbeat', task: 'T-1', agent: 'codex-backend', runner: 'codex', branch: 'feat/T-1-x' },
    { type: 'agent.heartbeat', task: 'T-1', agent: 'backend', runner: 'claude', branch: 'development' },
  ]);
  assert.equal(readFileSync(roadmap, 'utf8'), before);
  assert.equal(readFileSync(join(wt, '.claude/tasks/roadmap.json'), 'utf8').replaceAll('\r\n', '\n'), before);
  assert.equal(cli(['ping', 'T-9', '--agent', 'x']).status, 1);
  assert.equal(cli(['ping', 'T-1']).status, 1);
});

test('an unwritable journal does not break the tracker', () => {
  const { cli, journal, roadmap } = repo();
  mkdirSync(journal, { recursive: true });
  ok(cli(['claim', 'T-1', '--agent', 'x']));
  ok(cli(['ping', 'T-1', '--agent', 'x']));
  assert.equal(JSON.parse(readFileSync(roadmap, 'utf8')).tasks[0].status, 'IN_PROGRESS');
});
