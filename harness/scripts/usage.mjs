#!/usr/bin/env node
// Claude Code token usage report built from session transcripts (~/.claude/projects/<slug>/).
// Zero dependencies. Reads ONLY numeric/service fields; message text is never printed.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const FIELDS = ['input', 'output', 'cache_read', 'cache_create'];

// Project slug the way Claude Code encodes it: everything except [A-Za-z0-9] -> '-'
export const slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

// Project root: the main repository (for an agent worktree — the parent of the git common dir), else cwd
export function projectRoot(cwd = process.cwd()) {
  try {
    const g = (a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const top = g(['rev-parse', '--show-toplevel']);
    const common = g(['rev-parse', '--path-format=absolute', '--git-common-dir']);
    return basename(common) === '.git' ? dirname(common) : top;
  } catch { return cwd; }
}

const emptyAgg = () => ({
  calls: 0, input: 0, output: 0, cache_read: 0, cache_create: 0, total: 0,
  tool_uses: 0, skill_calls: 0, first: null, last: null, duration_s: 0,
});

function addTo(agg, c) {
  agg.calls++;
  for (const f of FIELDS) agg[f] += c[f];
  agg.total += c.input + c.output + c.cache_read + c.cache_create;
  agg.tool_uses += c.tool_uses;
  agg.skill_calls += c.skills.length;
  if (c.ts != null) {
    if (agg.first == null || c.ts < agg.first) agg.first = c.ts;
    if (agg.last == null || c.ts > agg.last) agg.last = c.ts;
  }
}

function finish(agg) {
  const duration_s = agg.first != null ? Math.round((agg.last - agg.first) / 1000) : 0;
  return {
    ...agg,
    duration_s,
    first: agg.first != null ? new Date(agg.first).toISOString() : null,
    last: agg.last != null ? new Date(agg.last).toISOString() : null,
  };
}

// Parsing one jsonl: dedup by message.id (field-wise maximum), broken lines are skipped
export function parseFile(path) {
  const byId = new Map();
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  let anon = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const m = r && r.message;
    if (!r || r.type !== 'assistant' || !m || !m.usage) continue;
    const u = m.usage;
    const rec = {
      model: m.model || 'unknown',
      input: +u.input_tokens || 0,
      output: +u.output_tokens || 0,
      cache_read: +u.cache_read_input_tokens || 0,
      cache_create: +u.cache_creation_input_tokens || 0,
      toolIds: new Set(),
      skillIds: new Map(), // tool_use id -> skill name (the name only, no content)
      ts: r.timestamp && !isNaN(Date.parse(r.timestamp)) ? Date.parse(r.timestamp) : null,
    };
    // Every content block is written as a separate line with the same message.id — collect unique tool_use ids
    if (Array.isArray(m.content)) {
      let k = 0;
      for (const b of m.content) {
        if (!b || b.type !== 'tool_use') continue;
        const tid = b.id || `${r.uuid || anon}-${k++}`;
        rec.toolIds.add(tid);
        if (b.name === 'Skill' && b.input && typeof b.input.skill === 'string') rec.skillIds.set(tid, b.input.skill);
      }
    }
    const id = m.id || `anon-${anon++}`;
    const prev = byId.get(id);
    if (prev) {
      for (const f of FIELDS) rec[f] = Math.max(rec[f], prev[f]);
      for (const t of prev.toolIds) rec.toolIds.add(t);
      for (const [t, v] of prev.skillIds) rec.skillIds.set(t, v);
      if (prev.ts != null && (rec.ts == null || prev.ts < rec.ts)) rec.ts = prev.ts; // ts of the first record
    }
    byId.set(id, rec);
  }
  const out = [];
  for (const rec of byId.values()) {
    rec.tool_uses = rec.toolIds.size; delete rec.toolIds;
    rec.skills = [...rec.skillIds.values()]; delete rec.skillIds;
    const empty = FIELDS.every((f) => rec[f] === 0);
    if (rec.model === '<synthetic>' && empty) continue; // service records without usage
    out.push(rec);
  }
  return out;
}

// Agent type — from <agent>.meta.json (only the agentType field)
function readAgentType(jsonlPath) {
  try {
    const j = JSON.parse(readFileSync(jsonlPath.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return typeof j.agentType === 'string' ? j.agentType : null;
  } catch { return null; }
}

// File list: { path, session, kind: 'main'|'subagent', agent }
export function collectFiles(projectDir, session) {
  const out = [];
  if (!existsSync(projectDir)) return out;
  for (const name of readdirSync(projectDir)) {
    if (!name.endsWith('.jsonl')) continue;
    const sid = name.slice(0, -6);
    if (session && sid !== session) continue;
    out.push({ path: join(projectDir, name), session: sid, kind: 'main', agent: 'main' });
    const sub = join(projectDir, sid, 'subagents');
    if (existsSync(sub) && statSync(sub).isDirectory()) {
      for (const f of readdirSync(sub)) {
        if (!f.endsWith('.jsonl')) continue;
        const p = join(sub, f);
        out.push({ path: p, session: sid, kind: 'subagent', agent: readAgentType(p) || 'subagent' });
      }
    }
  }
  return out;
}

export function aggregate({ projectDir, session, since, until, by = 'agent' }) {
  const sinceMs = since ? Date.parse(since) : null;
  const untilMs = until ? Date.parse(until) : null;
  const groups = new Map();
  const total = emptyAgg();
  for (const f of collectFiles(projectDir, session)) {
    const fileKey = `${f.session.slice(0, 8)}/${basename(f.path, '.jsonl')}`;
    for (const c of parseFile(f.path)) {
      if (sinceMs != null && (c.ts == null || c.ts < sinceMs)) continue;
      if (untilMs != null && (c.ts == null || c.ts > untilMs)) continue;
      addTo(total, c);
      if (by === 'skill') {
        // grouped by skill name: one row per Skill tool call
        for (const name of c.skills) {
          if (!groups.has(name)) groups.set(name, { key: name, agent: f.agent, models: new Set(), agg: emptyAgg(), agents: new Set() });
          const g = groups.get(name);
          g.agg.skill_calls++;
          g.agents.add(f.agent);
        }
        continue;
      }
      const key = by === 'model' ? c.model : by === 'file' ? fileKey : f.agent;
      if (!groups.has(key)) groups.set(key, { key, agent: f.agent, models: new Set(), agg: emptyAgg() });
      const g = groups.get(key);
      g.models.add(c.model);
      addTo(g.agg, c);
    }
  }
  if (by === 'skill') {
    const rows = [...groups.values()]
      .map((g) => ({ key: g.key, calls: g.agg.skill_calls, agents: [...g.agents].sort() }))
      .sort((a, b) => b.calls - a.calls || a.key.localeCompare(b.key));
    return { by, rows, total: { ...finish(total), calls: rows.reduce((x, r) => x + r.calls, 0) } };
  }
  const rows = [...groups.values()]
    .map((g) => ({
      key: g.key,
      ...(by === 'file' ? { agent: g.agent } : {}),
      ...(by !== 'model' ? { models: [...g.models].sort() } : {}),
      ...finish(g.agg),
    }))
    .sort((a, b) => b.total - a.total);
  return { by, rows, total: finish(total) };
}

const n = (x) => x.toLocaleString('en-US');
export function renderTable(res) {
  if (res.by === 'skill') {
    if (!res.rows.length) return 'No Skill calls found.';
    return ['Skill  calls  agents', ...res.rows.map((r) => `${r.key}  ${r.calls}  ${r.agents.join(', ')}`), `TOTAL  ${res.total.calls}`].join('\n');
  }
  const head = { agent: 'Agent', model: 'Model', file: 'File' }[res.by];
  const cols = [head, 'calls', 'input', 'output', 'cache_read', 'cache_create', 'total', 'tool_use', 'dur., s'];
  const line = (k, r) => [k, n(r.calls), n(r.input), n(r.output), n(r.cache_read), n(r.cache_create), n(r.total), n(r.tool_uses), n(r.duration_s)];
  const rows = res.rows.map((r) => line(r.key + (r.agent && res.by === 'file' ? ` (${r.agent})` : ''), r));
  rows.push(line('TOTAL', res.total));
  const w = cols.map((c, i) => Math.max(c.length, ...rows.map((r) => r[i].length)));
  const fmt = (r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ');
  const t = res.total;
  const period = t.first ? `Period: ${t.first} .. ${t.last}\n` : '';
  const skills = `\nSkill calls: ${t.skill_calls} (breakdown: --by skill)`;
  return [period + fmt(cols), w.map((x) => '-'.repeat(x)).join('  '), ...rows.map(fmt)].join('\n') + skills;
}

function parseArgs(argv) {
  const o = { by: 'agent', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (['--project', '--session', '--since', '--until', '--by'].includes(a)) o[a.slice(2)] = argv[++i];
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!['agent', 'model', 'file', 'skill'].includes(o.by)) throw new Error('--by: agent|model|file|skill');
  for (const k of ['since', 'until']) if (o[k] && isNaN(Date.parse(o[k]))) throw new Error(`--${k}: invalid ISO date`);
  return o;
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (o.help) {
    console.log('usage.mjs [--project <dir>] [--session <id>] [--since <ISO>] [--until <ISO>] [--by agent|model|file|skill] [--json]');
    return;
  }
  const projectDir = o.project || join(homedir(), '.claude', 'projects', slugOf(projectRoot()));
  if (!existsSync(projectDir)) { console.error(`Directory not found: ${projectDir}`); process.exit(1); }
  const res = aggregate({ projectDir, session: o.session, since: o.since, until: o.until, by: o.by });
  console.log(o.json ? JSON.stringify(res, null, 2) : renderTable(res));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
