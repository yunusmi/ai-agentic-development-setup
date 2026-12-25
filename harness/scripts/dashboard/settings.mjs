// Writing harness settings from the dashboard: preview (never writes) and apply over a fixed whitelist of fields.
// Only the changed values are replaced, the rest of every file stays byte for byte as it was. The server decides who may
// call apply (Origin, token, --allow-writes); here every input is treated as hostile and no path ever comes from a request.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as core from '../lib/tasks-core.mjs';
import { ConfigError, DEFAULTS, deepMerge, loadConfig, overrideActive, validateConfig } from '../lib/config.mjs';
import { appendEvent } from '../lib/events.mjs';
import { readRoles } from './state.mjs';

export const MODELS = ['haiku', 'sonnet', 'opus', 'inherit'];
export const LIMITS = { maxConcurrentAgents: [1, 12], retryBudget: [0, 5] };
const MAX_CHECKS = 20;
// The names become arguments of npm/turbo commands: no spaces, no leading dash, nothing a shell could read.
const CHECK_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
const AGENT_FILE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}\.md$/;
const ROADMAP = '.claude/tasks/roadmap.json', CONFIG = '.claude/harness.config.json', AGENTS = '.claude/agents';

/** status — the HTTP answer, code — a stable word for the interface. */
export class SettingsError extends Error {
  constructor(status, code, message) { super(message); this.name = 'SettingsError'; this.status = status; this.code = code; }
}
const invalid = (message) => { throw new SettingsError(400, 'invalid', message); };
const broken = (message) => { throw new SettingsError(422, 'broken', message); };
const conflict = (message) => { throw new SettingsError(409, 'conflict', message); };

// ---------- request ----------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const only = (v, keys, where) => {
  if (!isObj(v)) invalid(`${where} must be an object`);
  const extra = Object.keys(v).find((k) => !keys.includes(k));
  if (extra !== undefined) invalid(`${where}: unknown field ${JSON.stringify(extra.slice(0, 80))}`);
};

/** Whitelist: { models: { role: model }, limits: { maxConcurrentAgents, retryBudget }, gate: { workspaceTasks } }, all optional. */
export function checkChanges(changes) {
  only(changes, ['models', 'limits', 'gate'], 'changes');
  if (Object.hasOwn(changes, 'models')) {
    if (!isObj(changes.models)) invalid('models must be an object');
    for (const m of Object.values(changes.models)) if (!MODELS.includes(m)) invalid(`models: one of ${MODELS.join(', ')} is expected`);
  }
  if (Object.hasOwn(changes, 'limits')) {
    only(changes.limits, Object.keys(LIMITS), 'limits');
    for (const [k, v] of Object.entries(changes.limits)) if (!Number.isInteger(v) || v < LIMITS[k][0] || v > LIMITS[k][1]) invalid(`limits.${k}: an integer from ${LIMITS[k][0]} to ${LIMITS[k][1]} is expected`);
  }
  if (Object.hasOwn(changes, 'gate')) {
    only(changes.gate, ['workspaceTasks'], 'gate');
    const v = changes.gate.workspaceTasks;
    if (!Array.isArray(v) || !v.length || v.length > MAX_CHECKS || new Set(v).size !== v.length || v.some((x) => typeof x !== 'string' || !CHECK_NAME.test(x))) invalid(`gate.workspaceTasks: 1 to ${MAX_CHECKS} different script names are expected`);
  }
  return changes;
}

// ---------- JSON: replacing one value in the text ----------
const skipSpace = (s, i) => { while (' \t\r\n'.includes(s[i] ?? 'x')) i++; return i; };
const skipString = (s, i) => { for (i++; s[i] !== '"'; i++) if (s[i] === '\\') i++; return i + 1; };
function skipValue(s, i) {
  if (s[i] === '"') return skipString(s, i);
  if (s[i] !== '{' && s[i] !== '[') { while (i < s.length && !' \t\r\n,]}'.includes(s[i])) i++; return i; }
  let depth = 0;
  do {
    if (s[i] === '"') { i = skipString(s, i); continue; }
    if (s[i] === '{' || s[i] === '[') depth++;
    if (s[i] === '}' || s[i] === ']') depth--;
    i++;
  } while (depth > 0);
  return i;
}
function members(s, open) {
  const list = [];
  let i = skipSpace(s, open + 1);
  while (s[i] !== '}') {
    const at = i, after = skipString(s, i);
    const start = skipSpace(s, skipSpace(s, after) + 1), end = skipValue(s, start);
    list.push({ key: JSON.parse(s.slice(at, after)), at, start, end });
    i = skipSpace(s, end);
    if (s[i] === ',') i = skipSpace(s, i + 1);
  }
  return { list, close: i };
}
const indentAt = (s, i) => /^[ \t]*/.exec(s.slice(s.lastIndexOf('\n', i - 1) + 1, i))[0];

/** JSON text with the value at `path` replaced (or added); everything else, line endings included, is untouched. */
export function setJson(s, path, value) {
  const want = JSON.parse(s);
  let node = want;
  for (const k of path.slice(0, -1)) { if (!Object.hasOwn(node, k)) node[k] = {}; node = node[k]; if (!isObj(node)) throw new Error(`"${k}" is not an object`); }
  node[path.at(-1)] = value;

  const eol = s.includes('\r\n') ? '\r\n' : '\n';
  const show = (v, indent, lines) => (lines ? JSON.stringify(v, null, 2).replaceAll('\n', eol + indent) : Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v));
  const splice = (from, to, text) => s.slice(0, from) + text + s.slice(to);
  const edit = () => {
    let open = skipSpace(s, 0);
    for (let k = 0; ; k++) {
      const { list, close } = members(s, open);
      const m = list.findLast((x) => x.key === path[k]); // JSON.parse takes the last of duplicate keys
      if (m && k === path.length - 1) return splice(m.start, m.end, show(value, indentAt(s, m.at), s.slice(m.start, m.end).includes('\n')));
      if (m) { open = m.start; continue; }
      const added = path.slice(k + 1).reduceRight((v, key) => ({ [key]: v }), value);
      const last = list.at(-1);
      if (!last) { const outer = indentAt(s, open); return splice(open + 1, close, `${eol}${outer}  ${JSON.stringify(path[k])}: ${show(added, `${outer}  `, true)}${eol}${outer}`); }
      let from = last.at;
      while (' \t\r\n'.includes(s[from - 1])) from--;
      const gap = s.slice(from, last.at);
      return splice(last.end, last.end, `,${gap}${JSON.stringify(path[k])}: ${show(added, indentAt(s, last.at), gap.includes('\n'))}`);
    }
  };
  const out = edit();
  // The scanner is never trusted blindly: the result must mean exactly "the same data with one value changed".
  if (!isDeepStrictEqual(JSON.parse(out), want)) throw new Error('cannot change the file safely, edit it by hand');
  return out;
}

// ---------- agents/*.md: the model line of the frontmatter ----------
const HEAD = /^(---(\r?\n))([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
// key and spaces, value, comment
const MODEL = /^(model:[ \t]*)("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]*?)([ \t]*|[ \t]+#[^\r\n]*)$/;
const unquote = (v) => v.replace(/^(["'])(.*)\1$/, '$2');

/** { text, before } with the model of an agent file replaced. text is a latin1 string: any bytes survive the round trip. */
export function setModel(text, model) {
  const head = HEAD.exec(text);
  if (!head) throw new Error('no frontmatter');
  const from = head[1].length, lines = head[3].split('\n');
  const at = lines.flatMap((l, i) => (/^["']?model["']?[ \t]*:/.test(l) ? [i] : []));
  if (at.length > 1) throw new Error('several model lines in the frontmatter');
  let before = null, body;
  if (at.length) {
    const [i] = at, cr = lines[i].endsWith('\r') ? '\r' : '';
    const m = MODEL.exec(cr ? lines[i].slice(0, -1) : lines[i]);
    if (!m || /^[|>&*!{[]/.test(m[2]) || /^(?:[ \t]+\S|-(?:\s|$))/.test(lines[i + 1] ?? '')) throw new Error('the model line is not a plain value');
    before = unquote(m[2]) || null;
    lines[i] = `${m[1] === 'model:' ? 'model: ' : m[1]}${model}${m[3]}${cr}`;
    body = lines.join('\n');
  } else body = `${head[3]}${head[2]}model: ${model}`;
  return { text: text.slice(0, from) + body + text.slice(from + head[3].length), before };
}

// ---------- plan ----------
const sha = (buf) => (buf === null ? null : createHash('sha256').update(buf).digest('hex'));
const utf8 = (buf, path) => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return broken(`${path} is not UTF-8`); } };

/** Bytes of a project file, null when it does not exist. Links on the way are refused: they could lead out of the project. */
function readPlain(root, path) {
  const parts = path.split('/');
  let cur = root;
  for (const [i, part] of parts.entries()) {
    cur = join(cur, part);
    let s;
    try { s = lstatSync(cur); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    if (s.isSymbolicLink()) broken(`${path}: links are not followed`);
    if (i < parts.length - 1 ? !s.isDirectory() : !s.isFile()) broken(`${path} is not a regular file`);
  }
  return readFileSync(cur);
}
const parsed = (text, path) => {
  let data;
  try { data = JSON.parse(text); } catch (e) { return broken(`${path}: invalid JSON: ${e.message}`); }
  return isObj(data) ? data : broken(`${path}: an object is expected`);
};
const guarded = (path, fn) => { try { return fn(); } catch (e) { return broken(`${path}: ${e.message}`); } };
const trackerErrors = (data) => (Array.isArray(data.tasks) && data.tasks.every((t) => isObj(t) && typeof t.id === 'string') ? core.validate(data) : ['tasks must be an array of objects with an id']);

/**
 * What the changes do to the files: { files: [{ path, before, after, fields, derived }], revision }. Never writes.
 * revision covers the bytes before and after, so apply can tell that a file changed since the preview.
 */
export function planSettings(root, changes) {
  checkChanges(changes);
  if (overrideActive()) throw new SettingsError(409, 'override', 'HARNESS_CONFIG overrides the project config');
  const files = [];
  const add = (path, before, after, fields, derived = false) => files.push({ path, before, after, fields, derived });

  const roles = readRoles(root);
  for (const [role, model] of Object.entries(changes.models ?? {})) {
    // The request names a role; the file name comes only from the directory listing.
    const found = roles.filter((r) => r.name === role);
    if (!found.length) invalid(`models: unknown role ${JSON.stringify(role.slice(0, 80))}`);
    if (found.length > 1) invalid(`models: several files have the role ${JSON.stringify(role.slice(0, 80))}`);
    if (!AGENT_FILE.test(found[0].file)) invalid('models: the agent file has an unsupported name');
    const path = `${AGENTS}/${found[0].file}`;
    const before = readPlain(root, path) ?? conflict(`${path} disappeared`);
    const next = guarded(path, () => setModel(before.toString('latin1'), model));
    if (next.before !== model) add(path, before, Buffer.from(next.text, 'latin1'), [{ field: 'model', before: next.before && Buffer.from(next.before, 'latin1').toString(), after: model }]);
  }

  const wanted = changes.gate?.workspaceTasks;
  const cfgBytes = readPlain(root, CONFIG);
  const cfgText = cfgBytes === null ? '{}\n' : utf8(cfgBytes, CONFIG);
  const effective = (text) => {
    const own = parsed(text, CONFIG);
    try { return validateConfig(deepMerge(structuredClone(DEFAULTS), own), CONFIG); } catch (e) { if (e instanceof ConfigError) broken(e.message); throw e; }
  };
  const current = effective(cfgText).gate.workspaceTasks;
  if (wanted && !isDeepStrictEqual(wanted, current)) {
    const next = guarded(CONFIG, () => setJson(cfgText, ['gate', 'workspaceTasks'], wanted));
    effective(next);
    add(CONFIG, cfgBytes, Buffer.from(next), [{ field: 'gate.workspaceTasks', before: current, after: wanted }]);
  }

  const mapBytes = readPlain(root, ROADMAP);
  if (mapBytes === null && Object.keys(changes.limits ?? {}).length) broken(`${ROADMAP} does not exist`);
  if (mapBytes !== null) {
    let text = utf8(mapBytes, ROADMAP);
    const data = parsed(text, ROADMAP), fields = [];
    for (const [k, v] of Object.entries(changes.limits ?? {})) {
      const was = data.limits?.[k] ?? null;
      if (was === v) continue;
      text = guarded(ROADMAP, () => setJson(text, ['limits', k], v));
      fields.push({ field: `limits.${k}`, before: was, after: v });
    }
    const next = JSON.parse(text), errors = trackerErrors(next);
    if (errors.length) broken(`${ROADMAP}: ${errors[0]}`);
    if (fields.length) {
      add(ROADMAP, mapBytes, Buffer.from(text), fields);
      // Like tasks.mjs: a saved roadmap always leaves a fresh snapshot, otherwise the tracker validation and the gate turn red.
      if (core.checkMarkdown(next, root).length) {
        const problem = core.markdownPathProblem(root, next.markdown.path);
        if (problem) broken(`markdown.path: ${problem}`);
        const path = posix.normalize(next.markdown.path.replace(/\\/g, '/'));
        add(path, readPlain(root, path), Buffer.from(core.render(next)), [], true);
      }
    }
  }
  const revision = createHash('sha256').update(JSON.stringify(files.map((f) => [f.path, sha(f.before), sha(f.after)]))).digest('hex');
  return { files, revision };
}

const view = (p) => ({ revision: p.revision, files: p.files.map((f) => ({ path: f.path, created: f.before === null, derived: f.derived, fields: f.fields })) });

/** { changes } -> { revision, files: [{ path, created, derived, fields: [{ field, before, after }] }] } */
export function previewSettings(root, body) {
  only(body, ['changes'], 'body');
  return view(planSettings(root, body.changes));
}

// ---------- apply ----------
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function replaceFile(abs, bytes) {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, 'wx');
    try {
      if (process.platform !== 'win32' && existsSync(abs)) fchmodSync(fd, lstatSync(abs).mode & 0o777);
      writeFileSync(fd, bytes);
    } finally { closeSync(fd); }
    for (let i = 0; ; i++) {
      // Windows refuses to replace a file that an editor or an antivirus holds open for a moment.
      try { renameSync(tmp, abs); return; } catch (e) { if (i === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; pause(40); }
    }
  } catch (e) { try { unlinkSync(tmp); } catch { /* never created or already renamed */ } throw e; }
}

/** The files on disk after writing: they must load, pass the tracker validation and hold the new values. */
export function verifyWritten(root, files) {
  loadConfig(root);
  if (existsSync(join(root, ROADMAP))) {
    const data = core.loadData(join(root, ROADMAP));
    const errors = [...trackerErrors(data), ...(files.some((f) => f.path === ROADMAP) ? core.checkMarkdown(data, root) : [])];
    if (errors.length) throw new Error(errors[0]);
  }
  for (const f of files) if (!readPlain(root, f.path)?.equals(f.after)) throw new Error(`${f.path} was changed by someone else`);
}

/** Puts back what this call wrote. A file changed by someone else in between is left alone and reported. */
function rollBack(root, written) {
  const failed = [];
  for (const f of [...written].reverse()) {
    try {
      if (!readPlain(root, f.path)?.equals(f.after)) { failed.push(f.path); continue; }
      if (f.before === null) unlinkSync(join(root, f.path)); else replaceFile(join(root, f.path), f.before);
    } catch { failed.push(f.path); }
  }
  return failed;
}

/**
 * { changes, revision } -> the same view as the preview. All files are written or none: any failure restores them.
 * verify is replaced only by the tests.
 */
export function applySettings(root, body, { verify = verifyWritten } = {}) {
  only(body, ['changes', 'revision'], 'body');
  if (typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision)) invalid('revision of the preview is expected');
  checkChanges(body.changes);
  const run = () => {
    const plan = planSettings(root, body.changes);
    if (plan.revision !== body.revision) conflict('the files changed after the preview');
    if (!plan.files.length) invalid('nothing to change');
    const written = [];
    try {
      for (const f of plan.files) {
        const now = readPlain(root, f.path);
        if (f.before === null ? now !== null : !now?.equals(f.before)) conflict(`${f.path} changed after the preview`);
        replaceFile(join(root, f.path), f.after);
        written.push(f);
      }
      verify(root, plan.files);
    } catch (e) {
      const failed = rollBack(root, written);
      if (failed.length) throw new SettingsError(500, 'rollback', `saving failed (${e.message}) and these files were not restored: ${failed.join(', ')}`);
      if (e instanceof SettingsError) throw e;
      throw new SettingsError(500, 'failed', `nothing was saved: ${e.message}`);
    }
    return plan;
  };

  let plan;
  // The tracker lock also keeps two dashboards from saving at the same time. The path is checked before the lock is created.
  if (readPlain(root, ROADMAP) === null) plan = run();
  else {
    let entered = false;
    try { plan = core.withLock(join(root, ROADMAP), () => { entered = true; return run(); }); } catch (e) {
      if (entered || !/is locked by/.test(e.message)) throw e;
      throw new SettingsError(409, 'locked', 'the tracker is busy, try again');
    }
  }
  const changes = plan.files.flatMap((f) => f.fields.map((x) => ({ file: f.path, field: x.field, from: x.before, to: x.after })));
  appendEvent(root, { type: 'settings.change', source: 'dashboard', changes });
  return view(plan);
}
