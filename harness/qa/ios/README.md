# iOS QA starter kit (Simulator)

Needs macOS with Xcode and command line tools. Nothing here installs software or changes global settings.

## Files
- `simulator-matrix.sh` - boots simulators from a device list, sets appearance (light/dark) and Dynamic Type size, then runs `xcodebuild test` or takes screenshots.
- `SmokeUITests.swift` - XCUITest smoke (launch with a local API URL, wait for the main screen, attach screenshots, rotate).

## Setup
1. Add a UI Testing Bundle target to the app project and drop `SmokeUITests.swift` into it.
2. Give the root view `accessibilityIdentifier("main.screen")` (or edit `mainScreenIdentifier`).
3. Make the app read `API_BASE_URL` from the process environment (debug builds only) and allow plain HTTP to localhost in debug.

## Usage
```bash
xcrun simctl list devices available                         # see what exists
./simulator-matrix.sh --mode screenshots --bundle-id com.example.app --out qa-artifacts/ios
./simulator-matrix.sh --mode test --workspace App.xcworkspace --scheme App \
  --devices "iPhone SE (3rd generation),iPhone 15 Pro Max,iPad (10th generation)" \
  --content-size accessibility-extra-extra-extra-large --appearance both --shutdown
```
Equivalent single run: `API_BASE_URL=http://localhost:4000 xcodebuild test -scheme App -destination 'platform=iOS Simulator,name=iPhone 15'`.
The script refuses a non-local `--api-url`, never erases simulators unless `--erase` is passed, and resets appearance/content size afterwards.

## Limits
No real push (use `xcrun simctl push <udid> <bundle> payload.json`), no camera, partial biometrics, unreliable universal links, no real performance data. Mark those BLOCKED and test on a physical device.
