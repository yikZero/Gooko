// Loaded into the demo's Electron before the app (`pnpm demo --dev --hidden`): its window is drawn and can be driven,
// and never comes onto the screen of who is working there.
const { app, BrowserWindow } = require("electron");

for (const name of ["show", "showInactive", "focus"]) BrowserWindow.prototype[name] = () => {};
app.focus = () => {};
app.dock?.hide();
app.on("browser-window-created", (_event, window) => window.webContents.setBackgroundThrottling(false));
