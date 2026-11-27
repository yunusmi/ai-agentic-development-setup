---
name: quality-gate
description: Use ALWAYS before declaring a task with changed code done, after merging branches, and when CI is red. Runs the gate for affected paths (gate.mjs), e2e on a local stand, native tests, and a code-quality checklist.
---

# quality-gate - automated checks and code quality

## When to activate
Before saying "done" on a task with changed code; after integrating branches; when CI is red.
Technically, the Stop/SubagentStop hook (`gate.mjs stop-hook`) blocks finishing with changed code and no green gate
(2 blocks per change fingerprint, then it escalates to the orchestrator - no endless loop).

## Workflow
1. **Affected checks**: `node scripts/harness/gate.mjs run` - classifies changes (docs only -> no checks; workspaces -> lint,
   typecheck, tests for affected packages; harness files -> `node --test`; configured extra/manual checks). Use `--skip-native`
   to skip slow native builds. Run it WITHOUT `--base` in the normal flow (the fingerprint must match what you verify).
   In a single-package repo the root package is the workspace. Red result: fix and rerun; "uncovered paths" means a path is not mapped to any check - add a `gate.extraChecks` entry (or fix `gate.*`) in `.claude/harness.config.json`.
2. **Integration** (orchestrator, after merging): the project's full lint + typecheck + test + harness tests.
3. **API/DB e2e** (when API or schema changes): own slot (database name, cache index, ports) and a disposable local database;
   never point tests at shared or production data.
4. **Browser/mobile e2e**: against a local stand only. Live checks - skill `qa-live`.
5. **Security**: dependency audit (report), new dependencies only with the owner's approval; run `/security-review` for changes
   to auth, payments, uploads, public forms.

## Code-quality checklist (edit for your project)
- Types: no `any` / `@ts-ignore` / unchecked casts in production code; one source of truth for validation schemas.
- Errors: typed errors, no swallowed `catch`, user-facing text in the project's language.
- Logs: no secrets or personal data; no debug prints.
- Migrations: skill `database-migration` (up -> down -> up). Transactions where several tables change.
- API: public responses change additively only (released clients).
- Performance: heavy work off the request path; no N+1 queries; invalidate caches when visibility/permissions change.
- Docs: new env variables documented (config + `.env.example`), decisions recorded in the decisions log.

## Acceptance
Gate GREEN on the current change fingerprint; matching e2e for API/DB changes; results (command -> outcome) in the report.

## Output format
Table: check - command - result (pass/fail/skip, numbers) - time. Red items with file/test and cause.

## Refusals and escalation
A failure unrelated to the task (environment, someone else's test) - record separately, do not silently "fix" it.
Two failed fix cycles on one problem - stop and escalate to the orchestrator with a diagnosis.
