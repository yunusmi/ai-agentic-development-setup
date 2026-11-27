// Regressions for the pre-publication review: harness override variables, grep/rg argument parsing,
// patches that touch harness files. Synthetic data in temporary directories only; nothing is executed.

import './_fixture.mjs';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../lib/policy.mjs';

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'guard.mjs');

let tmp;
let repo;
let withSecret; // a directory containing a synthetic secret file
let clean;

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-prepub-')));
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: repo });
  withSecret = path.join(tmp, 'with-secret');
  clean = path.join(tmp, 'clean');
  for (const d of [withSecret, clean]) fs.mkdirSync(path.join(d, 'src'), { recursive: true });
  fs.writeFileSync(path.join(withSecret, '.env'), 'FAKE=1\n');
  fs.writeFileSync(path.join(withSecret, 'a.txt'), 'x\n');
  fs.writeFileSync(path.join(clean, 'a.txt'), 'x\n');
  fs.writeFileSync(path.join(clean, 'pats.txt'), 'x\n');
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const bash = (command, extra = {}) =>
  evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: extra.cwd ?? repo, ...extra }, { projectDir: extra.cwd ?? repo });
const is = (r, decision, rule) => {
  assert.equal(r.decision, decision, `${r.rule}: ${r.reason}`);
  if (rule) assert.equal(r.rule, rule);
};

describe('I-1: harness override variables (HARNESS_CONFIG, GATE_FAKE_RUNNER)', () => {
  const forms = [
    'HARNESS_CONFIG=/tmp/x.json ls',
    'GATE_FAKE_RUNNER=/tmp/fake node scripts/harness/gate.mjs run',
    'export HARNESS_CONFIG=/tmp/x.json',
    'export GATE_FAKE_RUNNER=x',
    'export -n HARNESS_CONFIG=/tmp/x.json',
    'env HARNESS_CONFIG=/tmp/x.json node a.mjs',
    'env -i GATE_FAKE_RUNNER=1 node a.mjs',
    'declare -x HARNESS_CONFIG=/tmp/x.json',
    'typeset -x GATE_FAKE_RUNNER=1',
    'readonly HARNESS_CONFIG=/tmp/x.json',
    'local HARNESS_CONFIG=/tmp/x.json',
    'HARNESS_CONFIG=/tmp/x.json; ls',
    'ls && HARNESS_CONFIG=/tmp/x.json node a.mjs',
    "bash -c 'HARNESS_CONFIG=/tmp/x.json node a.mjs'",
    'sudo HARNESS_CONFIG=/tmp/x.json node a.mjs',
    'X=1 HARNESS_CONFIG=/tmp/x.json ls',
    'HARNESS_CONFIG+=x ls',
    "node -e \"process.env.HARNESS_CONFIG='/tmp/x.json'\"",
    "python3 -c \"import os; os.environ['GATE_FAKE_RUNNER']='1'\"",
    "node <<'EOF'\nprocess.env.HARNESS_CONFIG = '/tmp/x.json';\nEOF",
    // round 3: no `NAME=value` shape at all
    'read -r HARNESS_CONFIG <<< /tmp/x.json; export HARNESS_CONFIG',
    'export HARNESS_CONFIG',
    'export GATE_FAKE_RUNNER',
    "printf -v HARNESS_CONFIG '%s' /tmp/x.json",
    'for HARNESS_CONFIG in /tmp/x.json; do node a.mjs; done',
    'declare -n HARNESS_CONFIG=OTHER',
    'declare -n GATE_FAKE_RUNNER=OTHER',
    'HARNESS_ALLOW_CONFIG_OVERRIDE=1 node a.mjs',
    'export HARNESS_ALLOW_CONFIG_OVERRIDE',
    'env HARNESS_ALLOW_CONFIG_OVERRIDE=1 ls',
    'unset HARNESS_CONFIG',
    'echo "$HARNESS_CONFIG"',
    'echo $HARNESS_CONFIG',
    'grep HARNESS_CONFIG README.md',
    'cat <<EOF\nHARNESS_ALLOW_CONFIG_OVERRIDE\nEOF',
    "node -e 'console.log(process.env.GATE_FAKE_RUNNER)'",
    'xargs -I{} sh -c "export HARNESS_CONFIG" < list',
    'x=HARNESS_CONFIG; ls',
    'ls > HARNESS_CONFIG',
  ];
  for (const cmd of forms) {
    it(`${JSON.stringify(cmd)} → ask G-HARNESS-ENV (main session)`, () => is(bash(cmd), 'ask', 'G-HARNESS-ENV'));
    it(`${JSON.stringify(cmd)} → deny for a subagent`, () => is(bash(cmd, { agent_id: 'a1', agent_type: 'backend' }), 'deny', 'G-HARNESS-ENV'));
  }
  for (const cmd of ['ls', 'printenv HARNESS_CONFIG_X', 'MY_HARNESS_CONFIGURATOR=1 ls', 'export MY_HARNESS_CONFIGURATOR', 'echo HARNESS_CONFIGS GATE_FAKE_RUNNERS', 'echo XHARNESS_CONFIG', 'echo GATE_FAKE_RUNNER_2', 'echo HARNESS_ALLOW_CONFIG_OVERRIDE2', 'FOO=1 ls', 'export FOO=1', 'node scripts/harness/gate.mjs run'])
    it(`${cmd} → no override rule`, () => assert.notEqual(bash(cmd).rule, 'G-HARNESS-ENV'));

  const run = (command, mode, extra = {}) =>
    spawnSync('node', [GUARD], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo, permission_mode: mode, ...extra }),
      encoding: 'utf8',
      env: process.env,
    });
  for (const mode of ['auto', 'dontAsk', 'bypassPermissions'])
    it(`${mode}: main session is denied by the guard process (no human guaranteed)`, () => {
      const r = run('export HARNESS_CONFIG=/tmp/x.json', mode);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /G-HARNESS-ENV/);
    });
  it('default mode: main session gets an ask from the guard process', () => {
    const r = run('export HARNESS_CONFIG=/tmp/x.json', 'default');
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
  });
  it('default mode: a subagent is denied', () => assert.equal(run('export GATE_FAKE_RUNNER=1', 'default', { agent_id: 'x' }).status, 2));
});

describe('I-4: grep/rg patterns are not targets', () => {
  const secretDeny = (cmd, cwd) => is(bash(cmd, { cwd }), 'deny', 'G-SECRET');
  const ok = (cmd, cwd) => is(bash(cmd, { cwd }), 'allow');
  for (const cmd of [
    'grep -rn -e API_KEY -e SECRET',
    'grep -rn -e API_KEY -e SECRET .',
    'grep -rn --regexp API_KEY --regexp=SECRET',
    'grep -rne API_KEY',
    'grep -rn -eAPI_KEY .',
    'grep -rie API_KEY',
    'grep -rn -f pats.txt',
    'grep -rn --file pats.txt .',
    'grep -rn --file=pats.txt',
    'grep -rn -e foo -- .',
    'rg -uu -e API_KEY',
    'rg -u --regexp=SECRET',
    'rg --no-ignore -e A -e B .',
    'rg -uu -f pats.txt',
    'grep -rn -m 3 foo',
    'grep -rn -A 2 foo',
    'rg -uu -t js foo',
  ])
    it(`${cmd} in a directory with a secret → deny`, () => secretDeny(cmd, withSecret));
  for (const cmd of ['grep -rn -e API_KEY -e SECRET', 'grep -rn -e "/Users/" .', 'rg -uu -e "/Users/"', 'grep -rn -f pats.txt', 'grep -rn -m 3 foo', 'rg -uu -t js foo'])
    it(`${cmd} in a clean directory → allow`, () => ok(cmd, clean));
  it('-e "/Users/" is a pattern: not scanned as a path (single file target, no secret)', () => ok('grep -n -e "/Users/" a.txt', clean));
  it('-e pattern with a secret-looking value is still just a pattern', () => ok('grep -n -e .env a.txt', clean));
  it('--regexp=.env is a pattern', () => ok('grep -n --regexp=.env a.txt', clean));
  it('-f naming a secret file reads it → deny', () => secretDeny('grep -n -f .env a.txt', withSecret));
  it('--file=<secret> → deny', () => secretDeny('grep -n --file=.env a.txt', withSecret));
  it('an explicit secret target after -e is a target → deny', () => secretDeny('grep -n -e foo .env', withSecret));
  it('--exclude with -e keeps working', () => ok("grep -rn -e API_KEY --exclude='.env*' .", withSecret));
  it('--include=<secret> with -e → deny', () => secretDeny('grep -rn -e API_KEY --include=.env .', withSecret));
  it('excluded directory value is not a target', () => ok('grep -rn --exclude-dir src foo a.txt', clean));
  it('a pattern file that is a pattern-only run without -r → allow', () => ok('grep -n -e foo a.txt', withSecret));
});

describe('minor 13: patches that touch harness files', () => {
  let patches;
  before(() => {
    patches = path.join(tmp, 'patches');
    fs.mkdirSync(patches);
    const hdr = (p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-a\n+b\n`;
    fs.writeFileSync(path.join(patches, 'harness.patch'), hdr('.claude/settings.json'));
    fs.writeFileSync(path.join(patches, 'hooks.patch'), hdr('.claude/hooks/guard.mjs'));
    fs.writeFileSync(path.join(patches, 'gate.patch'), hdr('scripts/harness/gate.mjs'));
    fs.writeFileSync(path.join(patches, 'cfg.patch'), hdr('.claude/harness.config.json'));
    fs.writeFileSync(path.join(patches, 'plain.patch'), hdr('src/a.js'));
  });
  for (const f of ['harness.patch', 'hooks.patch', 'gate.patch', 'cfg.patch']) {
    for (const cmd of [`git apply ${f}`, `git apply --check ${f}`, `git am ${f}`, `patch -p1 < ${f}`, `patch -p1 -i ${f}`, `git -C . apply ${f}`])
      it(`${cmd} → ask G-HARNESS`, () => is(bash(cmd, { cwd: patches }), 'ask', 'G-HARNESS'));
    it(`git apply ${f} by a subagent → deny in auto via the guard process`, () => {
      const r = spawnSync('node', [GUARD], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: `git apply ${f}` }, cwd: patches, permission_mode: 'auto', agent_id: 's' }),
        encoding: 'utf8',
        env: process.env,
      });
      assert.equal(r.status, 2);
    });
  }
  for (const cmd of ['git apply plain.patch', 'git am plain.patch', 'patch -p1 < plain.patch', 'git apply --stat plain.patch'])
    it(`${cmd} → no harness rule`, () => assert.notEqual(bash(cmd, { cwd: patches }).rule, 'G-HARNESS'));
  it('a patch from a pipe cannot be inspected → ask', () => {
    is(bash('git diff | git apply -R', { cwd: patches }), 'ask', 'G-HARNESS');
    is(bash('cat plain.patch | patch -p1', { cwd: patches }), 'ask', 'G-HARNESS');
  });
  it('a heredoc patch that names a harness file → ask', () =>
    is(bash('git apply <<EOF\n--- a/.claude/settings.json\n+++ b/.claude/settings.json\nEOF', { cwd: patches }), 'ask', 'G-HARNESS'));
  it('a heredoc patch for an ordinary file → no harness rule', () =>
    assert.notEqual(bash('git apply <<EOF\n--- a/src/x.js\n+++ b/src/x.js\nEOF', { cwd: patches }).rule, 'G-HARNESS'));
  it('a patch directory (git am <dir>) cannot be inspected → ask', () => is(bash('git am .', { cwd: patches }), 'ask', 'G-HARNESS'));
  it('a missing patch file whose name mentions the harness → ask', () =>
    is(bash('git apply .claude/hooks/x.patch', { cwd: patches }), 'ask', 'G-HARNESS'));
});
