// Config loader for the PreToolUse guard.
//
// Resolution order (first existing file wins):
//   1. env HARNESS_CONFIG (absolute path). When it is set, the file MUST exist, be readable and the path
//      absolute: otherwise loading throws (fail-closed) — there is never a silent fallback to defaults.
//   2. <project root>/.claude/harness.config.json  (project root = opts.projectDir or env CLAUDE_PROJECT_DIR)
//   3. built-in defaults (same values as the shipped harness.config.json)
// A missing project file (2) is not an error (defaults are used). Invalid JSON or wrong types THROW:
// the guard turns that into a deny with [G-FAIL] (fail-closed). User values are deep-merged
// over the defaults; arrays replace. Only the sections the guard needs are validated here;
// other sections (project, gate, ...) are ignored.

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = Object.freeze({
  git: {
    protectedBranches: ['main', 'master', 'release/*'],
    integrationBranch: 'development',
  },
  secrets: {
    extraFiles: [],
    allowFiles: ['**/.env.example', '**/.env.sample', '**/.env.template'],
  },
  production: {
    hosts: [],
    composeFiles: ['docker-compose.production.yml', 'docker-compose.prod.yml', 'compose.production.yml'],
    containers: [],
    networks: [],
    serverPaths: [],
    envMarkers: ['NODE_ENV=production', 'APP_ENV=production', 'RAILS_ENV=production'],
  },
  docker: {
    protectSharedContainers: true,
    sharedContainerPrefixes: [],
  },
  agents: {
    reviewerType: 'reviewer',
  },
});

// section -> key -> expected type
const SCHEMA = {
  git: { protectedBranches: 'strings', integrationBranch: 'string' },
  secrets: { extraFiles: 'strings', allowFiles: 'strings' },
  production: {
    hosts: 'strings',
    composeFiles: 'strings',
    containers: 'strings',
    networks: 'strings',
    serverPaths: 'strings',
    envMarkers: 'strings',
  },
  docker: { protectSharedContainers: 'boolean', sharedContainerPrefixes: 'strings' },
  agents: { reviewerType: 'string' },
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkType(where, value, type) {
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${where}: expected a boolean`);
  } else if (type === 'string') {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${where}: expected a non-empty string`);
  } else if (type === 'strings') {
    if (!Array.isArray(value) || value.some((x) => typeof x !== 'string' || !x.trim()))
      throw new Error(`${where}: expected an array of non-empty strings`);
  }
}

/** Validates the guard-relevant sections of a parsed config; throws a descriptive Error. */
export function validate(raw) {
  if (!isPlainObject(raw)) throw new Error('config root must be a JSON object');
  for (const [section, keys] of Object.entries(SCHEMA)) {
    if (raw[section] === undefined) continue;
    if (!isPlainObject(raw[section])) throw new Error(`${section}: expected an object`);
    for (const [key, type] of Object.entries(keys)) {
      if (raw[section][key] !== undefined) checkType(`${section}.${key}`, raw[section][key], type);
    }
  }
}

/** Deep-merges the guard sections of `raw` over DEFAULTS (arrays replace). */
export function merge(raw) {
  const out = {};
  for (const [section, keys] of Object.entries(SCHEMA)) {
    out[section] = {};
    for (const key of Object.keys(keys)) {
      const v = raw?.[section]?.[key];
      const d = DEFAULTS[section][key];
      out[section][key] = v !== undefined ? (Array.isArray(v) ? [...v] : v) : Array.isArray(d) ? [...d] : d;
    }
  }
  return out;
}

/** Path of the config file to use, or null (defaults only). */
export function resolveConfigPath(opts = {}) {
  const env = opts.env ?? process.env;
  if (env.HARNESS_CONFIG !== undefined) return env.HARNESS_CONFIG;
  const root = opts.projectDir || env.CLAUDE_PROJECT_DIR;
  return root ? path.join(root, '.claude', 'harness.config.json') : null;
}

/** Absolute path of the explicit HARNESS_CONFIG override, or null when the variable is not set. */
export function overridePath(env = process.env) {
  return env.HARNESS_CONFIG !== undefined ? env.HARNESS_CONFIG : null;
}

/**
 * Loads the effective config. Returns { config, source } where source is the file path or null (defaults).
 * Throws on invalid JSON / wrong types.
 */
export function loadConfig(opts = {}) {
  const file = resolveConfigPath(opts);
  const explicit = overridePath(opts.env ?? process.env) !== null;
  if (explicit && !path.isAbsolute(file)) throw new Error(`HARNESS_CONFIG must be an absolute path (got "${file}")`);
  let text = null;
  if (file) {
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (!explicit && err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) text = null;
      else throw new Error(`cannot read ${file}: ${err && err.message ? err.message : err}`);
    }
  }
  if (text === null) return { config: merge({}), source: null };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: invalid JSON (${err && err.message ? err.message : err})`);
  }
  try {
    validate(raw);
  } catch (err) {
    throw new Error(`${file}: ${err.message}`);
  }
  return { config: merge(raw), source: file };
}
