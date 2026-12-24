> ⚠️ **Generated file — human-readable table only.** The source of truth is `.claude/tasks/roadmap.json`. Do not edit by hand: changes are overwritten and the gate turns red.
> Change tasks with `node scripts/harness/tasks.mjs claim|set|add …`; refresh this file with `node scripts/harness/tasks.mjs render --out TASKS.md`.

# Дашборд харнесса

**Status legend:** ⬜ TODO · 🟡 IN_PROGRESS · 🔍 IN_REVIEW · ♻️ CHANGES_REQUESTED · ✅ VERIFIED · ⚙️ CONFIGURED · ⛔ BLOCKED · ❌ FAILED · ➖ NOT_APPLICABLE

## Phase 1 — Данные и guard

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-001 | Журнал событий: запись, чтение, маскирование секретов | backend |  | 🔍 IN_REVIEW | events.test.mjs 12/12, including 8 processes x 200 records |  |
| D-002 | Guard пишет решения deny и ask и сигналы агентов | backend | D-001 | ⬜ TODO |  |  |
| D-003 | Gate пишет запуски, блокировки Stop-хука, старт и стоп агентов | backend | D-001, D-050 | ⬜ TODO |  |  |
| D-004 | tasks.mjs пишет смены статусов и получает команду ping | backend | D-001 | ⬜ TODO |  |  |
| D-005 | Сборка состояния проекта для дашборда (state.mjs) | backend | D-001 | ⬜ TODO |  |  |
| D-022 | Правило guard G-DASHBOARD | backend |  | 🔍 IN_REVIEW | dashboard-rule.test.mjs 64/64 |  |
| D-050 | Windows: gate запускает npm, pnpm и yarn; существующие тесты guard и gate зелёные | backend |  | 🔍 IN_REVIEW | npm test on Windows: 1887 pass, 0 fail; gate GREEN |  |
| D-051 | Guard: пути Windows с обратными слэшами и командлеты PowerShell | backend | D-022 | ⬜ TODO |  |  |

## Phase 2 — Сервер и каркас

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-006 | HTTP-сервер: API, SSE, защита | backend | D-005 | ⬜ TODO |  |  |
| D-007 | Каркас интерфейса: меню, роутинг, тема, загрузка, переходы | frontend | D-005 | ⬜ TODO |  |  |

## Phase 3 — Экраны

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-010 | Экран «Обзор» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-011 | Экран «Задачи» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-012 | Экран «Граф» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-013 | Экран «Таймлайн» с повтором волны | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-014 | Экран «Файлы» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-015 | Экран «Gate» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-016 | Экран «Guard» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-017 | Экран «Расход» | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-018 | Уведомления и счётчик на вкладке | frontend | D-006, D-007 | ⬜ TODO |  |  |
| D-019 | Поиск Ctrl K | frontend | D-007 | ⬜ TODO |  |  |

## Phase 4 — Настройки

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-020 | Запись настроек: preview, apply, токен | backend | D-006 | ⬜ TODO |  |  |
| D-021 | Экран «Настройки» | frontend | D-020, D-007 | ⬜ TODO |  |  |

## Phase 5 — Поставка

| ID | Task | Agent | Depends on | Status | Evidence | Blocker |
|---|---|---|---|---|---|---|
| D-030 | Установка флагом --with-dashboard | backend | D-006, D-007 | ⬜ TODO |  |  |
| D-031 | Документация дашборда | implementer | D-020, D-022 | ⬜ TODO |  |  |
| D-032 | CI: тесты дашборда и Windows | implementer | D-006, D-050 | ⬜ TODO |  |  |
| D-040 | Живая проверка всех экранов | qa | D-010, D-011, D-012, D-013, D-014, D-015, D-016, D-017, D-018, D-019, D-021 | ⬜ TODO |  |  |

Closed: 0 — `tasks.mjs render --scope all`

## Open questions

- **Q-1** Ветка интеграции для дашборда: development или отдельная feat/dashboard?
- **Q-2** Нужна ли светлая тема в цветах Moment Notes в первой версии?
- **Q-3** На каком проекте проверять дашборд на настоящих данных: Moment Notes или Chronos?
