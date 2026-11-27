# Testing and live QA

A green gate only means that the tests which exist are passing. This document covers the two things that make the gate meaningful: agents that **write** tests, and agents (and humans) that **look at the running product**.

## 1. Making agents write automated tests

### The skill `automated-testing`

Trigger: any behaviour change or bug fix. Core rules the skill gives the model [LLM]:

1. **Bug fix: regression test first.** Reproduce the defect in a failing test, then fix, then watch it pass. A fix without a test that failed before it proves nothing.
2. **New behaviour has a test** at the lowest level that can express it.
3. **Respect the pyramid.** Many fast unit tests; fewer integration tests (API with a real local database); a few end-to-end and UI tests for critical journeys. Do not push every check up to slow browser tests.
4. **Deterministic tests.** No dependence on wall-clock time, random values, network, test order or shared mutable data. Fix flaky tests instead of retrying them.
5. **Fail-closed local test environments.** Tests that touch databases, APIs or browsers must refuse to run against anything but a local target. A helper asserts that the host is local (loopback or an emulator alias) and throws otherwise, so a mis-set environment variable cannot point a destructive test at production.
6. **Never weaken a test to get green** (loosening assertions, skipping, deleting). Changing an expectation needs a stated reason.
7. **Definition of done = tests plus a green gate.** A task with changed code is not done until the new tests exist and `gate.mjs run` is green for the current fingerprint (see [quality-gate.md](quality-gate.md)).

### The `qa` agent

A mid-tier implementer role (see [model-routing.md](model-routing.md)) dedicated to tests and checks: it writes and runs unit/integration/e2e tests, produces reports, and **does not change production code**; defects it finds are reported back to the orchestrator as new tasks. Its `owns` globs cover test directories only, so `check-diff` enforces that boundary mechanically.

### How the harness backs this up

- The gate runs the configured test tasks and blocks `Stop` on red.
- `VERIFIED` needs a proof bound to the code fingerprint ([multi-agent.md](multi-agent.md)).
- The reviewer checks the diff for missing tests and weakened assertions.
- `G-PROD`, `G-PROD-HTTP` and the config keys under `production` make "test against production by accident" hard at the command level.

## 2. Live QA

Code-level tests do not tell you whether the page renders, the layout breaks on a phone, or the console is full of errors. The skill `qa-live` drives the **running** application and records evidence.

### Web: Playwright in a real browser

Run against a **local** URL only. Cover several viewports:

| Profile | Size |
|---|---|
| Desktop | 1440 x 900 |
| Laptop | 1280 x 800 |
| Tablet | 768 x 1024, plus landscape 1024 x 768 |
| Mobile | 390 x 844 and 360 x 740 |
| Themes | light and dark for each (via `prefers-color-scheme` emulation) |

Per page or journey:

- **Console and network errors captured**: any `console.error`, uncaught exception, failed request or 4xx/5xx response fails the check.
- **Accessibility**: automated axe scan; serious and critical violations fail.
- **Screenshots** saved as evidence for each viewport and theme.
- **Visual baselines**: compare screenshots against stored baselines to catch unintended layout changes; update baselines deliberately, with review.
- **Exploratory pass**: walk the main navigation and follow links, reporting dead ends and errors.

### iOS: simulator matrix

Use a matrix rather than one device: a small phone, a large phone and an iPad; light and dark mode; larger Dynamic Type sizes. An XCUITest smoke test launches the app and checks the primary screens; `simctl` captures screenshots for evidence. Layout breakage at large text sizes is the most common find.

### Android: emulator matrix

Compact, medium and tablet form factors; `font_scale` values above 1.0; dark mode; an instrumented smoke test; `screencap` for evidence. The emulator reaches the host machine at `10.0.2.2`, so debug builds point the API base URL there instead of a real server.

### What each environment proves

| Environment | Proves | Does not prove |
|---|---|---|
| Browser viewport emulation | Responsive CSS and layout logic | Real mobile browser engines, touch behaviour, OS font scaling, performance |
| Simulator / emulator | Real OS UI stack, system font scaling, dark mode, app lifecycle | Real hardware: sensors, camera, thermal and memory limits, vendor skins, real networks |
| Physical device | The real thing | Scale: you can only test a few |

Viewport emulation is not a simulator, and a simulator is not a device. Report which one produced which evidence, and keep a manual device pass for releases.

## 3. Optional starter kits

The template ships starters under `harness/qa/{web,ios,android}`. Install them with:

```bash
node bin/install.mjs --target /path/to/your/repo --with-qa
```

(Use `--dry-run` first.) Contents, per the template:

| Kit | Provides |
|---|---|
| `web` | A Playwright config with one project per viewport and theme, and a **local-only URL guard** that refuses non-local base URLs; specs for console/network errors, axe accessibility, a light exploration crawl and visual baselines |
| `ios` | `SmokeUITests` (XCUITest) and `simulator-matrix.sh` to run across the device matrix and collect screenshots |
| `android` | An instrumented smoke test and `emulator-matrix.sh` to run across the emulator matrix and collect screenshots |

These are starting points: copy, rename to your app, and wire the commands into `gate.extraChecks` (mark native builds `native: true`) or `gate.manualChecks` when a human must run them. Check the files in the kit for exact names and flags; the kits evolve independently of these docs.

## 4. Definition of done, end to end

1. Behaviour change has tests at the right level; bug fix has a test that failed first.
2. `gate.mjs run` is green for the current code.
3. For UI changes: live QA evidence (screenshots, console clean, axe clean) on the relevant viewports or devices.
4. Reviewer verdict, then `VERIFIED` with evidence.
