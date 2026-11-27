// Config loader for the scripts (gate, tasks, usage). Standalone: no imports from hooks.
// Resolution: <project root>/.claude/harness.config.json -> built-in defaults. HARNESS_CONFIG (absolute path) is honoured
// ONLY together with HARNESS_ALLOW_CONFIG_OVERRIDE=1 (tests): an ad-hoc config must not be able to fake a gate proof.
// A missing file means defaults. Invalid JSON or wrong types throw ConfigError (CLIs print it and exit non-zero).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError'; }
}

// Must mirror harness/claude/harness.config.json.
export const DEFAULTS = {
  project: { name: 'my-project' },
  git: { protectedBranches: ['main', 'master', 'release/*'], integrationBranch: 'development' },
  secrets: { extraFiles: [], allowFiles: ['**/.env.example', '**/.env.sample', '**/.env.template'] },
  production: {
    hosts: [],
    composeFiles: ['docker-compose.production.yml', 'docker-compose.prod.yml', 'compose.production.yml'],
    containers: [], networks: [], serverPaths: [],
    envMarkers: ['NODE_ENV=production', 'APP_ENV=production', 'RAILS_ENV=production'],
  },
  docker: { protectSharedContainers: true, sharedContainerPrefixes: [] },
  agents: { reviewerType: 'reviewer' },
  gate: {
    packageManager: 'auto',
    workspaceTasks: ['lint', 'typecheck', 'test'],
    rootConfigFiles: ['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'pnpm-workspace.yaml', 'turbo.json', 'tsconfig.json', 'tsconfig.base.json', '.prettierrc', '.prettierrc.json', '.prettierignore', 'eslint.config.js', 'eslint.config.mjs'],
    noCheck: ['docs/**', 'design/**', '**/*.png', '**/*.jpg', '**/*.jpeg', '**/*.webp', '**/*.svg', '**/*.ico', '**/*.gif', '**/*.pdf', '.editorconfig', '.gitattributes', '.gitignore', '.dockerignore', '.vscode/**'],
    extraChecks: [],
    manualChecks: [],
  },
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Deep merge: plain objects merge recursively, arrays and primitives from `over` replace. */
export function deepMerge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

const strArr = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Type validation of the sections the scripts read. Throws ConfigError with the offending key. */
export function validateConfig(cfg, source = 'config') {
  const bad = (key, want) => { throw new ConfigError(`${source}: "${key}" must be ${want}`); };
  for (const sec of ['git', 'gate', 'agents']) if (!isObj(cfg[sec])) bad(sec, 'an object');
  const g = cfg.git, gt = cfg.gate;
  if (!strArr(g.protectedBranches)) bad('git.protectedBranches', 'an array of strings');
  if (typeof g.integrationBranch !== 'string' || !g.integrationBranch) bad('git.integrationBranch', 'a non-empty string');
  if (typeof cfg.agents.reviewerType !== 'string' || !cfg.agents.reviewerType.trim()) bad('agents.reviewerType', 'a non-empty string');
  if (!['auto', 'pnpm', 'npm', 'yarn', 'none'].includes(gt.packageManager)) bad('gate.packageManager', 'one of auto|pnpm|npm|yarn|none');
  for (const k of ['workspaceTasks', 'rootConfigFiles', 'noCheck']) if (!strArr(gt[k])) bad(`gate.${k}`, 'an array of strings');
  if (!Array.isArray(gt.extraChecks)) bad('gate.extraChecks', 'an array');
  gt.extraChecks.forEach((c, i) => {
    const k = `gate.extraChecks[${i}]`;
    if (!isObj(c)) bad(k, 'an object');
    if (typeof c.name !== 'string' || !c.name) bad(`${k}.name`, 'a non-empty string');
    if (!strArr(c.paths) || !c.paths.length) bad(`${k}.paths`, 'a non-empty array of globs');
    if (!strArr(c.cmd) || !c.cmd.length) bad(`${k}.cmd`, 'a non-empty argv array of strings');
    if (c.cwd !== undefined && typeof c.cwd !== 'string') bad(`${k}.cwd`, 'a string');
    if (c.env !== undefined && (!isObj(c.env) || !Object.values(c.env).every((x) => typeof x === 'string'))) bad(`${k}.env`, 'an object of strings');
    if (c.native !== undefined && typeof c.native !== 'boolean') bad(`${k}.native`, 'a boolean');
  });
  if (!Array.isArray(gt.manualChecks)) bad('gate.manualChecks', 'an array');
  gt.manualChecks.forEach((c, i) => {
    const k = `gate.manualChecks[${i}]`;
    if (!isObj(c)) bad(k, 'an object');
    if (typeof c.name !== 'string' || !c.name) bad(`${k}.name`, 'a non-empty string');
    if (!strArr(c.paths) || !c.paths.length) bad(`${k}.paths`, 'a non-empty array of globs');
    if (c.note !== undefined && typeof c.note !== 'string') bad(`${k}.note`, 'a string');
  });
  return cfg;
}

/** Path of the config file that applies to `root` (it may not exist). */
/** True when HARNESS_CONFIG is honoured (it needs HARNESS_ALLOW_CONFIG_OVERRIDE=1). Such runs can never back a VERIFIED proof. */
export const overrideActive = () => !!process.env.HARNESS_CONFIG && process.env.HARNESS_ALLOW_CONFIG_OVERRIDE === '1';

export function configPath(root) {
  if (overrideActive()) return process.env.HARNESS_CONFIG;
  return join(root, '.claude', 'harness.config.json');
}

/** Loads, merges over defaults and validates. `root` is the git toplevel of the project. */
export function loadConfig(root) {
  const file = configPath(root);
  let user = {};
  if (existsSync(file)) {
    let raw;
    try { raw = readFileSync(file, 'utf8'); } catch (e) { throw new ConfigError(`cannot read ${file}: ${e.message}`); }
    try { user = JSON.parse(raw); } catch (e) { throw new ConfigError(`invalid JSON in ${file}: ${e.message}`); }
    if (!isObj(user)) throw new ConfigError(`${file}: top level must be an object`);
  }
  return validateConfig(deepMerge(structuredClone(DEFAULTS), user), file);
}

/** sha256 of the effective config file content, or "defaults" when there is no file. Recorded in gate.json. */
export function configHash(root, file = configPath(root)) {
  if (!existsSync(file)) return 'defaults';
  try { return createHash('sha256').update(readFileSync(file)).digest('hex'); } catch { return 'defaults'; }
}

/** configHash of <root>/.claude/harness.config.json ONLY (ignores HARNESS_CONFIG/ALLOW): what a trustworthy proof must match. */
export const projectConfigHash = (root) => configHash(root, join(root, '.claude', 'harness.config.json'));
