---
name: independent-review
description: Use ALWAYS before moving a task to VERIFIED and whenever you act as the reviewer. Briefing the read-only reviewer agent, diff and criteria, at most 2 rounds, handling the verdict, separate security review.
---

# independent-review

## When to activate
Task is IN_REVIEW. The executor does not approve their own work; the reviewer does not fix code (enforced by the guard rule
G-REVIEWER and `disallowedTools`), so they cannot approve "their own" fixes either.

## Preconditions
Statuses change only through `tasks.mjs set`; `roadmap.json` is the source of truth and the generated `TASKS.md` snapshot refreshes itself - never edit it by hand.
Changes are merged into the integration branch (or the task branch exists); base/merge commit known; acceptance criteria in `roadmap.json`.

## Workflow
1. Brief the `reviewer` agent: task ID, base and diff (`git diff <base>...<branch>`), acceptance criteria, special risks
   (API contract, migrations, security). Pass facts and code, not your conclusions.
2. The reviewer follows its checklist (`.claude/agents/reviewer.md`): correctness, security, architecture and `.claude/rules`,
   dependencies, performance, API compatibility, tests, regressions, `owns`. It may run tests/lint but not modify anything.
3. Verdict -> tracker. Accepted: `node scripts/harness/tasks.mjs set T-NNN VERIFIED --review "<summary>" --evidence "<proof>"`
   (needs a green gate on the current fingerprint; a gate with skipped checks needs `--waive-gate "<reason>"`).
   Changes needed: `set T-NNN CHANGES_REQUESTED`; the executor fixes; re-review by the same reviewer via SendMessage (context kept).
4. Budget: 2 rounds per task. If critical findings remain after round 2: `set <id> BLOCKED --blocker "<reason>"` and escalate to the owner
   (lifting a block is the owner's call: `set <id> IN_PROGRESS --reset-retries`, from BLOCKED only, recorded in history).
   Small fixes the reviewer considers sufficient without another round must be locked in by regression tests.
5. Security review: for auth, sessions, uploads, public forms, payment logic and the harness itself - additionally run the built-in
   `/security-review` or a reviewer with an explicit focus on bypasses.

## Reviewer output
Findings by severity (critical / important / minor), each with `file:line`, what is wrong, failure scenario; a verdict per task.

## Refusals and escalation
If the guard stops a reviewer's check, the reviewer states what to verify manually; the orchestrator runs it and attaches the result.
