import { test } from 'node:test';
process.env.HARNESS_ALLOW_CONFIG_OVERRIDE = '1'; // tests set HARNESS_CONFIG ad hoc (honoured only with this flag)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, deepMerge, ConfigError, DEFAULTS } from '../lib/config.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
const file = (name, content) => { const f = join(dir, name); writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content)); return f; };
const withEnv = (f, fn) => { const prev = process.env.HARNESS_CONFIG; process.env.HARNESS_CONFIG = f; try { return fn(); } finally { if (prev === undefined) delete process.env.HARNESS_CONFIG; else process.env.HARNESS_CONFIG = prev; } };

test('deepMerge: objects merge, arrays and primitives replace', () => {
  const m = deepMerge({ a: { x: 1, y: [1, 2] }, b: 1 }, { a: { y: [3] }, b: 2 });
  assert.deepEqual(m, { a: { x: 1, y: [3] }, b: 2 });
});

test('missing file -> defaults; user values override, the rest stays', () => {
  assert.deepEqual(withEnv(join(dir, 'none.json'), () => loadConfig(dir)), DEFAULTS);
  const c = withEnv(file('ok.json', { gate: { workspaceTasks: ['build'] }, git: { integrationBranch: 'dev' } }), () => loadConfig(dir));
  assert.deepEqual(c.gate.workspaceTasks, ['build']);
  assert.equal(c.git.integrationBranch, 'dev');
  assert.deepEqual(c.git.protectedBranches, DEFAULTS.git.protectedBranches);
});

test('invalid JSON and wrong types throw ConfigError naming the key', () => {
  assert.throws(() => withEnv(file('b1.json', '{oops'), () => loadConfig(dir)), ConfigError);
  assert.throws(() => withEnv(file('b2.json', '[]'), () => loadConfig(dir)), /top level must be an object/);
  assert.throws(() => withEnv(file('b3.json', { gate: { noCheck: 'docs/**' } }), () => loadConfig(dir)), /gate\.noCheck/);
  assert.throws(() => withEnv(file('b4.json', { gate: { manualChecks: [{ name: 'x' }] } }), () => loadConfig(dir)), /manualChecks\[0\]\.paths/);
  assert.throws(() => withEnv(file('b5.json', { git: { integrationBranch: 5 } }), () => loadConfig(dir)), /git\.integrationBranch/);
});

test('defaults mirror the shipped harness.config.json when present (template layout)', () => {
  const f = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'claude', 'harness.config.json');
  if (!existsSync(f)) return;
  const shipped = JSON.parse(readFileSync(f, 'utf8'));
  for (const sec of ['git', 'secrets', 'production', 'docker', 'agents', 'gate']) assert.deepEqual(shipped[sec], DEFAULTS[sec], sec);
});

test('reviewerType must be a non-empty string', () => {
  assert.throws(() => withEnv(file('r1.json', { agents: { reviewerType: '' } }), () => loadConfig(dir)), /agents\.reviewerType/);
  assert.throws(() => withEnv(file('r2.json', { agents: { reviewerType: '  ' } }), () => loadConfig(dir)), /agents\.reviewerType/);
});

test('HARNESS_CONFIG needs HARNESS_ALLOW_CONFIG_OVERRIDE=1; configHash follows the effective file', async () => {
  const { configHash } = await import('../lib/config.mjs');
  const root = mkdtempSync(join(tmpdir(), 'cfgroot-'));
  const f = file('o.json', { gate: { workspaceTasks: ['build'] } });
  const prev = process.env.HARNESS_ALLOW_CONFIG_OVERRIDE;
  try {
    delete process.env.HARNESS_ALLOW_CONFIG_OVERRIDE;
    process.env.HARNESS_CONFIG = f;
    assert.deepEqual(loadConfig(root).gate.workspaceTasks, DEFAULTS.gate.workspaceTasks); // ignored
    assert.equal(configHash(root), 'defaults');
    process.env.HARNESS_ALLOW_CONFIG_OVERRIDE = '1';
    assert.deepEqual(loadConfig(root).gate.workspaceTasks, ['build']);
    assert.match(configHash(root), /^[0-9a-f]{64}$/);
    // the project config is used when no override applies
    delete process.env.HARNESS_CONFIG;
    mkdirSync(join(root, '.claude'));
    writeFileSync(join(root, '.claude', 'harness.config.json'), '{"git":{"integrationBranch":"trunk"}}');
    assert.equal(loadConfig(root).git.integrationBranch, 'trunk');
  } finally {
    delete process.env.HARNESS_CONFIG;
    if (prev === undefined) delete process.env.HARNESS_ALLOW_CONFIG_OVERRIDE; else process.env.HARNESS_ALLOW_CONFIG_OVERRIDE = prev;
  }
});
