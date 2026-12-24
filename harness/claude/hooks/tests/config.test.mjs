// Tests of the guard config loading (lib/config.mjs) and of how config values change guard decisions.
// Every case writes its own config into a temp directory; nothing is executed besides the guard process.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, DEFAULTS, merge, resolveConfigPath } from '../lib/config.mjs';
import { evaluate, isSecretPath } from '../lib/policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(HERE, '..', 'guard.mjs');

let tmp;
let repo;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.posix.join(os.tmpdir(), 'guard-config-'))).replaceAll(path.sep, '/');
  repo = path.posix.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...a], { cwd: repo, stdio: 'ignore' });
  git('init');
  fs.writeFileSync(path.posix.join(repo, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '-m', 'init');
  git('branch', 'trunk');
  git('branch', 'feat/x');
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
function writeConfig(obj, raw) {
  const p = path.posix.join(tmp, `cfg-${n++}.json`);
  fs.writeFileSync(p, raw ?? JSON.stringify(obj));
  return p;
}

/** Runs guard.mjs as a process with the given HARNESS_CONFIG (or none) and returns { status, stderr, stdout }. */
function runGuard(command, cfgPath, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.HARNESS_CONFIG;
  delete env.CLAUDE_PROJECT_DIR;
  if (cfgPath) env.HARNESS_CONFIG = cfgPath;
  Object.assign(env, extraEnv);
  if (cfgPath === null) delete env.HARNESS_CONFIG;
  return spawnSync('node', [GUARD], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo }),
    encoding: 'utf8',
    env,
  });
}
const verdict = (r) => (r.status === 2 ? 'deny' : r.stdout.includes('"ask"') ? 'ask' : 'allow');

describe('config loading', () => {
  it('missing project file (no HARNESS_CONFIG) → defaults', () => {
    const proj = path.posix.join(tmp, 'proj-empty');
    fs.mkdirSync(proj, { recursive: true });
    const { config, source } = loadConfig({ projectDir: proj, env: {} });
    assert.equal(source, null);
    assert.deepEqual(config, merge({}));
    assert.deepEqual(config.git.protectedBranches, DEFAULTS.git.protectedBranches);
  });
  it('HARNESS_CONFIG set but file missing → throws (never a silent fallback)', () =>
    assert.throws(() => loadConfig({ env: { HARNESS_CONFIG: path.posix.join(tmp, 'nope.json') } }), /nope\.json/));
  it('HARNESS_CONFIG set but unreadable (a directory) → throws', () => assert.throws(() => loadConfig({ env: { HARNESS_CONFIG: tmp } })));
  it('HARNESS_CONFIG relative → throws', () => assert.throws(() => loadConfig({ env: { HARNESS_CONFIG: 'harness.config.json' } }), /absolute/));
  it('HARNESS_CONFIG set but empty → throws', () => assert.throws(() => loadConfig({ env: { HARNESS_CONFIG: '' } })));
  it('a missing HARNESS_CONFIG is not rescued by a valid project file', () => {
    const proj = path.posix.join(tmp, 'proj-b');
    fs.mkdirSync(path.posix.join(proj, '.claude'), { recursive: true });
    fs.writeFileSync(path.posix.join(proj, '.claude', 'harness.config.json'), '{}');
    assert.throws(() => loadConfig({ projectDir: proj, env: { HARNESS_CONFIG: path.posix.join(tmp, 'nope.json') } }));
  });
  it('no env and no project dir → defaults', () => assert.equal(loadConfig({ env: {} }).source, null));
  it('HARNESS_CONFIG wins over the project file', () => {
    const proj = path.posix.join(tmp, 'proj-a');
    fs.mkdirSync(path.posix.join(proj, '.claude'), { recursive: true });
    fs.writeFileSync(path.posix.join(proj, '.claude', 'harness.config.json'), JSON.stringify({ git: { protectedBranches: ['a'] } }));
    const explicit = writeConfig({ git: { protectedBranches: ['b'] } });
    assert.deepEqual(loadConfig({ projectDir: proj, env: { HARNESS_CONFIG: explicit } }).config.git.protectedBranches, ['b']);
    assert.deepEqual(loadConfig({ projectDir: proj, env: {} }).config.git.protectedBranches, ['a']);
  });
  it('project file path is <root>/.claude/harness.config.json', () =>
    assert.equal(resolveConfigPath({ projectDir: '/x/y', env: {} }), path.join('/x/y', '.claude', 'harness.config.json')));
  it('values deep-merge over defaults; arrays replace', () => {
    const { config } = loadConfig({ env: { HARNESS_CONFIG: writeConfig({ git: { protectedBranches: ['trunk'] }, docker: { protectSharedContainers: false } }) } });
    assert.deepEqual(config.git.protectedBranches, ['trunk']);
    assert.equal(config.git.integrationBranch, DEFAULTS.git.integrationBranch);
    assert.equal(config.docker.protectSharedContainers, false);
    assert.deepEqual(config.production.composeFiles, DEFAULTS.production.composeFiles);
  });
  it('unknown sections/keys ($comment, project, gate) are ignored', () => {
    const { config } = loadConfig({ env: { HARNESS_CONFIG: writeConfig({ $comment: 'x', project: { name: 'p' }, gate: { x: 1 } }) } });
    assert.deepEqual(config, merge({}));
  });
  for (const [name, bad] of [
    ['invalid JSON', '{ nope'],
    ['root is an array', '[]'],
    ['section is not an object', '{"git": 5}'],
    ['protectedBranches is a string', '{"git": {"protectedBranches": "main"}}'],
    ['array with a non-string', '{"production": {"hosts": [1]}}'],
    ['empty string in array', '{"production": {"hosts": [""]}}'],
    ['protectSharedContainers is a string', '{"docker": {"protectSharedContainers": "yes"}}'],
    ['reviewerType is a number', '{"agents": {"reviewerType": 3}}'],
  ])
    it(`${name} → loadConfig throws`, () => assert.throws(() => loadConfig({ env: { HARNESS_CONFIG: writeConfig(null, bad) } })));
  it('evaluate() propagates a config error (the guard turns it into G-FAIL)', () => {
    process.env.HARNESS_CONFIG = writeConfig(null, '{ nope');
    try {
      assert.throws(() => evaluate({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: repo }, { projectDir: repo }));
    } finally {
      delete process.env.HARNESS_CONFIG;
    }
  });
});

describe('guard process and config errors (fail-closed)', () => {
  it('invalid JSON config → deny with [G-FAIL]', () => {
    const r = runGuard('ls', writeConfig(null, '{ nope'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /\[G-FAIL\]/);
  });
  it('wrong types → deny with [G-FAIL] even for a harmless command', () => {
    const r = runGuard('echo hi', writeConfig({ git: { protectedBranches: 'main' } }));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /\[G-FAIL\]/);
  });
  it('HARNESS_CONFIG pointing to a missing file → deny with [G-FAIL] (fail-closed)', () => {
    const r = runGuard('ls', path.posix.join(tmp, 'absent.json'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /\[G-FAIL\]/);
  });
  it('HARNESS_CONFIG relative or empty → deny with [G-FAIL]', () => {
    for (const v of ['relative.json', '']) {
      const r = runGuard('ls', undefined, { HARNESS_CONFIG: v });
      assert.equal(r.status, 2, JSON.stringify(v));
      assert.match(r.stderr, /\[G-FAIL\]/);
    }
  });
  it('no HARNESS_CONFIG and no project file → defaults (allow ls, deny push to main)', () => {
    const proj = path.posix.join(tmp, 'proj-empty2');
    fs.mkdirSync(proj, { recursive: true });
    assert.equal(verdict(runGuard('ls', null, { CLAUDE_PROJECT_DIR: proj })), 'allow');
    assert.equal(verdict(runGuard('git push origin main', null, { CLAUDE_PROJECT_DIR: proj })), 'deny');
  });
  it('valid config → decisions apply', () => assert.equal(verdict(runGuard('ls', writeConfig({}))), 'allow'));
});

const withCfg = (cfg, command, extra = {}) =>
  evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: repo, ...extra }, { projectDir: repo, config: merge(cfg) });

describe('git.protectedBranches', () => {
  it('defaults protect main/master/release/*', () => {
    for (const b of ['main', 'master', 'release/1.0'])
      assert.equal(withCfg({}, `git push origin HEAD:${b}`).decision, 'deny', b);
  });
  it('custom list: trunk is denied, main becomes an ordinary push (ask)', () => {
    const cfg = { git: { protectedBranches: ['trunk', 'rel-*'] } };
    assert.equal(withCfg(cfg, 'git push origin HEAD:trunk').rule, 'G-PUSH-PROT');
    assert.equal(withCfg(cfg, 'git push origin HEAD:rel-2').decision, 'deny');
    const r = withCfg(cfg, 'git push origin HEAD:main');
    assert.equal(r.decision, 'ask');
    assert.equal(r.rule, 'G-PUSH');
  });
  it('a glob matches nested names (release/* covers release/1/x)', () =>
    assert.equal(withCfg({}, 'git push origin HEAD:release/1/x').decision, 'deny'));
  it('empty list → no protected branches; force-push stays denied', () => {
    assert.equal(withCfg({ git: { protectedBranches: [] } }, 'git push origin HEAD:main').decision, 'ask');
    assert.equal(withCfg({ git: { protectedBranches: [] } }, 'git push --force origin feat/x').decision, 'deny');
  });
  it('integrationBranch cannot be deleted', () => {
    const cfg = { git: { integrationBranch: 'trunk' } };
    assert.equal(withCfg(cfg, 'git push origin --delete trunk').decision, 'deny');
    assert.equal(withCfg(cfg, 'git push origin --delete feat/x').decision, 'ask');
  });
});

describe('production.hosts (G-PROD-HTTP)', () => {
  const cfg = { production: { hosts: ['*.corp.test', 'api.other.test'] } };
  it('mutating request to a configured host → ask', () => {
    for (const c of ['curl -X POST https://svc.corp.test/x', 'curl -d a=b https://corp.test/x', 'curl -X DELETE https://api.other.test/y'])
      assert.equal(withCfg(cfg, c).rule, 'G-PROD-HTTP', c);
  });
  it('GET and other hosts → allow', () => {
    for (const c of ['curl https://svc.corp.test/x', 'curl -X POST https://example.org/x', 'curl -X POST https://notcorp.test/x', 'curl -X POST https://x.api.other.test/y'])
      assert.equal(withCfg(cfg, c).decision, 'allow', c);
  });
  it('empty hosts → the rule is inactive', () => assert.equal(withCfg({}, 'curl -X POST https://svc.corp.test/x').decision, 'allow'));
});

describe('production lists (G-PROD)', () => {
  const cfg = {
    production: { containers: ['acme-db'], networks: ['acme-net'], serverPaths: ['/srv/acme'], composeFiles: ['stack.prod.yml'], envMarkers: ['STAGE=live'] },
  };
  it('configured container/network/path/compose file → deny', () => {
    for (const c of ['docker exec acme-db psql -U x', 'docker run --network acme-net alpine', 'cd /srv/acme && git pull', 'docker compose -f stack.prod.yml up -d'])
      assert.equal(withCfg(cfg, c).rule, 'G-PROD', c);
  });
  it('env marker + db command → deny; marker alone → allow', () => {
    assert.equal(withCfg(cfg, 'STAGE=live pnpm db:migrate').rule, 'G-PROD');
    assert.equal(withCfg(cfg, 'STAGE=live pnpm build').decision, 'allow');
    assert.equal(withCfg(cfg, 'NODE_ENV=production pnpm db:migrate').decision, 'allow');
  });
  it('viewing a configured file is not a production operation', () => assert.equal(withCfg(cfg, 'cat stack.prod.yml').decision, 'allow'));
  it('empty lists → those rules are inactive (only the built-in compose default stays)', () => {
    const empty = { production: { containers: [], networks: [], serverPaths: [], envMarkers: [] } };
    for (const c of ['docker exec acme-db psql -U x', 'cd /srv/acme && ls', 'NODE_ENV=production pnpm db:migrate'])
      assert.equal(withCfg(empty, c).decision === 'deny' && withCfg(empty, c).rule === 'G-PROD', false, c);
    assert.equal(withCfg(empty, 'docker compose -f docker-compose.production.yml up -d').rule, 'G-PROD');
  });
  it('psql to a non-local host stays denied without any config', () => assert.equal(withCfg({}, 'psql -h db.remote.test -U x').rule, 'G-PROD'));
});

describe('docker.protectSharedContainers / sharedContainerPrefixes', () => {
  it('enabled by default: compose down and stopping a non-test container are denied', () => {
    assert.equal(withCfg({}, 'docker compose down').rule, 'G-SHARED-DOCKER');
    assert.equal(withCfg({}, 'docker stop some-db').rule, 'G-SHARED-DOCKER');
    assert.equal(withCfg({}, 'docker system prune -af').rule, 'G-SHARED-DOCKER');
  });
  it('disabled: those rules are inactive; test containers are fine either way', () => {
    const cfg = { docker: { protectSharedContainers: false } };
    for (const c of ['docker compose down', 'docker stop some-db', 'docker system prune -af', 'pnpm docker:down'])
      assert.equal(withCfg(cfg, c).decision, 'allow', c);
    assert.equal(withCfg({}, 'docker stop my-e2e-db').decision, 'allow');
  });
  it('a configured prefix is denied even when the name looks like a test container', () => {
    const cfg = { docker: { sharedContainerPrefixes: ['acme-'] } };
    assert.equal(withCfg(cfg, 'docker stop acme-e2e-db').rule, 'G-SHARED-DOCKER');
    assert.equal(withCfg({ docker: { protectSharedContainers: false, sharedContainerPrefixes: ['acme-'] } }, 'docker rm acme-redis').rule, 'G-SHARED-DOCKER');
    assert.equal(withCfg({}, 'docker stop acme-e2e-db').decision, 'allow');
  });
});

describe('agents.reviewerType (G-REVIEWER)', () => {
  const asType = (cfg, type, command) => withCfg(cfg, command, { agent_id: 'a1', agent_type: type });
  it('the default type is read-only', () => assert.equal(asType({}, 'reviewer', 'touch f').rule, 'G-REVIEWER'));
  it('a plugin-prefixed type matches too', () => assert.equal(asType({}, 'team:reviewer', 'touch f').rule, 'G-REVIEWER'));
  it('a custom type is read-only and the default type no longer is', () => {
    const cfg = { agents: { reviewerType: 'auditor' } };
    assert.equal(asType(cfg, 'auditor', 'touch f').rule, 'G-REVIEWER');
    assert.equal(asType(cfg, 'reviewer', 'touch f').decision, 'allow');
  });
  it('the reviewer cannot Edit', () => {
    const r = evaluate({ tool_name: 'Edit', tool_input: { file_path: path.posix.join(repo, 'a.txt') }, cwd: repo, agent_id: 'a', agent_type: 'auditor' }, { projectDir: repo, config: merge({ agents: { reviewerType: 'auditor' } }) });
    assert.equal(r.rule, 'G-REVIEWER');
  });
});

describe('secrets.extraFiles / allowFiles (G-SECRET)', () => {
  const read = (cfg, file) =>
    evaluate({ tool_name: 'Read', tool_input: { file_path: file }, cwd: repo }, { projectDir: repo, config: merge(cfg) });
  it('extraFiles add secret patterns', () => {
    const cfg = { secrets: { extraFiles: ['**/vault.yml', 'creds/*.json', 'private.txt'] } };
    for (const f of ['vault.yml', 'a/b/vault.yml', 'creds/x.json', 'private.txt'])
      assert.equal(read(cfg, path.posix.join(repo, f)).rule, 'G-SECRET', f);
    assert.equal(read({}, path.posix.join(repo, 'vault.yml')).decision, 'allow');
    assert.equal(read(cfg, path.posix.join(repo, 'other.yml')).decision, 'allow');
  });
  it('extraFiles also apply to Bash and recursive search', () => {
    const cfg = { secrets: { extraFiles: ['private.txt'] } };
    assert.equal(withCfg(cfg, 'cat private.txt').rule, 'G-SECRET');
    const dir = fs.mkdtempSync(path.posix.join(tmp, 'tree-'));
    fs.writeFileSync(path.posix.join(dir, 'private.txt'), 'x');
    assert.equal(withCfg(cfg, 'grep -rn foo .', { cwd: dir }).rule, 'G-SECRET');
    assert.equal(withCfg({}, 'grep -rn foo .', { cwd: dir }).decision, 'allow');
  });
  it('allowFiles are never secrets', () => {
    const cfg = { secrets: { allowFiles: ['**/.env.sample', 'config/.env'] } };
    assert.equal(read(cfg, path.posix.join(repo, 'config', '.env')).decision, 'allow');
    assert.equal(read(cfg, path.posix.join(repo, '.env')).rule, 'G-SECRET');
    assert.equal(read(cfg, path.posix.join(repo, 'x', '.env.sample')).decision, 'allow');
  });
  it('isSecretPath follows the config installed by the last evaluate()', () => {
    withCfg({ secrets: { extraFiles: ['zzz.cfg'] } }, 'ls');
    assert.equal(isSecretPath('zzz.cfg'), true);
    withCfg({}, 'ls');
    assert.equal(isSecretPath('zzz.cfg'), false);
  });
});

describe('harness config is a protected harness file', () => {
  it('editing .claude/harness.config.json asks (G-HARNESS)', () => {
    const r = evaluate({ tool_name: 'Write', tool_input: { file_path: path.posix.join(repo, '.claude', 'harness.config.json') }, cwd: repo }, { projectDir: repo, config: merge({}) });
    assert.equal(r.rule, 'G-HARNESS');
    assert.equal(withCfg({}, 'echo {} > .claude/harness.config.json').rule, 'G-HARNESS');
  });
});

describe('project-agnostic defaults', () => {
  it('default config denies push to main/master/release/* and allows everything project-specific', () => {
    assert.equal(withCfg({}, 'git push origin main').decision, 'deny');
    assert.equal(withCfg({}, 'cd /opt/anything && ls').decision, 'allow');
    assert.equal(withCfg({}, 'pnpm --filter @scope/web add zod').rule, 'G-INSTALL');
    assert.equal(withCfg({}, 'pnpm --filter @scope/web test').decision, 'allow');
  });
});

describe('HARNESS_CONFIG override path is a protected harness file', () => {
  const ev = (input, file) => {
    const prev = process.env.HARNESS_CONFIG;
    process.env.HARNESS_CONFIG = file;
    try {
      return evaluate(input, { projectDir: repo, config: merge({}) });
    } finally {
      if (prev === undefined) delete process.env.HARNESS_CONFIG;
      else process.env.HARNESS_CONFIG = prev;
    }
  };
  it('Edit/Write of the override file → ask G-HARNESS (main session)', () => {
    const file = writeConfig({});
    for (const t of ['Edit', 'Write'])
      assert.equal(ev({ tool_name: t, tool_input: { file_path: file }, cwd: repo }, file).rule, 'G-HARNESS', t);
    assert.equal(ev({ tool_name: 'Write', tool_input: { file_path: path.posix.join(tmp, 'other.json') }, cwd: repo }, file).decision, 'allow');
  });
  it('redirects, tee and sed -i onto the override file → ask G-HARNESS (also via a relative path)', () => {
    const file = writeConfig({});
    const rel = path.relative(repo, file).replaceAll(path.sep, '/');
    for (const c of [`echo {} > ${file}`, `echo {} > ${rel}`, `tee ${file}`, `sed -i s/a/b/ ${file}`, `cp /tmp/x ${file}`])
      assert.equal(ev({ tool_name: 'Bash', tool_input: { command: c }, cwd: repo }, file).rule, 'G-HARNESS', c);
    assert.equal(ev({ tool_name: 'Bash', tool_input: { command: 'echo x > ' + path.posix.join(tmp, 'plain.txt') }, cwd: repo }, file).decision, 'allow');
  });
});

describe('glob semantics: ? is a single-character wildcard, everything else is literal', () => {
  it('branches: ? matches exactly one character; regex metacharacters are literal', () => {
    const c = { git: { protectedBranches: ['rel?', 'v1.0+', 'a^b|c'] } };
    assert.equal(withCfg(c, 'git push origin HEAD:rel1').decision, 'deny');
    assert.equal(withCfg(c, 'git push origin HEAD:rel12').decision, 'ask');
    assert.equal(withCfg(c, 'git push origin HEAD:rel').decision, 'ask');
    assert.equal(withCfg(c, 'git push origin HEAD:v1.0+').decision, 'deny');
    assert.equal(withCfg(c, 'git push origin HEAD:v1x0+').decision, 'ask');
    assert.equal(withCfg(c, "git push origin 'HEAD:a^b|c'").decision, 'deny');
  });
  it('hosts: ? is one character, not "optional"', () => {
    const c = { production: { hosts: ['api?.corp.test'] } };
    assert.equal(withCfg(c, 'curl -X POST https://api1.corp.test/x').rule, 'G-PROD-HTTP');
    assert.equal(withCfg(c, 'curl -X POST https://api.corp.test/x').decision, 'allow');
    assert.equal(withCfg(c, 'curl -X POST https://api12.corp.test/x').decision, 'allow');
  });
  it('containers/networks/compose files: ? is one character, + and ( are literal', () => {
    const c = { production: { containers: ['db?'], networks: ['net+x'], composeFiles: ['stack?.yml'] } };
    assert.equal(withCfg(c, 'docker exec db1 psql -U x').rule, 'G-PROD');
    assert.equal(withCfg(c, 'docker exec db psql -U x').rule === 'G-PROD', false);
    assert.equal(withCfg(c, 'docker run --network net+x alpine').rule, 'G-PROD');
    assert.equal(withCfg(c, 'docker run --network netttx alpine').rule === 'G-PROD', false);
    assert.equal(withCfg(c, 'docker compose -f stack1.yml up').rule, 'G-PROD');
  });
  it('secret path globs: ? is one non-slash character', () => {
    const read = (f) => evaluate({ tool_name: 'Read', tool_input: { file_path: path.posix.join(repo, f) }, cwd: repo }, { projectDir: repo, config: merge({ secrets: { extraFiles: ['key?.txt'] } }) });
    assert.equal(read('key1.txt').rule, 'G-SECRET');
    assert.equal(read('key.txt').decision, 'allow');
    assert.equal(read('key12.txt').decision, 'allow');
  });
});
