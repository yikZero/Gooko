#!/usr/bin/env bash
# Run the iOS unit tests on a simulator of their own ("Gooko Tests", an iPhone 17 Pro; GOOKO_TEST_SIM_NAME for another).
# Shut down again afterwards, when it was off before. In a simulator that also has the app (`pnpm ios:sim`, `pnpm demo`)
# the two leave each other alone: the tests' app has an id of its own and is removed afterwards.
# Extra arguments go to xcodebuild, by way of scripts/ios-tests.mjs:
#   scripts/ios-test.sh "-only-testing:GookoTests/ChatScrollLabTests"
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# In turn with the other tasks of this Mac, the simulator included. A runner of GitHub has one job, and a Node of its own.
[ -n "${GOOKO_HAS_TURN:-}${GITHUB_ACTIONS:-}" ] || exec node "$ROOT_DIR/scripts/turn.mjs" "$0" "$@"
IOS_DIR="$ROOT_DIR/apps/ios"
TEST_DEVICE="${GOOKO_TEST_SIM_NAME:-Gooko Tests}"
DEVICE_TYPE="${GOOKO_TEST_SIM_TYPE:-iPhone 17 Pro}"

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
tidy() {
  [ "$STATE" = "Booted" ] || xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
}
trap tidy EXIT

cd "$IOS_DIR"
xcodegen generate
# In the background, so that a signal reaches it at once; it ends once xcodebuild has.
node "$ROOT_DIR/scripts/ios-tests.mjs" "$UDID" "$@" &
TESTS=$!
trap 'kill -TERM "$TESTS" 2>/dev/null || true' INT TERM HUP
CODE=0
wait "$TESTS" || CODE=$?
# A signal ends the first wait, not the tests.
while kill -0 "$TESTS" 2>/dev/null; do wait "$TESTS" || CODE=$?; done
exit "$CODE"
