#!/usr/bin/env bash
# Run the iOS unit tests on a simulator of their own ("Gooko Tests", an iPhone 17 Pro), never the one `pnpm ios:sim`
# installs to: the test build is unsigned, so installing it over the signed app there would leave that app unable to
# read its pairing from the Keychain. Shut down again afterwards, so `xcrun simctl … booted` keeps meaning that one.
# Extra arguments go to xcodebuild:
#   scripts/ios-test.sh "-only-testing:GookoTests/ChatScrollLabTests"
# Without a choice of tests it runs them all, in two launches of the app: those of ALONE go last, by themselves.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# In turn with the other tasks of this Mac, the simulator included. A runner of GitHub has one job, and a Node of its own.
[ -n "${GOOKO_HAS_TURN:-}${GITHUB_ACTIONS:-}" ] || exec node "$ROOT_DIR/scripts/turn.mjs" "$0" "$@"
IOS_DIR="$ROOT_DIR/apps/ios"
TEST_DEVICE="${GOOKO_TEST_SIM_NAME:-Gooko Tests}"
DEVICE_TYPE="${GOOKO_TEST_SIM_TYPE:-iPhone 17 Pro}"
# It measures the system's keyboard, which an app has one of: another test can take it, or leave it out at the side for as
# long as the app runs.
ALONE="GookoTests/ChatDockTests"

find_udid() {
  node -e '
    const { execFileSync } = require("node:child_process");
    const data = JSON.parse(execFileSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" }));
    // The newest iOS first, as simctl create picks: "…SimRuntime.iOS-27-2" sorts after "…iOS-26-5".
    const ios = Object.entries(data.devices || {}).filter(([runtime]) => runtime.includes("iOS"));
    ios.sort(([a], [b]) => b.localeCompare(a, "en", { numeric: true }));
    for (const [, list] of ios) {
      const dev = list.find((d) => d.name === process.argv[1] && d.isAvailable);
      if (dev) { console.log(dev.udid); process.exit(0); }
    }
  ' "$TEST_DEVICE"
}

UDID="$(find_udid)"
if [ -z "$UDID" ]; then
  echo "==> Creating simulator \"$TEST_DEVICE\" ($DEVICE_TYPE)"
  UDID="$(xcrun simctl create "$TEST_DEVICE" "$DEVICE_TYPE")"
fi

STATE="$(xcrun simctl list devices -j | node -e '
  const data = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  for (const list of Object.values(data.devices || {})) {
    const dev = list.find((d) => d.udid === process.argv[1]);
    if (dev) { console.log(dev.state); process.exit(0); }
  }
' "$UDID")"
PARTS="$(mktemp -d)"
tidy() {
  rm -rf "$PARTS"
  [ "$STATE" = "Booted" ] || xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
}
trap tidy EXIT

cd "$IOS_DIR"
xcodegen generate
xcode() {
  xcodebuild "$@" -project Gooko.xcodeproj -scheme Gooko -destination "id=$UDID" -derivedDataPath DerivedData \
    CODE_SIGNING_ALLOWED=NO
}

case " $*" in
  *" -only-testing"* | *" -skip-testing"*)
    xcode test "$@"
    exit
    ;;
esac

# One result for both launches, where the caller asked for it.
RESULT=""
ARGS=()
while [ $# -gt 0 ]; do
  if [ "$1" = "-resultBundlePath" ]; then
    RESULT="$2"
    shift
  else
    ARGS+=("$1")
  fi
  shift
done
xcode build-for-testing ${ARGS[@]+"${ARGS[@]}"}
CODE=0
xcode test-without-building ${ARGS[@]+"${ARGS[@]}"} "-skip-testing:$ALONE" -resultBundlePath "$PARTS/most.xcresult" || CODE=$?
echo "==> $ALONE, in an app of its own"
xcode test-without-building ${ARGS[@]+"${ARGS[@]}"} "-only-testing:$ALONE" -resultBundlePath "$PARTS/alone.xcresult" || CODE=$?
if [ -n "$RESULT" ]; then
  RESULTS=("$PARTS"/*.xcresult)
  if [ ${#RESULTS[@]} -gt 1 ]; then
    xcrun xcresulttool merge --output-path "$RESULT" "${RESULTS[@]}"
  else # The other launch did not get as far as its result.
    cp -R "${RESULTS[0]}" "$RESULT"
  fi
fi
exit "$CODE"
