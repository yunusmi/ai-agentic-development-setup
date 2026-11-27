# Changelog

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
