// The one cua-driver release Gooko works with, and the command that installs it or changes to it. The driver's tools
// change from one release to the next, so Gooko uses no other. The doctor, the computer tool's answers and the desktop
// app's settings give this same command: Homebrew's cask lags behind, and the installer without a version takes the newest.

export const CUA_DRIVER_VERSION = "0.87.0";

/** Why an install ended: no download, no right to write to /Applications, or anything else (a wrong file, no space). */
export type CuaInstallFailure = "download" | "permission" | "other";
export type CuaInstallState =
  | { readonly phase: "downloading"; readonly percent: number }
  | { readonly phase: "installing" }
  | { readonly phase: "failed"; readonly reason: CuaInstallFailure };

/** That release's archive as GitHub serves it, and who signed the app in it (src/cua-setup.ts checks all of it). */
export const CUA_DRIVER_RELEASE = {
  url: `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER_VERSION}/cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal.tar.gz`,
  size: 62_599_481,
  sha256: "ab9ba93f21673532bdcd206fffc2626d48056e2499ef7c3c8ec3508e7272a300",
  appPath: `cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal/CuaDriver.app`,
  bundleId: "com.trycua.driver",
  teamId: "YCK386LBJ7",
};

/**
 * cua.ai's installer pinned to that release, then the driver's own guide through the two permissions; run again,
 * it replaces the driver and keeps them. Without `NO_CONNECT` the installer also adds itself to the person's Claude Code, Codex and
 * Cursor, which nobody asked Gooko for. Fetched first, so a failed download ends it instead of running an empty script.
 */
export const CUA_DRIVER_INSTALL = `installer="$(curl -fsSL https://cua.ai/driver/install.sh)" && CUA_DRIVER_RS_VERSION=${CUA_DRIVER_VERSION} CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 /bin/bash -c "$installer" && /Applications/CuaDriver.app/Contents/MacOS/cua-driver permissions grant`;

/** Its own guide, for a machine that is no Mac: Gooko does not install it there. */
export const CUA_DRIVER_DOCS = "https://cua.ai/docs/cua-driver";

/** Where a person sets it up, to end a sentence an agent reads. */
export const whereToSetUpCuaDriver = (platform: string): string =>
  platform === "darwin"
    ? "in Gooko's Settings → Browser & computer use (one install and two macOS permissions)"
    : `on the computer Gooko runs on, which needs a desktop session for it (${CUA_DRIVER_DOCS})`;
