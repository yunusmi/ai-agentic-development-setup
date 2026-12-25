#!/usr/bin/env node
// Task tracker CLI: node scripts/harness/tasks.mjs <cmd> [--file <path>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as core from './lib/tasks-core.mjs';
import { repoRoot, changedFiles, fingerprint, isIgnoredPath } from './gate.mjs';
import { loadConfig, projectConfigHash, ConfigError } from './lib/config.mjs';
import { appendEvent, gitInfo } from './lib/events.mjs';

// The tracker never honours a config override: proofs must be judged against <toplevel>/.claude/harness.config.json only.
delete process.env.HARNESS_CONFIG;
delete process.env.HARNESS_ALLOW_CONFIG_OVERRIDE;
const argv = process.argv.slice(2);
const flags = {}, pos = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    const k = argv[i].slice(2);
    if (k === 'mermaid' || k === 'reset-retries') flags[k] = true;
    // a value starting with "--" (or a missing one) is not a value: the flag gets an empty string
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) flags[k] = '';
    else flags[k] = argv[++i];
  } else pos.push(argv[i]);
}
const [cmd, arg1, arg2] = pos;
const gitIn = (cwd, ...a) => execFileSync('git', ['-c', 'core.quotePath=false', ...a], { encoding: 'utf8', cwd, stdio: ['ignore', 'pipe', 'pipe'] });
const git = (...a) => gitIn(undefined, ...a);
const fail = (msg) => { console.error(msg); process.exit(1); };

let root = process.cwd();
try { root = git('rev-parse', '--show-toplevel').trim(); } catch { /* not a git repository */ }
const file = path.resolve(flags.file || path.join(root, '.claude/tasks/roadmap.json'));
// Gate proof: the last `gate.mjs run` is green, not fake, and its fingerprint matches the current code state.
let cfgCache;
function loadCfg() {
  if (!cfgCache) {
    try { cfgCache = loadConfig(root); } catch (e) { if (e instanceof ConfigError) fail('Invalid config: ' + e.message); throw e; }
  }
  return cfgCache;
}
function skippedFromState() {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(repoRoot(process.cwd()), '.claude', 'state', 'gate.json'), 'utf8'));
    return (st.checks || []).filter((c) => c.skipped).map((c) => c.name + (c.note ? ` (${c.note})` : ''));
  } catch { return []; }
}
function gateProof() {
  let r, state;
  try { r = repoRoot(process.cwd()); } catch { return { error: 'not a git repository, cannot check the gate' }; }
  try { state = JSON.parse(fs.readFileSync(path.join(r, '.claude', 'state', 'gate.json'), 'utf8')); } catch { return { error: 'no gate result — run `node scripts/harness/gate.mjs run`' }; }
  if (state.fake) return { error: 'the gate result came from the fake runner — run `node scripts/harness/gate.mjs run` for real' };
  const skipped = (Array.isArray(state.checks) ? state.checks : []).filter((c) => c.skipped).map((c) => c.name + (c.note ? ` (${c.note})` : ''));
  if (state.ok !== true) return { error: 'the last gate run is red — fix and run `node scripts/harness/gate.mjs run`' };
  const cfg = loadCfg();
  const files = changedFiles(r, undefined, cfg);
  const fp = fingerprint(r, files, cfg);
  if (state.fingerprint !== fp) return { error: 'gate fingerprint is stale (code changed after the run) — run `node scripts/harness/gate.mjs run`' };
  if (state.configOverride) return { error: 'gate ran with a HARNESS_CONFIG override — an override-made proof is never accepted; run "node scripts/harness/gate.mjs run" without it' };
  if (state.configHash !== projectConfigHash(r)) return { error: 'gate ran with a different config than the project config (.claude/harness.config.json) — run "node scripts/harness/gate.mjs run" again' };
  if (skipped.length) return { error: `gate skipped checks: ${skipped.join('; ')}; --waive-gate "reason" is required`, skipped };
  const checks = Array.isArray(state.checks) ? state.checks : [];
  if (!checks.length && files.some((f) => !isIgnoredPath(r, f, cfg))) return { error: 'gate ran no checks although code changed; --waive-gate "reason" is required', skipped };
  return { proof: { fingerprint: fp, head: state.head ?? null, at: state.at ?? null } };
}
if (!cmd) fail('Commands: validate, graph, ready, claim, set, add, ping, owner, check-diff, render');
if (!fs.existsSync(file)) fail(`File not found: ${file}`);

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const isOwnRoadmap = () => real(file) === real(path.join(root, '.claude/tasks/roadmap.json'));
// A mutating operation under the lock; regenerates the Markdown snapshot (markdown.path) and reports it.
// eventOf(data) -> a journal event, written only after the roadmap was saved (never for a --file elsewhere).
const mutate = (fn, eventOf) => {
  try {
    core.withLock(file, () => {
      const data = core.loadData(file);
      const r = fn(data);
      if (!r.ok) throw Object.assign(new Error(r.error), { soft: true });
      const own = isOwnRoadmap();
      if (own && data.markdown?.path) {
        const prob = core.markdownPathProblem(root, data.markdown.path);
        if (prob) throw new Error(`markdown.path ${data.markdown.path}: ${prob} — nothing was written`);
      }
      core.saveData(file, data);
      if (own) appendEvent(root, eventOf(data)); // before the snapshot: the change is already saved, even if TASKS.md fails
      // Auto-refresh only for the project's own roadmap, never for a --file elsewhere.
      if (own) {
        const md = core.writeMarkdown(data, root);
        if (md) console.log(`${md} updated`);
      }
    });
  } catch (e) { fail(e.message); }
};

if (cmd === 'validate') {
  const data = core.loadData(file);
  const errs = [...core.validate(data), ...core.checkMarkdown(data, root)];
  if (errs.length) { errs.forEach((e) => console.error('Error: ' + e)); process.exit(1); }
  console.log('roadmap.json is valid');
} else if (cmd === 'graph') {
  const data = core.loadData(file);
  const cyc = core.findCycle(data.tasks);
  if (cyc) fail(`Dependency cycle: ${cyc.join(' → ')}`);
  const { waves, critical } = core.graph(data);
  if (flags.mermaid) console.log(core.mermaid(data));
  else {
    waves.forEach((w, i) => console.log(`Wave ${i + 1}: ${w.join(', ')}`));
    console.log(`Critical path (${critical.length}): ${critical.join(' → ')}`);
  }
} else if (cmd === 'ready') {
  const r = core.ready(core.loadData(file));
  if (!r.length) console.log('No ready tasks');
  r.forEach((t) => console.log(`${t.id}\t${t.agent}\t${t.model}`));
} else if (cmd === 'claim') {
  if (!arg1 || !flags.agent) fail('Usage: claim <id> --agent <name>');
  mutate((d) => core.claim(d, arg1, flags.agent), () => ({ type: 'task.claim', task: arg1, agent: flags.agent }));
  console.log(`${arg1} claimed by ${flags.agent}`);
} else if (cmd === 'set') {
  if (!arg1 || !arg2) fail('Usage: set <id> <status> [--evidence ..] [--blocker ..] [--review ..] [--waive-gate "reason"] [--reset-retries]');
  const opts = { evidence: flags.evidence, blocker: flags.blocker, review: flags.review, waiveGate: flags['waive-gate'], resetRetries: !!flags['reset-retries'] };
  if (arg2 === 'VERIFIED' && opts.waiveGate !== undefined) {
    // on waive, record which checks the gate skipped (if there is a result)
    try { opts.skipped = skippedFromState(); } catch { /* no gate result */ }
  }
  if (arg2 === 'VERIFIED' && opts.waiveGate === undefined) {
    const g = gateProof();
    // The --waive-gate hint is added only if the error text does not have it yet.
    if (g.error) fail(`${arg1}: VERIFIED without gate proof — ${g.error}${/--waive-gate/.test(g.error) ? '' : '. Or --waive-gate "reason" (docs-only, runtime observation)'}.`);
    opts.gateProof = g.proof;
  }
  let from;
  mutate((d) => {
    from = d.tasks.find((t) => t.id === arg1)?.status;
    return core.setStatus(d, arg1, arg2, opts);
  }, (d) => {
    const t = d.tasks.find((x) => x.id === arg1);
    return { type: 'task.status', task: arg1, from, to: arg2, agent: t.claimedBy ?? undefined, retries: t.retries || 0 };
  });
  console.log(`${arg1} → ${arg2}`);
} else if (cmd === 'add') {
  if (!arg1 || !flags.title) fail('Usage: add <id> --title "..." [--agent a] [--model sonnet] [--phase N] [--priority P2] [--deps T-1,T-2] [--owns "glob,glob"] [--acceptance "a; b"]');
  const list = (v, sep) => (v ? String(v).split(sep).map((x) => x.trim()).filter(Boolean) : []);
  mutate((d) => {
    const r = core.addTask(d, { id: arg1, title: flags.title, agent: flags.agent, model: flags.model, phase: flags.phase, priority: flags.priority,
      deps: list(flags.deps, ','), owns: list(flags.owns, ','), acceptance: list(flags.acceptance, ';') });
    if (!r.ok) return r;
    const errs = core.validate(d);
    return errs.length ? { ok: false, error: errs.join('\n') } : r;
  }, () => ({ type: 'task.add', task: arg1, title: flags.title }));
  console.log(`${arg1} added (TODO)`);
} else if (cmd === 'ping') {
  // A sign of life for the dashboard from runners without hooks (Codex). Never touches roadmap.json.
  if (!arg1 || !flags.agent) fail('Usage: ping <id> --agent <name> [--runner codex]');
  if (!core.loadData(file).tasks.some((t) => t.id === arg1)) fail(`Task ${arg1} not found`);
  const ok = appendEvent(root, { type: 'agent.heartbeat', task: arg1, agent: flags.agent, runner: flags.runner || 'claude', branch: gitInfo(root)?.branch ?? undefined });
  console.log(ok ? `${arg1}: ping` : `${arg1}: the event journal is not writable, ping skipped`);
} else if (cmd === 'owner') {
  if (!arg1) fail('Usage: owner <path>');
  const o = core.owners(core.loadData(file), arg1);
  if (!o.length) console.log('No owner');
  o.forEach((t) => console.log(`${t.id}\t${t.status}\t${t.title}`));
} else if (cmd === 'check-diff') {
  if (!arg1) fail('Usage: check-diff <id> [--base <ref>]');
  const rm = core.loadData(file);
  const task = rm.tasks.find((t) => t.id === arg1);
  if (!task) fail(`Task ${arg1} not found`);
  // Base precedence: --base, then the configured git.integrationBranch, then roadmap.branch (fallback only).
  const refOk = (ref) => { try { gitIn(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`); return true; } catch { return false; } };
  const integ = loadCfg().git.integrationBranch;
  const base = flags.base || [integ, rm.branch].filter(Boolean).find(refOk) || integ;
  const lines = (s) => s.split('\n').filter(Boolean);
  const files = [...new Set([
    // --no-renames: a rename = deleting the old path + adding the new one, both are checked
    ...lines(gitIn(root, 'diff', '--no-renames', '--name-only', `${base}...HEAD`)),
    ...lines(gitIn(root, 'diff', '--no-renames', '--name-only', 'HEAD')),
    ...lines(gitIn(root, 'ls-files', '--others', '--exclude-standard')),
  ])];
  const bad = core.diffViolations(task, files);
  if (bad.length) { console.error(`Files outside the owns of ${arg1}:`); bad.forEach((f) => console.error('  ' + f)); process.exit(1); }
  console.log(`OK: ${files.length} file(s) within the owns of ${arg1}`);
} else if (cmd === 'render') {
  const data = core.loadData(file);
  if (flags.scope !== undefined && !['open', 'all'].includes(flags.scope)) fail('Usage: render [--out <file>] [--scope open|all]');
  const md = core.render(data, { scope: flags.scope || undefined });
  if (flags.out) {
    try { core.writeSafeMarkdown(root, path.relative(real(root), path.resolve(flags.out)).split(path.sep).join('/'), md); } catch (e) { fail(e.message); }
  } else process.stdout.write(md);
} else fail(`Unknown command: ${cmd}`);
