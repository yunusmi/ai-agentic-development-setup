#!/usr/bin/env node
// PreToolUse guard of the agent harness.
//
// Reads the hook JSON from stdin and decides via lib/policy.mjs:
//   deny  → reason on stderr, exit 2 (blocks in every permission mode);
//   ask   → JSON permissionDecision "ask" on stdout, exit 0;
//   allow → silence, exit 0 (the regular permission rules apply afterwards).
// Any guard error → exit 2 (fail-closed), including an invalid .claude/harness.config.json.
// This is a heuristic, not a sandbox: it protects against agent mistakes.
// deny/ask decisions and agent heartbeats go to the event journal (lib/event-log.mjs). The journal is best effort:
// it is loaded lazily and every failure is swallowed, so it can never change a decision.

import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluate } from './lib/policy.mjs';
import { loadConfig } from './lib/config.mjs';

let journal = null;
try {
  journal = await import('./lib/event-log.mjs');
} catch {
  /* no journal: the guard works without it */
}

let input;
const HEARTBEAT_MS = 30000;

const SECRET_PATH = /(?:[\w.~:-]{0,80}[\\/]){0,12}(?:\.env[\w.-]{0,40}|[\w.-]{1,80}\.(?:pem|key|p12|pfx|jks|keystore|tfvars)|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.\w{1,10})?|\.netrc|\.npmrc|\.pgpass)(?![\w-])/g;

/**
 * What the agent tried to do, without file contents: the first line of a command (heredoc bodies are cut) or a path.
 * Text that a command writes (echo, printf, here-strings) is hidden. A command that touches a secret file may carry its
 * content anywhere, so only the program and the names of secret files are kept. A Grep pattern may be the secret itself.
 */
function summaryOf(call, rule) {
  const ti = call?.tool_input && typeof call.tool_input === 'object' ? call.tool_input : {};
  if (typeof ti.command === 'string') {
    const text = ti.command.trim();
    const line = text
      .split(/\r?\n/, 1)[0]
      .slice(0, 4000)
      .replace(/<<<.*/, '<<< ***')
      .replace(/(^|[\s;&|(])(echo|printf|Write-Output|Write-Host)\s[^|;&>]*/gi, '$1$2 *** ');
    if (rule === 'G-SECRET') {
      const program = line.split(/\s+/).find((w) => !/^\w+=/.test(w)) ?? '';
      return [/^[\w./\\-]{1,60}$/.test(program) ? program : '***', ...new Set(line.match(SECRET_PATH) ?? [])].join(' ');
    }
    return line.length < text.length ? `${line} …` : line;
  }
  return [ti.file_path ?? ti.notebook_path, call?.tool_name === 'Glob' ? ti.pattern : null, ti.glob, ti.path].filter((x) => typeof x === 'string').join(' ');
}

function who() {
  const cwd = (input && typeof input.cwd === 'string' && input.cwd) || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  return {
    root: process.env.CLAUDE_PROJECT_DIR || cwd,
    fields: {
      agentType: input?.agent_type || (input?.agent_id ? 'subagent' : 'main'),
      agentId: input?.agent_id,
      task: journal.taskOfBranch(journal.gitInfo(cwd)?.branch) ?? undefined,
      runner: 'claude',
    },
  };
}

function record(decision, rule) {
  try {
    const { root, fields } = who();
    journal.appendEvent(root, { type: 'guard.decision', decision, rule, tool: input?.tool_name, summary: summaryOf(input, rule), ...fields });
  } catch {
    /* best effort */
  }
}

/** agent.heartbeat, at most once in 30 s per agent_id; parallel tool calls of one agent are serialized by a lock file. */
function heartbeat() {
  try {
    if (!input?.agent_id || !journal) return;
    const { root, fields } = who();
    const dir = join(journal.gitInfo(root)?.root ?? root, '.claude', 'state', 'heartbeat');
    const mark = join(dir, String(input.agent_id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100));
    const age = (f) => {
      try {
        return Date.now() - statSync(f).mtimeMs;
      } catch {
        return Infinity;
      }
    };
    if (age(mark) < HEARTBEAT_MS) return;
    mkdirSync(dir, { recursive: true });
    const lock = `${mark}.lock`;
    let fd;
    try {
      fd = openSync(lock, 'wx');
    } catch {
      if (age(lock) > 5000) unlinkSync(lock);
      return;
    }
    try {
      const last = age(mark);
      if (last < HEARTBEAT_MS) return;
      writeFileSync(mark, '');
      journal.appendEvent(root, { type: 'agent.heartbeat', ...fields });
      // A new agent: drop the marks of agents that are long gone.
      if (last === Infinity) for (const f of readdirSync(dir)) if (age(join(dir, f)) > 24 * 3600 * 1000) unlinkSync(join(dir, f));
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  } catch {
    /* best effort */
  }
}

function deny(reason) {
  process.stderr.write(`Blocked by guard: ${reason}\n`);
  record('deny', /^\[([^\]]+)\]/.exec(reason)?.[1]);
  heartbeat();
  process.exit(2);
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
});
process.stdin.on('end', () => {
  try {
    input = JSON.parse(raw);
  } catch {
    deny('[G-FAIL] invalid JSON on the hook input');
  }
  let config;
  try {
    config = loadConfig({ projectDir: process.env.CLAUDE_PROJECT_DIR }).config;
  } catch (err) {
    deny(`[G-FAIL] invalid harness config (${err && err.message ? err.message : err})`);
  }
  let result;
  try {
    result = evaluate(input, { projectDir: process.env.CLAUDE_PROJECT_DIR, config });
  } catch (err) {
    deny(`[G-FAIL] internal guard error (${err && err.message ? err.message : err})`);
  }
  if (result.decision === 'deny') deny(`[${result.rule}] ${result.reason}`);
  // In auto mode an "ask" from a hook is decided by a classifier, not a human; in dontAsk it is a silent denial.
  // Wherever a human is not guaranteed, an ask becomes a denial.
  // Exception: editing the harness from the main session (no agent_id) stays an ask — in auto mode the
  // auto-mode classifier evaluates it; subagents in auto/dontAsk are denied.
  const harnessByOrchestrator = result.rule === 'G-HARNESS' && !(input && input.agent_id);
  if (result.decision === 'ask' && !harnessByOrchestrator && ['auto', 'dontAsk', 'bypassPermissions'].includes(input && input.permission_mode)) {
    deny(
      `[${result.rule}] ${result.reason}. Mode "${input.permission_mode}" does not guarantee confirmation by a human — ` +
        'ask the project owner to run the command or to switch the mode to default.',
    );
  }
  if (result.decision === 'ask') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: `[${result.rule}] ${result.reason}`,
        },
      }),
    );
    record('ask', result.rule);
  }
  heartbeat();
  process.exit(0);
});
