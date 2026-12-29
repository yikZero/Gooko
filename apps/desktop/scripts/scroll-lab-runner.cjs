// Electron side of the scroll lab (scroll-lab.mjs): opens each scenario in a fresh hidden window, serves its requests
// (a real wheel gesture or mouse drag over CDP, a resize, a screenshot), and prints one JSON line per scenario.
const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const [dist, list, shots] = [process.env.LAB_DIST, process.env.LAB_SCENARIOS, process.env.LAB_SHOTS];
const SCENARIO_MS = 120_000;

/** What one frame of the screen shows: which pixel of the messages stands at half the window's height, read off the
 * stripes `filmed` (src/scrollLab/film.ts) lays over them. */
function readStripes(png, { x, width, bits }) {
  const image = nativeImage.createFromBuffer(Buffer.from(png, "base64"));
  const size = image.getSize();
  const scale = size.width / width;
  const row = Math.floor(size.height / 2) * size.width;
  const pixels = image.toBitmap();
  let at = 0;
  for (let bit = 0; bit < bits; bit++) at = at * 2 + (pixels[(row + Math.floor((x + bit * 2 + 1) * scale)) * 4] > 127 ? 1 : 0);
  return at;
}

async function run(name) {
  const win = new BrowserWindow({
    show: process.platform === "linux",
    width: 1180,
    height: 820,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
  const film = [];
  win.webContents.debugger.on("message", (_event, method, params) => {
    if (method !== "Page.screencastFrame") return;
    film.push([params.metadata.timestamp * 1000, params.data]);
    win.webContents.debugger.sendCommand("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  });
  try {
    win.loadFile(path.join(dist, "scroll-lab.html"), { query: { sc: name } });
    const started = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 50));
      let st;
      try {
        st = JSON.parse(
          await win.webContents.executeJavaScript("JSON.stringify({ r: window.LAB_RESULT, e: window.LAB_ERROR, q: window.LAB_REQ, a: window.LAB_ACK || 0 })"),
        );
      } catch {
        continue;
      }
      if (st.q) {
        if (st.q.snap && shots) fs.writeFileSync(path.join(shots, `${name}-${st.q.snap}.png`), (await win.webContents.capturePage()).toPNG());
        if (st.q.resize) win.setContentSize(st.q.resize[0], st.q.resize[1]);
        if ((st.q.scroll || st.q.drag || st.q.film) && !win.webContents.debugger.isAttached()) win.webContents.debugger.attach("1.3");
        if (st.q.drag) {
          const [from, to] = st.q.drag;
          const mouse = (type, [x, y], buttons) =>
            win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type, x, y, buttons, button: "left", clickCount: 1 });
          await mouse("mouseMoved", from, 0);
          await mouse("mousePressed", from, 1);
          for (let i = 1; i <= 10; i++) await mouse("mouseMoved", [from[0] + ((to[0] - from[0]) * i) / 10, from[1] + ((to[1] - from[1]) * i) / 10], 1);
        }
        if (st.q.scroll) {
          const [w, h] = win.getContentSize();
          await win.webContents.debugger.sendCommand("Input.synthesizeScrollGesture", {
            x: Math.round(w / 2),
            y: Math.round(h / 2),
            yDistance: -st.q.scroll,
            gestureSourceType: "mouse",
            speed: st.q.speed,
            preventFling: true,
          });
        }
        if (st.q.film === "start") await win.webContents.debugger.sendCommand("Page.startScreencast", { format: "png", everyNthFrame: 1 });
        else if (st.q.film) {
          await win.webContents.debugger.sendCommand("Page.stopScreencast");
          for (const [at, png] of shots ? film : []) fs.writeFileSync(path.join(shots, `${name}-film-${Math.round(at)}.png`), Buffer.from(png, "base64"));
          const seen = film.splice(0).map(([at, png]) => [at, readStripes(png, st.q.film)]);
          await win.webContents.executeJavaScript(`window.LAB_FILM = ${JSON.stringify(seen.sort((a, b) => a[0] - b[0]))};`);
        }
        await win.webContents.executeJavaScript(`window.LAB_REQ = null; window.LAB_ACK = ${st.a + 1};`);
      }
      if (st.r) return st.r;
      if (st.e) return { name, error: st.e };
      if (Date.now() - started > SCENARIO_MS) return { name, error: "timed out" };
    }
  } finally {
    win.destroy();
  }
}

// Each scenario closes its window before the next opens: that is not the end of the run.
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  try {
    let names = list ? list.split(",") : [];
    if (names.length === 0) names = (await run("__list")).info;
    for (const name of names) {
      const result = await run(name).catch((error) => ({ name, error: String(error?.stack ?? error) }));
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    app.exit(0);
  } catch (error) {
    process.stderr.write(`${error?.stack ?? error}\n`);
    app.exit(1);
  }
});
