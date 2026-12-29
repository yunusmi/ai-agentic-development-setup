# FAQ

**Is this a sandbox?** No. It is a set of guardrails against mistakes and prompt injection. See [security-model.md](security-model.md) section 9 for when to add real isolation.

**Do I need pnpm / turbo?** No. `gate.packageManager` supports `auto`, `pnpm`, `npm`, `yarn` and `none`. Without turbo the gate runs each affected workspace's package scripts. Non-JS stacks use `gate.extraChecks`.

**Does it work on Windows?** Yes, including the guard for the PowerShell tool. CI covers Windows with one Node version, so report path or quoting problems.

**Does it work with a single-package (non-monorepo) repo?** Yes. The root package counts as the workspace; configure `extraChecks` for anything else.

**The guard blocked a harmless command. What now?** First reproduce it with a stdin probe to see the rule id. Then restructure the command (for example avoid a heredoc that mentions `.env`), adjust config (`secrets.allowFiles`, `production.*`), or ask the human to run it. If you believe it is a bug, add a test case before changing the rule. If the guard blocks *everything*, see recovery in [adoption-guide.md](adoption-guide.md).

**Can an agent edit the harness?** Edits to `.claude/settings*`, hooks, agents, skills, rules, state, the roadmap and `scripts/harness/**` are `ask`. In `default` mode a human confirms; subagents in `auto`/`dontAsk` are denied; the main session in `auto` is evaluated by the classifier.

**Why is `git stash` denied?** `refs/stash` is shared by all worktrees of a repository, so parallel agents can pop each other's stashes.

**Why do agents need `git switch -c` as the first step?** A new agent worktree is created from the default branch, not from your integration branch. Without the switch the agent works on the wrong base.

**Why did my frontmatter `model:` change not apply?** Agent definitions are read at session start. Open a new session or pass `model` on the call.

**Which permission mode should I use?** `default` while adopting. Move to `auto` only when the guard, config and gate are tuned, and remember `ask` then means `deny`. `bypassPermissions` is disabled by the shipped settings.

**Does the harness send data anywhere?** No network access; all scripts are local. `usage.mjs` reads local transcripts and prints numbers only. The dashboard is a server on your computer: it listens on `127.0.0.1` and loads nothing from the internet, fonts included.

**Is there a user interface?** Yes, optional: install with `--with-dashboard` and run `node scripts/harness/dashboard/server.mjs --open`. It shows agents, tasks, gate runs, guard decisions and token usage, and is read-only by default. See [dashboard.md](dashboard.md).

**The dashboard says that an agent is silent. Is it broken?** Not necessarily: there was no hook event, commit or changed file for 10 minutes, and a long test run looks the same. Look at the session. Agents of other tools need `tasks.mjs ping`.

**Can I delete `.claude/state/events.jsonl`?** Yes, together with the older `events.1.jsonl`. The guard, the gate and the tracker do not read them. The dashboard loses its history and the last signals, so a working agent may look silent until its next one.

**Where do I put project conventions?** Short global rules in `CLAUDE.md`; area-specific conventions in `.claude/rules/*.md` scoped by path; procedures in skills.

**What is the difference between a rule, a skill and an agent?** A rule is passive text loaded for matching paths. A skill is a procedure the model invokes by trigger. An agent is a separate model instance with its own tool allowlist, model and context.

**What does `CONFIGURED` mean versus `VERIFIED`?** `CONFIGURED`: set up but not observed working at runtime (for example a setting that never fired). `VERIFIED`: demonstrated, with evidence. Both close dependencies.

**How do I know the gate result is current?** The tracker compares the fingerprint stored in `.claude/state/gate.json` with the current code state. Any code edit after the run makes it stale.

**Can I use it in CI?** Run the harness tests and `gate.mjs run` in CI. The optional review workflow is installed with `--with-ci`. CI is the authoritative check; the gate is the fast local mirror.

**Can I install only part of it?** Yes: use `--dry-run`, then remove what you do not want. The guard plus `settings.json` is useful alone; the tracker and gate are independent of the guard. Keep the hook entries consistent with the files you keep.

**How do I upgrade?** Commit your work and re-run the installer with `--dry-run`. Without `--force` missing files are added and your existing ones are kept (only the harness entries in `package.json` and `.gitignore` and a generated `TASKS.md` are updated). `--force` replaces all harness files, except a roadmap that contains tasks, so run it on a branch and take back from git what you customized: `harness.config.json`, `settings.json`, `CLAUDE.md`, agents and rules. To update the dashboard add `--with-dashboard` ([dashboard.md](dashboard.md#install-and-start)).

**Is a green gate enough to merge?** No. It shows the configured checks passed on that code state. Review and human approval for irreversible steps still apply.

**Do tests run against production?** They must not. See [testing-and-qa.md](testing-and-qa.md): local-only guards fail closed.
