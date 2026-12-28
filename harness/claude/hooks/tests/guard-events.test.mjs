// The guard writes deny/ask decisions and heartbeats to the event journal; the journal never changes a decision.
import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOKS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(HOOKS, 'guard.mjs');
const env = { ...process.env };
delete env.HARNESS_CONFIG;
let main, wt;
const git = (cwd, ...a) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd }).status, 0);
const call = (command, extra = {}) => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: main, ...extra });
const run = (stdin, guard = GUARD) => spawnSync(process.execPath, [guard], { input: stdin, encoding: 'utf8', env: { ...env, CLAUDE_PROJECT_DIR: main } });
const journal = () => path.join(main, '.claude/state/events.jsonl');
const events = (type) => (fs.existsSync(journal()) ? fs.readFileSync(journal(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((e) => !type || e.type === type);

before(() => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-events-')));
  main = path.join(base, 'main');
  wt = path.join(base, 'wt');
  fs.mkdirSync(main);
  git(main, 'init', '-q');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'i');
  git(main, 'worktree', 'add', '-q', '-b', 'feat/T-021-cart', wt);
});
beforeEach(() => fs.rmSync(path.join(main, '.claude/state'), { recursive: true, force: true }));

describe('guard.decision', () => {
  it('deny and ask are recorded, allow is not', () => {
    assert.equal(run(call('git status')).status, 0);
    assert.equal(events().length, 0);
    assert.equal(run(call('cat .env', { cwd: wt, agent_id: 'a1', agent_type: 'backend' })).status, 2);
    const ask = run(call('git push origin feat/x'));
    assert.equal(JSON.parse(ask.stdout).hookSpecificOutput.permissionDecision, 'ask');
    const [d, a] = events('guard.decision');
    assert.deepEqual([d.decision, d.rule, d.tool, d.summary, d.agentType, d.agentId, d.task], ['deny', 'G-SECRET', 'Bash', 'cat .env', 'backend', 'a1', 'T-021']);
    assert.deepEqual([a.decision, a.rule, a.agentType, 'task' in a], ['ask', 'G-PUSH', 'main', false]);
  });
  it('an ask turned into a denial by the permission mode is recorded as deny', () => {
    assert.equal(run(call('git push origin feat/x', { permission_mode: 'dontAsk' })).status, 2);
    assert.deepEqual(events('guard.decision').map((e) => e.decision), ['deny']);
  });
  it('secrets and heredoc bodies never reach the journal', () => {
    run(call('API_TOKEN=S3cr3tValue ssh host'));
    run(call('ssh host <<EOF\nfile body S3cr3tValue\nEOF'));
    run(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(main, '.env'), content: 'S3cr3tValue' }, cwd: main }));
    assert.equal(events('guard.decision').length, 3);
    assert.doesNotMatch(fs.readFileSync(journal(), 'utf8'), /S3cr3tValue|file body/);
  });
  it('unlabelled content of a secret file never reaches the journal, the file name does', () => {
    const S = 'S3cr3tValue';
    const commands = [`echo "${S}" > .env`, `printf ${S} >> .env`, `cat .env <<< ${S}`, `sed -i "s/old/${S}/" .env`, `X=1 tee config/.env.local <<< "${S}"`, `${S} .env`.replace(S, `"${S}" .env; cat`)];
    for (const c of commands) assert.equal(run(call(c)).status, 2, c);
    run(JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: S, path: '.env' }, cwd: main }));
    run(call(`echo ${S}; git push origin feat/x`));
    const list = events('guard.decision');
    assert.equal(list.length, commands.length + 2);
    assert.doesNotMatch(fs.readFileSync(journal(), 'utf8'), /S3cr3t/);
    for (const e of list.slice(0, -1)) assert.match(e.summary, /\.env/, JSON.stringify(e));
    assert.match(list.at(-1).summary, /git push origin feat\/x/);
  });
  it('quoted and printed text never reaches the journal, whatever rule wins', () => {
    const S = 'S3cr3tValue';
    const commands = [
      `git push --force origin main && sed -i "s/old/${S}/" .env`, `git push --force origin main && sed -i s/old/${S}/ .env`,
      `git push --force origin main; echo "a;${S}" > .env`, `echo "a; ${S}" | git push origin feat/x`, `echo "a & ${S}" | git push origin feat/x`,
      `echo "a > ${S}" | git push origin feat/x`, `echo a\\;${S} | git push origin feat/x`, `bash -c "echo ${S}; git push origin feat/x"`,
      `/bin/echo ${S}; git push origin feat/x`, `'echo' ${S}; git push origin feat/x`, `FOO="a ${S} b" cat .env`, `echo "a;${S}.key" > .env`,
      `echo $'it\\'s ${S}' | git push origin feat/x`, `git push --force origin main; sed -i s/old/${S}/ \\\n .env`,
    ];
    for (const c of commands) run(call(c));
    run(call('git push --force origin main; Set-Content .env "C:\\" ' + S + ' "x"', { tool_name: 'PowerShell' }));
    const list = events('guard.decision');
    assert.equal(list.length, commands.length + 1);
    for (const [i, e] of list.entries()) assert.doesNotMatch(JSON.stringify(e), /S3cr3t/, commands[i]);
  });
  it('names of secret files stay visible, also in quotes', () => {
    for (const [c, want] of [['cat ".env"', 'cat .env'], ['cat config/.env.local', 'cat config/.env.local'], ['docker run --env-file=.env x', 'docker .env']]) { run(call(c)); assert.equal(events('guard.decision').at(-1)?.summary, want); }
  });
  it('a long command does not slow the guard down', () => {
    const src = fs.readFileSync(GUARD, 'utf8');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-summary-')), 's.mjs');
    fs.writeFileSync(f, src.slice(src.indexOf('const SECRET_FILE'), src.indexOf('function who()')) + 'export { summaryOf };');
    return import(pathToFileURL(f)).then(({ summaryOf }) => {
      const long = ['cat .env ' + ('a'.repeat(80) + '/').repeat(50), 'cat .env ' + '-/'.repeat(2000), '"'.repeat(4000), 'echo '.repeat(800), ' echo'.repeat(800) + '\\', 'x'.repeat(5e6), '.env.key'.repeat(500)];
      for (const command of long) {
        const t = Array.from({ length: 5 }, () => { const t0 = performance.now(); summaryOf({ tool_name: 'Bash', tool_input: { command } }, 'G-SECRET'); return performance.now() - t0; });
        assert.ok(Math.min(...t) < 10, `${command.slice(0, 20)} ${t}`);
      }
    });
  });
  it('invalid input is still a denial', () => {
    assert.equal(run('{broken').status, 2);
    assert.equal(events('guard.decision')[0].rule, 'G-FAIL');
  });
});

describe('agent.heartbeat', () => {
  const sub = (id) => call('git status', { cwd: wt, agent_id: id, agent_type: 'backend' });
  it('at most once in 30 s per agent, also for parallel calls; never for the main session', async () => {
    run(call('git status'));
    await Promise.all(Array.from({ length: 6 }, () => new Promise((done) => {
      const p = spawn(process.execPath, [GUARD], { env: { ...env, CLAUDE_PROJECT_DIR: main }, stdio: ['pipe', 'ignore', 'ignore'] });
      p.on('close', done);
      p.stdin.end(sub('a1'));
    })));
    run(sub('a2'));
    assert.deepEqual(events('agent.heartbeat').map((e) => [e.agentId, e.agentType, e.task]), [['a1', 'backend', 'T-021'], ['a2', 'backend', 'T-021']]);
    const age = (s) => { const t = new Date(Date.now() - s * 1000); fs.utimesSync(path.join(main, '.claude/state/heartbeat/a1'), t, t); };
    age(20);
    run(sub('a1'));
    assert.equal(events('agent.heartbeat').length, 2);
    age(31);
    run(sub('a1'));
    assert.equal(events('agent.heartbeat').length, 3);
  });
});

describe('the journal never influences the guard', () => {
  it('an unwritable journal: same decisions', () => {
    fs.mkdirSync(journal(), { recursive: true }); // a directory in place of the file
    fs.writeFileSync(path.join(main, '.claude/state/heartbeat'), ''); // a file in place of the directory
    const id = { agent_id: 'a1', agent_type: 'backend' };
    assert.equal(run(call('cat .env', id)).status, 2);
    assert.equal(run(call('git status', id)).status, 0);
    assert.match(run(call('git push origin feat/x', id)).stdout, /"ask"/);
  });
  it('a missing or broken event-log.mjs: same decisions', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-copy-'));
    fs.cpSync(path.join(HOOKS, 'lib'), path.join(copy, 'lib'), { recursive: true });
    fs.copyFileSync(GUARD, path.join(copy, 'guard.mjs'));
    fs.writeFileSync(path.join(copy, 'package.json'), '{"type":"module"}');
    for (const broken of ['syntax error (', null]) {
      const f = path.join(copy, 'lib/event-log.mjs');
      if (broken) fs.writeFileSync(f, broken); else fs.rmSync(f);
      const g = path.join(copy, 'guard.mjs');
      assert.equal(run(call('cat .env'), g).status, 2);
      assert.equal(run(call('git status', { agent_id: 'a1' }), g).status, 0);
      assert.match(run(call('git push origin feat/x'), g).stdout, /"ask"/);
    }
  });
  it('writing one record takes less than 20 ms', async () => {
    const m = await import('../lib/event-log.mjs');
    const t = [];
    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      m.taskOfBranch(m.gitInfo(wt)?.branch);
      m.appendEvent(main, { type: 'guard.decision', decision: 'deny', rule: 'G-SECRET', summary: 'cat .env '.repeat(40) });
      t.push(performance.now() - t0);
    }
    t.sort((a, b) => a - b);
    assert.ok(t[0] < 20, `${t[0]} ms`); // the best run: a loaded machine slows the others down
  });
});
