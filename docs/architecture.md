# Architecture

## Design principles

1. **Enforce in code, advise in text.** Anything whose violation is costly (secrets, protected branches, production, destroying shared state) is enforced by permissions and hooks. Prompts only explain intent.
2. **Fail closed.** If the guard cannot decide (bad JSON, parse error, exception, timeout), the call is blocked.
3. **Several independent layers.** No single layer is trusted: permissions, guard, reviewer allowlist, gate, tracker and a human back each other up.
4. **Zero dependencies.** Plain Node.js (18+) scripts; everything is readable and auditable in minutes.
5. **Progressive disclosure.** A short global `CLAUDE.md`; scoped rules and skills load only when relevant, which keeps the starting context small.
6. **Evidence over claims.** A task is `VERIFIED` only with a gate proof bound to a code fingerprint.

## Components

| Component | Files (installed) | Type | Runs when |
|---|---|---|---|
| Permissions | `.claude/settings.json` (`permissions`) | [TECH] | Before every tool call, evaluated by Claude Code |
| Guard | `.claude/hooks/guard.mjs`, `hooks/lib/{policy,shell,config}.mjs` | [TECH] | `PreToolUse` for Bash, PowerShell, Monitor, Read, Edit, Write, NotebookEdit, Grep, Glob and MCP tools |
| Config | `.claude/harness.config.json` | data | Loaded by the guard and by scripts (separate loaders, no cross imports) |
| Gate | `scripts/harness/gate.mjs` | [TECH] | Manually (`run`), on `Stop` and `SubagentStop` (`stop-hook`), on `SubagentStart` |
| Tracker | `scripts/harness/tasks.mjs`, `lib/tasks-core.mjs`, `.claude/tasks/roadmap.json` | [TECH] | Invoked by the orchestrator |
| Usage meter | `scripts/harness/usage.mjs` | tool | On demand |
| Event journal | `.claude/state/events.jsonl`; `scripts/harness/lib/events.mjs`, `.claude/hooks/lib/event-log.mjs` | data, best effort | Appended by the guard, the gate, the tracker and the dashboard |
| Dashboard (optional) | `scripts/harness/dashboard/` | tool; its write protection is [TECH] | Started by the owner, see [dashboard.md](dashboard.md) |
| Agents | `.claude/agents/*.md` | [TECH] for tool allowlists and model, [LLM] for the prompt body | When an agent is spawned |
| Skills / rules / CLAUDE.md | `.claude/skills`, `.claude/rules`, `CLAUDE.md` | [LLM] | Loaded by the model by trigger or path |

## Tool-call path

```mermaid
sequenceDiagram
  participant Model
  participant CC as Claude Code
  participant Perm as settings.json permissions
  participant Guard as guard.mjs
  participant Human
  participant Tool
  Model->>CC: tool call
  CC->>Perm: deny / ask / allow?
  alt platform deny (from either layer)
    Perm-->>Model: refused
  else continue
    CC->>Guard: JSON on stdin (tool_name, tool_input, cwd, permission_mode, agent_id)
    alt invalid JSON or exception
      Guard-->>CC: deny [G-FAIL], exit 2
    else rule says deny
      Guard-->>CC: stderr [G-*], exit 2
    else rule says ask and mode is auto, dontAsk or bypass
      Guard-->>CC: deny (no human guaranteed), exit 2
    else rule says ask
      Guard-->>CC: permissionDecision ask
      CC->>Human: confirm?
      Human-->>CC: yes / no
    else allow
      Guard-->>CC: silent, exit 0
    end
    CC->>Tool: run
    Tool-->>Model: result
  end
```

Notes:

- Permissions and the guard are independent layers. Both apply to a call and a deny from either wins; do not rely on a strict ordering between them. A guard `deny` applies in every permission mode.
- For Bash and PowerShell the guard splits the command into segments (pipes, `&&`, `;`, subshells, `bash -c` payloads) and takes the **strictest** decision among them.
- Exit code 2 plus a message on stderr is how a hook blocks a call; an `ask` is a JSON object on stdout with exit 0.

## Data flow of a task

```mermaid
stateDiagram-v2
  [*] --> TODO
  TODO --> IN_PROGRESS: claim (deps closed, free slot, no owns conflict)
  TODO --> BLOCKED
  IN_PROGRESS --> IN_REVIEW: checks and check-diff pass
  IN_PROGRESS --> BLOCKED
  IN_PROGRESS --> FAILED
  IN_PROGRESS --> CONFIGURED
  IN_REVIEW --> VERIFIED: independent review and gate proof
  IN_REVIEW --> CHANGES_REQUESTED
  IN_REVIEW --> CONFIGURED
  CHANGES_REQUESTED --> IN_PROGRESS: retries below retryBudget
  BLOCKED --> TODO
  BLOCKED --> IN_PROGRESS
  CONFIGURED --> VERIFIED: confirmed at runtime
  CONFIGURED --> IN_REVIEW
  VERIFIED --> NOT_APPLICABLE
  FAILED --> NOT_APPLICABLE
  NOT_APPLICABLE --> [*]
```

The authoritative transition table lives in `scripts/harness/lib/tasks-core.mjs` (`TRANSITIONS`); this diagram is a snapshot, so check the file if you extend it. Statuses `IN_PROGRESS`, `IN_REVIEW` and `CHANGES_REQUESTED` are *active*: they hold their `owns` globs. Only `IN_PROGRESS` occupies an agent slot. `VERIFIED`, `CONFIGURED` and `NOT_APPLICABLE` count as closed for dependents.

## A multi-agent wave

```mermaid
flowchart TB
  S["Request"] --> CL["Classify: single, parallel, coordinated"]
  CL --> DC["Decompose into roadmap.json: id, deps, owns, acceptance"]
  DC --> VG["tasks.mjs validate, graph, ready"]
  VG --> CM["tasks.mjs claim T-1 --agent x"]
  CM -->|"refused: deps, limit, owns"| VG
  CM --> AG["Spawn agent with isolation: worktree and a brief"]
  AG --> SW["First step: git switch -c feat/T-1-slug from integration branch"]
  SW --> WK["Work inside owns; commit on the branch; no push"]
  WK --> SP["SubagentStop gate"]
  SP -->|"red, up to 2 blocks"| WK
  SP --> CD["Orchestrator: tasks.mjs check-diff T-1 --base integration"]
  CD -->|"files outside owns"| WK
  CD --> MG["git merge --no-ff"]
  MG --> GR["gate.mjs run on the integration branch"]
  GR --> IR["set IN_REVIEW --evidence"]
  IR --> RV["Reviewer agent, read-only"]
  RV -->|"changes needed, retries below budget"| WK
  RV -->|"accepted"| VF["set VERIFIED --review (needs gate proof)"]
  RV -->|"budget exhausted"| ES["Escalate to a human"]
```

The first step inside a worktree agent is creating a feature branch from the integration branch, because a freshly created agent worktree starts from the repository's default branch, not from your integration branch.

## Event journal and dashboard

```mermaid
flowchart LR
  GD["guard.mjs"] -->|"deny, ask, heartbeat"| EV["events.jsonl"]
  GT["gate.mjs"] -->|"runs, blocks, agent start and stop"| EV
  TS["tasks.mjs"] -->|"claim, status, ping"| EV
  EV --> ST["dashboard: state.mjs"]
  RM["roadmap.json, gate.json, agents/*.md, config"] --> ST
  GI["git: worktrees, branches, files"] --> ST
  ST --> SV["server.mjs on 127.0.0.1"]
  US["Claude Code transcripts"] -->|"usage.mjs"| SV
  SV -->|"state and live stream"| UI["browser"]
  UI -->|"settings: only with --allow-writes and the token"| SV
```

The journal is an observer: a failure to write it never changes a decision of the guard or the gate, and nothing in the harness makes a decision from it. The dashboard uses the tracker logic of `lib/tasks-core.mjs` and has no tracker rules of its own. Agent worktrees write to the journal of the main checkout, so one server sees all of them.

## Layers and who owns them

```mermaid
flowchart LR
  subgraph TECH["[TECH] independent of the model"]
    A["permissions deny / ask"]
    B["guard G-* fail-closed"]
    C["reviewer: disallowedTools + G-REVIEWER"]
    D["Stop / SubagentStop gate"]
    E["tracker: owns, limits, proofs"]
  end
  subgraph LLM["[LLM] guidance only"]
    F["CLAUDE.md"]
    G["skills and rules"]
    H["orchestrator briefs"]
  end
  LLM --> TECH
  TECH --> I["Human approval for the irreversible"]
```

## File layout

Template repository (no leading dots, so nothing activates inside the template):

```
bin/install.mjs
harness/claude/{settings.json, harness.config.json, hooks/, agents/, skills/, rules/, tasks/}
harness/scripts/{gate,tasks,usage}.mjs, lib/, tests/, dashboard/
harness/CLAUDE.md
harness/github/workflows/
docs/
```

Installed project:

```
.claude/{settings.json, harness.config.json, hooks/, agents/, skills/, rules/, tasks/, state/}
scripts/harness/{gate,tasks,usage}.mjs, lib/, tests/
scripts/harness/dashboard/    (with --with-dashboard)
CLAUDE.md
.github/workflows/            (with --with-ci)
```

`.claude/state/` holds runtime state such as the last gate result (`gate.json`) and the event journal (`events.jsonl`). Add it to `.gitignore`.

Tests import code by paths relative to themselves, so they work in both layouts.
