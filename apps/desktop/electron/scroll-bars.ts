// Scroll bars that show while something scrolls and lie over the page, on every machine. A Mac does so for a trackpad,
// but keeps wide ones in view, beside the content, once a mouse is connected; Chromium elsewhere always does.
import type { App, NativeTheme, SystemPreferences } from "electron";

type Defaults = Pick<SystemPreferences, "getUserDefault" | "setUserDefault" | "removeUserDefault">;

const KEY = "AppleShowScrollBars";

/** Asked before the app is ready: a Mac's setting is read as Chromium starts. */
export function hideRestingScrollBars(
  app: Pick<App, "commandLine" | "whenReady">,
  nativeTheme: Pick<NativeTheme, "themeSource">,
  defaults: Defaults,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "darwin") {
    app.commandLine.appendSwitch("enable-features", "OverlayScrollbar");
    // Electron turns features on after Chromium has set up its theme, which looks at them again only when it changes.
    void app.whenReady().then(() => {
      const chosen = nativeTheme.themeSource;
      nativeTheme.themeSource = chosen === "light" ? "dark" : "light";
      nativeTheme.themeSource = chosen;
    });
    return;
  }
  // The app's own value lies over the one of System Settings. It goes first, so that what is read is the person's:
  // "Always" is a choice (some need to see them), the mouse deciding is not. A change to it counts from the next start.
  defaults.removeUserDefault(KEY);
  if (defaults.getUserDefault(KEY, "string") !== "Always") defaults.setUserDefault(KEY, "string", "WhenScrolling");
}
