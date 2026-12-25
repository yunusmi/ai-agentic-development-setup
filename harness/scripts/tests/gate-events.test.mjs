import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'gate.mjs');
const env = { ...process.env };
for (const k of ['HARNESS_CONFIG', 'HARNESS_ALLOW_CONFIG_OVERRIDE', 'GATE_FAKE_RUNNER']) delete env[k];

function repo() {
  const dir = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'gate-ev-'))), 'main');
  mkdirSync(dir);
  const git = (...a) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir }).status, 0, a.join(' '));
  git('init', '-q', '-b', 'development');
  writeFileSync(join(dir, 'README.md'), '#');
  git('add', '-A');
  git('commit', '-qm', 'i');
  git('switch', '-qc', 'feat/T-021-cart');
  const gate = (args, input, extra = {}) => spawnSync(process.execPath, [GATE, ...args], { cwd: dir, encoding: 'utf8', env: { ...env, ...extra }, input: input && JSON.stringify({ cwd: dir, session_id: 's', ...input }) });
  const journal = join(dir, '.claude/state/events.jsonl');
  const events = () => (existsSync(journal) ? readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, gate, events, journal };
}

test('gate.run: result, checks, duration, short fingerprint and task', () => {
  const { dir, gate, events } = repo();
  writeFileSync(join(dir, 'a.mjs'), 'export const a = 1;\n');
  assert.equal(gate(['run']).status, 0);
  writeFileSync(join(dir, 'a.mjs'), 'syntax error (');
  assert.equal(gate(['run']).status, 1);
  const [ok, red] = events();
  const state = JSON.parse(readFileSync(join(dir, '.claude/state/gate.json'), 'utf8'));
  assert.deepEqual([ok.type, ok.ok, ok.task, ok.checks], ['gate.run', true, 'T-021', [{ name: 'node --check a.mjs', ok: true }]]);
  assert.ok(Number.isInteger(ok.durationMs));
  assert.deepEqual([red.ok, red.checks[0].ok, red.fingerprint], [false, false, state.fingerprint.slice(0, 12)]);
  assert.equal(state.fingerprint.length, 64); // the proof itself is not shortened
});

test('skipped checks and fake runs are marked', () => {
  const { dir, gate, events } = repo();
  writeFileSync(join(dir, 'a.mjs'), '1;\n');
  gate(['run'], null, { GATE_FAKE_RUNNER: 'pass' });
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude/harness.config.json'), JSON.stringify({ gate: { manualChecks: [{ name: 'by hand', paths: ['a.mjs'] }] } }));
  gate(['run']);
  assert.equal(events()[0].fake, true);
  assert.ok(events()[1].checks.some((c) => c.name === 'by hand' && c.skipped === true));
});

test('agent.start, gate.block and agent.stop come from the hooks', () => {
  const { dir, gate, events } = repo();
  const who = { agent_id: 'a1', agent_type: 'backend' };
  assert.equal(gate(['subagent-start'], who).status, 0);
  writeFileSync(join(dir, 'a.mjs'), '1;\n');
  assert.equal(gate(['stop-hook'], who).status, 2); // no green gate
  assert.equal(gate(['run']).status, 0);
  assert.equal(gate(['stop-hook'], who).status, 0);
  assert.equal(gate(['stop-hook'], {}).status, 0); // the main session is not an agent
  assert.deepEqual(events().map((e) => [e.type, e.agentType, e.agentId, e.task].join()), ['agent.start,backend,a1,T-021', 'gate.block,backend,a1,T-021', 'gate.run,,,T-021', 'agent.stop,backend,a1,T-021']);
});

test('an escalated stop is marked, a block of the main session is recorded', () => {
  const { dir, gate, events } = repo();
  writeFileSync(join(dir, 'a.mjs'), '1;\n');
  for (const code of [2, 2, 0]) assert.equal(gate(['stop-hook'], {}).status, code);
  for (const code of [2, 2, 0]) assert.equal(gate(['stop-hook'], { agent_id: 'a1' }).status, code);
  assert.deepEqual(events().map((e) => [e.type, e.agentType, !!e.escalated].join()), ['gate.block,main,false', 'gate.block,main,false', 'gate.block,subagent,false', 'gate.block,subagent,false', 'agent.stop,subagent,true']);
});

test('hooks outside a repository create nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-repo-'));
  for (const mode of ['subagent-start', 'stop-hook']) spawnSync(process.execPath, [GATE, mode], { cwd: dir, env, input: JSON.stringify({ cwd: dir, session_id: 's', agent_id: 'r1', agent_type: 'reviewer' }) });
  assert.equal(existsSync(join(dir, '.claude/state/events.jsonl')), false);
});

test('a failing check leaves only its name and result', () => {
  const { dir, gate, events } = repo();
  writeFileSync(join(dir, 'a.mjs'), 'const leaked_source = (');
  gate(['run']);
  assert.deepEqual(events()[0].checks, [{ name: 'node --check a.mjs', ok: false }]);
  assert.ok(!JSON.stringify(events()).includes('leaked_source'));
});

test('an unwritable journal changes neither the result nor the hook decision', () => {
  const { dir, gate, journal } = repo();
  mkdirSync(journal, { recursive: true });
  writeFileSync(join(dir, 'a.mjs'), '1;\n');
  assert.equal(gate(['stop-hook'], { agent_id: 'a1' }).status, 2);
  assert.equal(gate(['run']).status, 0);
  assert.equal(gate(['stop-hook'], { agent_id: 'a1' }).status, 0);
  rmSync(journal, { recursive: true });
});
