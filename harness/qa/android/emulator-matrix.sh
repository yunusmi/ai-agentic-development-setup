#!/usr/bin/env bash
# Run instrumented tests or take screenshots on a matrix of Android emulators.
# Safe by design: no installs, no global config changes, never touches physical devices unless --device is given.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: emulator-matrix.sh [options]
  --avds "compact_phone,medium_phone,tablet"   AVD names to start (comma separated; list: emulator -list-avds)
  --device SERIAL                              use an ALREADY RUNNING device/emulator instead (the only way to target a real device)
  --font-scales "1.0,1.3,1.5"                  default: 1.0,1.3,1.5
  --appearance light|dark|both                 default: both
  --mode test|screenshots                      default: screenshots
  --gradle-dir DIR                             project dir with ./gradlew (default .)
  --package ID                                 application id (for launching/screenshots)
  --out DIR                                    artifacts (default qa-artifacts/android)
  --keep                                       do not kill emulators started by this script
Notes: the emulator reaches the host as 10.0.2.2 (use http://10.0.2.2:PORT as the API URL in debug builds only).
USAGE
}

AVDS=""; DEVICE=""; SCALES="1.0,1.3,1.5"; APPEARANCE=both; MODE=screenshots; GRADLE_DIR="."; PKG=""; OUT="qa-artifacts/android"; KEEP=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --avds) AVDS="$2"; shift 2;;
    --device) DEVICE="$2"; shift 2;;
    --font-scales) SCALES="$2"; shift 2;;
    --appearance) APPEARANCE="$2"; shift 2;;
    --mode) MODE="$2"; shift 2;;
    --gradle-dir) GRADLE_DIR="$2"; shift 2;;
    --package) PKG="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --keep) KEEP=1; shift;;
    -h|--help) usage; exit 0;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2;;
  esac
done

command -v adb >/dev/null || { echo "adb not found: install Android SDK platform-tools and add it to PATH" >&2; exit 1; }
if [[ -z "$DEVICE" ]]; then
  command -v emulator >/dev/null || { echo "emulator not found: install the Android SDK emulator (sdkmanager emulator) and add \$ANDROID_HOME/emulator to PATH" >&2; exit 1; }
  [[ -n "$AVDS" ]] || { echo "pass --avds (see: emulator -list-avds) or --device SERIAL" >&2; exit 2; }
fi
[[ "$MODE" == "test" && ! -x "$GRADLE_DIR/gradlew" ]] && { echo "$GRADLE_DIR/gradlew not found/executable" >&2; exit 1; }
case "$APPEARANCE" in both) MODES=(no yes);; light) MODES=(no);; dark) MODES=(yes);; *) echo "bad --appearance" >&2; exit 2;; esac
mkdir -p "$OUT"
STARTED_PIDS=(); STARTED_SERIALS=()

cleanup_settings() { # $1 serial: restore defaults we changed
  adb -s "$1" shell settings put system font_scale 1.0 || true
  adb -s "$1" shell cmd uimode night no || true
}

run_matrix_on() { # $1 serial, $2 label
  local S="$1" L="$2"
  # Fail closed on physical devices unless explicitly selected with --device.
  if [[ -z "$DEVICE" && "$(adb -s "$S" shell getprop ro.kernel.qemu | tr -d '\r')" != "1" ]]; then
    echo "refusing: $S is not an emulator" >&2; return 1
  fi
  for SC in ${SCALES//,/ }; do
    adb -s "$S" shell settings put system font_scale "$SC"
    for M in "${MODES[@]}"; do
      adb -s "$S" shell cmd uimode night "$M"
      local TAG="$L-font$SC-$([[ $M == yes ]] && echo dark || echo light)"
      if [[ "$MODE" == "test" ]]; then
        ( cd "$GRADLE_DIR" && ANDROID_SERIAL="$S" ./gradlew connectedAndroidTest ) > "$OUT/$TAG.log" 2>&1 \
          && echo "PASS $TAG" || echo "FAIL $TAG (see $OUT/$TAG.log)"
      else
        [[ -n "$PKG" ]] && adb -s "$S" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 && sleep 3
        adb -s "$S" exec-out screencap -p > "$OUT/$TAG.png"
        adb -s "$S" shell uiautomator dump /sdcard/qa-ui.xml >/dev/null 2>&1 && adb -s "$S" pull /sdcard/qa-ui.xml "$OUT/$TAG.xml" >/dev/null || true
        echo "saved $OUT/$TAG.png"
      fi
      adb -s "$S" logcat -d -s AndroidRuntime:E > "$OUT/$TAG.crash.log" || true
    done
  done
  cleanup_settings "$S"
}

if [[ -n "$DEVICE" ]]; then
  run_matrix_on "$DEVICE" "device-$DEVICE"
else
  PORT=5600
  IFS=',' read -r -a LIST <<< "$AVDS"
  for AVD in "${LIST[@]}"; do
    AVD="$(echo "$AVD" | sed -E 's/^ +| +$//g')"
    emulator -list-avds | grep -qx "$AVD" || { echo "BLOCKED: AVD '$AVD' not found (emulator -list-avds)" >&2; continue; }
    SERIAL="emulator-$PORT"
    emulator -avd "$AVD" -port "$PORT" -no-window -no-audio -no-snapshot-save -gpu swiftshader_indirect >"$OUT/$AVD.emulator.log" 2>&1 &
    STARTED_PIDS+=("$!"); STARTED_SERIALS+=("$SERIAL")
    adb -s "$SERIAL" wait-for-device
    for _ in $(seq 1 90); do
      [[ "$(adb -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == "1" ]] && break
      sleep 2
    done
    echo "== $AVD ($SERIAL)"
    run_matrix_on "$SERIAL" "$AVD" || true
    if [[ "$KEEP" == 0 ]]; then adb -s "$SERIAL" emu kill >/dev/null 2>&1 || true; fi
    PORT=$((PORT + 2))
  done
fi
echo "done: artifacts in $OUT"
