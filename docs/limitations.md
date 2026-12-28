# Limitations

An honest list of what this harness does not do. Severity: **H** affects security or trust in results, **M** medium, **L** low.

| # | Limitation | Class | Sev | Mitigation |
|---|---|---|---|---|
| 1 | The guard is a **text heuristic**: it does not see runtime-built strings (`X=ss; ${X}h host`), code inside scripts you then run, unusual wrappers, brace expansion | architectural | H | Container or VM isolation, network egress rules, server-side branch protection; add a rule plus a test whenever a bypass is found |
| 2 | No sandbox by default: it conflicts with dev servers reading `.env`, Docker and localhost. Secret protection is at the agent-tool level, not the process level | design choice | H | Run unattended agents in a devcontainer / dedicated OS user with no production credentials |
| 3 | Git worktrees are **not a sandbox**: they isolate working directories only, not filesystem, network, processes, or the shared database, ports and containers | architectural | M | Per-agent database names, ports and cache indexes; serialize tasks that need shared state |
| 4 | In `auto` / `dontAsk` modes `ask` becomes `deny`; the one exception, `G-HARNESS` from the main session, is decided by an automatic classifier, not a human | design trade-off | M | Use `default` mode when changing the harness |
| 5 | Settings are re-read live: switching the main checkout to a branch without `.claude/settings.json` disables the guard for that session and all subagents | operational | H | Never switch the main checkout; use worktrees; merge the harness into the long-lived branches |
| 6 | Secret-reading shapes the guard does not recognise (scripts that read `.env`, runtime-built paths) still work; recursive search over a secret directory is denied, but only in the forms the parser understands | known | M | Keep secrets out of the working tree where possible; isolate unattended runs |
| 6b | `HARNESS_CONFIG` / `GATE_FAKE_RUNNER` overrides and scripts launched from files are **known bypass classes**: the guard asks/denies on any mention of these variables and the tracker rejects proofs from overridden runs, but cannot see what a script file does | known | M | Review scripts; scripts honour the override only with `HARNESS_ALLOW_CONFIG_OVERRIDE=1` |
| 7 | False positives exist (for example a heredoc whose text mentions a secret file name). Denied and asked actions are in the event journal ([dashboard.md](dashboard.md#event-journal)), but the false-positive rate is not measured | known | L | Look through the journal; adjust config or the command shape |
| 8 | Reviewer and implementer are one model family: correlated blind spots | inherent | M | Security-specific review, different tiers, human review of risky changes, CI scanners |
| 9 | `check-diff` compares paths, not semantics: a broken contract across zones is not detected | design | M | Order work so contracts land first; review; contract tests |
| 10 | The tracker does not check that a review happened; `review` and `evidence` are fields, not proofs. The gate proof is the only mechanical requirement for `VERIFIED` | design | M | Reviewer discipline; make CI require the review workflow |
| 11 | The gate is a local mirror of CI, not CI. It runs only checks you configured; uncovered paths go red but a configured check can still be weak | design | M | Keep `workspaceTasks` equal to CI; add `extraChecks` |
| 12 | The gate's Stop hook is fail-open on its own errors and has a block budget; a determined or confused agent can end up escalated without green checks | deliberate | L | The escalation is visible; `VERIFIED` still needs the proof |
| 13 | Model routing is [LLM]: no automatic risk-based or budget-aware routing; no fallback on model outage | not implemented | L | Orchestrator judgement; `usage.mjs` review |
| 14 | `model:` in agent frontmatter applies only to **new** sessions | platform | L | Restart the session or pass `model` on the call |
| 15 | Network tools such as web fetch are allowed; exfiltration is limited only by instructions | scope | M | Network-level egress control |
| 16 | Platform connector settings and client versions change; whether a given setting is honoured in your client is not guaranteed | environment | M | Verify in your client; add explicit `deny` entries by tool name |
| 17 | Windows is tested in CI with one Node version only; path and shell parsing differences are possible | partly tested | M | Use WSL or a Linux/macOS machine; report issues |
| 18 | Per-agent resource slots (database, cache) are conventions in briefs, not enforced by the tracker | partial | M | Put assignments into the `owns`/brief; use per-agent environments |
| 19 | Absence of other bypasses is **not proven**; successful tests do not imply complete protection | inherent | H | Treat as defence in depth; keep humans in the loop for irreversible actions |

## What this is not

- Not a replacement for code review by people.
- Not a CI system.
- Not protection against a malicious dependency, a malicious repository owner, or a determined attacker with knowledge of the rules.
- Not a guarantee that a task marked `VERIFIED` is correct, only that a defined set of checks passed on a specific code state.

> The guard matches the override variable names as whole words; a name assembled at run time (`V=HARNESS_; export ${V}CONFIG=…`) is not seen by the text match. This is harmless for proofs: `tasks.mjs` clears the override variables at startup and accepts gate proofs only from runs made with the project's own `.claude/harness.config.json`.

> `tasks.mjs` run outside a git repository treats the current folder as the project root, so `render --out` from such a folder writes there (only safe relative `*.md` paths). Run the tracker from inside the repository.
