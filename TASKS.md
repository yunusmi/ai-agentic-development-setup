> ⚠️ **Generated file — human-readable table only.** The source of truth is `.claude/tasks/roadmap.json`. Do not edit by hand: changes are overwritten and the gate turns red.
> Change tasks with `node scripts/harness/tasks.mjs claim|set|add …`; refresh this file with `node scripts/harness/tasks.mjs render --out TASKS.md`.

# Дашборд харнесса

**Status legend:** ⬜ TODO · 🟡 IN_PROGRESS · 🔍 IN_REVIEW · ♻️ CHANGES_REQUESTED · ✅ VERIFIED · ⚙️ CONFIGURED · ⛔ BLOCKED · ❌ FAILED · ➖ NOT_APPLICABLE

## Phase 1 — Данные и guard

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-051 | Guard: пути Windows с обратными слэшами и командлеты PowerShell | backend | D-022 | 🟡 IN_PROGRESS |  |  |

## Phase 5 — Поставка

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-031 | Документация дашборда | implementer | D-020, D-022 | ⬜ TODO |  |  |
| D-040 | Живая проверка всех экранов | qa | D-010, D-011, D-012, D-013, D-014, D-015, D-016, D-017, D-018, D-019, D-021 | 🔍 IN_REVIEW | run.mjs: no problems at 1440, 768, 390, 360 px in both themes; with and without motion; axe clean |  |

Closed: 23 — `tasks.mjs render --scope all`

## Open questions

- **Q-1** Ветка интеграции для дашборда: development или отдельная feat/dashboard?
- **Q-3** На каком проекте проверять дашборд на настоящих данных: Moment Notes или Chronos?
