// Guard hardening: recursive grep over secrets, dynamic command names, claude.ai connectors.
// Synthetic data in temporary directories only; nothing is executed.

import "./_fixture.mjs";
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../lib/policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(HERE, '..', 'guard.mjs');
const SETTINGS = path.join(HERE, '..', '..', 'settings.json');

let tmp;
let withEnv; // .env at level 1
let deepEnv; // .env at depth 6
let tooDeep; // a tree deeper than the limit, no secrets
let clean;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.posix.join(os.tmpdir(), 'harness-hardening-'))).replaceAll(path.sep, '/');
  withEnv = path.posix.join(tmp, 'with-env');
  deepEnv = path.posix.join(tmp, 'deep-env');
  tooDeep = path.posix.join(tmp, 'too-deep');
  clean = path.posix.join(tmp, 'clean');
  fs.mkdirSync(withEnv);
  fs.writeFileSync(path.posix.join(withEnv, '.env'), 'FAKE=synthetic\n');
  fs.writeFileSync(path.posix.join(withEnv, 'a.txt'), 'x\n');
  const d6 = path.posix.join(deepEnv, 'a', 'b', 'c', 'd', 'e', 'f');
  fs.mkdirSync(d6, { recursive: true });
  fs.writeFileSync(path.posix.join(d6, '.env'), 'FAKE=synthetic\n');
  fs.mkdirSync(path.posix.join(tooDeep, ...'abcdefghij'.split('')), { recursive: true });
  fs.mkdirSync(clean);
  fs.writeFileSync(path.posix.join(clean, 'a.txt'), 'x\n');
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const bash = (command, cwd = clean, extra = {}) =>
  evaluate({ tool_name: 'Bash', tool_input: { command }, cwd, ...extra }, { projectDir: cwd });
const is = (res, decision, rule) => {
  assert.equal(res.decision, decision, `expected ${decision}, got ${res.decision} (${res.rule}: ${res.reason})`);
  if (rule) assert.equal(res.rule, rule);
};

describe('recursive grep over secrets', () => {
  for (const cmd of ['grep -r FAKE .', 'grep -R FAKE .', 'grep -rn FAKE .', 'rg -uu FAKE .', 'rg --no-ignore FAKE .', 'rg -u FAKE .'])
    it(`${cmd} → deny with a hint`, () => {
      const r = bash(cmd, withEnv);
      is(r, 'deny', 'G-SECRET');
      assert.match(r.reason, /--exclude='\.env\*'/);
      assert.match(r.reason, /Grep tool/);
    });
  for (const cmd of ["grep -rn --exclude='.env*' FAKE .", 'grep -rn --exclude=.env FAKE .', "rg -uu -g '!.env' FAKE ."])
    it(`${cmd} → allow (a correct --exclude)`, () => is(bash(cmd, withEnv), 'allow'));
  for (const cmd of ['rg FAKE .', 'rg -n FAKE', 'git grep FAKE', 'grep FAKE a.txt'])
    it(`${cmd} → allow (no -r/-u)`, () => is(bash(cmd, withEnv), 'allow'));
  it('a secret at depth 6 is found → deny', () => is(bash('grep -r FAKE .', deepEnv), 'deny', 'G-SECRET'));
  it('a tree deeper than the scan limit, no secrets → ask', () => is(bash('grep -r FAKE .', tooDeep), 'ask', 'G-SECRET'));
  it('a clean directory → allow', () => is(bash('grep -r FAKE .', clean), 'allow'));
});

describe('dynamic command name', () => {
  for (const cmd of [
    'X=ss; ${X}h host',
    'X=ss; "${X}h" host',
    '$CMD host',
    'env $X host',
    '/usr/bin/s?h host',
    '/usr/bin/ss* host',
    'xargs -I{} {} < list',
    'echo host | xargs -I{} {} x',
    'sudo $CMD',
    'command $CMD',
    'exec $CMD',
    '`echo ssh` host',
    "$'ssh' host",
    '{s,}sh host',
  ])
    it(`${cmd} → ask/deny`, () => {
      const r = bash(cmd);
      assert.notEqual(r.decision, 'allow', `bypass: ${cmd}`);
    });
  it('reason is G-INDIRECT', () => {
    const r = bash('X=ss; ${X}h host');
    is(r, 'ask', 'G-INDIRECT');
    assert.match(r.reason, /dynamically/);
  });
  it('in auto an ask becomes a deny (guard.mjs)', () => {
    const r = spawnSync(process.execPath, [GUARD], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'X=ss; ${X}h host' }, cwd: clean, permission_mode: 'auto' }),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: clean },
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /G-INDIRECT/);
  });
  // normalising quotes/escaping in argv[0]
  for (const cmd of ["s''sh host", '\\ssh host', '"ssh" host', "'ssh' host", "$'\\x73sh' host", "$'ss\\150' host", 'ss""h host'])
    it(`${cmd} → deny G-REMOTE`, () => is(bash(cmd), 'deny', 'G-REMOTE'));
  // arguments with `$` and ordinary commands are not affected
  for (const cmd of [
    'node "$f"',
    'echo $HOME',
    'PATH=/x/bin:$PATH node x.js',
    'pnpm --filter @scope/api test',
    'for f in a b; do node "$f"; done',
    'if [ -f x ]; then echo $HOME; fi',
    '[[ -n "$X" ]] && echo ok',
    'echo "$(date)"',
    'git commit -m "test $X"',
    'FOO=$BAR node x.js',
  ])
    it(`${cmd} → allow`, () => is(bash(cmd), 'allow'));
});

describe('claude.ai connectors', () => {
  const tool = (name, input = {}) => evaluate({ tool_name: name, tool_input: input, cwd: clean }, { projectDir: clean });
  for (const n of [
    'mcp__claude_ai_Gmail__send_message',
    'mcp__claude_ai_Google_Calendar__list_events',
    'mcp__claude_ai_Google_Drive__read_file',
    'mcp__claude_ai_Some_Future_Connector__x',
    'mcp__claude_ai_Claude_Docs__create',
  ])
    it(`${n} → deny G-CONNECTOR`, () => is(tool(n), 'deny', 'G-CONNECTOR'));
  it('deny also in bypass mode via the guard process (exit 2)', () => {
    const r = spawnSync(process.execPath, [GUARD], {
      input: JSON.stringify({ tool_name: 'mcp__claude_ai_Gmail__send_message', tool_input: {}, cwd: clean }),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: clean },
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /G-CONNECTOR/);
  });
  it('mcp__claude-vscode__getDiagnostics → allow', () => is(tool('mcp__claude-vscode__getDiagnostics'), 'allow'));
  it('other MCP → allow', () => is(tool('mcp__other__thing'), 'allow'));
});

describe('settings.json: structure', () => {
  const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  const deny = s.permissions.deny;
  const ask = s.permissions.ask;
  it('deny contains 4 mcp__claude_ai_* rules', () => {
    for (const n of ['Gmail', 'Google_Calendar', 'Google_Drive', 'Claude_Docs'])
      assert.ok(deny.includes(`mcp__claude_ai_${n}`), n);
  });
  it('the PreToolUse matcher includes mcp__', () => {
    const m = s.hooks.PreToolUse[0].matcher;
    assert.match(m, /mcp__/);
    assert.ok(new RegExp(`^(${m})$`).test('mcp__claude_ai_Gmail__send_message'));
    assert.ok(new RegExp(`^(${m})$`).test('Bash'));
  });
  it('disableClaudeAiConnectors is kept', () => assert.equal(s.disableClaudeAiConnectors, true));
  it('deny ∩ ask is empty', () => assert.deepEqual(deny.filter((x) => ask.includes(x)), []));
});

// ---------------------------------------------------------------- round 2

describe('round 2: an xargs replacement string in the command position', () => {
  for (const cmd of ['echo ssh | xargs -I @ @ host', 'echo ssh | xargs -I% % host', 'echo ssh | xargs -J % % host', 'echo ssh | xargs --replace ssh', 'echo ssh | xargs -i {} host', 'echo ssh | xargs -I@ @ host', 'echo ssh | xargs --replace=@ @ host', 'echo ssh | xargs -i@ @ host'])
    it(`${cmd} → ask/deny`, () => assert.notEqual(bash(cmd).decision, 'allow', cmd));
  it('reason is G-INDIRECT', () => is(bash('echo ssh | xargs -I @ @ host'), 'ask', 'G-INDIRECT'));
  for (const cmd of ['ls | xargs -I{} echo {}', 'ls | xargs -I @ echo @', 'ls | xargs -n1 echo', 'ls | xargs -I % cp % /tmp/x'])
    it(`${cmd} → allow`, () => is(bash(cmd), 'allow'));
});

describe("round 2: $'...' in redirect targets", () => {
  it("cat < $'.env' → deny", () => is(bash("cat < $'.env'", withEnv), 'deny', 'G-SECRET'));
  it("cat < $'\\x2eenv' → deny", () => is(bash("cat < $'\\x2eenv'", withEnv), 'deny', 'G-SECRET'));
  it("printf '{}' > $'.claude/settings.json' → ask G-HARNESS", () => is(bash("printf '{}' > $'.claude/settings.json'"), 'ask', 'G-HARNESS'));
  it("cat < $'a.txt' → allow", () => is(bash("cat < $'a.txt'"), 'allow'));
});

describe('round 2: roadmap.json is a harness path', () => {
  const p = '.claude/tasks/roadmap.json';
  for (const cmd of [`echo '{}' > ${p}`, `sed -i s/a/b/ ${p}`, `tee ${p}`, `cp /tmp/x ${p}`, `mv /tmp/x ${p}`])
    it(`${cmd} → ask G-HARNESS`, () => is(bash(cmd), 'ask', 'G-HARNESS'));
  for (const t of ['Edit', 'Write', 'NotebookEdit'])
    it(`${t} roadmap.json → ask G-HARNESS`, () =>
      is(evaluate({ tool_name: t, tool_input: { file_path: path.posix.join(clean, p) }, cwd: clean }, { projectDir: clean }), 'ask', 'G-HARNESS'));
  it('node scripts/harness/tasks.mjs validate → allow', () => is(bash('node scripts/harness/tasks.mjs validate'), 'allow'));
  it('cat roadmap.json → allow', () => is(bash(`cat ${p}`), 'allow'));
  it('settings.json: Edit of roadmap.json is in ask', () => {
    const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
    assert.ok(s.permissions.ask.includes('Edit(**/.claude/tasks/roadmap.json)'));
    assert.deepEqual(s.permissions.deny.filter((x) => s.permissions.ask.includes(x)), []);
  });
});

describe('round 2: grep recursion forms', () => {
  for (const cmd of ['grep -d recurse FAKE .', 'grep --directories=recurse FAKE .', 'grep -drecurse FAKE .', 'grep -nd recurse FAKE .', 'grep --directories recurse FAKE .', 'grep -Rin FAKE .', 'grep -rIn FAKE .', 'egrep -rn FAKE .'])
    it(`${cmd} → deny`, () => is(bash(cmd, withEnv), 'deny', 'G-SECRET'));
  it('grep -d skip FAKE a.txt → allow', () => is(bash('grep -d skip FAKE a.txt', withEnv), 'allow'));
  it('grep -d recurse with --exclude → allow', () => is(bash("grep -d recurse --exclude='.env*' FAKE .", withEnv), 'allow'));
});

describe('round 2: directory scan — skipping heavy directories and early exit', () => {
  let heavy;
  before(() => {
    heavy = path.posix.join(tmp, 'heavy');
    for (const d of ['node_modules', 'build', 'dist', '.gradle', 'Pods', 'DerivedData', 'coverage', '.next', '.turbo', '.claude/worktrees/x'])
      fs.mkdirSync(path.posix.join(heavy, d), { recursive: true });
    for (const d of ['node_modules', 'build', 'dist', 'Pods', '.claude/worktrees/x']) fs.writeFileSync(path.posix.join(heavy, d, '.env'), 'F=1\n');
  });
  it('secrets only in skipped directories → allow', () => is(bash('grep -r FAKE .', heavy), 'allow'));
  it('many secrets — a fast decision (early exit)', () => {
    const many = path.posix.join(tmp, 'many');
    for (let i = 0; i < 200; i += 1) {
      fs.mkdirSync(path.posix.join(many, `d${i}`), { recursive: true });
      fs.writeFileSync(path.posix.join(many, `d${i}`, '.env'), 'F=1\n');
    }
    const t0 = Date.now();
    is(bash('grep -r FAKE .', many), 'deny', 'G-SECRET');
    assert.ok(Date.now() - t0 < 1500);
  });
});
