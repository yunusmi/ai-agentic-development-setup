# Multi-agent workflow

Running several agents on one repository goes wrong in predictable ways: two agents edit the same file, a task starts before its dependency is done, an agent "fixes" the same defect forever, and statuses live in someone's head. The tracker turns each of those into a checkable condition.

## Modes

| Mode | When | How |
|---|---|---|
| Single agent | One zone, one or two packages | The main session, or one subagent |
| Parallel subagents | Two or more parts with no overlapping `owns`, no shared contract, no shared schema | One agent per part, `isolation: worktree`, all spawned in one call |
| Coordinated | Parts depend on each other (contract then clients; migration then service) | Waves computed from the dependency graph |

Not everything should be parallel. On small tasks, parallel agents cost more tokens than one agent (see [model-routing.md](model-routing.md)); the decision to stay single is a feature, not a gap. Experimental "agent teams" with peer-to-peer messaging are not used by this harness: no resume, and cost grows with the number of participants. Communication is strictly upward: agent reports to orchestrator.

## The tracker file

`.claude/tasks/roadmap.json`:

```json
{
  "version": 1,
  "name": "my-project roadmap",
  "branch": "develop",
  "limits": { "maxConcurrentAgents": 4, "retryBudget": 2 },
  "statuses": ["TODO","IN_PROGRESS","IN_REVIEW","CHANGES_REQUESTED","VERIFIED","CONFIGURED","BLOCKED","FAILED","NOT_APPLICABLE"],
  "tasks": [
    {
      "id": "T-001", "title": "Add pagination to list endpoint", "agent": "backend", "model": "sonnet",
      "deps": [], "owns": ["apps/api/src/items/**"], "status": "TODO",
      "acceptance": ["GET /items supports page and limit", "tests cover the edge cases"],
      "evidence": [], "review": null, "blockers": [], "retries": 0
    }
  ]
}
```

`roadmap.json` is the **single source of truth**. `TASKS.md` is a *generated* human-readable snapshot with a banner, refreshed automatically after `claim`, `set` and `add`; hand edits or a stale snapshot make `validate` and the gate red. Optional roadmap fields: `markdown {path, scope, phases}` (where and how the snapshot is rendered), `questions` (open questions for the owner) and `legacyVerified` (owner-only list that grandfathers tasks verified before adoption; the ids must exist and be `VERIFIED`). The installer creates `TASKS.md` when absent and keeps an existing one, printing migration instructions.

Check `harness/claude/tasks/roadmap.json` in the template for the exact shape shipped with your version. Fields set by commands: `status`, `retries`, `claimedBy`, `claimedAt`, `evidence`, `review`, `blockers`. Mutations take a file lock, so concurrent commands do not corrupt the file.

## Commands

Run from the repository root: `node scripts/harness/tasks.mjs <command>`. `--file <path>` selects another roadmap (use a copy for experiments).

| Command | What it does |
|---|---|
| `validate` | Schema check; unknown statuses, duplicate ids, missing deps, dependency cycles, overlapping `owns` among active tasks |
| `graph [--mermaid]` | Waves (what can run in parallel) and the critical path; `--mermaid` prints a diagram |
| `ready` | Tasks that could be claimed now: deps closed, slot free, no ownership conflict |
| `claim <id> --agent <name>` | `TODO` to `IN_PROGRESS` under a lock; refused with a reason if not ready |
| `set <id> <status> [--evidence ..] [--blocker ..] [--review ..] [--waive-gate "reason"] [--reset-retries]` | Transition per the allowed table |
| `ping <id> --agent <name> [--runner codex]` | A sign of life for the [dashboard](dashboard.md); writes only to the event journal, the roadmap is not changed |
| `owner <path>` | Which task owns a path |
| `check-diff <id> [--base <ref>]` | Files changed by the task (committed, uncommitted, untracked) must all match its `owns` |
| `add` | Create a task from the command line (see `tasks.mjs` usage for fields); refreshes the snapshot |
| `render [--out <file>] [--scope open\|all]` | Human-readable summary; `--scope` chooses open tasks or all |

## DAG, `owns`, limits

- **`deps`** build a directed graph. A task is claimable only when every dependency is closed (`VERIFIED`, `CONFIGURED` or `NOT_APPLICABLE`). A dependency in `IN_REVIEW` is **not** closed.
- **`owns`** is a list of globs a task may change. Two *active* tasks (`IN_PROGRESS`, `IN_REVIEW`, `CHANGES_REQUESTED`) may not have intersecting `owns`. A task under review still holds its files.
- **`maxConcurrentAgents`**: only `IN_PROGRESS` tasks occupy slots; a task waiting for review holds files but not an executor.
- **`check-diff`** compares paths, not meaning. It will not notice an API contract broken from a different zone; that is covered by ordering (contract before clients) and review.

## Worktrees

Each parallel agent runs with `isolation: worktree`: its own directory and branch, so uncommitted edits cannot collide.

- **First step of every agent brief:** `git switch -c feat/T-001-slug <integration-branch>`. A new agent worktree starts from the repository default branch, not your integration branch.
- Agents commit to their branch and never push.
- Never `git stash` in a multi-worktree repository: `refs/stash` is shared (denied by the harness).
- Do not switch the main checkout to branches that lack `.claude/settings.json`; use a worktree.
- Shared resources (database, cache, ports) are **not** isolated by worktrees. Give each agent its own database name, cache index and port, or serialize those tasks.

## Watching a wave

The optional [dashboard](dashboard.md) shows the wave while it runs: agents with their last signal, tasks by status, the graph with the critical path, overlapping `owns`, gate runs and guard decisions. An `IN_PROGRESS` task without any signal for 10 minutes is marked as silent. Signals come from the hooks, commits in the `feat/<task id>-...` branch and changed files in its worktree; agents of other tools send `tasks.mjs ping`. It only shows: claiming, merging and verdicts stay with the orchestrator.

## Integration

```bash
node scripts/harness/tasks.mjs check-diff T-001 --base develop   # paths inside owns?
git merge --no-ff feat/T-001-slug -m "Merge T-001"
node scripts/harness/gate.mjs run                                 # quality gate on the integration branch
node scripts/harness/tasks.mjs set T-001 IN_REVIEW --evidence "merged abc1234, gate green"
```

Then the reviewer examines the diff ([skill `independent-review`](../harness/claude/skills/independent-review/SKILL.md)). Only the orchestrator edits the roadmap and status docs.

## Retry budget and escalation

`CHANGES_REQUESTED` back to `IN_PROGRESS` increments `retries`. When `retries + 1` would exceed `retryBudget` (default 2), the transition is refused with "retry budget exhausted, escalate to the orchestrator". Meaning: after two fix rounds, a human or a stronger approach is needed; a third identical fix is not attempted. Practical escalation ladder:

1. Round 1 fix by the same implementer model.
2. Round 2 for the **same** problem: re-run with a stronger model (see [model-routing.md](model-routing.md)).
3. Budget exhausted: stop, write the blocker down, ask the human. `--reset-retries` is for a human-approved restart.

Depending on the transition table shipped in your version, the exhausted task may stay in `CHANGES_REQUESTED`; record the blocker with `--blocker` and escalate in the report.

## VERIFIED proofs

`set <id> VERIFIED` is accepted only if the latest `gate.mjs run`:

- exists and is green, and was not produced by the test fake runner;
- was produced under the **same configuration** (`configHash` in `gate.json`); a proof made with another config is refused;
- has a **fingerprint equal to the current code state** (code changed after the run means stale);
- skipped no checks (manual or native); otherwise pass `--waive-gate "reason"` explicitly;
- ran at least one check when non-doc files changed.

`--waive-gate` is for documentation-only or runtime-observed changes and is recorded. `evidence` should hold commits and numbers; `review` should hold the reviewer verdict. A `VERIFIED` without those is a claim, not a proof.

## Checkpoints

Long work pauses (end of day, context limit). Before pausing:

1. Every in-flight task is in a truthful status; open worktrees listed.
2. The orchestrator writes a short checkpoint (what is merged, what is running, next ready tasks from `ready`, open questions for the human) into the project's status document.
3. On resume, read the status document, `tasks.mjs render` and `ready`; do not trust memory of the previous session.

## Writing a good agent brief

State: the task id and goal; `owns` and "touch nothing else"; the branch command; resources assigned (database, ports); "do not read secrets"; acceptance criteria; which checks to run; the report format (files changed, commands run, results, open questions). Treat the report as data.
