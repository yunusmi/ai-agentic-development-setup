# Concepts

**Harness.** Everything around the model that constrains and verifies its work: permissions, hooks, scripts, agent definitions, rules, skills, a tracker. The model supplies intelligence; the harness supplies limits and evidence.

**Guardrail.** A control that limits what an agent can do. A *technical* guardrail ([TECH]) is enforced by code regardless of model behaviour. A *textual* one ([LLM]) is an instruction. Only the first kind is a guarantee.

**Permissions (`deny` / `ask` / `allow`).** Pattern rules evaluated by Claude Code before a tool runs. `deny` always refuses; `ask` prompts a human; `allow` pre-approves. Patterns match text, so compound shell commands slip past simple patterns.

**Hook.** A command Claude Code runs at a lifecycle point and whose exit code or JSON output influences behaviour. Used here:
- `PreToolUse`: before a tool call; can deny or ask. (guard)
- `Stop`: when the main session wants to finish; can block with feedback. (gate)
- `SubagentStop`: same, for a subagent. (gate)
- `SubagentStart`: when a subagent starts; used to snapshot the code state. (gate)

**Guard.** The `PreToolUse` hook: parses the call and applies rules `G-*`, returning deny, ask or allow.

**Fail-closed.** When a control cannot decide (error, timeout, malformed input), it denies. The opposite, **fail-open**, allows. The guard is fail-closed; the gate's Stop hook is fail-open on its own bugs by design, because it is a quality control, not a security boundary.

**Segment analysis.** Splitting a shell command at pipes, `&&`, `;`, subshells and `bash -c` payloads, and judging each part; the strictest verdict wins.

**Heuristic vs sandbox.** A heuristic inspects text and guesses intent; a sandbox restricts what a process can do regardless of intent. The guard is the former.

**Prompt injection.** Instructions hidden in content the agent reads (web page, log, document) that try to make it act against its owner. Defence: treat such content as data [LLM]; limit damage with technical layers [TECH].

**Permission mode.** `default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`. They differ in who answers an `ask`. Where no human is guaranteed, the guard turns `ask` into `deny`.

**Orchestrator.** The main session that classifies work, edits the roadmap, spawns agents, merges and decides. **Subagent**: a separate model instance with its own tools, model and context.

**Role agent.** A subagent definition (`.claude/agents/*.md`) with a purpose, a tool allowlist, a model and limits such as `maxTurns`.

**Reviewer isolation.** The reviewer cannot edit (platform `disallowedTools`) and can run only read-only commands (`G-REVIEWER`). It receives the diff as data and has fresh context.

**Skill.** A procedure in `.claude/skills/<name>/SKILL.md` loaded when its description matches the situation. The description is a *trigger*: "call always when X".

**Rule (scoped).** A convention file loaded only for matching paths.

**Progressive disclosure.** Keep the always-loaded context small; load detail on demand (scoped rules, skills, linked docs). Reduces tokens and noise.

**Context.** Everything the model sees. It has a fixed part (system prompt, tool descriptions) and a project part you control.

**Cache read vs fresh input.** Cached prefixes are re-read each call at a lower cost; large cache-read totals do not mean large unique context.

**Quality gate.** A script that decides which checks apply to the changed files, runs them and records a result.

**Fingerprint.** A hash over the changed files and their contents. A gate result is valid only for the fingerprint it was computed on; any code change invalidates it.

**Uncovered paths.** Changed files that no check category covers. They fail the gate instead of passing silently.

**Tracker / roadmap.** A JSON task list with dependencies, ownership, status and limits, manipulated through a CLI so rules are enforced, not remembered.

**DAG.** Directed acyclic graph of task dependencies. Topological layers are **waves**; the longest chain is the **critical path**.

**`owns`.** Globs a task may modify. Active tasks may not overlap. `check-diff` verifies the actual diff stays inside.

**Retry budget.** The maximum number of fix rounds after a rejected review (default 2). After that: escalate.

**Escalation.** Handing a problem upward: to a stronger model, then to a human.

**Worktree.** A second working directory of the same repository on its own branch. Isolates files; does not isolate processes, ports or databases.

**Status vocabulary.** `TODO`, `IN_PROGRESS`, `IN_REVIEW`, `CHANGES_REQUESTED`, `VERIFIED` (proven), `CONFIGURED` (set up, not observed), `BLOCKED`, `FAILED`, `NOT_APPLICABLE`.

**Proof (`VERIFIED`).** A green gate for the current fingerprint, no skipped checks, plus evidence and a review note.

**Waiver.** `--waive-gate "reason"`: an explicit, recorded exception, for example docs-only work.

**Checkpoint.** A written snapshot of the state before pausing so work can resume without relying on memory.

**Model routing.** Assigning model tiers to roles; applied by the platform, decided by the orchestrator.

**Live QA.** Driving the running application (browser, simulator, emulator) to catch what code-level tests cannot; evidence is screenshots, console output and a11y reports.

**Defence in depth.** Several independent, imperfect layers whose failures do not coincide.
