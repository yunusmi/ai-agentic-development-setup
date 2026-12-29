# Quality gate

`scripts/harness/gate.mjs` decides whether a change is "done enough" by running the right checks for **what actually changed**, and records the result bound to a fingerprint of the code.

## Commands

```bash
node scripts/harness/gate.mjs run                 # plan and run checks for the current changes
node scripts/harness/gate.mjs run --base develop  # compare against a specific base ref
node scripts/harness/gate.mjs run --skip-native   # skip checks marked native: true
```

Hook modes used by `.claude/settings.json`: `stop-hook` (on `Stop` and `SubagentStop`) and `subagent-start`. Exit code 0 is green; 1 is red or an error.

## Planning

1. **Changed files** = committed diff against the base (the explicit `--base`, otherwise the integration branch from config), plus uncommitted and untracked files.
2. **Classification** (config under `gate`):
   - `noCheck` globs: docs, images, editor config: no checks; excluded from the fingerprint.
   - `rootConfigFiles` (package manifests, lockfiles, workspace/turbo config, root lint/TS config): run **all** workspaces.
   - Workspace files: run `workspaceTasks` (default lint, typecheck, test) for affected workspaces, through turbo if `turbo.json` exists, otherwise via package scripts, using `packageManager` (`auto` detects the lockfile).
   - `extraChecks`: your own commands for paths the JS tooling does not cover (Python, Go, native builds...). `native: true` checks can be skipped with `--skip-native`.
   - `manualChecks`: reported as SKIPPED with a note: "a human must check this".
   - Loose `.mjs/.cjs/.js` outside workspaces: `node --check` plus nearby tests.
   - The tracker file is validated with `tasks.mjs validate` instead of being fingerprinted.
3. **Uncovered paths** (not in any category above) become a **red** check. Silent green on unknown files was a real defect found during validation and is now a fail-safe: the gate must never go green because it understood nothing.

## Single-package repositories

The root package is the workspace. `packageManager: "none"` means no JS checks at all; then every non-doc path is uncovered unless a `gate.extraChecks` entry (or `manualChecks` / `noCheck`) covers it.

## Output

A table per check (name, ok/skipped/failed, note) and a final verdict. The result is written to `.claude/state/gate.json` with: `ok`, `fingerprint`, `head`, `at`, the list of checks, and a `fake` flag for test runners. The file also stores a `configHash`: a `VERIFIED` proof is bound to the config it was made with, and a proof produced under a different config is refused. `VERIFIED` in the tracker reads this file ([multi-agent.md](multi-agent.md)).

Every run is also appended, best effort, to the event journal (`.claude/state/events.jsonl`: check names and outcomes, never their output), together with the moments when the Stop hook did not let an agent finish. The [dashboard](dashboard.md) shows this history. The journal is not a proof: only `gate.json` is.

## Fingerprint

A SHA-256 over the sorted list of changed, non-ignored files and their content hashes (deleted files and non-files are recorded as markers). Consequences:

- Edit code after a green run: the fingerprint changes, the proof is stale, the Stop hook blocks again.
- Edit docs after a green run: nothing changes.
- Tracker commands (`claim`, `set`) do not invalidate a proof, because the roadmap is excluded.

## Stop / SubagentStop hook

When the main session or a subagent tries to finish:

1. Read-only agents (the reviewer, the explorer) are released immediately.
2. No changed files or docs-only changes: allow.
3. A subagent **without** its own worktree working in the main checkout is released if the code fingerprint is unchanged since it started (`subagent-start` takes the snapshot). It must not be blocked for edits it did not make.
4. A green `gate.json` with the current fingerprint: allow.
5. Otherwise **block** (exit 2) with a message listing red checks from the previous run, stale-ness, and SKIPPED manual checks. The agent sees the message and keeps working.
6. **Budget:** by default at most 2 blocks per code fingerprint and 4 per session (counted separately for the main session and each subagent). After that the hook allows the stop and emits a visible escalation message, so a stuck agent hands the problem to a human instead of looping.
7. **Fail-open on internal errors** of the hook itself: a bug in the gate must not trap a session. (An invalid config is different: it is surfaced as a hook error so it gets fixed.)

State lives in `.claude/state/` (`gate.json`, `gate-stops.json`, `agent-start/`, `heartbeat/`, `events.jsonl`, `events.1.jsonl`); add the directory to `.gitignore`.

## Code-quality checklist (for the skill)

The `quality-gate` skill adds judgement the gate cannot automate: failing tests are never "fixed" by weakening assertions; new behaviour has a test; no secrets or debug output in the diff; migrations are reversible; public contracts keep backward compatibility. These are [LLM] guidance, checked by the reviewer.

## Tuning tips

- Start with `gate.workspaceTasks` equal to what CI runs. The gate is a fast local mirror of CI, not a replacement.
- If the "uncovered paths" check goes red on a legitimate new directory, add it to a workspace, an `extraChecks` entry, `manualChecks` or `noCheck`, in that order of preference.
- Slow platform builds belong in `extraChecks` with `native: true`, so agents can use `--skip-native` and CI runs them fully.
- Never "fix" a red gate by adding the failing path to `noCheck`.
