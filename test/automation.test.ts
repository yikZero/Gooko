import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateBrowserUrl } from "../src/browser-urls.ts";
import { batchObservation, checkCall, type GuardDeps, readSteps, takesForeground, withTarget } from "../src/computer-batch.ts";
import { readHealth } from "../src/computer-driver.ts";
import { classifyDriverError } from "../src/computer-errors.ts";
import { BLOCKED_CHORDS, isBlockedHotkey, normalizeHotkeyChord } from "../src/computer-hotkeys.ts";
import { SnapshotTracker } from "../src/computer-snapshots.ts";
import { CUA_DAEMON_LABEL, daemonPlist, driverPolicy, parseDaemonStatus } from "../src/cua-daemon.ts";
import { isAutomationAllowed } from "../src/gooko.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { LeaseManager } from "../src/lease.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { CUA_DRIVER_VERSION } from "../src/shared/cua-driver.ts";

test("a call that takes longer than a lease keeps it, unless it was given back meanwhile", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const leases = new LeaseManager();
  const long = () => {
    leases.acquire("browser:u-test", "a");
    return leases.during("browser:u-test", "a", async () => {
      t.mock.timers.tick(150_000);
      return leases.acquire("browser:u-test", "b").ok;
    });
  };
  assert.equal(await long(), false);
  leases.release("browser:u-test", "a");
  await leases.during("browser:u-test", "a", async () => undefined);
  assert.equal(leases.inspect("browser:u-test"), undefined);
});

test("LeaseManager enforces exclusive ownership, renewal, expiry, and releaseAll", () => {
  const leases = new LeaseManager();
  const a1 = leases.acquire("browser:u-test", "main", 10_000, 1_000);
  assert.equal(a1.ok, true);

  // Another conversation is rejected while lease is active.
  const b1 = leases.acquire("browser:u-test", "sess-1", 10_000, 5_000);
  assert.equal(b1.ok, false);
  if (!b1.ok) {
    assert.equal(b1.holder, "main");
    assert.equal(b1.retryAfterMs, 6_000);
  }

  // Same holder renews cleanly; independent resource is unaffected.
  const a2 = leases.acquire("browser:u-test", "main", 10_000, 6_000);
  assert.equal(a2.ok, true);
  assert.equal(leases.acquire("computer", "sess-1", 10_000, 6_000).ok, true);

  // Expiry hands ownership cleanly to waiting holder.
  const b2 = leases.acquire("browser:u-test", "sess-1", 10_000, 20_000);
  assert.equal(b2.ok, true);

  leases.releaseAll("sess-1");
  assert.equal(leases.inspect("browser:u-test", 21_000), undefined);
  assert.equal(leases.inspect("computer", 21_000), undefined);
});

test("validateBrowserUrl allows http(s) and Surge fake-IP while blocking unsafe schemes and metadata hosts", () => {
  assert.equal(validateBrowserUrl("https://github.com/acme").ok, true);
  assert.equal(validateBrowserUrl("http://127.0.0.1:5199").ok, true);
  assert.equal(validateBrowserUrl("http://198.18.0.42:8080").ok, true);

  assert.equal(validateBrowserUrl("file:///etc/passwd").ok, false);
  assert.equal(validateBrowserUrl("chrome://settings").ok, false);
  assert.equal(validateBrowserUrl("javascript:alert(1)").ok, false);
  assert.equal(validateBrowserUrl("http://169.254.169.254/latest/meta-data/").ok, false);
  assert.equal(validateBrowserUrl("http://metadata.google.internal/computeMetadata/v1/").ok, false);
  assert.equal(validateBrowserUrl("http://metadata.google.internal./computeMetadata/v1/").ok, false);
  assert.equal(validateBrowserUrl("http://[::ffff:169.254.169.254]/latest/meta-data/").ok, false);
});

test("isBlockedHotkey normalizes aliases and blocks lock/logout/sleep chords while allowing app shortcuts", () => {
  assert.equal(normalizeHotkeyChord(["Command", "Control", "Q"]), "cmd+ctrl+q");
  assert.equal(isBlockedHotkey(["cmd", "ctrl", "q"]), true);
  assert.equal(isBlockedHotkey(["Meta", "Control", "q"]), true);
  assert.equal(isBlockedHotkey(["Shift", "Command", "Q"]), true);
  assert.equal(isBlockedHotkey(["Option", "Command", "Eject"]), true);

  assert.equal(isBlockedHotkey(["cmd", "c"]), false);
  assert.equal(isBlockedHotkey(["cmd", "shift", "p"]), false);
  assert.equal(isBlockedHotkey(["ctrl", "c"]), false);
});

test("SnapshotTracker enforces token freshness, blocks secure fields by token and rect, and keeps read scope", () => {
  const tracker = new SnapshotTracker();
  tracker.recordObservation(
    "main",
    42,
    99,
    {
      snapshot_id: "s1",
      screenshot_width: 400,
      screenshot_height: 300,
      elements: [
        { element_token: "s1:1", role: "AXButton", frame: { x: 510, y: 410, w: 80, h: 30 } },
        { element_token: "s1:2", role: "AXSecureTextField", frame: { x: 510, y: 460, w: 200, h: 30 }, screenshot_frame: { x: 10, y: 60, w: 200, h: 30 } },
      ],
    },
    { query: "Submit", max_elements: 40, max_depth: 6 },
  );

  // Fresh non-secure token passes.
  assert.equal(tracker.validateMutation("main", { pid: 42, window_id: 99, element_token: "s1:1" }).ok, true);

  // Secure field blocked by token and by coordinates.
  const byTok = tracker.validateMutation("main", { pid: 42, window_id: 99, element_token: "s1:2" });
  assert.equal(byTok.ok, false);
  if (!byTok.ok) assert.equal(byTok.code, "SECURE_FIELD_BLOCKED");

  const byCoord = tracker.validateMutation("main", { pid: 42, window_id: 99, x: 50, y: 75 });
  assert.equal(byCoord.ok, false);
  if (!byCoord.ok) assert.equal(byCoord.code, "SECURE_FIELD_BLOCKED");
  // A point on a window counts in its picture, one on the desktop in the screen: the field is not at the other's place.
  assert.equal(tracker.validateMutation("main", { pid: 42, window_id: 99, x: 550, y: 475 }).ok, true);
  // No picture of the screen yet, so nobody knows what a point on it counts in.
  assert.equal(tracker.validateMutation("main", { scope: "desktop", x: 50, y: 75 }).ok, false);
  tracker.recordDesktop("main", { screenshot_width: 1440, screenshot_height: 900, screen_width: 1440, screen_height: 900 });
  assert.equal(tracker.validateMutation("main", { scope: "desktop", x: 550, y: 475 }).ok, false);
  assert.equal(tracker.validateMutation("main", { scope: "desktop", x: 50, y: 75 }).ok, true);

  // Windowless coordinate mutation still blocks secure frames tracked for this conversation.
  const windowlessCoord = tracker.validateMutation("main", { x: 50, y: 75 });
  assert.equal(windowlessCoord.ok, false);
  if (!windowlessCoord.ok) assert.equal(windowlessCoord.code, "SECURE_FIELD_BLOCKED");

  // Partial target (pid without window_id, or window_id without pid) still blocks secure frames and tokens.
  const pidOnlyCoord = tracker.validateMutation("main", { pid: 42, x: 50, y: 75 });
  assert.equal(pidOnlyCoord.ok, false);
  if (!pidOnlyCoord.ok) assert.equal(pidOnlyCoord.code, "SECURE_FIELD_BLOCKED");
  const windowOnlyCoord = tracker.validateMutation("main", { window_id: 99, x: 50, y: 75 });
  assert.equal(windowOnlyCoord.ok, false);
  if (!windowOnlyCoord.ok) assert.equal(windowOnlyCoord.code, "SECURE_FIELD_BLOCKED");
  const pidOnlyTok = tracker.validateMutation("main", { pid: 42, element_token: "s1:2" });
  assert.equal(pidOnlyTok.ok, false);
  if (!pidOnlyTok.ok) assert.equal(pidOnlyTok.code, "SECURE_FIELD_BLOCKED");

  // Windowless invalidation invalidates tracked tokens for this conversation.
  tracker.invalidate("main", undefined, undefined);
  const staleAfterWindowless = tracker.validateMutation("main", { pid: 42, window_id: 99, element_token: "s1:1" });
  assert.equal(staleAfterWindowless.ok, false);
  if (!staleAfterWindowless.ok) assert.equal(staleAfterWindowless.code, "STALE_ELEMENT_TOKEN");
  assert.deepEqual(tracker.getScope("main", 42, 99), { query: "Submit", max_elements: 40, max_depth: 6 });
});

// What cua-driver 0.73 returns (recorded from a real `get_window_state` / `run_steps` on a password dialog): tokens are
// `<snapshot_id>:<row>` and appear in no field of the default Markdown read, which every token click was refused against.
test("SnapshotTracker: a narrowed read keeps a password field off limits", () => {
  const tracker = new SnapshotTracker();
  const pin = {
    element_index: 2,
    element_token: "s1:2",
    role: "AXTextField",
    subrole: "AXSecureTextField",
    label: "PIN",
    frame: { x: 10, y: 10, w: 100, h: 20 },
    screenshot_frame: { x: 10, y: 10, w: 100, h: 20 },
  };
  const picture = { screenshot_width: 400, screenshot_height: 400 };
  const ok = (snap: string) => ({ element_index: 3, element_token: `${snap}:3`, role: "AXButton", label: "OK", frame: { x: 10, y: 50, w: 40, h: 20 } });
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s1", ...picture, elements: [pin, ok("s1")] });

  // A read narrowed by `query` lists the button only: the field's row is not taken unseen, nor its point.
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s2", elements: [ok("s2")] }, { query: "OK" });
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s2:3" }).ok, true);
  const unseen = tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s2:2" });
  assert.equal(!unseen.ok && unseen.code, "STALE_ELEMENT_TOKEN");
  const point = tracker.validateMutation("c", { pid: 1, window_id: 2, x: 20, y: 15 });
  assert.equal(!point.ok && point.code, "SECURE_FIELD_BLOCKED");

  // Read without a picture, the field has no place on it: no point is taken until a read says where it is.
  const { screenshot_frame: _gone, ...unplaced } = pin;
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s3", elements: [{ ...unplaced, element_token: "s3:2" }, ok("s3")] });
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, x: 300, y: 300 }).ok, false);
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s3:3" }).ok, true);
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s4", ...picture, elements: [{ ...pin, element_token: "s4:2" }, ok("s4")] }, { max_elements: 9 });
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, x: 300, y: 300 }).ok, true);
});

// Recorded from cua-driver 0.87.0 on a Retina screen: a point counts in the pixels of the picture it was read from, and
// `coordinate_space` names the size of a smaller copy. A click at half the numbers landed in the field.
test("SnapshotTracker finds a password field from a scaled copy of the window's picture, and from a picture of the screen", () => {
  const tracker = new SnapshotTracker();
  const field = {
    element_token: "s2:1",
    role: "AXTextField",
    subrole: "AXSecureTextField",
    frame: { x: 319, y: 491, w: 302, h: 30 },
    screenshot_frame: { x: 38, y: 326, w: 604, h: 60 },
  };
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s1", capture_id: "small", screenshot_width: 400, screenshot_height: 272, elements: [] });
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s2", capture_id: "whole", screenshot_width: 800, screenshot_height: 544, elements: [field] });
  const click = (args: object) => tracker.validateMutation("c", { pid: 1, window_id: 2, ...args }).ok;
  const half = { coordinate_space: { width: 400, height: 272 } };
  assert.equal(click({ x: 340, y: 356 }), false);
  assert.equal(click({ x: 170, y: 178, ...half }), false);
  assert.equal(click({ x: 170, y: 178 }), true);
  assert.equal(click({ x: 340, y: 250, ...half }), true);
  // An earlier picture is still one to click on, by its id; of one never seen here no point is known.
  assert.equal(click({ x: 170, y: 178, capture_id: "small" }), false);
  assert.equal(click({ x: 340, y: 250, capture_id: "small" }), true);
  assert.equal(click({ x: 340, y: 250, capture_id: "unseen" }), false);

  // The screen has 1440x900 points and its picture 1366x854 pixels: (320, 492) in points is (304, 467) there, and
  // (600, 500) of it, in the field if taken for points, is below it.
  tracker.recordDesktop("c", { screenshot_width: 1366, screenshot_height: 854, screen_width: 1440, screen_height: 900 });
  const onScreen = (args: object) => tracker.validateMutation("c", { scope: "desktop", ...args }).ok;
  assert.equal(onScreen({ x: 304, y: 467 }), false);
  assert.equal(onScreen({ x: 600, y: 500 }), true);
  assert.equal(onScreen({ x: 152, y: 234, coordinate_space: { width: 683, height: 427 } }), false);
});

test("SnapshotTracker keeps a password field through diff reads, unless the diff lists that row as something else", () => {
  const field = (snap: string, secure: boolean) => ({
    element_index: 2,
    element_token: `${snap}:2`,
    role: "AXTextField",
    ...(secure ? { subrole: "AXSecureTextField" } : {}),
    frame: { x: 10, y: 10, w: 100, h: 20 },
  });
  const diff = (snap: string, since: string, elements: unknown[]) => ({ snapshot_id: snap, since, tree_diff: "~ [2]", diff_counts: {}, elements });
  const tracker = new SnapshotTracker();
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s1", elements: [field("s1", true)] });
  tracker.recordObservation("c", 1, 2, diff("s2", "s1", []));
  const kept = tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s2:2" });
  assert.equal(!kept.ok && kept.code, "SECURE_FIELD_BLOCKED", "an unchanged row keeps what it was");
  tracker.recordObservation("c", 1, 2, diff("s3", "s2", [field("s3", false)]));
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s3:2" }).ok, true, "the diff says the row is a plain field now");

  // A diff against a read not recorded here, or with nothing recorded: its rows cannot
  // be told apart, so no token is taken until a full read, and the next read is sent without `since`.
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s4", elements: [field("s4", true)] });
  assert.equal(tracker.sinceFor("c", 1, 2, "latest"), "s4");
  tracker.recordObservation("c", 1, 2, diff("s6", "s5", []));
  const unknownBase = tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s6:2" });
  assert.equal(!unknownBase.ok && unknownBase.code, "STALE_ELEMENT_TOKEN");
  assert.equal(tracker.sinceFor("c", 1, 2, "latest"), undefined);
  tracker.recordObservation("c", 9, 9, diff("s7", "s1", []));
  assert.equal(tracker.validateMutation("c", { pid: 9, window_id: 9, element_token: "s7:2" }).ok, false, "a diff with nothing recorded");
  assert.equal(tracker.sinceFor("c", 8, 8, "latest"), undefined, "a window never read is read in full");

  // A full read that writes `diff_counts: null` is not a diff; a row written with a leading zero is not a row.
  const button = { element_index: 1, element_token: "s8:1", role: "AXButton", label: "OK" };
  tracker.recordObservation("c", 3, 3, { snapshot_id: "s8", diff_counts: null, elements: [button, field("s8", true)] });
  assert.equal(tracker.validateMutation("c", { pid: 3, window_id: 3, element_token: "s8:1" }).ok, true);
  assert.equal(tracker.validateMutation("c", { pid: 3, window_id: 3, element_token: "s8:02" }).ok, false);
});

test("SnapshotTracker accepts cua-driver's snapshot tokens from Markdown, diff and elements reads", () => {
  const tree = '- [0] AXWindow [actions=[raise]]\n  - [2] AXTextField [actions=[confirm]]\n  - [3] AXButton "OK" [actions=[press]]\n';
  const markdown = { pid: 29362, window_id: 186318, snapshot_id: "s00000002", tree_format: "markdown", tree_markdown: tree };

  const tracker = new SnapshotTracker();
  tracker.recordObservation("c", 29362, 186318, markdown);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000002:3" }).ok, true, "a row of the read, no pid or window_id given");
  assert.equal(tracker.validateMutation("c", { pid: 29362, window_id: 186318, element_token: "s00000002:3" }).ok, true);
  const other = tracker.validateMutation("c", { element_token: "s00000001:3" });
  assert.equal(!other.ok && other.code, "STALE_ELEMENT_TOKEN", "an older snapshot's token");
  assert.equal(tracker.validateMutation("c", { element_token: "s00000002:x" }).ok, false);
  assert.equal(tracker.validateMutation("elsewhere", { element_token: "s00000002:3" }).ok, false, "another conversation's read");

  // A diff read gives a new snapshot for the same rows; the one before is stale.
  tracker.recordObservation("c", 29362, 186318, {
    ...markdown,
    snapshot_id: "s00000003",
    since: "s00000002",
    invalidated_snapshot_ids: ["s00000002"],
    tree_markdown: undefined,
    tree_diff:
      "no change since s00000002; focused element is [2] AXTextField. Rows and indices are as before; use snapshot_id s00000003 in element_tokens (s00000003:N).",
  });
  assert.equal(tracker.validateMutation("c", { element_token: "s00000003:3" }).ok, true);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000002:3" }).ok, false);

  // An action on the window stales its tokens until the next read.
  tracker.invalidate("c", undefined, undefined);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000003:3" }).ok, false);

  // `tree_format: "elements"`: the password field is `AXTextField` with subrole `AXSecureTextField`, frame in x/y/w/h.
  tracker.recordObservation("c", 29362, 186318, {
    pid: 29362,
    window_id: 186318,
    snapshot_id: "s00000005",
    elements: [
      {
        element_index: 2,
        element_token: "s00000005:2",
        role: "AXTextField",
        subrole: "AXSecureTextField",
        screenshot_frame: { x: 769, y: 336, w: 382, h: 26 },
      },
      { element_index: 3, element_token: "s00000005:3", role: "AXButton", label: "OK", frame: { x: 1069, y: 380, w: 82, h: 26 } },
    ],
  });
  const byToken = tracker.validateMutation("c", { element_token: "s00000005:2" });
  assert.equal(!byToken.ok && byToken.code, "SECURE_FIELD_BLOCKED");
  const byPoint = tracker.validateMutation("c", { pid: 29362, window_id: 186318, x: 800, y: 345 });
  assert.equal(!byPoint.ok && byPoint.code, "SECURE_FIELD_BLOCKED");
  assert.equal(tracker.validateMutation("c", { element_token: "s00000005:3" }).ok, true);

  // `run_steps` with `observe`: the read is under `observation.state`.
  const seen = batchObservation({
    ok: true,
    steps: [{ index: 0, ok: true, tool: "hover" }],
    observation: { ok: true, tool: "get_window_state", state: { ...markdown, snapshot_id: "s00000004" } },
  });
  assert.deepEqual([seen?.pid, seen?.window_id], [29362, 186318]);
  tracker.recordObservation("c", seen?.pid, seen?.window_id, seen);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000004:3" }).ok, true);
});

test("classifyDriverError recognizes macOS per-app AXError -25211, screen lock, and window loss", () => {
  const denied = classifyDriverError("AXUIElementCopyAttributeValue failed with kAXErrorAPIDisabled (-25211)");
  assert.equal(denied.code, "CUA_UNAVAILABLE");
  assert.equal(denied.reason, "app_control_not_allowed");
  assert.equal(denied.nextStep, "check_permissions");

  const locked = classifyDriverError("Cannot deliver foreground input: screen is locked");
  assert.equal(locked.code, "CUA_UNAVAILABLE");
  assert.equal(locked.reason, "screen_locked");

  const gone = classifyDriverError("window_id 7 does not exist", "window_id_not_found");
  assert.equal(gone.code, "CUA_UNAVAILABLE");
  assert.equal(gone.reason, "window_gone");

  const asleep = classifyDriverError("the display is off", "display_asleep");
  assert.deepEqual([asleep.code, asleep.reason, asleep.nextStep], ["CUA_UNAVAILABLE", "display_asleep", "retry"]);
  const prompt = classifyDriverError("input would land on a macOS security prompt", "security_prompt_protected");
  assert.deepEqual([prompt.code, prompt.reason, prompt.nextStep], ["REFUSED", "security_prompt", "ask_person"]);
  const policy = classifyDriverError("Permission denied: user policy: tool 'press_key' is not allowed by the Rego policy");
  assert.deepEqual([policy.code, policy.reason], ["REFUSED", "policy"]);
  // A failed write to a web page says this, and has nothing to do with the Mac's permissions.
  assert.equal(classifyDriverError("AXValue read-back is not trusted for web content").code, "DRIVER_ERROR");
});

test("the cua-driver daemon runs under launchd with a policy that refuses every blocked chord and the driver's settings", () => {
  const policy = driverPolicy();
  assert.match(policy, /^package cua\.policy$/m);
  for (const chord of BLOCKED_CHORDS) assert.ok(policy.includes(JSON.stringify(chord)), chord);
  assert.match(policy, /denied_tools := \{"set_config", "browser_prepare", "browser_cdp", "get_browser_state"\}/);
  // The Apple menu locks, logs out and shuts down as well.
  assert.match(policy, /input\.tool == "invoke_menu"/);
  // Another release starts the daemon again, on what is then in the app.
  assert.ok(policy.includes(CUA_DRIVER_VERSION));
  assert.match(policy, /"command": "cmd"/);
  assert.match(policy, /input\.arguments\.modifiers/);

  const plist = daemonPlist("/Applications/CuaDriver.app/Contents/MacOS/cua-driver", "/Users/a&b/.gooko/server/cua-driver-policy.rego", "/tmp/cua.log");
  assert.ok(plist.includes(`<string>${CUA_DAEMON_LABEL}</string>`));
  assert.ok(plist.includes("<key>CUA_DRIVER_POLICY_FILE</key>\n    <string>/Users/a&amp;b/.gooko/server/cua-driver-policy.rego</string>"));
  assert.ok(plist.includes("<string>serve</string>"));
  // With its gate the driver opens a guide of its own.
  assert.ok(plist.includes("<string>--no-permissions-gate</string>"));

  const sha = "4070e61169b4f0495a74116aabcf4c002a4967381c54a7e69cfa251f7af50aba";
  assert.deepEqual(
    parseDaemonStatus(`Cua Driver daemon is running
  socket: /Users/x/Library/Caches/cua-driver/cua-driver.sock
  pid: 59725
  tool calls: open
  permission mode: standard (built_in_default)
  user policy: configured=true, active=true, valid=true
  user policy sha256: ${sha}
  managed policy: configured=false, active=false, valid=true`),
    { running: true, pid: 59725, policyActive: true, policyValid: true, policySha: sha },
  );
  assert.deepEqual(parseDaemonStatus("Cua Driver daemon is not running"), { running: false, policyActive: false, policyValid: true });
});

test("settings default browserControl and computerControl to main+session only (routines off) and persist updates", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-auto-settings-"));
  try {
    const home = gookoHome({ GOOKO_HOME: dir });
    prepareHome(home);
    const initial = loadSettings(home);
    assert.deepEqual(initial.browserControl, { enabled: true, scopes: { main: true, session: true, run: false } });
    assert.deepEqual(initial.computerControl, { enabled: true, scopes: { main: true, session: true, run: false } });

    const saved = saveSettings(home, {
      browserControl: { enabled: false, scopes: { main: true, session: false, run: false } },
      computerControl: { enabled: true, scopes: { main: true, session: true, run: true } },
    });
    assert.deepEqual(saved.browserControl, { enabled: false, scopes: { main: true, session: false, run: false } });
    assert.deepEqual(saved.computerControl, { enabled: true, scopes: { main: true, session: true, run: true } });

    assert.equal(isAutomationAllowed(initial.browserControl, "main"), true);
    assert.equal(isAutomationAllowed(initial.browserControl, "session"), true);
    assert.equal(isAutomationAllowed(initial.browserControl, "run"), false);
    assert.equal(isAutomationAllowed(saved.browserControl, "main"), false);
    assert.equal(isAutomationAllowed(saved.computerControl, "run"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the computer is taken in turn: a second conversation waits for the first, a third waits behind it", async () => {
  const leases = new LeaseManager();
  assert.ok(leases.acquire("computer", "a", 60_000).ok);
  const order: string[] = [];
  const b = leases.acquireInTurn("computer", "b", { timeoutMs: 2_000, pollMs: 10 }).then((r) => order.push(`b:${r.ok}`));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const c = leases.acquireInTurn("computer", "c", { timeoutMs: 2_000, pollMs: 10 }).then((r) => order.push(`c:${r.ok}`));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(order, []);
  leases.release("computer", "a");
  await b;
  assert.deepEqual(order, ["b:true"]);
  leases.release("computer", "b");
  await c;
  assert.deepEqual(order, ["b:true", "c:true"]);

  // Waiting ends when the time is up or the turn is over, and says who holds it.
  const late = await leases.acquireInTurn("computer", "d", { timeoutMs: 30, pollMs: 10 });
  assert.equal(late.ok, false);
  assert.equal(!late.ok && late.holder, "c");
  let running = true;
  const stopped = leases.acquireInTurn("computer", "e", { timeoutMs: 5_000, pollMs: 10, wanted: () => running });
  running = false;
  assert.equal((await stopped).ok, false);
});

test("the holder renews wherever it stands, and a stopped turn never takes the computer", async () => {
  const leases = new LeaseManager();
  assert.ok(leases.acquire("computer", "a", 60_000).ok);
  const waiting = leases.acquireInTurn("computer", "b", { timeoutMs: 500, pollMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await leases.acquireInTurn("computer", "a", { timeoutMs: 100, pollMs: 10 })).ok, true);
  assert.equal((await waiting).ok, false);
  leases.release("computer", "a");
  assert.equal((await leases.acquireInTurn("computer", "c", { timeoutMs: 100, pollMs: 10, wanted: () => false })).ok, false);
  assert.equal(leases.inspect("computer"), undefined);
});

test("a step is checked and sent as the same thing in every form the driver takes, on the window of the step before it", () => {
  const win = { pid: 100, window_id: 1 };
  const steps = readSteps({
    ...win,
    delivery_mode: "foreground",
    steps: [
      { tool: "click", args: { element_token: "s1:3" } },
      { tool: "type_text", text: "hi" },
      { press_key: { key: "q" } },
      { click: { target: { kind: "window", pid: 7, window_id: 8 }, x: 1, y: 1 } },
      { scroll: { direction: "down" } },
    ],
  });
  assert.deepEqual(steps, [
    { tool: "click", args: { delivery_mode: "foreground", ...win, element_token: "s1:3" } },
    { tool: "type_text", args: { delivery_mode: "foreground", ...win, text: "hi" } },
    { tool: "press_key", args: { delivery_mode: "foreground", ...win, key: "q" } },
    { tool: "click", args: { delivery_mode: "foreground", target: { kind: "window", pid: 7, window_id: 8 }, x: 1, y: 1 } },
    { tool: "scroll", args: { delivery_mode: "foreground", pid: 7, window_id: 8, direction: "down" } },
  ]);
  assert.ok(steps?.every(({ args }) => takesForeground(withTarget(args))));
  // Two readings of one step are none: the driver might take the other.
  for (const odd of [{ click: { x: 1 }, press_key: { key: "q" } }, { tool: "click", args: { x: 1 }, y: 2 }, { tool: "click", args: "x" }, "click"]) {
    assert.equal(readSteps({ steps: [odd] }), undefined, JSON.stringify(odd));
  }
});

test("a call and a step may not lock the Mac, reach someone else's window or a password field, however they say it", () => {
  const tracker = new SnapshotTracker();
  tracker.recordObservation("c1", 100, 1, {
    snapshot_id: "s1",
    elements: [
      { element_token: "s1:1", role: "AXButton" },
      { element_token: "s1:2", role: "AXSecureTextField", screenshot_frame: { x: 10, y: 10, w: 100, h: 30 } },
      { element_token: "s1:3", role: "text", is_password: true },
    ],
  });
  const deps: GuardDeps = {
    foreignPids: new Set([999]),
    withheld: () => undefined,
    validateMutation: (args) => tracker.validateMutation("c1", args),
  };
  const code = (tool: string, args: Record<string, unknown>) => checkCall(tool, args, deps)?.code;
  const win = { pid: 100, window_id: 1 };
  const target = { kind: "window", ...win };
  assert.equal(code("press_key", { ...win, key: "q", modifiers: ["Command", "Control"] }), "HOTKEY_BLOCKED");
  assert.equal(code("press_key", { ...win, key: "cmd+ctrl+q" }), "HOTKEY_BLOCKED");
  assert.equal(code("press_key", { ...win, key: "c", modifiers: ["cmd"] }), undefined);
  for (const apple of ["Apple", " apple ", "", "\uf8ff"]) assert.equal(code("invoke_menu", { ...win, path: [apple, "Lock Screen"] }), "MENU_BLOCKED", apple);
  assert.equal(code("invoke_menu", { ...win, path: ["File", "New"] }), undefined);
  assert.equal(code("click", { pid: 999, x: 1, y: 1 }), "FOREIGN_WINDOW");
  assert.equal(code("get_window_state", { target: { kind: "window", pid: 999, window_id: 3 } }), "FOREIGN_WINDOW");
  assert.equal(code("type_text", { ...win, element_token: "s1:2", text: "s" }), "SECURE_FIELD_BLOCKED");
  assert.equal(code("type_text", { ...win, element_token: "s1:3", text: "s" }), "SECURE_FIELD_BLOCKED");
  assert.equal(code("click", { target, x: 20, y: 20 }), "SECURE_FIELD_BLOCKED");
  assert.equal(code("click", { target, element_token: "s1:1" }), undefined);
});

test("a batch's read counts only when there is a tree in it: an empty one would forget the password fields", () => {
  const state = { pid: 1, window_id: 2, snapshot_id: "s2" };
  assert.equal(batchObservation({ observation: { ok: true, state } }), undefined);
  assert.equal(batchObservation({ observation: { ok: false, error: "window closed", state: { ...state, elements: [] } } }), undefined);
  assert.equal(batchObservation({ steps: [{ element_token: "tok_echo" }] }), undefined);
  assert.equal(batchObservation({ observation: { ok: true, state: { ...state, elements: [] } } })?.snapshot_id, "s2");
});

test("the driver's health report says which permission is missing, and the hints of what else failed", () => {
  const check = (name: string, status: string, hint?: string) => ({ name, status, message: "…", ...(hint ? { hint } : {}) });
  assert.deepEqual(
    readHealth({
      schema_version: "1",
      overall: "degraded",
      checks: [
        check("tcc_accessibility", "pass"),
        check("tcc_screen_recording", "fail", "Grant Screen Recording in System Settings"),
        check("virtual_display", "fail", "Display driver needs restart"),
        check("session_bus", "skip", "not on this system"),
      ],
    }),
    { healthOverall: "degraded", accessibility: true, screenRecording: false, healthHints: ["Display driver needs restart"] },
  );
  assert.deepEqual(readHealth(undefined), {});
});
