# Case study: adopting the harness in a production monorepo

Anonymized. The subject is a production monorepo with a web frontend, an API with a background worker, an iOS app and an Android app, developed with heavy Claude Code use by a very small team. Numbers are rounded and illustrative.

## Situation before

- Safety was text only: a project instruction file said "do not push to main", "do not read secrets", "do not touch production".
- The local permission mode was permissive (no prompts) with blanket allow rules for shell, edit and write; no shared deny list in git.
- No hooks, no quality gate in the agent loop, no machine-readable task state (a long hand-edited task list), CI existed but did not run.
- Subagents had no model assignment, so even trivial searches ran on the most expensive model.
- A single instructions file kept growing; mandatory reading at the start of every session was on the order of tens of thousands of tokens.
- Parallel work already happened (several branches from one base) but relied on discipline and prose.

## What failed (and what was observed)

| Failure | Consequence |
|---|---|
| Agent installed a system package nobody asked for | Unreviewed change to the developer machine |
| `git stash` used from parallel agents | Shared stash ref; risk of one agent restoring another's work |
| Main checkout switched to a branch without the harness settings | Settings are re-read live: the guard disappeared for the whole session |
| A hook `ask` in an automatic permission mode was answered without a human | The "human in the loop" assumption was false |
| Gate said green for changed scripts outside any workspace | "Green" meant "understood nothing" |
| Test environment pointed a debug build at a real API | Tests against production data |
| Reviewer could run commands that write (snapshot update, auto-fix) | "Read-only" reviewer was not read-only |

## What changed

1. **Shared permissions in git**: explicit deny for secrets, force push, protected-branch push, remote shells, production compose; ask for destructive git and for edits of the harness; the dangerous bypass mode disabled.
2. **A PreToolUse guard** that parses shell commands into segments, with a family of rules, fail-closed, with hundreds of adversarial tests.
3. **Ask-to-deny conversion** in modes with no guaranteed human.
4. **Reviewer isolation**: platform tool restriction plus a Bash allowlist.
5. **Quality gate** on Stop and SubagentStop with a fingerprint, a block budget and an "uncovered paths" fail-safe.
6. **A JSON tracker** with dependencies, ownership, limits, retry budget and gate-bound `VERIFIED`.
7. **Context diet**: a short global file, scoped rules and trigger skills; the project-specific part of the starting context shrank by about three quarters.
8. **Model routing**: small model for discovery, mid-tier for implementation, strongest for review; measured from transcripts.
9. **Test-environment guards** that refuse non-local targets, and live QA on browser, simulator and emulator.

## Incidents found by live checks and how they shaped rules

| Live finding | Rule or change |
|---|---|
| An unrequested system package install | `G-INSTALL` (ask) |
| Stash in multi-worktree repo | `git stash` denied (`G-GIT-DESTR`), documented why |
| Guard vanished on a settings-less branch | Policy: never switch the main checkout; branches in worktrees only |
| Hook `ask` resolved by a classifier in automatic mode | Guard turns `ask` into `deny` in `auto`/`dontAsk`/bypass; single documented exception for harness edits from the main session |
| Reviewer ran a snapshot-update flag | `G-REVIEWER` allowlist rejects `-u`, `--fix`, redirects, `node -e` |
| Gate green on loose scripts | Uncovered paths now red; loose scripts get `node --check` and nearby tests |
| Subagent in the shared checkout blocked for edits it did not make | `SubagentStart` fingerprint snapshot; released if the fingerprint is unchanged |
| An agent looping on a red gate | Block budget per fingerprint and per session with a visible escalation message |
| `grep -r` over a secret tree gave a one-click disclosure | Recursive search over a secret directory became a deny in every mode; remaining shapes documented as limitations |
| A variable-built remote command was not blocked | Documented bypass class; recommendation of isolation for unattended runs |
| Two reviewer rounds: second found a regression introduced by the first fix | Retry budget of two and escalation, rather than endless rounds |

## Lessons

- Move rules from prose to code, but keep the prose: it explains intent and makes the model cooperative.
- Test the guardrails with live sessions, not only unit tests; several of the incidents above were invisible to unit tests.
- Fail-closed for security controls, fail-open with a visible escalation for quality controls.
- "Green" must mean something: uncovered means red; verified means a proof bound to code.
- Parallelism is not free: it is faster and costs more tokens; use it for independent, sizeable parts.
- Cheap models are good scouts, not authors of code that merges.
- Record limits honestly. The most useful sentence in the documentation is "this is a heuristic, not a sandbox".
