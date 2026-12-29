#!/usr/bin/env bash
# swift-format over every Swift source of the iOS app (apps/ios/.swift-format).
#   scripts/ios-format.sh           rewrites them in place (part of `pnpm format`); nothing where there is no Xcode
#   scripts/ios-format.sh --check   only says what is not formatted (`pnpm check:ios`)
set -euo pipefail
cd "$(dirname "$0")/../apps/ios"
FOLDERS=(Gooko GookoTests GookoNotificationService GookoPushShared GookoShareExtension GookoShareShared)
case "${1:-}" in
  "") command -v xcrun >/dev/null || { echo "no Xcode here: the Swift files are left as they are"; exit 0; }
      xcrun swift-format format --in-place --parallel --recursive "${FOLDERS[@]}" ;;
  --check) xcrun swift-format lint --strict --parallel --recursive "${FOLDERS[@]}" ;;
  *) echo "usage: scripts/ios-format.sh [--check]" >&2; exit 2 ;;
esac
