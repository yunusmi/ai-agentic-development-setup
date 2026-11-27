# AI Agentic Development Setup

A drop-in, project-agnostic **Claude Code harness**: technical guardrails, a quality gate, a task tracker and a multi-agent workflow that you install into an existing repository.

Русская версия: [README.ru.md](README.ru.md)

## Why

Text instructions ("never push to main", "don't read `.env`") are advice. A model can forget them, misread them, or be talked out of them by a poisoned web page or log file. This harness moves every rule that matters out of prose and into **code that runs independently of the model's decision**:

- permission rules and a `PreToolUse` guard decide whether a tool call may run at all;
- a `Stop` / `SubagentStop` gate refuses to let an agent say "done" while checks are red;
- a JSON task tracker enforces dependencies, file ownership, concurrency limits and a retry budget;
- a read-only reviewer agent gives an independent verdict before a task can be marked `VERIFIED`.

It was built and validated in a real multi-platform monorepo (web, API, iOS, Android) and then generalized. See [docs/learning/case-study.md](docs/learning/case-study.md) for what failed before and what changed.

> Honest scope: this is a guardrail against **agent mistakes and prompt injection**, not a sandbox against a determined attacker. Read [docs/security-model.md](docs/security-model.md) and [docs/limitations.md](docs/limitations.md) before relying on it.

## Architecture at a glance

```mermaid
flowchart TB
  M["Model decides to call a tool"] --> P["1. settings.json permissions: deny / ask"]
  P --> G["2. PreToolUse guard: rules G-*, fail-closed"]
  G --> T["3. Tool runs (Bash, Edit, Read, MCP...)"]
  T --> S["4. Stop / SubagentStop quality gate"]
  S --> K["5. Task tracker: deps, owns, limits, retry budget"]
  K --> R["6. Independent read-only reviewer"]
  R --> H["7. Human: push, deploy, anything irreversible"]
```

Permissions and the guard are independent layers: both apply to every call and a deny from either one wins (no strict ordering is promised between them). Layers 1-5 are **[TECH]**: enforced by configuration and code. Prompts, skills and rules are **[LLM]**: they guide the model but guarantee nothing. The design keeps the two apart on purpose. Details: [docs/architecture.md](docs/architecture.md).

## What you get

| Component | Installed to | What it does |
|---|---|---|
| Permissions | `.claude/settings.json` | Shared `deny` / `ask` lists (secrets, force-push, protected branches, ssh, prod compose), bypass mode disabled |
| PreToolUse guard | `.claude/hooks/guard.mjs`, `hooks/lib/*` | Parses shell commands into segments and applies rules `G-*`; fail-closed; turns `ask` into `deny` where no human is guaranteed |
| Project config | `.claude/harness.config.json` | One JSON file with branches, secret globs, production hosts, gate checks, reviewer name |
| Quality gate | `scripts/harness/gate.mjs` | Runs lint / typecheck / test only for affected workspaces; Stop-hook blocks completion on red; code fingerprint |
| Task tracker | `scripts/harness/tasks.mjs`, `.claude/tasks/roadmap.json`, generated `TASKS.md` | DAG, `owns` globs, `claim`, `add`, `check-diff`, retry budget, `VERIFIED` requires gate proof; `roadmap.json` is the single source of truth, `TASKS.md` a generated snapshot |
| Usage meter | `scripts/harness/usage.mjs` | Token accounting from local transcripts (numbers only, no message text) |
| Role agents | `.claude/agents/*.md` | Reviewer (read-only, strongest model), cheap explorer, implementer templates with model routing |
| Skills | `.claude/skills/*/SKILL.md` | Trigger-based procedures: orchestrate, quality-gate, independent-review and more |
| Scoped rules | `.claude/rules/*.md` | Convention files loaded only for matching paths (progressive disclosure) |
| CLAUDE.md | `CLAUDE.md` | Short global instructions (written as `CLAUDE.md` if absent, otherwise as `CLAUDE.harness.md` for you to merge by hand) |
| CI (optional) | `.github/workflows/` | Review workflow, installed with `--with-ci` |
| Tests | `.claude/hooks/tests`, `scripts/harness/tests` | `node --test` suites for the guard, gate and tracker, including adversarial cases |

## Quick start

Requirements: [Claude Code](https://claude.com/claude-code), Node.js 18 or newer, git. No npm dependencies.

```bash
# Option A: run the installer straight from GitHub, inside your repo
# (installs into the current repo: default --target is its git top level)
cd /path/to/your/repo
npx github:yunusmi/ai-agentic-development-setup

# Option B: clone, then point the installer at your repo
git clone https://github.com/yunusmi/ai-agentic-development-setup.git
node ai-agentic-development-setup/bin/install.mjs --target /path/to/your/repo
```

Installer flags:

| Flag | Meaning |
|---|---|
| `--target <dir>` | Repository to install into. Default: the git top level of the current directory, so `npx` run inside your repo installs into that repo |
| `--force` | Overwrite files that already exist. Without it nothing existing is ever overwritten |
| `--dry-run` | Print what would be created or changed; write nothing |
| `--with-ci` | Also install `harness.yml` (runs the harness tests) and `claude-review.yml` (disabled by default) into `.github/workflows/` |
| `--with-qa[=web,ios,android]` | Also install the optional live-QA starter kits, all or the listed ones; see [docs/testing-and-qa.md](docs/testing-and-qa.md) |
| `--qa-dir <path>` | Where the QA kits go; relative, must stay inside the target |
| `--project-name <name>` | Project name written into `harness.config.json` |
| `--integration-branch <name>` | Value for `git.integrationBranch` |
| `--protected <globs>` | Value for `git.protectedBranches` |
| `--help` | Show all options |

Safety: the installer refuses symlinked destinations and paths outside the target, never overwrites without `--force`, and is idempotent (re-running changes nothing).

Always start with `--dry-run`. The template stores files without the leading dot (`claude/`, `github/`) so the harness does not activate inside the template repository itself; the installer adds the dots.

## Configure

Edit `.claude/harness.config.json` in your project. Every key is optional; missing keys fall back to defaults.

```json
{
  "git":        { "protectedBranches": ["main", "release/*"], "integrationBranch": "develop" },
  "secrets":    { "extraFiles": ["**/service-account*.json"] },
  "production": { "hosts": ["*.example.com"], "serverPaths": ["/srv/my-project"] },
  "docker":     { "sharedContainerPrefixes": ["shared-"] },
  "agents":     { "reviewerType": "reviewer" },
  "gate":       { "packageManager": "pnpm", "workspaceTasks": ["lint", "typecheck", "test"] }
}
```

Every key, its default and its effect: [docs/configuration.md](docs/configuration.md).

## Verify

Run the bundled tests (explicit globs; the directory form does not work on every Node version):

```bash
node --test .claude/hooks/tests/*.test.mjs scripts/harness/tests/*.test.mjs
```

Ask the guard about a command **without running it** (it only reads JSON from stdin):

```bash
echo '{"tool_name":"Bash","tool_input":{"command":"cat .env"},"cwd":"'"$PWD"'","permission_mode":"default"}' \
  | CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/guard.mjs; echo "exit=$?"
# expected: exit=2 and a message starting with [G-SECRET]
```

Then open a **new** Claude Code session in the repository (settings and agent definitions are read at session start) and ask it to read `.env`; the platform or the guard should refuse. More checks: [docs/learning/exercises.md](docs/learning/exercises.md).

## Daily workflow

```mermaid
flowchart LR
  O["Orchestrator (main session)"] --> TR["tasks.mjs: validate, ready, claim"]
  TR --> W["Agents in separate git worktrees"]
  W --> CD["tasks.mjs check-diff"]
  CD --> MG["Merge into integration branch"]
  MG --> GT["gate.mjs run"]
  GT --> RV["Reviewer agent, read-only"]
  RV --> V["set VERIFIED with gate proof"]
```

1. Describe a task; the orchestrator decomposes it into `.claude/tasks/roadmap.json` with `deps` and `owns`.
2. `tasks.mjs claim` hands tasks to agents (refused when dependencies are open, files overlap, or the agent limit is reached).
3. Each agent works in its own worktree and branch; the `SubagentStop` gate blocks it from finishing on red checks.
4. The orchestrator runs `check-diff`, merges, runs the gate on the integration branch.
5. The reviewer examines the diff as data. After at most two fix rounds the task is `VERIFIED` (with proof) or escalated to a human.

Guide: [docs/multi-agent.md](docs/multi-agent.md).

## Documentation

| Document | Contents |
|---|---|
| [docs/adoption-guide.md](docs/adoption-guide.md) | Step-by-step rollout into an existing repo, recovery |
| [docs/architecture.md](docs/architecture.md) | Components, data flow, diagrams |
| [docs/configuration.md](docs/configuration.md) | Every config key, precedence, settings.json |
| [docs/security-model.md](docs/security-model.md) | Threat model, every `G-*` rule, bypass classes |
| [docs/multi-agent.md](docs/multi-agent.md) | Tracker, DAG, worktrees, retry budget, proofs |
| [docs/quality-gate.md](docs/quality-gate.md) | Gate planning, fingerprint, Stop hook |
| [docs/model-routing.md](docs/model-routing.md) | Which model for which role, measuring tokens |
| [docs/limitations.md](docs/limitations.md) | What this does not do |
| [docs/faq.md](docs/faq.md) | Frequent questions |
| [docs/testing-and-qa.md](docs/testing-and-qa.md) | Making agents write tests, live QA for web, iOS, Android, starter kits |
| [docs/learning/](docs/learning/README.md) | Concepts, exercises, interview questions, case study |

## Limitations (short version)

- The guard is a **text heuristic**, not a sandbox. It cannot see what a script file or a runtime-built string will do.
- Git worktrees separate working directories, not the filesystem, network or processes.
- Behaviour in `auto` / `dontAsk` modes is stricter by design: `ask` becomes `deny`.
- The reviewer and the implementer are the same model family; blind spots can correlate.
- Windows is not covered by the test matrix.

Full list: [docs/limitations.md](docs/limitations.md).

## License

[MIT](LICENSE)
