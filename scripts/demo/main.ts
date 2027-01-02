// The demo: Gooko with made-up people, projects and conversations, for screenshots and for looking around without a
// sign-in. Its server, database, repositories, home folder and app window are its own, in one folder (`base`); it never
// reads or writes ~/.gooko, and what it would ask a model or GitHub is answered on this computer (model.ts, gh.mjs).
//   pnpm demo                    # the desktop app, in English; Ctrl-C closes everything
//   pnpm demo --lang zh-CN       # the same story in Chinese
//   pnpm demo --ios              # also the iOS app, in a simulator of its own ("Gooko Demo"), which it erases first
//   pnpm demo --udid <simulator> # also the iOS app, in this simulator, which has to be on. Only Gooko in it is replaced,
//                                # with its pairing. Goes with --dev too
//   pnpm demo --scene prs,ask    # the story and these scenes: states that are hard to get to by hand (scenes.ts), or one
//                                # of your own from a file (--scene ./my.ts). --scene list says which there are
//   pnpm demo --cdp 9333         # the window can be driven from outside, over Chrome's DevTools protocol
//   pnpm demo --dev              # for working on the app: a change in apps/desktop shows at once (Vite), it is past the
//                                # welcome page, and its ports and folder are its own, so several run side by side, also
//                                # with the checks (pnpm test:pages). Once it can be driven it prints a line of JSON:
//                                # {"cdp":…,"url":…,"log":…,"name":…,"pair":…}; `pair` is a link for a device
//   pnpm demo --dev --hidden     # the same without a window on the screen
//   pnpm demo --clean            # deletes the folders of demos that do not run, and the demo's simulator
//
// Of a demo that runs, from another terminal (--name <its name> when this checkout has several):
//   pnpm demo pair               # another pairing link: one works for ten minutes
//   pnpm demo next               # the model gives the answer a scene holds back
//   pnpm demo offline            # the apps cannot reach its server, which goes on with its work
//   pnpm demo down               # its server is killed, in the middle of what it does
//   pnpm demo online             # after either: it runs and can be reached
//   pnpm demo pause              # its server stands still and stays connected, for a few seconds at most, until
//   pnpm demo resume             # it goes on with what it was sent meanwhile
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { WebSocket } from "ws";
import { gookoHome, instanceId } from "../../src/home.ts";
import { writeLocalCredential } from "../../src/pairing.ts";
import { PROTOCOL_VERSION } from "../../src/protocol.ts";
import { defaultReaperPorts } from "../../src/reaper.ts";
import { askDemo, demoMeant, freePorts, runningDemos, serveControl } from "./control.ts";
import { startModel } from "./model.ts";
import { startNetwork } from "./network.ts";
import { sceneList, withScenes } from "./scenes.ts";
import { demoPlaces, seedDemo } from "./seed.ts";
import { type DemoLanguage, story } from "./story.ts";
import { getStarted } from "./window.ts";

const PLAIN_PORT = 4811;
const SIMULATOR = "Gooko Demo";
const SIMULATOR_TYPE = "iPhone 17 Pro";
const repo = fileURLToPath(new URL("../..", import.meta.url));
const desktop = join(repo, "apps", "desktop");
// The apps show paths: on a Mac the folder is one without the account's name in it.
const base = process.platform === "darwin" ? "/Users/Shared/gooko-demo" : join(homedir(), ".cache", "gooko-demo");

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    lang: { type: "string", default: "en" },
    scene: { type: "string", multiple: true, default: [] },
    name: { type: "string" },
    ios: { type: "boolean", default: false },
    udid: { type: "string" },
    cdp: { type: "string" },
    dev: { type: "boolean", default: false },
    hidden: { type: "boolean", default: false },
    clean: { type: "boolean", default: false },
  },
});

const fail = (message: string): never => {
  console.error(`demo: ${message}`);
  process.exit(1);
};
/** This computer's own environment, for the tools that belong to it: the build, the app, the simulator. */
const own = { ...process.env };
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
// Nothing here waits for a command with the whole process: the model answers and `pnpm demo pair` is heard meanwhile.
const exec = promisify(execFile);
const simctl = async (...args: string[]) => (await exec("xcrun", ["simctl", ...args], { env: own, maxBuffer: 16 << 20 })).stdout.trim();

interface Simulator {
  readonly name: string;
  readonly udid: string;
  readonly state: string;
}
async function simulators(): Promise<Simulator[]> {
  const { devices } = JSON.parse(await simctl("list", "devices", "-j")) as { devices: Record<string, Simulator[]> };
  return Object.values(devices).flat();
}

/** Neither erasing nor deleting is sure to work on a simulator that is on. */
async function shutDown(udid: string): Promise<void> {
  await simctl("shutdown", udid).catch(() => undefined); // Off already.
}

const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy();
      resolve(true);
    }).once("error", () => resolve(false));
  });
/** Whether the demo of this folder runs, also one of a checkout from before it could be asked (control.ts). */
async function runs(name: string): Promise<boolean> {
  const pid = Number(/-(\d+)$/.exec(name)?.[1]);
  // The model's port: that one is taken first, and kept while the server is offline.
  if (!pid) return answers(PLAIN_PORT + 1);
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

if (options.clean) {
  const left: string[] = [];
  // Asked before anything is deleted: a folder that is gone says nothing of its demo.
  const running = await runningDemos(base);
  for (const name of existsSync(base) ? readdirSync(base) : []) {
    if (await runs(name)) left.push(name);
    else rmSync(join(base, name), { recursive: true, force: true });
  }
  const demo = process.platform === "darwin" ? (await simulators().catch(() => [])).find(({ name }) => name === SIMULATOR) : undefined;
  const used = demo && running.some(({ simulator }) => simulator === demo.udid);
  if (demo && !used && !(await answers(PLAIN_PORT + 1))) {
    await shutDown(demo.udid);
    await simctl("delete", demo.udid);
  }
  console.log(left.length ? `Demos that still run were left alone: ${left.join(", ")}.` : "The demo is gone.");
  process.exit(0);
}

const [command, ...more] = positionals;
if (command !== undefined) {
  if (more.length) fail(`one thing at a time, not ${positionals.join(" ")}`);
  try {
    console.log(await askDemo(base, demoMeant(await runningDemos(base), repo, options.name).name, command));
  } catch (error) {
    fail(reason(error));
  }
  process.exit(0);
}
const scenes = options.scene.flatMap((names) => names.split(",")).filter(Boolean);
if (scenes.includes("list")) {
  console.log(sceneList());
  process.exit(0);
}

if (options.lang !== "en" && options.lang !== "zh-CN") fail(`--lang is en or zh-CN, not ${options.lang}`);
if (options.ios && process.platform !== "darwin") fail("--ios needs a Mac with Xcode");
if (options.cdp !== undefined && !/^\d{4,5}$/.test(options.cdp)) fail(`--cdp is a port, such as 9333, not ${options.cdp}`);
if (options.udid !== undefined && process.platform !== "darwin") fail("--udid needs a Mac with Xcode");
if (options.udid !== undefined && options.ios) fail("--ios is for the demo's own simulator, --udid for another: one of them");
if (options.dev && options.ios) fail("--ios is one simulator for all demos: with --dev, name your own with --udid <simulator>");
if (options.hidden && !options.dev) fail("--hidden goes with --dev");
if (options.name !== undefined) fail("--name goes with pair, next, offline, down, online, pause or resume");

/** The simulator the iOS app goes to. Made when `--ios` finds none, so that it is known from the start whose it is. */
let simulator: string | undefined;
if (options.ios) {
  simulator = (await simulators()).find(({ name }) => name === SIMULATOR)?.udid ?? (await simctl("create", SIMULATOR, SIMULATOR_TYPE));
} else if (options.udid !== undefined) {
  const named = (await simulators()).find(({ udid }) => udid === options.udid);
  if (named?.state !== "Booted") fail(named ? `the simulator “${named.name}” is off: start it first` : `there is no simulator ${options.udid}`);
  simulator = options.udid;
}
const holder = simulator && (await runningDemos(base)).find((demo) => demo.simulator === simulator);
if (holder) fail(`the demo ${holder.name} of ${holder.checkout} has this simulator`);

const [freePort, freeCdp, vitePort, serverPort] = (await freePorts(4)) as [number, number, number, number];
// Where the apps find the server, behind the network (network.ts). The plain demo stays where it was: its paths are in
// screenshots, and a paired phone looks for its port.
const PORT = options.dev ? freePort : PLAIN_PORT;
const cdp = options.cdp ? Number(options.cdp) : options.dev ? freeCdp : undefined;
const language = options.lang as DemoLanguage;
// `pnpm` runs this in the repository's folder and says where it was called.
const told = await withScenes(story(language), language, scenes, own.INIT_CWD).catch((error: unknown) => fail(reason(error)));
const demoName = options.dev ? `${language}-${process.pid}` : language;
const root = join(base, demoName);
const places = demoPlaces(root);

/** What the demo's server and the seeding see: the made-up person's home, the demo's `gh`, no sign-ins of this computer. */
const kept = ["LANG", "LC_ALL", "LOGNAME", "SHELL", "TERM", "TMPDIR", "TZ", "USER"].flatMap((name) => (own[name] ? [[name, own[name]]] : []));
const demoEnv: NodeJS.ProcessEnv = {
  ...Object.fromEntries(kept),
  PATH: [places.bin, own.PATH].join(delimiter),
  HOME: places.user,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GOOKO_HOME: places.home,
  GOOKO_PORT: String(serverPort),
  GOOKO_BIND: "127.0.0.1",
  GOOKO_PUBLIC_URLS: `wss://127.0.0.1:${PORT}`,
  // Its own key, so that the login Keychain is left alone.
  GOOKO_VAULT_KEY: "0".repeat(64),
};
for (const name of Object.keys(process.env)) if (!(name in demoEnv)) delete process.env[name];
Object.assign(process.env, demoEnv);

const children: ChildProcess[] = [];
const killAll = (pids: readonly (number | undefined)[]) => {
  for (const pid of pids) {
    try {
      if (pid) process.kill(pid, "SIGKILL");
    } catch {}
  }
};
let stopping = false;
const stop = async (code = 0): Promise<void> => {
  if (stopping) return;
  stopping = true;
  // Whole groups: Electron's helpers go with it. Nothing here is worth a clean end.
  killAll(children.map((child) => child.pid && -child.pid));
  // A Pi process and a background command are groups of their own: found by the mark of this demo's server.
  const instance = instanceId(gookoHome({ GOOKO_HOME: places.home }));
  const left = await defaultReaperPorts().listProcesses();
  killAll(left.filter((process) => process.instance === instance).map((process) => process.pid));
  // Nobody finds this one again; the plain demo's folder is written anew the next time.
  if (options.dev) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  process.exit(code);
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop());
process.on("uncaughtException", (error) => {
  console.error(error);
  void stop(1);
});

/** Runs a build, which ends with the demo; one that fails ends the demo. */
async function build(command: string, args: readonly string[]): Promise<void> {
  const building = spawn(command, args, { cwd: repo, env: own, detached: true, stdio: ["ignore", "ignore", "inherit"] });
  children.push(building);
  const failed = await new Promise<unknown>((resolve) => building.once("error", resolve).once("exit", (code, signal) => resolve(code || signal)));
  children.splice(children.indexOf(building), 1);
  if (!failed && !stopping) return;
  if (!stopping) console.error(`demo: ${[command, ...args].join(" ")} failed (${reason(failed)})`);
  void stop(1);
  // Nothing that comes after it is to begin while the demo ends.
  await new Promise(() => {});
}

console.log("Making up the data…");
// A demo that still runs holds the port: say so before its folder is taken away from under it.
const model = await startModel(told, options.dev ? 0 : PORT + 1).catch(() => fail(`port ${PORT + 1} is taken; is another demo running?`));
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
chmodSync(base, 0o700);
const { token } = await seedDemo(root, told, language, model.url);

const log = join(root, "server.log");
let server: ChildProcess | undefined;
/** How the desktop app finds the server on its own computer, and the secret of this run of it. */
const credential = join(places.home, "server", "local.json");
/** Starts the server and waits until it takes connections. */
async function startServer(): Promise<void> {
  // The one before was killed and left its own.
  rmSync(credential, { force: true });
  const started = spawn("/bin/sh", ["-c", 'exec "$0" src/main.ts >> "$1" 2>&1', process.execPath, log], {
    cwd: repo,
    env: demoEnv,
    detached: true,
    stdio: "ignore",
  });
  server = started;
  children.push(started);
  started.on("exit", () => {
    children.splice(children.indexOf(started), 1);
    // Taken down: the apps are to be seen without it.
    if (stopping || server !== started) return;
    console.error(readFileSync(log, "utf8").split("\n").slice(-20).join("\n"));
    console.error(`demo: the server stopped (${log})`);
    void stop(1);
  });
  for (let i = 0; i < 300 && server === started && !(existsSync(credential) && (await answers(serverPort))); i += 1) await sleep(100);
  if (server !== started) return;
  // The desktop app goes through the network too.
  writeLocalCredential(dirname(credential), { ...JSON.parse(readFileSync(credential, "utf8")), port: PORT });
}
async function killServer(): Promise<void> {
  const ending = server;
  server = undefined;
  if (!ending || ending.exitCode !== null || ending.signalCode !== null) return;
  // At once: told to end, it would first wait for the turns at work, and one in the demo never ends.
  const ended = new Promise((resolve) => ending.once("exit", resolve));
  ending.kill("SIGKILL");
  await ended;
}
/** A link that pairs a device with this demo. */
const pair = async () => (await exec(process.execPath, ["src/cli.ts", "pair"], { cwd: repo, env: demoEnv })).stdout.trim();

await startServer();
const network = await startNetwork(PORT, serverPort);
await serveControl(
  base,
  { name: demoName, checkout: repo, ...(simulator ? { simulator } : {}) },
  {
    pair,
    next: () => {
      if (!model.next()) throw new Error("no answer is held back now");
      return "The model goes on.";
    },
    offline: async () => {
      if (network.isCut()) throw new Error("the apps are offline already: pnpm demo online");
      await network.cut();
      return "The apps cannot reach the server, which goes on. pnpm demo online ends that.";
    },
    down: async () => {
      if (!server) throw new Error("the server is off already: pnpm demo online");
      await killServer();
      return "The server is off. pnpm demo online brings it back.";
    },
    online: async () => {
      if (server && !network.isCut()) throw new Error("the apps are online");
      if (!server) await startServer();
      await network.restore();
      return "The server runs and can be reached.";
    },
    pause: () => {
      if (!server?.kill("SIGSTOP")) throw new Error("the server is off");
      return "The server answers nothing. pnpm demo resume lets it go on.";
    },
    resume: () => {
      if (!server?.kill("SIGCONT")) throw new Error("the server is off");
      return "The server goes on.";
    },
  },
);

// Sessions at work: their message is sent the way an app sends one.
for (const { id, runs } of told.sessions) {
  if (!runs) continue;
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(`wss://127.0.0.1:${PORT}/v1/ws`, { rejectUnauthorized: false });
    socket.on("error", reject);
    socket.on("open", () => socket.send(JSON.stringify({ t: "hello", token, platform: "macos", language, protocol: PROTOCOL_VERSION, canNotify: false })));
    socket.on("message", (data: Buffer) => {
      const reply = JSON.parse(data.toString("utf8")) as { t: string; key?: string };
      if (reply.t === "welcome") {
        socket.send(JSON.stringify({ t: "command", key: `demo-${id}`, conversation: id, command: { type: "prompt", message: runs }, language }));
      } else if (reply.t === "ack") {
        socket.close();
        resolve();
      } else if (reply.t === "error") reject(new Error(`the server refused the demo: ${data.toString("utf8")}`));
    });
  });
}

const systemLanguage = language === "zh-CN" ? "zh-Hans-CN" : "en-US";

if (!options.dev) {
  console.log("Building the desktop app…");
  await build("pnpm", ["--silent", "--filter", "@gooko/desktop", "build"]);
}
mkdirSync(places.window, { recursive: true });
writeFileSync(join(places.window, "window-state.json"), JSON.stringify({ width: 1280, height: 800 }));
// The app keeps this computer's own HOME (its Keychain is there); GOOKO_HOME points it at the demo's server.
const appEnv: NodeJS.ProcessEnv = {
  ...own,
  GOOKO_HOME: places.home,
  GOOKO_DEVICE_NAME: language === "zh-CN" ? "小夏的 MacBook" : "Alice’s MacBook",
  GOOKO_RELEASE_FEED: "",
};
delete appEnv.GOOKO_DEV_URL;
const appArgs = [`--user-data-dir=${places.window}`, `--lang=${language}`, "-AppleLanguages", `(${systemLanguage})`];
if (cdp) appArgs.push(`--remote-debugging-port=${cdp}`);
// Chromium's sandbox refuses to start as root, which is who one is in a container.
if (process.getuid?.() === 0) appArgs.push("--no-sandbox");
// Vite says there what the page logs as an error: its output is the terminal's.
const app = options.dev
  ? spawn(process.execPath, [join("scripts", "dev.mjs"), ...appArgs], {
      cwd: desktop,
      env: {
        ...appEnv,
        GOOKO_DEV_PORT: String(vitePort),
        GOOKO_DEV_CACHE: join(root, "vite"),
        GOOKO_DEV_PRELOAD: options.hidden ? join(desktop, "scripts", "hidden-window.cjs") : "",
      },
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
    })
  : spawn(join(desktop, "node_modules", ".bin", "electron"), [".", ...appArgs], { cwd: desktop, env: appEnv, detached: true, stdio: "ignore" });
children.push(app);
app.on("exit", (code) => void stop(options.dev ? (code ?? 1) : 0));
if (options.dev && cdp) {
  const url = `http://localhost:${vitePort}`;
  await getStarted(cdp, url, language);
  console.log(JSON.stringify({ cdp, url, log, name: demoName, pair: await pair() }));
} else {
  console.log(`The desktop app is open: choose “${language === "zh-CN" ? "开始使用" : "Get started"}” and it connects to the demo.`);
}

if (simulator) {
  console.log("Building the iOS app (a few minutes the first time)…");
  const install = ["--udid", simulator];
  if (options.ios) {
    // The app in it is paired with the demo before this one, which is gone; its Keychain outlives the app.
    await shutDown(simulator);
    await simctl("erase", simulator);
    await simctl("boot", simulator);
    await simctl("bootstatus", simulator);
    await simctl("spawn", simulator, "defaults", "write", "Apple Global Domain", "AppleLanguages", "-array", systemLanguage);
    await simctl("spawn", simulator, "defaults", "write", "Apple Global Domain", "AppleLocale", language === "zh-CN" ? "zh_CN" : "en_US");
    await simctl(
      "status_bar",
      simulator,
      "override",
      "--time",
      "9:41",
      "--batteryState",
      "discharging",
      "--batteryLevel",
      "100",
      "--cellularBars",
      "4",
      "--wifiBars",
      "3",
    );
  } else {
    // Somebody's own, and what else is in it stays.
    install.push("--fresh", "--lang", systemLanguage);
  }
  await build(join(repo, "scripts", "ios-sim.sh"), install);
  // Made last: a pairing link works for ten minutes.
  await simctl("openurl", simulator, await pair());
  console.log("The iOS app is open: confirm the pairing in the simulator.");
}
console.log("Ctrl-C closes the demo; pnpm demo --clean deletes it.");
