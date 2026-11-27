---
name: ci-delivery
description: Use ALWAYS after a push/PR (reading GitHub Actions runs, classifying CI failures) and before a production rollout or incident analysis. Retry budget 2, external blockers (billing), preparing the human-run deployment steps - backup, smoke, rollback.
---

# ci-delivery - CI loop, deployment, incidents

## CI feedback loop
1. `gh run list --branch <branch> --limit 5`; `gh run view <id>` (jobs and annotations); logs: `gh run view <id> --log-failed`.
2. Classify: (a) external blocker (payment failed, no runner, quota) -> BLOCKED, do not change code; (b) CI environment
   (service did not start, network) -> fix the workflow; (c) code/test defect -> task for the executor.
3. Fix: reproduce locally (`node scripts/harness/gate.mjs run`, matching e2e), fix, repeat. **Budget: 2 iterations per problem**, then stop:
   `node scripts/harness/tasks.mjs set <id> BLOCKED --blocker "<reason>"`, escalate; other tasks continue.
4. Never present a local run as a passing CI: report "local" and "GitHub Actions" separately.

## Deployment (run by the human owner - agents are denied SSH and production by the guard)
The agent prepares: branch/commit, list of changes and migrations, and the commands. Checklist to fill in for your project:
1. Pull the release revision on the server (no detached HEAD).
2. **Backup** the database (and verify the backup file exists/is non-empty) before any migration.
3. Build and start the changed services (long builds in the background with a log file); reload the reverse proxy if its config changed.
4. **Smoke**: HTTP status of the changed apps and key pages, health endpoints, container logs for errors.
5. **Rollback** plan: previous image/revision, order matters - roll DB migrations back with the OLD image before restoring old code.
Push to protected branches and deployment happen only on the owner's explicit approval.

## Incident analysis
Timeline (with timezone), symptom, affected services, hypotheses checked against logs (no secrets), root cause, fix,
prevention (test / guard rule / checklist); record in the decisions log when the process changes.
