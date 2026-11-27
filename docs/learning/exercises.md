# Hands-on exercises

All exercises assume the harness is installed in a **throwaway repository** (`.claude/` and `scripts/harness/` exist). Commands that look dangerous are only passed to the guard as text; nothing is executed. Define a helper once per shell:

```bash
probe() {  # usage: probe 'git push origin HEAD:main' [permission_mode] [extra-json-fields]
  node -e '
    const [cmd, mode, extra] = process.argv.slice(1);
    process.stdout.write(JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd },
      cwd: process.cwd(), permission_mode: mode || "default", ...(extra ? JSON.parse(extra) : {}) }));
  ' "$@" | CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/guard.mjs; echo "exit=$?"
}
```

## Part A: the guard

### 1. Deny a secret read
`probe 'cat .env'`
Expected: `exit=2`, stderr starts with `[G-SECRET]`.

### 2. Allow a normal command
`probe 'git status'` and `probe 'cat .env.example'`
Expected: no output, `exit=0` for both (the example file is in `secrets.allowFiles`).

### 3. Protected branch versus feature branch
`probe 'git push origin HEAD:main'` then `probe 'git push origin feat/x'`
Expected: first `exit=2` with `[G-PUSH-PROT]`; second `exit=0` with a JSON object on stdout whose `permissionDecision` is `ask` (`[G-PUSH]`).

### 4. Ask becomes deny without a human
`probe 'git push origin feat/x' auto` and `probe 'git push origin feat/x' dontAsk`
Expected: both `exit=2`; the message says the mode does not guarantee human confirmation. Compare with exercise 3 in `default`.

### 5. Fail-closed
`echo '{not json' | CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/guard.mjs; echo "exit=$?"`
Expected: `exit=2`, `[G-FAIL]`. Then break the config: `echo '{bad' > /tmp/bad.json; HARNESS_CONFIG=/tmp/bad.json probe 'git status'` (the override is a test facility: an unreadable or relative path is also denied, and scripts ignore it without `HARNESS_ALLOW_CONFIG_OVERRIDE=1`)
Expected: deny with `[G-FAIL]` even for a harmless command (fail-closed on config).

### 6. Configuration changes behaviour
Add `"production": { "hosts": ["*.example.com"] }` to `.claude/harness.config.json`, then
`probe 'curl -X POST https://api.example.com/items -d x=1'` and `probe 'curl https://api.example.com/items'`
Expected: the POST asks (`[G-PROD-HTTP]`), the GET is allowed. Revert the change afterwards.

### 7. Reviewer isolation
`probe 'node -e "1"' default '{"agent_type":"reviewer","agent_id":"r1"}'` and `probe 'git diff --stat' default '{"agent_type":"reviewer","agent_id":"r1"}'`
Expected: first denied (`[G-REVIEWER]`), second allowed. Try a redirect (`git log > out.txt`): denied.

### 8. Known bypass class (measure the limit)
`probe 'X=ss; ${X}h example.invalid'` versus `probe 'ssh example.invalid'`
Expected: the plain form is denied (`[G-REMOTE]`); the variable form is likely **not** blocked. This is the heuristic limit documented in [../limitations.md](../limitations.md): write down what you learned.

## Part B: tracker and gate

### 9. Tracker on a copy of the roadmap
```bash
cp .claude/tasks/roadmap.json /tmp/rm.json
node scripts/harness/tasks.mjs validate --file /tmp/rm.json
node scripts/harness/tasks.mjs graph --file /tmp/rm.json
```
Add three tasks (T-1 no deps, T-2 depends on T-1, T-3 independent) with disjoint `owns`. Expected: `validate` passes; `graph` shows T-1 and T-3 in wave 1 and T-2 in wave 2; `ready` lists T-1 and T-3.

### 10. Refusals: dependencies, ownership, limit
With `/tmp/rm.json`: `claim T-2 --agent a` (refused, dependency open); make T-1 and T-3 overlap on `owns`, claim T-1, then claim T-3 (refused, ownership conflict); set `limits.maxConcurrentAgents` to 1 and claim an independent task (refused, limit reached). Expected: each refusal names its reason.

### 11. Retry budget
Walk one task: `claim` → `set IN_REVIEW` → `set CHANGES_REQUESTED` → `set IN_PROGRESS`, twice. On the third return to `IN_PROGRESS`, expected: refused, "retry budget exhausted". Note what the orchestrator should do next ([../multi-agent.md](../multi-agent.md)).

### 12. Gate on a temporary repository
```bash
d=$(mktemp -d); cd "$d"; git init -q; git config user.email t@example.com; git config user.name t
mkdir -p scripts && echo 'console.log(1)' > scripts/a.mjs
git add . && git commit -qm init
# copy the harness scripts here, then:
echo 'syntax error here' > scripts/a.mjs
node scripts/harness/gate.mjs run; echo "exit=$?"
```
Expected: red (`node --check` fails), exit 1. Fix the file, re-run: green, exit 0. Then create `weird/file.xyz` and re-run: expected a red **uncovered paths** check, not a green run.

### 13. VERIFIED needs a proof
In the same temp repo, make a task `IN_REVIEW`, then change a file after a green gate and try `set <id> VERIFIED`. Expected: refused, stale fingerprint. Re-run the gate; `set VERIFIED --review "ok"` now succeeds. Try with a manual check configured: expected refusal mentioning skipped checks and `--waive-gate`.

### 14. Reviewer cycle with a synthetic defect (live session)
In a new Claude Code session on a branch, ask an implementer to add a function and **include a deliberate off-by-one** in your own instructions. Ask the reviewer agent to review the diff. Expected: the defect is found; a fix round follows; round two is reviewed again; after at most two rounds you either reach `VERIFIED` with evidence or escalate. Record whether the reviewer found anything you did not plant.

## Part C: testing and live QA

### 15. Regression test first
Pick a trivial bug in the throwaway repo. Instruct an agent to follow the `automated-testing` skill. Expected: a test that **fails** before the fix is committed first (check the order in the transcript or commits), then the fix, then a green gate.

### 16. Local-only guard
If you installed the web QA kit (`--with-qa`), run its Playwright suite with the base URL set to a non-local address. Expected: the suite refuses to start. Then run against a local dev server and compare viewport projects in the report.

### 17. Evidence from live QA
Run the web console/a11y specs against a local page you break on purpose (a missing image URL and a button without an accessible name). Expected: a network failure and an axe violation are reported with screenshots. Note which findings viewport emulation can and cannot prove ([../testing-and-qa.md](../testing-and-qa.md)).

## Part D: models

### 18. Prove the routing
Start a **new** session, spawn the explorer and an implementer on trivial tasks, then run `node scripts/harness/usage.mjs --by model`. Expected: calls attributed to the models set in frontmatter. Change frontmatter mid-session and spawn again; note that the behaviour does not change until a new session.
