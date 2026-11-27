---
name: orchestrate
description: Use ALWAYS when a task spans more than one zone, can be parallelised across subagents, or must be resumed after a pause. Covers classification, decomposition into roadmap.json, DAG and owns via tasks.mjs, agent/model choice, worktrees, integration, review, checkpoint.
---

# orchestrate - Lead Orchestrator

## When to activate
- The task is wider than one agent zone (`.claude/agents/*.md`) or consists of several independent parts.
- Work must resume after a pause or usage limit (checkpoint in your status file).
Do not activate for an edit in one file/package - just do it yourself (Single Agent Mode).

## Preconditions
- The integration branch exists (default: `branch` in `.claude/tasks/roadmap.json`); `git status` is clean or understood.
- `node scripts/harness/tasks.mjs validate` is green.

## Modes
| Mode | When | How |
|---|---|---|
| Single Agent | one zone, small, nothing parallel | yourself or one subagent; no worktree needed |
| Parallel Subagents | 2+ parts with disjoint `owns`, API contract and DB schema | one agent per part, `isolation: worktree`, launched in ONE message |
| Coordinated | parts depend on each other (API contract -> clients; migration -> service) | waves by `graph`: contract/schema owner first, consumers after |

## Workflow
1. **Classify and assess risk**: zones, contracts (public API: additive only), DB schema, ports/containers, business invariants.
   External actions (push to protected branches, deploy, prod) belong to the human owner only.
2. **Decompose**: tasks of at most one day, added with `node scripts/harness/tasks.mjs add T-NNN --title "..." [--agent] [--deps] [--owns "a,b"] [--acceptance "a; b"]`
   (`roadmap.json` is the source of truth; never edit the generated `TASKS.md` by hand). Fields: `id, phase, priority, title, agent, model, deps, owns (globs), acceptance`.
   `owns` must not overlap between active tasks; shared files (tracker, status) are touched by the orchestrator only.
3. **Graph**: `node scripts/harness/tasks.mjs validate` (cycles, unknown deps, owns conflicts) -> `graph` (waves, critical path) -> `ready`.
4. **Model routing** (set `model` in the agent frontmatter or per call; a skill does not switch models):
   haiku - discovery, summaries, measurements; sonnet - implementation, tests, QA; opus - review, architecture, security.
   Escalation: a repeat of CHANGES_REQUESTED on the same problem -> next call with `model: opus`.
5. **Claim and launch**: `node scripts/harness/tasks.mjs claim T-NNN --agent <name>` (respects `limits.maxConcurrentAgents`),
   then a subagent with the brief below. Independent tasks go in one message. Give each agent its own DB name/ports.
6. **Integrate**: `tasks.mjs check-diff T-NNN --base <branch>` (changes outside owns - do not merge) ->
   `git merge --no-ff -m "Merge T-NNN"` -> `node scripts/harness/gate.mjs run` (normal flow: WITHOUT `--base`) ->
   `tasks.mjs set T-NNN IN_REVIEW --evidence "<command -> result>"`.
7. **Review**: call skill `independent-review`. On CHANGES_REQUESTED the executor fixes. Retry budget (`limits.retryBudget`, 2):
   when exhausted, `tasks.mjs set <id> BLOCKED --blocker "<reason>"` and escalate; other tasks continue.
   Only the human owner lifts a block: `tasks.mjs set <id> IN_PROGRESS --reset-retries` (from BLOCKED only, recorded in history).
   VERIFIED needs `--evidence`, `--review "<summary>"` in the same call and a green gate on the current fingerprint:
   `tasks.mjs set T-NNN VERIFIED --review "<summary>" --evidence "<proof>"`.
   A gate with skipped checks is not proof - add an explicit `--waive-gate "<reason>"`.
8. **Post-integration**: run the full project checks (lint, typecheck, tests, harness tests) on the integration branch.
9. **Usage**: `node scripts/harness/usage.mjs --by agent|model|skill` shows token spend per agent/model and skill calls.
10. **Checkpoint** on pause/limit: statuses in the tracker, the `TASKS.md` snapshot refreshes itself after claim/set/add (`tasks.mjs render` prints it), a "Checkpoint" section in your status file
    (what was interrupted, where the worktrees are, how to continue), commit.

## Brief for a subagent (template)
```
Task T-NNN (<phase>). You are in an isolated worktree. FIRST step: `git switch -c feat/T-NNN-slug <integration branch>`.
Zone (owns): <globs>. Touch nothing else. Do not read .env. Resources: <DB/ports>.
Goal and acceptance criteria: <...>. Checks: <commands>. Before finishing: call skill `quality-gate`, then check-diff + `gate.mjs run`.
For schema changes call skill `database-migration`.
Commit to your branch, do not push. Report: Summary · Commit · Files · Checks · Not done · Risks.
```
A worktree starts from the default branch, so the first step is mandatory. If the task branch has no harness
(e.g. a hotfix), run the gate script from the main checkout but execute it from the task's worktree
(`cd <worktree> && node "$CLAUDE_PROJECT_DIR/scripts/harness/gate.mjs" run`). NEVER switch the main checkout to a branch
without `.claude/settings.json` and hooks - the guard would switch off for the whole session.

## Acceptance
Every task: evidence (command -> result), review by someone other than the executor, `check-diff` OK, gate green.

## Refusals and escalation
Guard/permissions refused - do not bypass; tell the owner what is needed and why. External blocker (billing, access) -
BLOCKED with a reason, continue independent tasks. Subagent returned no report - inspect its branch/worktree and ask again.
Do not use `git stash` (the stash is shared across worktrees).
