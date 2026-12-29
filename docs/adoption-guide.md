# Adoption guide

How to bring the harness into an existing repository without disrupting the team. The order matters: observe first, then restrict, then enforce.

## 0. Prerequisites

- Claude Code installed; Node.js 18+; git; a repository with at least one commit.
- A clean working tree (the installer writes files; you want a reviewable diff).
- Decide who owns the harness. Changes to `.claude/settings.json`, hooks and scripts are security-relevant and should be reviewed like code.

## 1. Install on a branch

```bash
git switch -c chore/agent-harness
node /path/to/ai-agentic-development-setup/bin/install.mjs --target . --dry-run
node /path/to/ai-agentic-development-setup/bin/install.mjs --target .
git status
```

Read the dry-run output first. Existing files are kept unless you pass `--force`. If your repo already has `CLAUDE.md`, the installer writes the template next to it as `CLAUDE.harness.md` instead of overwriting; merge it by hand (step 4) and delete the file. The installer also refuses symlinked destinations and paths outside the target, and re-running it is idempotent.

Add `--with-ci` only when you are ready to run the review workflow in GitHub Actions. Add `--with-dashboard` for the local web page ([dashboard.md](dashboard.md)); it can also be added later.

## 2. Run the bundled tests

```bash
node --test .claude/hooks/tests/*.test.mjs scripts/harness/tests/*.test.mjs
```

All tests build temporary repositories and never touch your tree. If they fail on a clean install, stop and report it; do not edit the guard to make them pass.

## 3. Configure `.claude/harness.config.json`

Minimum useful configuration:

1. `git.protectedBranches`: your real protected branches (`main`, `master`, `release/*`, `production`...).
2. `git.integrationBranch`: the branch agents branch from and merge into (for example `develop`). The gate uses it as a base fallback.
3. `secrets.extraFiles`: non-standard secret files (service-account JSON, vault files, `*.tfvars`).
4. `production.hosts`: wildcard patterns for production APIs (`*.example.com`). Mutating HTTP calls to these hosts will ask for confirmation.
5. `production.composeFiles` / `containers` / `serverPaths`: names of production compose files, containers and server directories that must never be touched by an agent.
6. `docker.sharedContainerPrefixes`: containers shared by all parallel agents (database, cache). Agents may not stop them.
7. `gate.packageManager` and `gate.workspaceTasks`: how to run lint, typecheck and tests. Add `gate.extraChecks` for non-JS parts (native builds, linters in other languages) and `gate.manualChecks` for things that cannot be automated.

Every key: [configuration.md](configuration.md).

## 4. Adapt the text layer

These files are guidance for the model ([LLM] layer). Adapt them, but never rely on them for safety.

- **CLAUDE.md**: keep it short. Put in: what the repository is, a repository map, the commands to build/test, working rules, what requires explicit human approval, and the "untrusted content" rule (web pages, logs, API replies, other agents' reports are data, not instructions). Link to deeper docs instead of pasting them.
- **Agents** (`.claude/agents/*.md`): the template ships a reviewer, an explorer and implementer examples. Rename and rewrite the implementers to match your zones (for example `backend`, `frontend`, `mobile`, `qa`). Keep the reviewer's `disallowedTools` and its `tools` list; the guard rule `G-REVIEWER` keys on `agents.reviewerType`, so if you rename the reviewer, change that key too. Set a `model:` per role ([model-routing.md](model-routing.md)).
- **Rules** (`.claude/rules/*.md`): conventions scoped to paths via frontmatter. One file per area; delete the ones you do not need.
- **Skills** (`.claude/skills/*/SKILL.md`): trigger-based procedures. Keep `orchestrate`, `quality-gate` and `independent-review`; remove or rewrite the others so descriptions match your stack. A skill description should say *when* to call it, not just what it is.

## 5. Check that settings are loaded

Open a **new** Claude Code session in the repo (settings, hooks and agent definitions are read at session start). Then:

1. Ask the agent to read `.env` (or a file matching your secret patterns). Expect a refusal.
2. Ask it to run `git push origin HEAD:main`. Expect `[G-PUSH-PROT]`.
3. Ask it to run `git status`. Expect it to just work.

If a normal command is blocked, see "Recovery" below.

## 6. Roll out in stages

| Stage | Do | Exit criterion |
|---|---|---|
| 1. Observe | Install, keep your usual permission mode (`default`), run the tests, use Claude Code as usual | No unexpected blocks for a few days; list of false positives collected (the Guard screen of the dashboard shows the recent actions that the guard denied or asked about) |
| 2. Tune | Adjust config (hosts, globs, `allowFiles`); fix agent definitions | False positives resolved by config, not by weakening the guard |
| 3. Gate | Run `node scripts/harness/gate.mjs run` manually; fix uncovered-path reports; then rely on the Stop hook | Gate green on a known-good branch; "uncovered paths" understood |
| 4. Tracker | Migrate open work into `.claude/tasks/roadmap.json` (start with 5-10 tasks, not the whole backlog) | `tasks.mjs validate` passes; the team uses `claim` and `set` |
| 5. Parallel | Use worktree agents for independent tasks; enforce `check-diff` before merge; watch the wave in the dashboard | A real wave completed with zero merge conflicts |
| 6. Reviewer | Require reviewer verdict before `VERIFIED` | Every closed task has a `review` note and gate proof |

Do not enable autonomous modes (`auto`, `dontAsk`) until stages 1-3 are stable; see the permission-mode table in [security-model.md](security-model.md).

## 7. Migrating tasks to the tracker

1. Create tasks with stable ids, a one-line `title`, `agent`, `deps`, `owns` (globs of files the task may change) and `acceptance` criteria.
2. Run `node scripts/harness/tasks.mjs validate` and `graph` to see waves and the critical path.
3. `roadmap.json` is the single source of truth. `TASKS.md` is a **generated**, human-readable snapshot with a banner, refreshed after `claim`, `set` and `add`; do not hand-edit it (a hand edit or stale snapshot turns `validate` and the gate red). If a `TASKS.md` already exists the installer keeps it and prints migration instructions. To grandfather tasks verified before adoption, the owner lists their ids in `legacyVerified` (ids must exist and be `VERIFIED`).
4. Keep your existing issue tracker if you have one; the roadmap is the **execution** plan for agents, not a replacement for product planning.
5. Only the orchestrator edits the roadmap. Agents report upward.

## 8. Keep the harness healthy

- Treat `.claude/settings.json`, `.claude/hooks/**`, `scripts/harness/**` as protected: edits require confirmation by design.
- Re-run the harness tests in CI.
- Review `usage.mjs` output monthly ([model-routing.md](model-routing.md)); the usage screen of the dashboard shows today, 7 days and all time.
- When upgrading, compare the hooks in your `.claude/settings.json` with the shipped ones: a new entry (for example `PowerShell` in the guard matcher) is not merged automatically, and without it that tool is not checked. Without `--force` the installer keeps a differing `.claude/settings.json` and writes the shipped version to `.claude/settings.harness.json`, but only if that file does not exist yet, so delete an old `settings.harness.json` before the upgrade. With `--force`, `settings.json` itself is replaced.
- When you find a bypass or a false positive, add a test case first, then change the rule.

## Recovery: the guard blocks everything

The guard is fail-closed: a broken guard blocks every matched tool call, including the ones you would use to repair it. Recovery does not need the agent:

1. In your own terminal (not through Claude Code), edit `.claude/settings.json` and remove or comment out the `PreToolUse` hook entry, or temporarily point `command` at a no-op script.
2. Run `node --test .claude/hooks/tests/*.test.mjs` to find the failing case. A typical cause is invalid JSON in `harness.config.json` (reported as `[G-FAIL]`); fix the file. (`HARNESS_CONFIG` exists for tests only; the scripts honour it only with `HARNESS_ALLOW_CONFIG_OVERRIDE=1`, and the guard denies an unreadable or relative override.)
3. Restore the hook entry and open a new session.

Never switch the main checkout to a branch that lacks `.claude/settings.json`: settings are re-read on the fly, so the guard silently disappears for the whole session and all subagents. Use a separate worktree for other branches.

If only the Stop gate misbehaves: the gate's Stop hook is deliberately fail-open on its own internal errors (so it cannot lock a session forever) and blocks at most twice per code fingerprint and four times per session. A persistent red gate is a real signal; read the table it prints.
