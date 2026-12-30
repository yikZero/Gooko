// The cua-driver daemon behind the computer. Gooko runs it under launchd with a policy of its own
// (cua.ai/docs/cua-driver/guides/permissions): the driver checks every call against it, whoever makes it, also past
// Gooko's own checks (src/computer-batch.ts). The policy refuses the ways to lock the Mac, log out, sleep and shut down,
// the browser tools (src/browser-control.ts has its own way) and changing the driver for everyone.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { BLOCKED_CHORDS, HOTKEY_ALIASES } from "./computer-hotkeys.ts";
import { isDriverRelease } from "./cua-binary.ts";
import { log } from "./log.ts";
import { CUA_DRIVER_VERSION } from "./shared/cua-driver.ts";
import { safeTail } from "./shared/message-format.ts";
import { isRunning, signalProcess } from "./signals.ts";
import { until } from "./until.ts";

const execFileAsync = promisify(execFile);

/** The LaunchAgent label cua-driver's own docs give the daemon: `cua-driver mcp` starts this job when it is down. */
export const CUA_DAEMON_LABEL = "com.trycua.cua-driver";
/** The driver's own way into web pages: they go through src/browser-control.ts. */
export const DRIVER_BROWSER_TOOLS: ReadonlySet<string> = new Set(["browser_prepare", "browser_cdp", "get_browser_state"]);
const DENIED_TOOLS = ["set_config", ...DRIVER_BROWSER_TOOLS];
const MARK = "Written by Gooko (src/cua-daemon.ts)";

const quote = (s: string) => JSON.stringify(s);
const regoSet = (items: readonly string[]) => `{${items.map(quote).join(", ")}}`;

/** The Rego policy: everything is allowed but the denied tools, a blocked chord and the Apple menu, where the same is. */
export function driverPolicy(): string {
  const aliases = Object.entries(HOTKEY_ALIASES)
    .map(([from, to]) => `${quote(from)}: ${quote(to)}`)
    .join(", ");
  return `# ${MARK} for cua-driver ${CUA_DRIVER_VERSION}. Read once when its daemon starts.
package cua.policy

import rego.v1

denied_tools := ${regoSet(DENIED_TOOLS)}

blocked_chords := ${regoSet([...BLOCKED_CHORDS].sort())}

aliases := {${aliases}}

default allow := false

allow if {
\tnot input.tool in denied_tools
\tnot blocked_chord
\tnot apple_menu
}

key_name(k) := aliases[k]

key_name(k) := k if not aliases[k]

chord_part(raw) := key_name(lower(trim_space(raw)))

chord_keys contains chord_part(p) if {
\tsome p in split(input.arguments.key, "+")
\ttrim_space(p) != ""
}

chord_keys contains chord_part(p) if {
\tsome k in input.arguments.modifiers
\tsome p in split(k, "+")
\ttrim_space(p) != ""
}

blocked_chord if {
\tinput.tool == "press_key"
\tconcat("+", sort(chord_keys)) in blocked_chords
}

apple_menu if {
\tinput.tool == "invoke_menu"
\tlower(trim_space(input.arguments.path[0])) in {"apple", "", "\uf8ff"}
}
`;
}

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * The daemon's LaunchAgent, as cua-driver's docs describe it, with the policy in its environment. Without its
 * permissions gate, which opens a guide of its own: Gooko asks for the permissions (src/computer-driver.ts).
 */
export function daemonPlist(bin: string, policyPath: string, logPath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MARK} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${CUA_DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(bin)}</string>
    <string>serve</string>
    <string>--no-permissions-gate</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>CUA_DRIVER_POLICY_FILE</key>
    <string>${xml(policyPath)}</string>
    <key>CUA_DRIVER_RS_TELEMETRY_ENABLED</key>
    <string>0</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
</dict>
</plist>
`;
}

export interface DaemonStatus {
  readonly running: boolean;
  readonly pid?: number;
  readonly policyActive: boolean;
  readonly policyValid: boolean;
  readonly policySha?: string;
}

/** Reads `cua-driver status` (plain text: there is no JSON form). */
export function parseDaemonStatus(text: string): DaemonStatus {
  const policy = /user policy: configured=(\w+), active=(\w+), valid=(\w+)/.exec(text);
  const pid = /^\s*pid: (\d+)/m.exec(text)?.[1];
  const sha = /user policy sha256: ([0-9a-f]{64})/.exec(text)?.[1];
  return {
    running: /daemon is running/i.test(text),
    ...(pid ? { pid: Number(pid) } : {}),
    policyActive: policy?.[2] === "true",
    policyValid: policy?.[3] !== "false",
    ...(sha ? { policySha: sha } : {}),
  };
}

const readOr = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

async function status(bin: string, socket?: string): Promise<DaemonStatus> {
  const args = socket ? ["status", "--socket", socket] : ["status"];
  const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 5_000 }).catch((error: { stdout?: string; stderr?: string }) => ({
    stdout: error.stdout ?? "",
    stderr: error.stderr ?? "",
  }));
  return parseDaemonStatus(`${stdout}\n${stderr}`);
}

/** Starts a throwaway daemon on its own socket with `policy`: undefined when the driver loads it, else why not. */
export async function checkPolicy(bin: string, policy: string): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), "gooko-cua-"));
  const file = join(dir, "policy.rego");
  const socket = join(dir, "d.sock");
  writeFileSync(file, policy);
  let output = "";
  let child: ChildProcess | undefined;
  try {
    child = spawn(bin, ["serve", "--socket", socket, "--pid-file", join(dir, "d.pid"), "--no-overlay", "--no-permissions-gate"], {
      env: { ...process.env, CUA_DRIVER_POLICY_FILE: file },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (output += d.toString()));
    const loaded = await until(async () => {
      if (child?.exitCode !== null) return true;
      const s = await status(bin, socket);
      return s.running && s.policyActive && s.policyValid;
    }, 10_000);
    if (child.exitCode !== null) return `the daemon would not start: ${safeTail(output.trim(), 400)}`;
    return loaded ? undefined : `the daemon did not load it in 10 s: ${safeTail(output.trim(), 400)}`;
  } finally {
    await stopDaemon(bin, socket);
    if (child?.exitCode === null) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Stops the daemon on `socket` (the process started may not be the daemon: it can hand over to another). */
export async function stopDaemon(bin: string, socket: string): Promise<void> {
  const pid = (await status(bin, socket)).pid;
  await execFileAsync(bin, ["stop", "--socket", socket], { timeout: 5_000 }).catch(() => undefined);
  // It stops answering before its process is gone: wait for the process.
  const gone = await until(async () => (pid ? !isRunning(pid) : !(await status(bin, socket)).running), 10_000);
  if (!gone && pid) signalProcess(pid, "SIGKILL");
}

/**
 * The policy for a driver without a daemon of Gooko's: off a Mac `cua-driver mcp` acts itself, and reads the policy named
 * in the environment it is started with.
 */
export function writeDriverPolicy(serverDir: string): string {
  const path = join(serverDir, "cua-driver-policy.rego");
  writeFileSync(path, driverPolicy());
  return path;
}

const OTHER_RELEASE = "waits for its release";

/**
 * Makes the running daemon the one Gooko means: launchd's job with the current policy. Leaves alone a daemon that already is
 * one; otherwise checks the policy on a throwaway daemon, writes it and the LaunchAgent, and restarts the daemon (a
 * few seconds, before this server has a driver connection). Never replaces a LaunchAgent that is not Gooko's.
 */
export async function ensureCuaDaemon(serverDir: string, bin: string): Promise<string> {
  if (!bin.includes(".app/Contents/MacOS/")) return `skipped: ${bin} is not CuaDriver.app (its permissions belong to the app)`;
  if (!(await isDriverRelease(bin))) return `${OTHER_RELEASE}: ${bin} is not ${CUA_DRIVER_VERSION}`;
  const policyPath = join(serverDir, "cua-driver-policy.rego");
  const plistPath = join(homedir(), "Library", "LaunchAgents", `${CUA_DAEMON_LABEL}.plist`);
  const policy = driverPolicy();
  const plist = daemonPlist(bin, policyPath, join(serverDir, "logs", "cua-driver.log"));
  const installed = readOr(plistPath);
  if (installed !== undefined && !installed.includes(MARK)) return `skipped: ${plistPath} is not Gooko's`;
  // The daemon reports a hash of the policy it loaded (not the file's sha256): kept from when Gooko started it.
  const shaPath = `${policyPath}.loaded`;
  const before = await status(bin);
  if (installed === plist && readOr(policyPath) === policy && before.running && before.policyActive && before.policySha === readOr(shaPath)?.trim())
    return "ok";

  const refused = await checkPolicy(bin, policy);
  if (refused) return `policy not applied, cua-driver refused it: ${refused}`;
  mkdirSync(dirname(plistPath), { recursive: true });
  writeDriverPolicy(serverDir);
  writeFileSync(plistPath, plist);

  const domain = `gui/${process.getuid?.() ?? 501}`;
  await execFileAsync("launchctl", ["bootout", `${domain}/${CUA_DAEMON_LABEL}`], { timeout: 10_000 }).catch(() => undefined);
  if ((await status(bin)).running) await execFileAsync(bin, ["stop"], { timeout: 10_000 }).catch(() => undefined);
  if (!(await until(async () => !(await status(bin)).running, 15_000))) return "the old daemon did not stop";
  // bootout returns before the job is gone; bootstrap fails until then.
  const started = await until(
    () =>
      execFileAsync("launchctl", ["bootstrap", domain, plistPath], { timeout: 10_000 }).then(
        () => true,
        () => false,
      ),
    10_000,
  );
  if (!started) return "launchctl could not start the daemon's job";
  const loaded = await until(async () => ((now) => now.running && now.policyActive && (now.policySha ?? ""))(await status(bin)), 15_000);
  if (loaded === undefined) return "the daemon did not come back with the policy";
  writeFileSync(shaPath, `${loaded}\n`);
  return "restarted with the policy";
}

/** Starts Gooko's own daemon again, for the permissions macOS gave the app since; false when it did not (or is not Gooko's). */
export async function restartCuaDaemon(bin: string): Promise<boolean> {
  const plist = readOr(join(homedir(), "Library", "LaunchAgents", `${CUA_DAEMON_LABEL}.plist`));
  if (!plist?.includes(MARK)) return false;
  const before = (await status(bin)).pid;
  const asked = await execFileAsync("launchctl", ["kickstart", "-k", `gui/${process.getuid?.() ?? 501}/${CUA_DAEMON_LABEL}`], { timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  // The old one still answers for a moment after it was told to stop.
  return asked && (await until(async () => ((now) => now.running && now.pid !== before)(await status(bin)), 15_000)) === true;
}

export interface DriverPermissions {
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
}

/** The driver's permissions as its own app has them; asks for nothing. Undefined: it did not say. */
export async function driverPermissions(bin: string): Promise<DriverPermissions | undefined> {
  try {
    const { stdout } = await execFileAsync(bin, ["permissions", "status", "--json"], { timeout: 10_000 });
    const answer = JSON.parse(stdout) as { accessibility?: unknown; screen_recording?: unknown };
    if (typeof answer.accessibility !== "boolean" || typeof answer.screen_recording !== "boolean") return undefined;
    return { accessibility: answer.accessibility, screenRecording: answer.screen_recording };
  } catch {
    return undefined;
  }
}

/**
 * Keeps the daemon Gooko's (`ensureCuaDaemon`) for a driver there at start and for one installed while Gooko runs, whose
 * daemon would otherwise run without the policy until the next start. Once per driver, before Gooko connects to it; one
 * that failed is tried again, not at every call.
 */
export class CuaDaemonKeeper {
  readonly #ensure: (bin: string) => Promise<string>;
  readonly #done = new Map<string, Promise<void>>();
  readonly #retryMs: number;

  constructor(ensure: (bin: string) => Promise<string>, retryMs = 60_000) {
    this.#ensure = ensure;
    this.#retryMs = retryMs;
  }

  /** Whether this driver's daemon was looked after. */
  has(bin: string): boolean {
    return this.#done.has(bin);
  }

  restart(bin: string): Promise<boolean> {
    return restartCuaDaemon(bin);
  }

  /** The driver is gone or replaced: what is there next is another one. */
  forget(): void {
    this.#done.clear();
  }

  ready(bin: string): Promise<void> {
    let done = this.#done.get(bin);
    if (!done) {
      done = this.#ensure(bin)
        .catch((error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`)
        .then((outcome) => {
          if (outcome !== "ok") log.warn("computer", "looked at the cua-driver daemon", { outcome });
          // Gooko connects to no other release: the next to ask has the right one.
          if (outcome.startsWith(OTHER_RELEASE)) this.#done.delete(bin);
          else if (!/^(ok$|restarted|skipped)/.test(outcome)) setTimeout(() => this.#done.delete(bin), this.#retryMs).unref();
        });
      this.#done.set(bin, done);
    }
    return done;
  }
}
