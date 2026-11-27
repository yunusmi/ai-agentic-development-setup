// Guard behaviour per permission mode (in auto mode an "ask" from a hook is decided by a
// classifier, not a human). In auto/dontAsk/bypassPermissions ask → denial; the exception is editing the harness
// from the main session. Offline: runs guard.mjs as a process with synthetic input.

import "./_fixture.mjs";
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'guard.mjs');
const cwd = os.tmpdir();

function run(tool_name, tool_input, extra = {}) {
  const r = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name, tool_input, cwd, ...extra }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
  });
  if (r.status === 2) return 'deny';
  if (r.status === 0 && r.stdout.includes('"ask"')) return 'ask';
  if (r.status === 0) return 'allow';
  return `exit ${r.status}`;
}

const push = { command: 'git push origin feat/T-1' };
const harnessEdit = { file_path: path.join(cwd, '.claude/hooks/guard.mjs'), old_string: 'a', new_string: 'b' };

describe('ask depends on the mode', () => {
  for (const mode of ['default', 'acceptEdits', 'plan'])
    it(`${mode}: push to a feature branch → ask (a human is asked)`, () => assert.equal(run('Bash', push, { permission_mode: mode }), 'ask'));
  for (const mode of ['auto', 'dontAsk', 'bypassPermissions'])
    it(`${mode}: push to a feature branch → deny (a human is not guaranteed)`, () => assert.equal(run('Bash', push, { permission_mode: mode }), 'deny'));
  it('without permission_mode → ask (older versions)', () => assert.equal(run('Bash', push), 'ask'));
});

describe('harness edits', () => {
  it('auto, main session → ask (exception: the classifier decides)', () =>
    assert.equal(run('Edit', harnessEdit, { permission_mode: 'auto' }), 'ask'));
  it('auto, subagent → deny', () =>
    assert.equal(run('Edit', harnessEdit, { permission_mode: 'auto', agent_id: 'a1', agent_type: 'backend' }), 'deny'));
  it('default, subagent → ask', () =>
    assert.equal(run('Edit', harnessEdit, { permission_mode: 'default', agent_id: 'a1', agent_type: 'backend' }), 'ask'));
});

describe('deny does not depend on the mode', () => {
  for (const mode of ['default', 'auto', 'bypassPermissions'])
    it(`${mode}: push to main → deny`, () => assert.equal(run('Bash', { command: 'git push origin main' }, { permission_mode: mode }), 'deny'));
});
