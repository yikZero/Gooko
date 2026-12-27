// Session-level hotkeys Gooko never sends to the host Mac (lock screen, log out, sleep, shut down), whatever they are
// called: chords are normalized (aliases, order, `+` or separate keys) before the check.

export const HOTKEY_ALIASES: Readonly<Record<string, string>> = {
  command: "cmd",
  meta: "cmd",
  super: "cmd",
  win: "cmd",
  windows: "cmd",
  control: "ctrl",
  option: "alt",
  opt: "alt",
  powerbutton: "power",
  sleep: "power",
};

export function normalizeHotkeyChord(keys: readonly string[]): string {
  const parts = keys
    .flatMap((k) => k.split("+"))
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
    .map((k) => HOTKEY_ALIASES[k] ?? k);
  return [...new Set(parts)].sort().join("+");
}

/** Normalized chords (`normalizeHotkeyChord`), also written into cua-driver's policy (src/cua-daemon.ts). */
export const BLOCKED_CHORDS: ReadonlySet<string> = new Set(
  [
    ["cmd", "ctrl", "q"], // macOS Lock Screen
    ["cmd", "shift", "q"], // macOS Log Out
    ["alt", "cmd", "shift", "q"], // macOS Instant Log Out
    ["alt", "cmd", "eject"], // macOS Sleep
    ["alt", "cmd", "power"], // macOS Sleep
    ["ctrl", "shift", "eject"], // Display sleep
    ["ctrl", "shift", "power"], // Display sleep
    ["cmd", "ctrl", "eject"], // Restart
    ["cmd", "ctrl", "power"], // Restart
    ["alt", "cmd", "ctrl", "eject"], // Shut down
    ["alt", "cmd", "ctrl", "power"], // Shut down
  ].map((chord) => normalizeHotkeyChord(chord)),
);

/** Blocks session-level lock/logout/sleep/shutdown shortcuts before they ever reach the driver. */
export function isBlockedHotkey(keys: readonly string[]): boolean {
  return BLOCKED_CHORDS.has(normalizeHotkeyChord(keys));
}
