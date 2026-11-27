# Android QA starter kit (Emulator)

Needs the Android SDK (`adb`, `emulator`) and at least one AVD. Nothing here installs software or changes global settings.

## Files
- `emulator-matrix.sh` - starts AVDs headless from a list, sets font scale and dark mode, then runs `connectedAndroidTest` or takes `screencap` + `uiautomator dump`; resets settings afterwards.
- `SmokeTest.java` / `SmokeTest.kt` - UIAutomator smoke (use ONE): launch, wait for the main screen, screenshot, rotate. Put it in `app/src/androidTest/java/<package>/`.

## Setup
1. Create the AVD matrix yourself (once): compact phone, medium phone, tablet - e.g. via Android Studio Device Manager or `avdmanager`.
2. Add test deps: `androidTestImplementation 'androidx.test.ext:junit:<v>'`, `'androidx.test:runner:<v>'`, `'androidx.test.uiautomator:uiautomator:<v>'`.
3. Edit `PACKAGE` / `MAIN_RES_ID` in the smoke test.
4. Debug build only: API base URL `http://10.0.2.2:<port>` (host loopback as seen from the emulator) with cleartext allowed via a debug-only network security config. Never in release.

## Usage
```bash
emulator -list-avds
./emulator-matrix.sh --avds "compact_phone,medium_phone,tablet" --mode screenshots --package com.example.app
./emulator-matrix.sh --avds "medium_phone" --mode test --gradle-dir ../app --font-scales "1.0,1.5" --appearance dark
./emulator-matrix.sh --device emulator-5554 --mode screenshots      # an already running emulator (or a real device - only on purpose)
```
By default the script refuses non-emulator targets, uses explicit serials, kills only emulators it started (unless `--keep`), and restores `font_scale=1.0` and light mode.

## Limits
No real push (FCM), camera, biometrics or NFC; app links need verified domains; GPU/performance are not representative. Mark BLOCKED and test on a physical device.
