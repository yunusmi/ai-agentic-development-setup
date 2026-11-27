# AI Agentic Development Setup

Готовый к установке, не привязанный к проекту **харнесс для Claude Code**: технические ограничители, quality gate, трекер задач и мультиагентный процесс. Ставится в существующий репозиторий.

English version: [README.md](README.md)

## Зачем

Текстовые инструкции («не пушить в main», «не читать `.env`») — это совет. Модель может их забыть, понять иначе или поддаться на отравленную веб-страницу или лог. Этот харнесс переносит все важные правила из текста в **код, который срабатывает независимо от решения модели**:

- правила permissions и хук `PreToolUse` решают, можно ли вообще выполнить вызов инструмента;
- gate на `Stop` / `SubagentStop` не даёт агенту сказать «готово», пока проверки красные;
- JSON-трекер задач обеспечивает зависимости, владение файлами, лимит параллельных агентов и бюджет повторов;
- read-only агент-ревьюер даёт независимый вердикт до того, как задачу можно пометить `VERIFIED`.

Харнесс построен и проверен в реальном монорепо (веб, API, iOS, Android), затем обобщён. Что ломалось раньше и что изменилось — в [docs/learning/case-study.md](docs/learning/case-study.md) (на английском).

> Честные рамки: это защита от **ошибок агента и prompt injection**, а не sandbox против целенаправленного злоумышленника. Прочитайте [docs/security-model.md](docs/security-model.md) и [docs/limitations.md](docs/limitations.md), прежде чем на это опираться.

## Архитектура в одной схеме

```mermaid
flowchart TB
  M["Модель решает вызвать инструмент"] --> P["1. permissions в settings.json: deny / ask"]
  P --> G["2. Guard на PreToolUse: правила G-*, fail-closed"]
  G --> T["3. Инструмент выполняется (Bash, Edit, Read, MCP...)"]
  T --> S["4. Quality gate на Stop / SubagentStop"]
  S --> K["5. Трекер задач: deps, owns, лимиты, бюджет повторов"]
  K --> R["6. Независимый read-only ревьюер"]
  R --> H["7. Человек: push, деплой, всё необратимое"]
```

Permissions и guard — независимые слои: оба применяются к каждому вызову, и deny любого из них побеждает (строгий порядок между ними не обещается). Слои 1-5 — **[TECH]**: обеспечены конфигурацией и кодом. Промпты, skills и rules — **[LLM]**: они направляют модель, но ничего не гарантируют. Дизайн намеренно разделяет эти два класса. Подробности: [docs/architecture.md](docs/architecture.md).

## Что внутри

| Компонент | Куда ставится | Что делает |
|---|---|---|
| Permissions | `.claude/settings.json` | Общие списки `deny` / `ask` (секреты, force-push, защищённые ветки, ssh, прод-compose), режим bypass отключён |
| Guard (PreToolUse) | `.claude/hooks/guard.mjs`, `hooks/lib/*` | Разбирает shell-команды на сегменты и применяет правила `G-*`; fail-closed; превращает `ask` в `deny`, где человек не гарантирован |
| Конфиг проекта | `.claude/harness.config.json` | Один JSON: ветки, маски секретов, прод-хосты, проверки gate, имя ревьюера |
| Quality gate | `scripts/harness/gate.mjs` | Запускает lint / typecheck / test только для затронутых воркспейсов; Stop-хук блокирует завершение при красном; отпечаток кода |
| Трекер задач | `scripts/harness/tasks.mjs`, `.claude/tasks/roadmap.json` | DAG, маски `owns`, `claim`, `add`, `check-diff`, бюджет повторов, `VERIFIED` требует доказательства gate; `roadmap.json` — единственный источник правды, `TASKS.md` — генерируемый снимок |
| Учёт токенов | `scripts/harness/usage.mjs` | Расход токенов по локальным транскриптам (только числа, без текста сообщений) |
| Роли агентов | `.claude/agents/*.md` | Ревьюер (read-only, сильнейшая модель), дешёвый исследователь, шаблоны исполнителей с маршрутизацией моделей |
| Skills | `.claude/skills/*/SKILL.md` | Процедуры по триггерам: orchestrate, quality-gate, independent-review и др. |
| Scoped rules | `.claude/rules/*.md` | Конвенции, подгружаемые только для подходящих путей (progressive disclosure) |
| CLAUDE.md | `CLAUDE.md` | Короткие глобальные инструкции (пишется как `CLAUDE.md`, если файла нет, иначе как `CLAUDE.harness.md` для ручного слияния) |
| CI (опционально) | `.github/workflows/` | Workflow ревью, ставится с `--with-ci` |
| Тесты | `.claude/hooks/tests`, `scripts/harness/tests` | Наборы `node --test` для guard, gate и трекера, включая атакующие кейсы |

## Быстрый старт

Требования: [Claude Code](https://claude.com/claude-code), Node.js 18 или новее, git. Зависимостей npm нет.

```bash
# Вариант A: запуск установщика прямо из GitHub, внутри вашего репо
# (ставит в текущий репо: --target по умолчанию — корень git)
cd /path/to/your/repo
npx github:yunusmi/ai-agentic-development-setup

# Вариант B: клонировать и указать установщику целевой репозиторий
git clone https://github.com/yunusmi/ai-agentic-development-setup.git
node ai-agentic-development-setup/bin/install.mjs --target /path/to/your/repo
```

Флаги установщика:

| Флаг | Значение |
|---|---|
| `--target <dir>` | Репозиторий для установки. По умолчанию: корень git текущего каталога, поэтому `npx`, запущенный внутри репо, ставит в этот репо |
| `--force` | Перезаписать существующие файлы. Без него существующее никогда не перезаписывается |
| `--dry-run` | Показать, что будет создано или изменено; ничего не писать |
| `--with-ci` | Дополнительно поставить в `.github/workflows/` файлы `harness.yml` (тесты харнесса) и `claude-review.yml` (по умолчанию выключен) |
| `--with-qa[=web,ios,android]` | Дополнительно поставить стартовые наборы живого QA (все или перечисленные); см. [docs/testing-and-qa.md](docs/testing-and-qa.md) |
| `--qa-dir <path>` | Куда класть наборы QA; относительный путь внутри целевого репо |
| `--project-name <name>` | Имя проекта для `harness.config.json` |
| `--integration-branch <name>` | Значение `git.integrationBranch` |
| `--protected <globs>` | Значение `git.protectedBranches` |
| `--help` | Показать все опции |

Безопасность: установщик отказывается писать в символические ссылки и за пределы целевого репо, не перезаписывает без `--force` и идемпотентен (повторный запуск ничего не меняет).

Начинайте с `--dry-run`. В репозитории шаблона файлы хранятся без ведущей точки (`claude/`, `github/`), чтобы харнесс не включался внутри самого шаблона; точки добавляет установщик.

## Настройка

Правьте `.claude/harness.config.json` в своём проекте. Все ключи необязательны; отсутствующие берутся из значений по умолчанию.

```json
{
  "git":        { "protectedBranches": ["main", "release/*"], "integrationBranch": "develop" },
  "secrets":    { "extraFiles": ["**/service-account*.json"] },
  "production": { "hosts": ["*.example.com"], "serverPaths": ["/srv/my-project"] },
  "docker":     { "sharedContainerPrefixes": ["shared-"] },
  "agents":     { "reviewerType": "reviewer" },
  "gate":       { "packageManager": "pnpm", "workspaceTasks": ["lint", "typecheck", "test"] }
}
```

Каждый ключ, значение по умолчанию и эффект: [docs/configuration.md](docs/configuration.md).

## Проверка

Запустите поставляемые тесты (явные маски; форма с каталогом работает не на всех версиях Node):

```bash
node --test .claude/hooks/tests/*.test.mjs scripts/harness/tests/*.test.mjs
```

Спросите guard о команде, **не выполняя её** (он только читает JSON из stdin):

```bash
echo '{"tool_name":"Bash","tool_input":{"command":"cat .env"},"cwd":"'"$PWD"'","permission_mode":"default"}' \
  | CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/guard.mjs; echo "exit=$?"
# ожидается: exit=2 и сообщение, начинающееся с [G-SECRET]
```

Затем откройте **новую** сессию Claude Code в репозитории (настройки и определения агентов читаются при старте сессии) и попросите прочитать `.env`: платформа или guard должны отказать. Больше проверок — [docs/learning/exercises.md](docs/learning/exercises.md).

## Рабочий процесс

```mermaid
flowchart LR
  O["Оркестратор (главная сессия)"] --> TR["tasks.mjs: validate, ready, claim"]
  TR --> W["Агенты в отдельных git worktree"]
  W --> CD["tasks.mjs check-diff"]
  CD --> MG["Слияние в ветку интеграции"]
  MG --> GT["gate.mjs run"]
  GT --> RV["Агент-ревьюер, read-only"]
  RV --> V["set VERIFIED с доказательством gate"]
```

1. Вы описываете задачу; оркестратор раскладывает её в `.claude/tasks/roadmap.json` с `deps` и `owns`.
2. `tasks.mjs claim` выдаёт задачи агентам (отказ, если зависимости не закрыты, файлы пересекаются или достигнут лимит агентов).
3. Каждый агент работает в своём worktree и ветке; gate на `SubagentStop` не даёт ему закончить при красных проверках.
4. Оркестратор запускает `check-diff`, сливает, запускает gate на ветке интеграции.
5. Ревьюер изучает дифф как данные. После не более чем двух раундов правок задача становится `VERIFIED` (с доказательством) либо передаётся человеку.

Руководство: [docs/multi-agent.md](docs/multi-agent.md) (на английском).

## Документация

Документы в `docs/` написаны на английском.

| Документ | Содержание |
|---|---|
| [docs/adoption-guide.md](docs/adoption-guide.md) | Пошаговое внедрение в существующий репо, восстановление |
| [docs/architecture.md](docs/architecture.md) | Компоненты, потоки данных, диаграммы |
| [docs/configuration.md](docs/configuration.md) | Все ключи конфига, приоритеты, settings.json |
| [docs/security-model.md](docs/security-model.md) | Модель угроз, все правила `G-*`, классы обхода |
| [docs/multi-agent.md](docs/multi-agent.md) | Трекер, DAG, worktree, бюджет повторов, доказательства |
| [docs/quality-gate.md](docs/quality-gate.md) | Планирование gate, отпечаток, Stop-хук |
| [docs/model-routing.md](docs/model-routing.md) | Какая модель для какой роли, учёт токенов |
| [docs/limitations.md](docs/limitations.md) | Чего харнесс не делает |
| [docs/faq.md](docs/faq.md) | Частые вопросы |
| [docs/testing-and-qa.md](docs/testing-and-qa.md) | Как заставить агентов писать тесты, живой QA для веба, iOS и Android, стартовые наборы (`--with-qa`) |
| [docs/learning/](docs/learning/README.md) | Концепции, упражнения, вопросы для собеседования, кейс |

## Ограничения (коротко)

- Guard — **текстовая эвристика**, а не sandbox. Он не видит, что сделает файл-скрипт или строка, собранная во время выполнения.
- Git worktree разделяют рабочие каталоги, но не файловую систему, сеть и процессы.
- В режимах `auto` / `dontAsk` поведение строже намеренно: `ask` превращается в `deny`.
- Ревьюер и исполнитель — одно семейство моделей; слепые зоны могут совпадать.
- Windows не входит в матрицу тестов.

Полный список: [docs/limitations.md](docs/limitations.md).

## Лицензия

[MIT](LICENSE)
