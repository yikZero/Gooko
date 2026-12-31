// Starts Electron for a check, on a home of its own. A shell in a Gooko conversation has the person's GOOKO_HOME, which
// the app reads before HOME: started with it, the app finds their running server's credential and connects to it. So
// nothing of the shell's environment goes along but the display. Its profile (the pairing is in it) is in that home too: on
// a Mac, Electron looks for one by the account and not by HOME. scripts/line-rules.mjs holds the other scripts to this.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

/** Where a Linux machine's windows go; a Mac has none of these. */
const DISPLAY = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"];

/** Electron with `args`, `home` as the person's home folder, and `env` added to its environment. */
export function startElectron(args, { home, env, ...options }) {
  const display = DISPLAY.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []));
  mkdirSync(home, { recursive: true });
  // Chromium's sandbox refuses to start as root, which is who one is in a container.
  const sandbox = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
  return spawn(createRequire(import.meta.url)("electron"), [...sandbox, `--user-data-dir=${join(home, "user-data")}`, ...args], {
    ...options,
    env: { ...Object.fromEntries(display), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, GOOKO_HOME: join(home, ".gooko"), ...env },
  });
}
