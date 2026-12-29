// Loaded into the demo's Electron before the app (`pnpm demo --dev --hidden`): its window is drawn and can be driven,
// and never comes onto the screen of who is working there.
const { app, BrowserWindow } = require("electron");

for (const name of ["show", "showInactive", "focus"]) BrowserWindow.prototype[name] = () => {};
// To the app it is on the screen: a window that is not gets nothing of what streams (electron/main-runtime.ts).
BrowserWindow.prototype.isVisible = () => true;
app.focus = () => {};
app.dock?.hide();
app.on("browser-window-created", (_event, window) => window.webContents.setBackgroundThrottling(false));
