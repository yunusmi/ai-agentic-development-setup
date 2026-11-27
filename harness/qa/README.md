# QA starter kits (optional)

Copied into an adopter project by the installer with `--with-qa`. They are starting points: adopt names, URLs and identifiers marked in each README.
All kits fail closed: they refuse non-local targets.

| Template path | Installed into project | Purpose |
|---|---|---|
| `harness/qa/web/**` | `e2e/` (override with `--qa-dir`) | Playwright: 7 viewport projects, guards, console/network capture, smoke, a11y (optional axe), explore crawl, visual baselines |
| `harness/qa/ios/**` | `qa/ios/` | Simulator matrix script, XCUITest smoke (move `SmokeUITests.swift` into the UI test target) |
| `harness/qa/android/**` | `qa/android/` | Emulator matrix script, UIAutomator smoke (move `SmokeTest.java` or `.kt` into `src/androidTest`) |

Rules for the installer: copy only what the project uses (detect by `package.json`/`*.xcodeproj`/`build.gradle`, or `--with-qa=web,ios,android`), never overwrite existing files, keep the executable bit on `*.sh`, and print the next steps from each README. The skills `automated-testing` and `qa-live` reference these kits by the `qa/<platform>` names.
