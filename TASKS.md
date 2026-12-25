> ⚠️ **Generated file — human-readable table only.** The source of truth is `.claude/tasks/roadmap.json`. Do not edit by hand: changes are overwritten and the gate turns red.
> Change tasks with `node scripts/harness/tasks.mjs claim|set|add …`; refresh this file with `node scripts/harness/tasks.mjs render --out TASKS.md`.

# Дашборд харнесса

**Status legend:** ⬜ TODO · 🟡 IN_PROGRESS · 🔍 IN_REVIEW · ♻️ CHANGES_REQUESTED · ✅ VERIFIED · ⚙️ CONFIGURED · ⛔ BLOCKED · ❌ FAILED · ➖ NOT_APPLICABLE

## Phase 1 — Данные и guard

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-051 | Guard: пути Windows с обратными слэшами и командлеты PowerShell | backend | D-022 | 🟡 IN_PROGRESS |  |  |

## Phase 3 — Экраны

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-010 | Экран «Обзор» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-011 | Экран «Задачи» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-012 | Экран «Граф» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-013 | Экран «Таймлайн» с повтором волны | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-014 | Экран «Файлы» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-015 | Экран «Gate» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-016 | Экран «Guard» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-017 | Экран «Расход» | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-018 | Уведомления и счётчик на вкладке | frontend | D-006, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |
| D-019 | Поиск Ctrl K | frontend | D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |

## Phase 4 — Настройки

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-021 | Экран «Настройки» | frontend | D-020, D-007 | 🔍 IN_REVIEW | screen tests pass; headless QA with axe on 1440, 768, 390 and 360 px |  |

## Phase 5 — Поставка

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-030 | Установка флагом --with-dashboard | backend | D-006, D-007 | 🔍 IN_REVIEW | install tests pass on Node 18 and current |  |
| D-031 | Документация дашборда | implementer | D-020, D-022 | ⬜ TODO |  |  |
| D-040 | Живая проверка всех экранов | qa | D-010, D-011, D-012, D-013, D-014, D-015, D-016, D-017, D-018, D-019, D-021 | ⬜ TODO |  |  |

Closed: 11 — `tasks.mjs render --scope all`

## Open questions

- **Q-1** Ветка интеграции для дашборда: development или отдельная feat/dashboard?
- **Q-3** На каком проекте проверять дашборд на настоящих данных: Moment Notes или Chronos?
