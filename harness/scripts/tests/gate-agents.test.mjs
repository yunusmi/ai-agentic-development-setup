// gate: subagents in the main checkout, separate block accounting, docs outside the fingerprint.
// A temporary git repo; CLAUDE_PROJECT_DIR points at it (as in the hook).
import { test, before, after } from 'node:test';
process.env.HARNESS_ALLOW_CONFIG_OVERRIDE = '1'; // tests set HARNESS_CONFIG ad hoc (honoured only with this flag)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stopHookDecision, subagentStart, fingerprint } from '../gate.mjs';

let repo;
let prevProject;
const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...a], { cwd: repo, stdio: 'pipe' });

before(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-agents-')));
  g('init');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  g('add', '.');
  g('commit', '-m', 'init');
  prevProject = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = repo;
});
after(() => {
  if (prevProject === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = prevProject;
  fs.rmSync(repo, { recursive: true, force: true });
});

const stop = (extra) => stopHookDecision({ cwd: repo, session_id: 'S', ...extra }).code;

test('subagent in the main checkout: edits made before its start do not block it', () => {
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 2; // edit by the orchestrator\n');
  subagentStart({ agent_id: 'reader', cwd: repo });
  assert.equal(stop({ agent_id: 'reader' }), 0);
});

test('subagent in the main checkout: its own code edit without a gate -> block', () => {
  subagentStart({ agent_id: 'writer', cwd: repo });
  fs.writeFileSync(path.join(repo, 'src', 'b.ts'), 'export const b = 1;\n');
  assert.equal(stop({ agent_id: 'writer' }), 2);
});

test('subagent without a start snapshot (the hook did not fire) -> checked as usual', () => {
  assert.equal(stop({ agent_id: 'no-snapshot' }), 2);
});

test('subagent blocks do not spend the limit of the main session', () => {
  for (let i = 0; i < 6; i += 1) stop({ agent_id: 'spender' });
  assert.equal(stop({}), 2, 'the main session is still blocked');
});

test('a docs edit does not change the fingerprint', () => {
  const code = ['src/a.ts'];
  assert.equal(fingerprint(repo, code), fingerprint(repo, [...code, 'docs/x.md', 'README.md']));
});
