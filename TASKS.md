> ⚠️ **Generated file — human-readable table only.** The source of truth is `.claude/tasks/roadmap.json`. Do not edit by hand: changes are overwritten and the gate turns red.
> Change tasks with `node scripts/harness/tasks.mjs claim|set|add …`; refresh this file with `node scripts/harness/tasks.mjs render --out TASKS.md`.

# Дашборд харнесса

**Status legend:** ⬜ TODO · 🟡 IN_PROGRESS · 🔍 IN_REVIEW · ♻️ CHANGES_REQUESTED · ✅ VERIFIED · ⚙️ CONFIGURED · ⛔ BLOCKED · ❌ FAILED · ➖ NOT_APPLICABLE

## Phase 1 — Данные и guard

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-051 | Guard: пути Windows с обратными слэшами и командлеты PowerShell | backend | D-022 | 🔍 IN_REVIEW | hook tests 2172 pass; comparison with the previous guard on 27404 PowerShell and 6840 Bash commands |  |

## Phase 5 — Поставка

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-052 | Обновить README и остальную документацию с учётом дашборда | docs | D-031, D-051 | ⬜ TODO |  |  |

Closed: 25 — `tasks.mjs render --scope all`

## Open questions

- **Q-1** Ветка интеграции для дашборда: development или отдельная feat/dashboard?
- **Q-3** На каком проекте проверять дашборд на настоящих данных: Moment Notes или Chronos?
