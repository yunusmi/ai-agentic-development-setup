# Configuration

Two files configure the harness:

| File | Scope | Committed | Purpose |
|---|---|---|---|
| `.claude/settings.json` | team | yes | Claude Code permissions (`deny` / `ask`) and hook wiring |
| `.claude/harness.config.json` | team | yes | Project-specific values read by the guard and the scripts |
| `.claude/settings.local.json` | one developer | no (gitignore it) | Personal overrides, such as permission mode |

## Resolution and precedence of `harness.config.json`

1. If the environment variable `HARNESS_CONFIG` is set, it must be an absolute path to the config file. This override is **for tests**: the scripts honour it only when `HARNESS_ALLOW_CONFIG_OVERRIDE=1` is also set, and the guard denies (`[G-FAIL]`) an unreadable or relative override. The guard also asks (denies for subagents and in `auto`/`dontAsk`) on any command that mentions `HARNESS_CONFIG`, `HARNESS_ALLOW_CONFIG_OVERRIDE` or `GATE_FAKE_RUNNER`, so an agent cannot swap its own rules.
2. Otherwise `<project root>/.claude/harness.config.json`. The guard takes the project root from `CLAUDE_PROJECT_DIR`; the scripts use `git rev-parse --show-toplevel` of the current directory.
3. Otherwise built-in defaults.

Rules:

- A **missing** file is not an error: defaults apply.
- User values are **deep-merged** over defaults; **arrays replace** the default array (they are not concatenated). To add one secret glob you do not need to repeat the defaults for other keys, but if you set `gate.noCheck` you replace the whole default list.
- **Invalid JSON or wrong types**: the guard fails closed (deny with `[G-FAIL]`); the scripts print a clear error and exit non-zero.
- The guard and the scripts each have their own small loader (`hooks/lib/config.mjs`, `scripts/lib/config.mjs`); they never import each other.

The shipped file is a good starting point. Unknown keys are ignored, which makes `$comment` fields safe.

## Keys

### `project`

| Key | Type | Default | Effect |
|---|---|---|---|
| `project.name` | string | `"my-project"` | Informational label |

### `git`

| Key | Type | Default | Effect |
|---|---|---|---|
| `git.protectedBranches` | string[] (globs) | `["main", "master", "release/*"]` | `git push` to a matching branch is **denied** (`G-PUSH-PROT`), including force, `--mirror`, `+refspec`, `HEAD:main` and a branch taken from a variable. Other pushes **ask** (`G-PUSH`) |
| `git.integrationBranch` | string | `"development"` | Branch agents start from and merge into; used by the gate as a base fallback when computing changed files |

```json
"git": { "protectedBranches": ["main", "production", "release/*"], "integrationBranch": "develop" }
```

### `secrets`

| Key | Type | Default | Effect |
|---|---|---|---|
| `secrets.extraFiles` | string[] (globs) | `[]` | Added to the built-in secret patterns (`.env*`, private keys, keystores, cloud credentials...). Reading, printing, searching or writing them is denied (`G-SECRET`) |
| `secrets.allowFiles` | string[] (globs) | `["**/.env.example", "**/.env.sample", "**/.env.template"]` | Never treated as secrets |

```json
"secrets": { "extraFiles": ["**/service-account*.json", "**/*.tfvars"], "allowFiles": ["**/.env.example"] }
```

### `production`

| Key | Type | Default | Effect |
|---|---|---|---|
| `production.hosts` | string[] (host globs) | `[]` | Mutating HTTP (`curl`/`wget`/`httpie` with POST, PUT, PATCH, DELETE, `-d`, `-F`, `-T`) to a matching host **asks** (`G-PROD-HTTP`). GET is allowed. Empty list: rule inactive |
| `production.composeFiles` | string[] | `["docker-compose.production.yml", "docker-compose.prod.yml", "compose.production.yml"]` | Any docker compose invocation using these files is **denied** (`G-PROD`) |
| `production.containers` | string[] | `[]` | Docker operations on these containers are denied |
| `production.networks` | string[] | `[]` | Docker operations on these networks are denied |
| `production.serverPaths` | string[] | `[]` | Commands touching these server paths are denied |
| `production.envMarkers` | string[] | `["NODE_ENV=production", "APP_ENV=production", "RAILS_ENV=production"]` | Denied **only together with** migrate / db / psql-like commands (a database operation against a production environment) |

Empty lists mean the rule is inactive, except the built-in `composeFiles` defaults.

```json
"production": {
  "hosts": ["*.example.com", "api.example.org"],
  "containers": ["prod-api", "prod-db"],
  "serverPaths": ["/srv/my-project"]
}
```

### `docker`

| Key | Type | Default | Effect |
|---|---|---|---|
| `docker.protectSharedContainers` | boolean | `true` | `compose down/stop/rm`, `--force-recreate`, `system prune` and similar are denied (`G-SHARED-DOCKER`). Parallel agents share one database and cache; stopping them breaks everyone |
| `docker.sharedContainerPrefixes` | string[] | `[]` | `docker stop/rm/kill` on containers whose names start with these prefixes is denied. Test containers (names containing `test` / `e2e`) are allowed to be stopped |

### `agents`

| Key | Type | Default | Effect |
|---|---|---|---|
| `agents.reviewerType` | string | `"reviewer"` | `G-REVIEWER` applies to calls whose `agent_type` equals this value: shell commands (Bash, PowerShell) only from a read-only allowlist, no redirects, no Edit/Write |

If you rename the reviewer agent file, change this key as well, otherwise the reviewer loses its Bash allowlist.

### `gate`

| Key | Type | Default | Effect |
|---|---|---|---|
| `gate.packageManager` | `"auto" \| "pnpm" \| "npm" \| "yarn" \| "none"` | `"auto"` | How scripts are run. `auto` detects the lockfile. `none` disables JS workspace checks |
| `gate.workspaceTasks` | string[] | `["lint", "typecheck", "test"]` | Tasks run for each affected workspace. Run through turbo when `turbo.json` exists, otherwise via each workspace's package scripts |
| `gate.rootConfigFiles` | string[] | package manifests, lockfiles, workspace/turbo config, tsconfig base, prettier/eslint root config | A change to any of these runs **everything** |
| `gate.noCheck` | string[] (globs) | docs, images, editor config, `.gitignore` and similar | Changes need no checks and are excluded from the fingerprint |
| `gate.extraChecks` | object[] | `[]` | Extra checks for paths the JS tooling does not cover (see below) |
| `gate.manualChecks` | object[] | `[]` | Checks a human must do; always reported as SKIPPED |

`extraChecks` item:

```json
{
  "name": "python-tests",
  "paths": ["services/ml/**"],
  "cmd": ["python", "-m", "pytest", "-q"],
  "cwd": "services/ml",
  "env": { "CI": "1" },
  "native": false
}
```

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Label in the gate table |
| `paths` | string[] (globs) | The check runs when a changed file matches |
| `cmd` | string[] | argv, **no shell**: first element is the executable |
| `cwd` | string, optional | Working directory relative to the repository root |
| `env` | object, optional | Extra environment variables |
| `native` | boolean, optional | `true` marks slow or platform-specific checks (mobile builds); they are skipped with `gate.mjs run --skip-native` |

`manualChecks` item:

```json
{ "name": "ios-smoke", "paths": ["apps/mobile/ios/**"], "note": "Run the simulator smoke test and attach the report" }
```

A change matching `paths` produces a SKIPPED row with the note. A skipped check blocks `VERIFIED` unless the task is closed with `--waive-gate "reason"`.

Safety nets that are not configurable:

- A changed path that no workspace, extra check, manual check, `noCheck` or `rootConfigFiles` entry covers becomes a red **"uncovered paths"** check. The gate never turns green because it understood nothing.
- Loose `*.mjs`, `*.cjs`, `*.js` files outside workspaces get `node --check` and nearby tests.

## `.claude/settings.json`

```json
{
  "permissions": {
    "deny": [ "Read(**/.env)", "Bash(git push --force*)", "Bash(ssh *)", "..." ],
    "ask":  [ "Bash(git push*)", "Bash(git reset --hard*)", "Edit(**/.claude/hooks/**)", "..." ],
    "disableBypassPermissionsMode": "disable"
  },
  "hooks": { "PreToolUse": [ ... ], "Stop": [ ... ], "SubagentStop": [ ... ], "SubagentStart": [ ... ] }
}
```

- **`deny`**: refused by the platform in every mode (a deny from either the platform or the guard wins). The shipped list covers secret files for Read/Edit (`.env*`, key and keystore files, credentials under `~/.ssh`, `~/.aws` and similar), force-push and push to protected branches, `git stash` (`refs/stash` is shared across worktrees), `ssh`/`scp`/`sftp`, production compose files, and a few connector tools.
- **`ask`**: the human confirms (or, in `auto`/`dontAsk`, the guard converts it to deny where it implements the same rule). The shipped list covers `git push*`, `reset --hard`, `clean`, `branch -D`, `worktree remove`, and edits of the harness itself (`.claude/settings*`, hooks, agents, skills, rules, state, roadmap, `scripts/harness/**`).
- **`allow`** is intentionally empty: what is not denied or asked is decided by the permission mode.
- **`disableBypassPermissionsMode: "disable"`** removes the "skip all permission checks" mode for the project.
- **Hook entries**: the guard runs on `PreToolUse` (shell tools `Bash`, `PowerShell` and `Monitor`, file and search tools, MCP tools) with `timeout` 10 s and `onFailure: "block"`; the gate runs on `Stop`, `SubagentStop` and `SubagentStart`. Hook commands use `${CLAUDE_PROJECT_DIR}` so they work from worktrees.

Static `deny` patterns match text and miss compound commands (`cd x && git push origin main`); that is why the guard exists. Keep both. For shell commands the shipped lists have only `Bash(...)` patterns: for the `PowerShell` tool the guard is the only shipped check of the command text.

Edit the lists to fit your stack, for example add `Read(**/secrets/**)` or `Bash(kubectl delete*)`. Deny patterns that match nothing are harmless.

## `.claude/settings.local.json`

Personal, uncommitted overrides. Typical uses:

- your permission mode (`"permissions": { "defaultMode": "default" }`): keep `default` while adopting;
- extra personal `allow` rules for commands you trust (`Bash(pnpm test:*)`);
- environment variables for local tools.

Advice: add `.claude/settings.local.json` to `.gitignore`; never put secrets in either settings file; never use a bare `Bash` / `Edit` / `Write` in `allow`, because that disables the `ask` list and leaves only the guard; review local `allow` rules when something surprising runs.

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `HARNESS_CONFIG` | guard, scripts | Absolute path to an alternative config file; for tests. Scripts need `HARNESS_ALLOW_CONFIG_OVERRIDE=1` too |
| `HARNESS_ALLOW_CONFIG_OVERRIDE` | scripts | `1` allows `HARNESS_CONFIG` in scripts |
| `CLAUDE_PROJECT_DIR` | guard, hook commands | Project root, provided by Claude Code |

## Changing settings from the dashboard

The [dashboard](dashboard.md#saving-settings) can change four things: the `model` of a role, `limits.maxConcurrentAgents`, `limits.retryBudget` and `gate.workspaceTasks`. The owner has to start it with `--allow-writes` and paste the token from the terminal. Everything else in this document is edited by hand.

## Changing configuration safely

1. Edit the file; validate JSON (`node -e "JSON.parse(require('fs').readFileSync('.claude/harness.config.json','utf8'))"`).
2. Run the harness tests.
3. Try the affected rule with a stdin probe ([learning/exercises.md](learning/exercises.md)).
4. Commit on a branch and review the diff: config is part of the security boundary.
