# Changelog

## Unreleased

- Local dashboard (`scripts/harness/dashboard/server.mjs`, installed with `--with-dashboard`): overview, tasks, graph, timeline, files, gate, guard, usage, notifications, settings; live updates, search, dark and light themes. Listens on `127.0.0.1` only, read-only by default ([docs/dashboard.md](docs/dashboard.md)).
- Settings can be saved from the dashboard only with `--allow-writes` and a token from the owner's terminal; new guard rule `G-DASHBOARD` denies the settings API and the token to agents in shell commands, and starting the write mode to subagents (the main session has to ask).
- Event journal `.claude/state/events.jsonl`: guard denials and asks, gate runs, task changes, agent starts, stops and heartbeats. No command output and no contents passed to the file tools; command lines are masked by a heuristic.
- `tasks.mjs ping <id> --agent <name> [--runner codex]`: a sign of life of an agent, the tracker is not changed.
- Guard: calls of the `PowerShell` tool are checked too (new in the matcher of `settings.json`); the rules understand PowerShell cmdlets and Windows paths with backslashes. **When upgrading, check the matcher in your `.claude/settings.json`.** Without `--force` the installer keeps a differing `.claude/settings.json` and writes the shipped version to `.claude/settings.harness.json`, but only if that file does not exist yet: delete an old one before the upgrade.
- The harness and its tests work on Windows; CI runs them on `windows-latest` with Node 20.

## 0.1.0 - initial release

- Safety guard (PreToolUse hook) with configurable policy: secret files, protected branches, production hosts and compose files, shared containers, reviewer isolation; fail-closed.
- Project configuration in `.claude/harness.config.json` with defaults and deep-merge.
- Quality gate (`scripts/harness/gate.mjs`): runs checks only for affected workspaces, fingerprints verified state.
- Task tracker (`scripts/harness/tasks.mjs`): roadmap DAG, path ownership, claim/check-diff, verified proofs.
- Usage accounting (`scripts/harness/usage.mjs`).
- Agents (implementer, backend, frontend, mobile, qa, reviewer, Explore), rules and skills (orchestrate, quality-gate, independent-review, ci-delivery, database-migration, automated-testing, qa-live).
- Optional GitHub workflows (harness tests, Claude review) via `--with-ci`.
- Optional QA starter kits (Playwright web, iOS simulator, Android emulator) via `--with-qa`.
- Installer `bin/install.mjs` (also `npx github:yunusmi/ai-agentic-development-setup`) with `--dry-run`, `--force`, and auto-detection of project settings.
- The installer defaults `--target` to the current directory (resolved to its git top level), refuses to write through symlinks or outside the target, and configures the generated `TASKS.md` snapshot.
- The repository CI uses major-version action tags (`actions/checkout@v4`, `actions/setup-node@v4`); teams may pin actions to commit SHAs.
