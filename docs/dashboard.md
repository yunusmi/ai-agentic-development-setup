# Dashboard

A local web page that shows one project: who is working, what is left, what the gate and the guard decided, what needs you. It is a small Node server with no npm dependencies and no build step. It reads the files the harness already writes and changes nothing, unless you start it in the write mode. The interface is in Russian, with a dark and a light theme.

![Overview screen with demo data](dashboard-overview.png)

## Install and start

The dashboard is opt-in:

```bash
npx github:yunusmi/ai-agentic-development-setup --with-dashboard   # or add the flag to your usual install command
node scripts/harness/dashboard/server.mjs --open                   # from the root of your project
```

It prints the address, by default `http://127.0.0.1:4177`. Stop it with Ctrl+C.

| Flag | Meaning |
|---|---|
| `--port <n>` | Another port, for example for a second project. A busy port is an error, the dashboard does not pick another one silently |
| `--open` | Open the browser |
| `--allow-writes` | Let the settings screen save changes, see [Saving settings](#saving-settings) |
| `--help` | All options |

The project is the git repository you start it in. From an agent worktree it finds the main checkout by itself.

To update an installed dashboard, run the installer with `--with-dashboard --force`. `--force` also replaces the other harness files, including your edits in them (a roadmap that contains tasks is kept), so look at `--dry-run` first and at `git diff` afterwards. Without `--force` only missing files are added; without `--with-dashboard` an installed dashboard is left as it is.

## Screens

| Screen | What it answers |
|---|---|
| Обзор (overview) | Key numbers, progress by phase, what needs you, agents and their last signal, what is left, the event feed |
| Задачи (tasks) | Columns by status; the card of a task shows its files, dependencies, acceptance criteria, evidence and attempts |
| Граф (graph) | Dependencies and waves of a phase, with the critical path |
| Таймлайн (timeline) | Who worked when during a day, with a replay |
| Файлы (files) | Which task owns which folder, overlaps, folders without an owner |
| Gate | Runs with their checks; for today: what fails most often and how many times the Stop hook held an agent |
| Guard | Denied and asked actions, with filters by decision and rule |
| Расход (usage) | Tokens by agent and model for a period |
| Уведомления (notifications) | Browser notifications: when to notify, quiet hours |
| Настройки (settings) | Models by role, limits, gate checks; read-only by default |

`Ctrl K` opens the search over tasks, agents, screens and actions. Actions copy a command or a task brief to the clipboard, or open a screen; they never run anything. `g` then `o`, `t` or `f` opens the overview, tasks or files; `?` lists the shortcuts.

The page updates by itself while it is open. Notifications are off until you press the button on their screen, and they appear only while the tab is in the background and open.

### When an agent counts as silent

A task is `IN_PROGRESS` and there was no signal for more than 10 minutes. A signal is any of: the claim of the task, an event of the agent in the journal, a commit in the branch of the task, a changed file in its worktree. The branch is recognised by its name, `feat/<task id>-<anything>`; with other names an agent may look silent. Silence is a reason to look at the session, not proof that it died: a long test run looks the same.

Agents of other tools (for example Codex) do not run the harness hooks. They can signal explicitly, which changes nothing in the tracker:

```bash
node scripts/harness/tasks.mjs ping T-021 --agent codex-backend --runner codex
```

## Event journal

The guard, the gate and the tracker append events to `.claude/state/events.jsonl` in the main checkout, one JSON object per line. The dashboard works without the journal, but then the history on the timeline, gate and guard screens is empty.

| Event | Written by | When |
|---|---|---|
| `task.add`, `task.claim`, `task.status` | `tasks.mjs` | After the change is saved |
| `agent.start`, `agent.stop` | `gate.mjs` hooks | A subagent starts, or is allowed to stop |
| `agent.heartbeat` | guard, `tasks.mjs ping` | At most once in 30 seconds per subagent (not for the main session); every `ping` |
| `gate.run` | `gate.mjs run` | Result, checks (name and outcome only), duration, the start of the fingerprint |
| `gate.block` | `gate.mjs` hooks | The Stop hook did not let an agent finish |
| `guard.decision` | guard | Only deny and ask: rule, tool, short summary |
| `settings.change` | dashboard | Settings were saved: file, field, old and new value |

- **What is not written:** command output, contents passed to the file tools, heredoc bodies.
- **What is written about a command:** the first line of a denied or asked command, after masking. Quoted and printed text is replaced with `***`, known shapes of secrets are hidden, and of a command that names a secret file only the program and the file names stay. This is a text heuristic: unquoted fragments of content can remain, for example in `sed -i s/old/new/ file`. Treat the journal as internal data and do not publish it.
- **Size:** at 10 MB the file is moved to `events.1.jsonl` and a new one is started, so at most two files are kept. You can delete both at any time.
- **Safety:** a failure to write the journal never changes a decision of the guard or the gate.
- **Git:** `.claude/state/` is in the `.gitignore` entries added by the installer.

## Saving settings

By default the settings screen is read-only. To change settings, stop the server and start it **yourself, in your own terminal**:

```bash
node scripts/harness/dashboard/server.mjs --allow-writes
```

The server prints a token. Paste it on the settings screen: the page shows exactly what will change in which file, and only then you confirm. The token is new on every start, lives only in the memory of the server and of the open page, and is not stored anywhere. Do not give it to agents.

| Setting | File | Allowed values |
|---|---|---|
| Model of a role | `.claude/agents/<role>.md`, `model` | `haiku`, `sonnet`, `opus`, `inherit` |
| Parallel agents | `.claude/tasks/roadmap.json`, `limits.maxConcurrentAgents` | 1 to 12 |
| Fix attempts | `.claude/tasks/roadmap.json`, `limits.retryBudget` | 0 to 5 |
| Gate checks | `.claude/harness.config.json`, `gate.workspaceTasks` | 1 to 20 script names |

Nothing else can be changed from the page: protected branches, production hosts, secret patterns, permissions and hooks are edited by hand.

- Only the changed values are replaced, the rest of each file stays as it was. `TASKS.md` is refreshed when the limits change and it is out of date.
- If a file changed after you saw the preview, nothing is saved and the page asks you to look again.
- After writing, the config and the tracker are validated, and an error restores the previous versions of all files. A file that somebody else changed in the same moment, or that cannot be written, is not restored, and the page names it.
- Models apply to **new** Claude Code sessions. After a change of the gate checks run the gate again: the old result no longer counts.

The security side, including the guard rule `G-DASHBOARD`, is described in [security-model.md](security-model.md#11-dashboard).

## Limitations

- One project per server. For several projects start several servers on different ports.
- For this computer only: it listens on `127.0.0.1` and has no login. Do not expose it through a tunnel or a reverse proxy: everyone who can reach the port can read the state of the project. Requests with a foreign `Host` are refused anyway.
- Browsers open at most six connections to one address, and every open tab holds one. Keep it below six tabs per browser.
- Token usage comes from the local transcripts of Claude Code. Codex is not counted.
- Agents of other tools are visible through the tracker, commits, changed files and `ping`; their denied commands are not, because they do not pass the guard.
- The file map is recalculated from `git ls-files`: in repositories with tens of thousands of files and hundreds of tasks an update takes noticeably longer.
- Saving several settings at once restores everything on an error, but not if the server process is killed in the middle of writing. `git diff` shows what was changed.
- Notifications need the tab to stay open, and the permission of the browser and the operating system.
