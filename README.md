# AI Agentic Development Setup

**Turn Claude Code into a disciplined AI engineering team** — parallel agents, a token-aware model mix, independent reviewers, live QA testers for web, iOS and Android, and hard security guardrails around the AI developer itself. One command installs it into any repository.

Created by **Yunus Ashyrov** ([@yunusmi](https://github.com/yunusmi)) · MIT · Русская версия: [README.ru.md](README.ru.md)

```bash
cd /path/to/your/repo && npx github:yunusmi/ai-agentic-development-setup --with-ci --with-qa --with-dashboard
```

---

## Why teams adopt it

| | Without a harness | With this harness |
|---|---|---|
| **Multi-agent development** | One agent does everything sequentially, or several agents overwrite each other's files | An orchestrator splits work into a task graph and runs **several agents in parallel**, each in its own **git worktree**, with file ownership and dependency checks |
| **Token economy** | The most expensive model does every job, and every session reads the whole knowledge base | **Different models for different jobs** (cheap model for search, mid-tier for code, top model for review and architecture) and **progressive context**: in a production adoption the mandatory start-up reading shrank by **~75 %** |
| **Quality** | "Done" means "the agent says so" | **Quality gate** blocks completion while checks are red, an **independent read-only reviewer** must approve, and tasks become `VERIFIED` only with proof |
| **Testing & live QA** | Tests are optional, UI is never actually opened | A skill makes agents **write tests**; **QA agents open the running app**: web in a real browser on **several screen sizes**, **iOS simulators** and **Android emulators**, with screenshots and console/network checks |
| **AI-developer security** | Rules live in prose and can be forgotten or prompt-injected away | Rules are **enforced in code**: no reading `.env`, no SSH, no push to `main`, no force-push, no production operations, no stopping shared containers — whatever the model decides |

---

## Your AI engineering team

```mermaid
flowchart TB
  OWNER(["You — owner<br/>approve push · deploy · irreversible steps"])

  subgraph TEAM["Agent team (Claude Code)"]
    direction TB
    ORCH["Orchestrator<br/>main session · top model<br/>plans · splits · merges"]
    EXP["Explorer<br/>cheap model · read-only<br/>search & discovery"]

    subgraph WAVE["Parallel wave — one git worktree per agent"]
      direction LR
      BE["Backend<br/>implementer"]
      FE["Frontend<br/>implementer"]
      MO["Mobile<br/>implementer"]
    end

    GATE{{"Quality gate<br/>lint · typecheck · tests<br/>Stop / SubagentStop hook"}}
    REV["Independent reviewer<br/>top model · read-only<br/>max 2 fix rounds"]

    subgraph QA["QA team"]
      direction LR
      QW["Web QA<br/>Playwright · 5+ viewports<br/>light / dark · a11y"]
      QI["iOS QA<br/>simulator matrix<br/>XCUITest smoke"]
      QD["Android QA<br/>emulator matrix<br/>font scale · dark mode"]
    end
  end

  GUARD[["Guard on every tool call<br/>no .env · no SSH · no push to main · no prod"]]
  TRACK[("Task tracker<br/>roadmap.json → TASKS.md<br/>deps · owns · retry budget")]

  OWNER -->|task| ORCH
  ORCH --> EXP
  ORCH -->|claim tasks| TRACK
  ORCH --> WAVE
  WAVE --> GATE
  GATE -->|green| REV
  GATE -.->|red: blocked| WAVE
  REV -->|changes requested| WAVE
  REV -->|approved| QA
  QA -->|evidence| TRACK
  TRACK -->|VERIFIED with proof| ORCH
  ORCH -->|ready to ship| OWNER
  GUARD -.-> TEAM
```

**How a feature flows:** you describe the goal → the orchestrator breaks it into tasks with dependencies and file ownership → independent tasks run **in parallel worktrees** → each agent is **blocked from finishing** until its checks are green → the reviewer approves or sends it back (max two rounds, then escalation to you) → QA agents test the running app → the task is `VERIFIED` only with a green-gate proof → you decide on push and deploy.

---

## What makes it work

### Multi-agent orchestration and parallel worktrees
- The `orchestrate` skill decides **one agent vs. a parallel wave** — small tasks stay single-agent (parallel agents are faster, not cheaper).
- `tasks.mjs` enforces the plan: a task can't start while its dependencies are open, two agents can't own the same files, the number of concurrent agents is capped.
- Every agent works in **its own git worktree and branch**; the guard stops it from writing into another agent's worktree; `check-diff` verifies it stayed inside its files before merging.
- `roadmap.json` is the single source of truth; a human-readable `TASKS.md` is **generated automatically** after every change.
- The optional [dashboard](docs/dashboard.md) shows the wave live: who works on what, who went silent, what waits for you.

### Token economy: the right model for each job

```mermaid
flowchart LR
  T["New piece of work"] --> C{"What kind?"}
  C -->|"search, read, summarize"| H["Cheap model<br/>Explorer"]
  C -->|"write code, tests, QA"| S["Mid-tier model<br/>implementers · QA"]
  C -->|"review, architecture, security"| O["Top model<br/>reviewer · orchestrator"]
  S -.->|"same problem rejected twice"| O
```

- Models are pinned per role in agent definitions; escalation to the top model happens only when a fix keeps failing review.
- **Progressive context:** a short `CLAUDE.md`, rules that load only for matching paths, skills loaded on demand, narrow briefs for subagents.
- `usage.mjs` shows real token spend per agent, model and skill — measure instead of guessing.

**Where tokens are actually saved.** In a large production monorepo the main lever turned out to be **context, not the model**. A short `CLAUDE.md`, rules that load only for matching paths, skills loaded on demand and narrow briefs for subagents cut the mandatory start-up reading of every session from **64.7k to 16.1k tokens (−75%)**.

| Measured | Result |
|---|---|
| Start-up context per session | 64.7k → 16.1k tokens (**−75%**) |
| Parallel agents vs. one agent, same work | **~2× faster** (−49% wall-clock) but **+72% tokens** — every agent pays its own start-up cost |

That is why the orchestrator gives small tasks to a single agent and launches a parallel wave only for large ones, where speed matters and the start-up cost is a small share of the work.

### Quality: skills, reviewers and proofs
- **7 trigger-based skills** the agents call themselves: `orchestrate`, `quality-gate`, `independent-review`, `automated-testing`, `qa-live`, `database-migration`, `ci-delivery`.
- The **quality gate** runs only the checks affected by the change; unknown file types are red, never silently green; agents cannot fake a result.
- The **reviewer** can read and run tests but cannot edit files — technically, not just by instruction.
- `VERIFIED` requires evidence, a review verdict in the same command and a fresh green gate on the current code.

### Tests and live QA on real screens
- `automated-testing`: regression test first for every bug, edge-case checklist, deterministic tests, test environments that **refuse to run against production**.
- **Web QA**: Playwright in a real browser at desktop 1440×900, laptop 1280×800, tablet 768×1024 (portrait and landscape), mobile 390×844 and 360×740, light and dark; console errors, failed requests, accessibility (axe), screenshots, visual baselines.
- **iOS QA**: simulator matrix (small phone, large phone, iPad), dark mode, large text, XCUITest smoke, screenshots.
- **Android QA**: emulator matrix (compact, medium, tablet), font scale 1.3–1.5, dark mode, instrumented smoke, screenshots.

### Security of the AI developer itself

```mermaid
flowchart LR
  A["Agent wants to run something"] --> P{"Permissions<br/>deny / ask"}
  P --> G{"Guard<br/>G-* rules"}
  G -->|"cat .env · ssh · push to main<br/>force-push · prod compose · rm -rf ."| X["Denied"]
  G -->|"push to a feature branch<br/>reset --hard · harness edits"| Q["Asks you"]
  G -->|"normal dev work"| OK["Runs"]
```

| Blocked for the agent | Asks you first |
|---|---|
| Reading `.env`, keys, keystores, cloud credentials | Push to non-protected branches |
| `ssh`, `scp`, remote Docker contexts | `git reset --hard`, `git clean`, branch deletion |
| Push to `main` / `release/*`, force-push | Editing the harness itself (`.claude/*`) |
| Production compose files, hosts, containers, paths | Mutating requests to production APIs |
| Stopping shared containers, `rm -rf` of the repo | Installing system packages |
| claude.ai connectors (mail, calendar, drive) | Commands built at run time (`$CMD`) |

Fail-closed: if the guard crashes or its config is broken, calls are blocked, not allowed. Honest scope: this protects against **agent mistakes and prompt injection**, not a determined attacker — see [docs/security-model.md](docs/security-model.md).

---

## What gets installed

```mermaid
flowchart TB
  subgraph REPO["Your repository"]
    CM["CLAUDE.md<br/>short global rules"]
    TM["TASKS.md<br/>generated task table"]
    subgraph CL[".claude/"]
      ST["settings.json<br/>permissions · hooks"]
      CF["harness.config.json<br/>your branches · prod hosts · checks"]
      HK["hooks/guard.mjs<br/>security rules G-*"]
      AG["agents/<br/>orchestrated roles + models"]
      SK["skills/<br/>7 procedures"]
      RU["rules/<br/>per-path conventions"]
      TK["tasks/roadmap.json<br/>source of truth"]
      EV["state/events.jsonl<br/>event journal"]
    end
    subgraph SH["scripts/harness/"]
      GT["gate.mjs<br/>quality gate"]
      TS["tasks.mjs<br/>tracker CLI"]
      US["usage.mjs<br/>token meter"]
      DB["dashboard/<br/>local web UI (optional)"]
    end
    QAK["e2e/ · qa/ios · qa/android<br/>(optional QA kits)"]
    CI[".github/workflows/<br/>(optional CI)"]
  end
  TK -->|render| TM
  HK -.->|reads| CF
  GT -.->|reads| CF
  HK & GT & TS -.->|append| EV
  DB -.->|reads| EV & TK
```

| Component | Installed to | What it does |
|---|---|---|
| Permissions | `.claude/settings.json` | Shared `deny` / `ask` lists, hooks, bypass mode disabled |
| Guard | `.claude/hooks/` | Parses every shell command and tool call; rules `G-*`; fail-closed |
| Project config | `.claude/harness.config.json` | Your protected branches, secret files, production hosts, gate checks |
| Agents | `.claude/agents/` | Orchestrated roles: implementer, backend, frontend, mobile, QA, reviewer, explorer — each with its model |
| Skills | `.claude/skills/` | `orchestrate`, `quality-gate`, `independent-review`, `automated-testing`, `qa-live`, `database-migration`, `ci-delivery` |
| Scoped rules | `.claude/rules/` | Conventions loaded only for matching paths |
| Task tracker | `.claude/tasks/roadmap.json`, `scripts/harness/tasks.mjs`, `TASKS.md` | DAG, file ownership, concurrency limit, retry budget, proofs; generated `TASKS.md` |
| Quality gate | `scripts/harness/gate.mjs` | Affected checks only; blocks "done" on red |
| Token meter | `scripts/harness/usage.mjs` | Spend per agent, model, skill (numbers only) |
| QA kits (`--with-qa`) | `e2e/`, `qa/ios/`, `qa/android/` | Playwright viewports, simulator and emulator matrices, smoke tests |
| CI (`--with-ci`) | `.github/workflows/` | Harness tests; optional AI review (off by default) |
| Dashboard (`--with-dashboard`) | `scripts/harness/dashboard/` | Local web page: agents, tasks, gate, guard, token usage |

---

## Quick start

Requirements: [Claude Code](https://claude.com/claude-code), Node.js 18+, git. No npm dependencies.

```bash
# Option A: straight from GitHub, inside your repo (default --target = the repo you are in)
cd /path/to/your/repo
npx github:yunusmi/ai-agentic-development-setup --dry-run   # see the plan first
npx github:yunusmi/ai-agentic-development-setup --with-ci --with-qa --with-dashboard

# Option B: clone, then point the installer at your repo
git clone https://github.com/yunusmi/ai-agentic-development-setup.git
node ai-agentic-development-setup/bin/install.mjs --target /path/to/your/repo
```

| Flag | Meaning |
|---|---|
| `--target <dir>` | Repository to install into (default: git top level of the current directory) |
| `--dry-run` | Show what would change; write nothing |
| `--force` | Overwrite existing harness files (never your tasks: see `--force-roadmap`) |
| `--force-roadmap` | Also replace an existing `.claude/tasks/roadmap.json` |
| `--with-ci` | Install `harness.yml` (harness tests) and `claude-review.yml` (off by default) |
| `--with-qa[=web,ios,android]` | Install the live-QA starter kits (all, or the listed platforms) |
| `--with-dashboard` | Install the local [dashboard](docs/dashboard.md) |
| `--qa-dir <path>` | Where the web QA kit goes (relative, inside the target) |
| `--project-name`, `--integration-branch`, `--protected` | Pre-fill `harness.config.json` |
| `--help` | All options |

The installer never overwrites without `--force`, refuses symlinks and paths outside the target, keeps an existing `CLAUDE.md` (writes `CLAUDE.harness.md` to merge) and an existing `TASKS.md`, and is safe to re-run.

**Then:** edit `.claude/harness.config.json` ([all keys](docs/configuration.md)), run the harness tests, and open a **new** Claude Code session — agents and settings load at session start.

```bash
node --test .claude/hooks/tests/*.test.mjs scripts/harness/tests/*.test.mjs

# ask the guard about a command without running it
echo '{"tool_name":"Bash","tool_input":{"command":"cat .env"},"cwd":"'"$PWD"'","permission_mode":"default"}' \
  | CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/guard.mjs; echo "exit=$?"   # → exit=2, [G-SECRET]
```

---

## Dashboard: see what the agents are doing

![Dashboard overview with demo data](docs/dashboard-overview.png)

A local web page for one project: who is working and who went silent, what is left, what needs you, gate runs, guard decisions, file ownership, token usage. Live updates, dark and light themes, no npm dependencies. The interface is in Russian.

```bash
npx github:yunusmi/ai-agentic-development-setup --with-dashboard
node scripts/harness/dashboard/server.mjs --open   # http://127.0.0.1:4177
```

It listens on `127.0.0.1` only and is read-only by default. Models, limits and gate checks can be changed from the page only when you start the server with `--allow-writes` and paste the token from your terminal; the guard denies the settings API and the token to agents in shell commands. Never let an agent start the server with `--allow-writes`: it would see the token. More: [docs/dashboard.md](docs/dashboard.md).

---

## Proven in production

The harness was built and battle-tested by its author on a real multi-platform product (web, API, iOS, Android) before being generalized: parallel agent waves, independent reviews that caught regressions introduced by fixes, live QA on emulators and simulators, and guard rules shaped by real incidents. Lessons learned: [docs/learning/case-study.md](docs/learning/case-study.md).

## Documentation

| Document | Contents |
|---|---|
| [docs/adoption-guide.md](docs/adoption-guide.md) | Step-by-step rollout into an existing repo, recovery |
| [docs/architecture.md](docs/architecture.md) | Components, data flow, diagrams |
| [docs/multi-agent.md](docs/multi-agent.md) | Orchestration, tracker, worktrees, retry budget, proofs |
| [docs/model-routing.md](docs/model-routing.md) | Which model for which role, measuring tokens |
| [docs/testing-and-qa.md](docs/testing-and-qa.md) | Making agents write tests; live QA for web, iOS, Android |
| [docs/security-model.md](docs/security-model.md) | Threat model, every `G-*` rule, bypass classes |
| [docs/quality-gate.md](docs/quality-gate.md) | Gate planning, fingerprint, Stop hook |
| [docs/configuration.md](docs/configuration.md) | Every config key, precedence, settings.json |
| [docs/dashboard.md](docs/dashboard.md) | Local dashboard: start, screens, event journal, saving settings |
| [docs/limitations.md](docs/limitations.md) · [docs/faq.md](docs/faq.md) | What it does not do · frequent questions |
| [docs/learning/](docs/learning/README.md) | Concepts, exercises, interview questions, case study |

**Limitations in one breath:** the guard is a text heuristic, not a sandbox; worktrees isolate files, not databases or ports; `ask` becomes `deny` in `auto`/`dontAsk` modes; Windows is tested with one Node version only. Details: [docs/limitations.md](docs/limitations.md).

## Author

Designed and built by **Yunus Ashyrov** — [@yunusmi](https://github.com/yunusmi). Issues and pull requests are welcome.

## License

[MIT](LICENSE) © 2026 Yunus Ashyrov
