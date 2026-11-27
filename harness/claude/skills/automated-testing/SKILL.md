---
name: automated-testing
description: Use ALWAYS when you add or change behaviour, fix a bug, or a task's acceptance criteria mention tests. Test pyramid, regression-test-first, edge-case checklist, deterministic and fail-closed test environments, flaky policy, per-stack commands.
---

# automated-testing - write the tests, not just the code

## When to activate
Any change of behaviour (feature, refactor with observable effect, bug fix), and any task whose acceptance criteria
mention tests. Pure docs/format changes need no new tests. "I tested it by hand" is not a test: if behaviour matters,
it gets an automated test that fails without your change.

## 1. Test pyramid - what to test where
| Level | Scope | Speed | Write when |
|---|---|---|---|
| Unit | pure logic, validators, pricing/date/permission rules, mappers | ms | always for new logic; the bulk of tests |
| Integration | module + real DB/queue/filesystem (local, isolated) | s | queries, migrations, transactions, repositories |
| Contract / API | HTTP endpoints: status, schema, auth, error shape | s | every new or changed endpoint |
| E2E (UI) | a few critical user journeys in a real browser/simulator | 10s of s | login, checkout-like flows, the main happy path; NOT every branch |
| Exploratory / visual / a11y | see skill `qa-live` | min | before release and for UI changes |

Rule of thumb: push every check to the lowest level that can catch it. A branch of business logic is a unit test, not an e2e.

## 2. Bugs: regression test first
1. Reproduce the bug as a failing test (red) at the lowest level possible.
2. Fix the code; the same test turns green.
3. Name the test after the symptom (`rejects_expired_token_with_401`), and mention the issue/task id in a comment.
A bug fix without a test that failed before the fix is not done.

## 3. Edge-case checklist (apply to every unit you touch)
- empty / null / undefined / missing field / empty collection / single element
- boundaries: 0, 1, max, max+1, negative, off-by-one, pagination first/last page
- text: unicode, emoji, RTL, very long strings, leading/trailing whitespace, injection-like input (quotes, `<script>`, SQL)
- numbers and money: rounding, overflow, currency precision (use integers/decimals, never floats for money)
- time: time zones, DST, month/year boundaries, leap day, "now" at midnight, clock skew
- concurrency: double submit, parallel requests, retries (idempotency), race between check and write
- permissions: anonymous, wrong role, other tenant's object (IDOR), expired/revoked credentials
- failure of dependencies: timeout, 5xx, malformed response, partial failure, retry exhaustion
- state: repeated calls, rollback after error, already-deleted/already-processed

## 4. Deterministic tests
- No real network. Stub external services at the HTTP boundary or use a local fake. A test must pass offline.
- Freeze time (fake timers / injected clock). Never `sleep` to wait for a result: wait for a condition with a timeout.
- Seed data explicitly per test (factories/fixtures); do not depend on order, on leftovers of other tests, or on shared mutable data.
- Seed random generators and print the seed on failure.
- Isolate state: one database/schema/temp dir per worker or agent slot (e.g. `app_test_<slot>`); clean up what you create.
- Parallel agents must not share ports, DB names or files. Take a slot from the brief or derive one from the worktree name.

## 5. Naming and structure
- Name = behaviour: `<unit> <does what> when <condition>`. One reason to fail per test.
- Arrange - Act - Assert, visibly separated. No logic (loops/ifs) in assertions; assert the observable result, not internals.
- Tests live next to the stack's convention (`*.test.ts`, `test_*.py`, `*Tests.swift`, `src/test/...`). Do not invent a second layout.
- Shared helpers go to a `testing/` or `fixtures/` module; keep them tiny and typed.

## 6. Fail-closed test environments
Tests that write data must REFUSE to run against anything that is not provably local. Check before the first connection, throw (do not warn):
```ts
// testing/safe-env.ts - import it from the global setup of every suite that touches a DB or a remote API
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db', 'host.docker.internal']);
export function assertLocal(name: string, raw: string | undefined): void {
  if (!raw) throw new Error(`${name} is not set - refusing to guess a target`);
  const host = new URL(raw.includes('://') ? raw : `postgres://${raw}`).hostname;
  if (!LOCAL.has(host) && process.env.TEST_ALLOW_REMOTE !== '1') {
    throw new Error(`${name} points to non-local host "${host}" - refusing to run tests`);
  }
}
export function assertTestDatabase(url: string): void {
  assertLocal('DATABASE_URL', url);
  const db = new URL(url).pathname.replace(/^\//, '');
  if (!/(^|[_-])test([_-]|$)/.test(db)) throw new Error(`database "${db}" is not a test database (name must contain "test")`);
}
```
Same idea in Python (`conftest.py` session fixture raising `pytest.UsageError`), Swift (`XCTSkip`/fatal in `setUp` when the base URL host is not local) and JVM (`Assume`/`IllegalStateException` in a base class).
`TEST_ALLOW_REMOTE=1` is for a disposable remote sandbox only, never production; never put it in committed config.

## 7. Flaky tests policy
- A flaky test is a bug in the test or in the product. Never "fix" it with retries, longer sleeps or `skip` without a task.
- Reproduce (loop it 20-50 times, vary order and parallelism), find the cause (shared state, time, ordering, real network, animation), fix the cause.
- If it cannot be fixed now: quarantine with a visible marker and a task id (`// FLAKY T-123`), keep it running in a non-blocking job, and report it. Quarantine is temporary.
- CI retries (max 1-2) are acceptable only for UI e2e and must still report the first failure.

## 8. Contract / API tests
- Assert status code, response schema (validate against the shared schema/type, do not hand-copy shapes), headers that matter, and error shape.
- For each endpoint: happy path, validation error, unauthenticated, forbidden (wrong role/owner), not found, conflict/idempotency.
- Cover backward compatibility: a field removed or renamed breaks the contract test, deliberately.
- Money/limits/permissions are computed server-side: assert them via the API, not through the UI.

## 9. E2E scope
Few and stable: the critical journeys, one per feature area, selectors by role/label/`data-testid` (never CSS classes or text that marketing edits).
Every e2e must run against a local stack, create its own data, and clean up. Layout/responsive/a11y checks belong to `qa-live`.

## 10. Running tests per stack (examples - use the project's own scripts first)
| Stack | Unit / integration | UI / e2e |
|---|---|---|
| JS/TS | `npm test`, `npx vitest run`, `npx jest --runInBand`, `node --test "test/**/*.test.mjs"` | `npx playwright test` |
| Python | `pytest -q -x`, `pytest -k name`, `pytest --cov` | `pytest tests/e2e` (Playwright for Python) |
| Swift | `xcodebuild test -scheme App -destination 'platform=iOS Simulator,name=iPhone 15'` (XCTest) | same, XCUITest target |
| Kotlin/Java | `./gradlew test` (JUnit) | `./gradlew connectedAndroidTest` (Espresso/UIAutomator, emulator required) |
| Go / Rust | `go test ./...` / `cargo test` | - |
Discover the real commands from `package.json`, `Makefile`, CI workflow and the project rules before running anything.

## 11. Definition of done for tests
1. New/changed behaviour has tests at the right level(s); every fixed bug has a regression test that failed before.
2. Edge-case checklist consciously applied (list what you skipped and why).
3. Tests are deterministic, isolated, local-only (guard in place) and green three runs in a row for anything new.
4. Skill `quality-gate` is green (lint, types, tests for affected paths).
5. No `skip`/`only`/`xit`/`@Ignore` left without a task id.

## Output contract (report)
- Tests added/changed: file, name, level, what each protects.
- Regression proof: the test failed before the fix (command + failing assertion) and passes after.
- Commands run + results (counts of passed/failed/skipped).
- Not covered and why (e.g. needs a device, needs a design reference), plus follow-ups as tasks.
- Flaky or quarantined tests, if any.
