// Whether the desktop app asks for scroll bars that hide at rest (apps/desktop/electron/scroll-bars.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { hideRestingScrollBars } from "../apps/desktop/electron/scroll-bars.ts";

/** The two places macOS keeps the setting: the app's own value lies over the one of System Settings. */
function mac(system?: string) {
  const own = new Map<string, unknown>();
  const settings = { system, shown: () => own.get("AppleShowScrollBars") ?? settings.system ?? "" };
  const launch = () =>
    hideRestingScrollBars(
      undefined as never,
      undefined as never,
      {
        getUserDefault: (() => settings.shown()) as never,
        setUserDefault: (key, _type, value) => void own.set(key, value),
        removeUserDefault: (key) => void own.delete(key),
      },
      "darwin",
    );
  return { settings, launch };
}

test("a mouse does not keep the scroll bars in view", () => {
  for (const system of [undefined, "Automatic", "WhenScrolling"]) {
    const { settings, launch } = mac(system);
    launch();
    assert.equal(settings.shown(), "WhenScrolling");
  }
});

test("a Mac set to always show scroll bars keeps them, also when that was chosen after the app had run", () => {
  const { settings, launch } = mac("Automatic");
  launch();
  settings.system = "Always";
  launch();
  assert.equal(settings.shown(), "Always");
});
