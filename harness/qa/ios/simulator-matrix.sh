#!/usr/bin/env bash
# Run a UI smoke or take screenshots on a matrix of iOS simulators.
# Safe by design: no installs, no global config changes, no `simctl erase` unless --erase is given.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: simulator-matrix.sh [options]
  --devices "iPhone SE (3rd generation),iPhone 15 Pro Max,iPad (10th generation)"   device names (comma separated)
  --appearance light|dark|both     default: both
  --content-size NAME              default: large; e.g. accessibility-extra-extra-extra-large
  --mode test|screenshots          default: screenshots
  --scheme NAME                    Xcode scheme (required for --mode test)
  --project PATH | --workspace PATH
  --api-url URL                    local API base URL passed as API_BASE_URL (default http://localhost:4000)
  --bundle-id ID                   app to launch for --mode screenshots (must be installed already)
  --out DIR                        artifacts folder (default qa-artifacts/ios)
  --erase                          erase each simulator before use (DESTRUCTIVE to simulator data)
  --shutdown                       shut down simulators this script booted when done
USAGE
}

DEVICES="iPhone SE (3rd generation),iPhone 15 Pro Max,iPad (10th generation)"
APPEARANCE=both; CONTENT_SIZE=large; MODE=screenshots; SCHEME=""; PROJ=(); API_URL="http://localhost:4000"
BUNDLE_ID=""; OUT="qa-artifacts/ios"; ERASE=0; SHUTDOWN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --devices) DEVICES="$2"; shift 2;;
    --appearance) APPEARANCE="$2"; shift 2;;
    --content-size) CONTENT_SIZE="$2"; shift 2;;
    --mode) MODE="$2"; shift 2;;
    --scheme) SCHEME="$2"; shift 2;;
    --project) PROJ=(-project "$2"); shift 2;;
    --workspace) PROJ=(-workspace "$2"); shift 2;;
    --api-url) API_URL="$2"; shift 2;;
    --bundle-id) BUNDLE_ID="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --erase) ERASE=1; shift;;
    --shutdown) SHUTDOWN=1; shift;;
    -h|--help) usage; exit 0;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2;;
  esac
done

command -v xcrun >/dev/null || { echo "xcrun not found: install Xcode and its command line tools (xcode-select --install)" >&2; exit 1; }
xcrun simctl help >/dev/null 2>&1 || { echo "simctl unavailable: open Xcode once and accept the license" >&2; exit 1; }

# Fail closed: the API must be local.
API_HOST="$(printf '%s' "$API_URL" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')"
case "$API_HOST" in localhost|127.0.0.1|::1) ;; *) echo "API url host '$API_HOST' is not local - refusing" >&2; exit 1;; esac
[[ "$MODE" == "test" && -z "$SCHEME" ]] && { echo "--scheme is required for --mode test" >&2; exit 2; }
[[ "$MODE" == "screenshots" && -z "$BUNDLE_ID" ]] && echo "note: no --bundle-id, screenshots will show the home screen only" >&2

mkdir -p "$OUT"
case "$APPEARANCE" in both) MODES=(light dark);; light|dark) MODES=("$APPEARANCE");; *) echo "bad --appearance" >&2; exit 2;; esac
BOOTED_BY_US=()

# Resolve the UDID of an available device by exact name (first match, newest runtime last in the list).
udid_for() {
  xcrun simctl list devices available | grep -F "    $1 (" | tail -1 | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/'
}

IFS=',' read -r -a LIST <<< "$DEVICES"
for NAME in "${LIST[@]}"; do
  NAME="$(echo "$NAME" | sed -E 's/^ +| +$//g')"
  UDID="$(udid_for "$NAME" || true)"
  if [[ -z "$UDID" ]]; then echo "BLOCKED: simulator '$NAME' not found. List: xcrun simctl list devices available" >&2; continue; fi
  SLUG="$(echo "$NAME" | tr -c 'A-Za-z0-9\n' '-')"
  echo "== $NAME ($UDID)"
  [[ "$ERASE" == 1 ]] && { xcrun simctl shutdown "$UDID" 2>/dev/null || true; xcrun simctl erase "$UDID"; }
  if ! xcrun simctl list devices | grep -F "$UDID" | grep -q Booted; then
    xcrun simctl boot "$UDID"; BOOTED_BY_US+=("$UDID")
  fi
  xcrun simctl bootstatus "$UDID" -b >/dev/null
  xcrun simctl ui "$UDID" content_size "$CONTENT_SIZE" || echo "warn: could not set content size" >&2

  for M in "${MODES[@]}"; do
    xcrun simctl ui "$UDID" appearance "$M"
    TAG="$SLUG-$M-$CONTENT_SIZE"
    if [[ "$MODE" == "test" ]]; then
      API_BASE_URL="$API_URL" xcodebuild test "${PROJ[@]}" -scheme "$SCHEME" \
        -destination "platform=iOS Simulator,id=$UDID" \
        -resultBundlePath "$OUT/$TAG.xcresult" 2>&1 | tail -n 25 || echo "FAIL: tests on $TAG" >&2
    else
      if [[ -n "$BUNDLE_ID" ]]; then
        SIMCTL_CHILD_API_BASE_URL="$API_URL" xcrun simctl launch "$UDID" "$BUNDLE_ID" >/dev/null
        sleep 3 # allow the first screen to render (screenshots mode only)
      fi
      xcrun simctl io "$UDID" screenshot "$OUT/$TAG.png"
      echo "saved $OUT/$TAG.png"
    fi
  done
  xcrun simctl ui "$UDID" appearance light || true
  xcrun simctl ui "$UDID" content_size large || true
done

if [[ "$SHUTDOWN" == 1 && ${#BOOTED_BY_US[@]} -gt 0 ]]; then
  for U in "${BOOTED_BY_US[@]}"; do xcrun simctl shutdown "$U" || true; done
fi
echo "done: artifacts in $OUT"
