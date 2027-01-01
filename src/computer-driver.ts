// cua-driver on this computer as Gooko uses it: installed, allowed by macOS, its daemon under Gooko's policy, and the
// one connection to it (`cua-driver mcp`). What conversations do with it is in src/computer-control.ts.

import { driverVersion, findCuaDriverBinary, isDriverRelease } from "./cua-binary.ts";
import { CuaClient } from "./cua-client.ts";
import { type CuaDaemonKeeper, type DriverPermissions, driverPermissions } from "./cua-daemon.ts";
import type { CuaSetup } from "./cua-setup.ts";
import { log } from "./log.ts";
import { CUA_DRIVER_VERSION, type CuaInstallState, whereToSetUpCuaDriver } from "./shared/cua-driver.ts";
import { terminalText } from "./shared/terminal-text.ts";

const NOT_INSTALLED = `CuaDriver is not installed on the host computer. Your person sets it up ${whereToSetUpCuaDriver(process.platform)}.`;

const OTHER_RELEASE = (version: string) =>
  `CuaDriver on the host computer is ${version}, and Gooko works with ${CUA_DRIVER_VERSION}. Your person changes it ${whereToSetUpCuaDriver(process.platform)}.`;

const NOT_ALLOWED =
  "macOS does not allow CuaDriver to control apps on the host Mac yet. Your person allows it in Gooko's Settings → Browser & computer use (Accessibility and Screen Recording).";

const NOT_RESTARTED =
  "macOS allows CuaDriver to control apps now, but its background process started before that and has to start again. Try again in a minute. If it stays like this, your person restarts the Mac.";

const SETTING_UP =
  "CuaDriver was just installed and is still being set up. Your person finishes its guide, or grants the permissions in Gooko's Settings → Browser & computer use; then try again.";
/** How long a driver that just appeared may be in its own guide. */
const GUIDE_MS = 10 * 60_000;
const LOOK_AGAIN_MS = 15_000;
/** A daemon that still says no after it was started again is not started again at every look. */
const RESTART_EVERY_MS = 60_000;

const allowed = (p: Partial<DriverPermissions> | undefined) => p?.accessibility === true && p.screenRecording === true;

export interface DriverSetup {
  /** Keeps the driver's daemon Gooko's own (the live install only). */
  readonly daemon?: Pick<CuaDaemonKeeper, "has" | "ready" | "forget" | "restart"> | undefined;
  /** Installs the driver and has macOS ask for its permissions, when the owner says so in Settings. */
  readonly app?: Pick<CuaSetup, "install" | "state" | "canAsk" | "addedByHand" | "grant" | "granting" | "permissions" | "stop"> | undefined;
  /** The driver was not there before and is now. */
  readonly installed?: () => void;
}

/** Why the computer cannot be used now, for the agent. */
export interface DriverProblem {
  readonly ok: false;
  readonly code: string;
  readonly error: string;
  readonly reason?: string;
  readonly next_step?: string;
}

export interface DriverHealth {
  readonly healthOverall?: "ok" | "degraded" | "failed";
  readonly healthHints?: readonly string[];
  readonly accessibility?: boolean;
  readonly screenRecording?: boolean;
}

export interface DriverStatus extends DriverHealth {
  readonly installed: boolean;
  readonly binaryPath?: string;
  readonly connected: boolean;
  readonly version?: string;
  /** The release Gooko works with, when the one that is there is another. */
  readonly latestVersion?: string;
  readonly updateAvailable?: boolean;
  readonly setup?: { readonly granting: boolean; readonly install?: CuaInstallState; readonly addByHand?: boolean; readonly manual?: boolean };
  readonly toolCount: number;
  readonly error?: string;
}

/** What `health_report` says (`schema_version: "1"`, its structured content). */
export function readHealth(report: unknown): DriverHealth {
  const { overall, checks } = (report ?? {}) as { overall?: unknown; checks?: unknown };
  const all = (Array.isArray(checks) ? checks : []) as { name?: unknown; status?: unknown; message?: unknown; hint?: unknown }[];
  const granted = (name: string) => {
    const status = all.find((check) => check?.name === name)?.status;
    return status === "pass" ? true : status === "fail" ? false : undefined;
  };
  const accessibility = granted("tcc_accessibility");
  const screenRecording = granted("tcc_screen_recording");
  // The two permissions have rows of their own in Settings.
  const failed = all.filter((check) => check?.status === "fail" && check.name !== "tcc_accessibility" && check.name !== "tcc_screen_recording");
  const healthHints = [...new Set(failed.map((check) => String(check.hint ?? check.message ?? "").trim()).filter(Boolean))];
  return {
    ...(overall === "ok" || overall === "degraded" || overall === "failed" ? { healthOverall: overall } : {}),
    ...(healthHints.length > 0 ? { healthHints } : {}),
    ...(accessibility !== undefined ? { accessibility } : {}),
    ...(screenRecording !== undefined ? { screenRecording } : {}),
  };
}

const report = (what: string) => (error: unknown) => log.warn("computer", `${what} failed`, { error });

export class DriverHost {
  readonly #setup: DriverSetup;
  #client: CuaClient | undefined;
  #clientBin: string | undefined;
  /** No driver when last looked. */
  #absent = !findCuaDriverBinary();
  #appearedAt = Number.NEGATIVE_INFINITY;
  #watch: NodeJS.Timeout | undefined;
  #stopped = false;
  /** macOS allowed the driver both permissions when last asked. */
  #allowed = false;
  #restarting: Promise<void> | undefined;
  #restartedAt = Number.NEGATIVE_INFINITY;

  constructor(setup: DriverSetup = {}) {
    this.#setup = setup;
    // It may be installed with nobody looking at the settings.
    if (this.#absent && setup.installed) this.#watch = setInterval(() => this.#look(), LOOK_AGAIN_MS).unref();
  }

  /** The driver's path, noticing when it comes and goes. */
  #look(): string | undefined {
    const bin = findCuaDriverBinary();
    if (!bin) {
      this.#absent = true;
      this.#allowed = false;
      this.#setup.daemon?.forget();
    } else if (this.#absent) {
      this.#absent = false;
      this.#appearedAt = Date.now();
      clearInterval(this.#watch);
      this.#setup.installed?.();
    }
    return bin;
  }

  /** Puts the driver on this Mac in the background, or its release in place of another; `status()` says how far it is. */
  install(): void {
    const { app, daemon } = this.#setup;
    const before = this.#look();
    if (!app) return;
    void (async () => {
      if (before && (await isDriverRelease(before))) return;
      const bin = (await app.install()) && !this.#stopped ? this.#look() : undefined;
      if (!bin) return;
      // Gooko put it there: no guide of its own is open.
      this.#appearedAt = Number.NEGATIVE_INFINITY;
      await this.#disconnect();
      daemon?.forget();
      await daemon?.ready(bin);
    })().catch(report("installing cua-driver"));
  }

  /** Has macOS ask the person at this Mac for the permissions that are missing. */
  grant(): void {
    const bin = this.#look();
    const { app } = this.#setup;
    if (!bin || !app) return;
    void app
      .canAsk(bin)
      .then((can) => (can ? app.grant(bin) : undefined))
      .then(() => (this.#stopped ? undefined : this.#permissions(bin)))
      .catch(report("asking for the permissions"));
  }

  /**
   * What macOS allows the driver now, and in `#allowed` whether its daemon can act on it. A daemon that was started
   * before it was allowed does not know: it starts again.
   */
  async #permissions(bin: string): Promise<DriverPermissions | undefined> {
    await this.#restarting;
    const daemon = await driverPermissions(bin);
    this.#allowed = allowed(daemon);
    if (this.#allowed) return daemon;
    const now = await this.#setup.app?.permissions(bin);
    if (!allowed(now)) return now ?? daemon;
    if (!this.#restarting && Date.now() - this.#restartedAt >= RESTART_EVERY_MS) {
      this.#restarting = this.#restart(bin).finally(() => {
        this.#restarting = undefined;
      });
    }
    await this.#restarting;
    return now;
  }

  async #restart(bin: string): Promise<void> {
    this.#restartedAt = Date.now();
    await this.#setup.daemon?.ready(bin);
    if (!(await this.#setup.daemon?.restart(bin))) return;
    await this.#disconnect();
    this.#allowed = allowed(await driverPermissions(bin));
  }

  /**
   * For a person who asks again after it would not start: it is asked once more, and when it still does not answer, its
   * daemon is looked after anew and started again too. What came of it is in `status()`.
   */
  async restart(): Promise<void> {
    const bin = this.#look();
    if (this.#restarting || !bin) return this.#restarting;
    const before = this.#restartedAt;
    // No answer can also be its connection closed by another restart, or by the end of this server.
    if ((await this.#answers()) || this.#stopped || this.#restarting || this.#restartedAt !== before) return this.#restarting;
    this.#restarting = (async () => {
      await this.#disconnect();
      // What was tried for its daemon a moment ago is no answer now.
      this.#setup.daemon?.forget();
      await this.#restart(bin);
    })().finally(() => {
      this.#restarting = undefined;
    });
    await this.#restarting;
  }

  /** Whether the connection is there and its daemon behind it; also true where nothing may connect yet. */
  async #answers(): Promise<boolean> {
    const client = await this.connect();
    if (!(client instanceof CuaClient)) return true;
    return client.callTool("health_report", {}).then(
      () => true,
      () => false,
    );
  }

  async #disconnect(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    await client?.close().catch(() => undefined);
  }

  /** Its daemon is not Gooko's yet and its own guide may be open: a restart would break into it. */
  async #inGuide(bin: string): Promise<Partial<DriverPermissions> | undefined> {
    if (!this.#setup.daemon || this.#setup.daemon.has(bin)) return undefined;
    const permissions = await driverPermissions(bin);
    return allowed(permissions) ? undefined : (permissions ?? {});
  }

  /** The connection, made on first use; or why there is none. */
  async connect(): Promise<CuaClient | DriverProblem> {
    const bin = findCuaDriverBinary();
    if (!bin) return { ok: false, code: "CUA_NOT_INSTALLED", error: NOT_INSTALLED };
    const version = await driverVersion(bin);
    if (version !== undefined && version !== CUA_DRIVER_VERSION) {
      this.#setup.daemon?.forget();
      return { ok: false, code: "CUA_OTHER_RELEASE", error: OTHER_RELEASE(version) };
    }
    const settingUp: DriverProblem = { ok: false, code: "CUA_SETTING_UP", error: SETTING_UP };
    await this.#restarting;
    if (version === undefined || (Date.now() - this.#appearedAt < GUIDE_MS && (await this.#inGuide(bin)))) return settingUp;
    // Before the connection: the daemon may be replaced by one with Gooko's policy.
    await this.#setup.daemon?.ready(bin);
    if (this.#stopped) return settingUp;
    if (this.#client && this.#clientBin === bin) return this.#client;
    void this.#disconnect();
    this.#clientBin = bin;
    this.#client = new CuaClient(bin);
    return this.#client;
  }

  /** The connection for acting on apps: macOS has to allow the driver that first. */
  async ready(): Promise<CuaClient | DriverProblem> {
    const client = await this.connect();
    if (this.#allowed || !this.#setup.app || !(client instanceof CuaClient)) return client;
    const permissions = await this.#permissions(findCuaDriverBinary() ?? "");
    // The daemon may have started again, and the connection with it.
    if (this.#allowed || !permissions) return await this.connect();
    if (allowed(permissions)) return { ok: false, code: "CUA_SETTING_UP", error: NOT_RESTARTED };
    return { ok: false, code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", next_step: "check_permissions", error: NOT_ALLOWED };
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#watch);
    this.#setup.app?.stop();
    await this.#disconnect();
  }

  async status(options: { connect?: boolean } = {}): Promise<DriverStatus> {
    const status = await this.#status(options);
    const { app } = this.#setup;
    if (!app) return status;
    const manual = status.binaryPath !== undefined && !status.updateAvailable && !(await app.canAsk(status.binaryPath));
    const addByHand = await app.addedByHand();
    return {
      ...status,
      setup: {
        granting: app.granting,
        ...(app.state ? { install: app.state } : {}),
        ...(addByHand ? { addByHand: true } : {}),
        ...(manual ? { manual: true } : {}),
      },
    };
  }

  async #status(options: { connect?: boolean }): Promise<DriverStatus> {
    const binaryPath = this.#look();
    if (!binaryPath) return { installed: false, connected: false, toolCount: 0 };
    const version = await driverVersion(binaryPath);
    const idle: DriverStatus = { installed: true, binaryPath, ...(version ? { version } : {}), connected: false, toolCount: 0 };
    if (version !== undefined && version !== CUA_DRIVER_VERSION) {
      // Its daemon with it: the right release gets its own.
      this.#setup.daemon?.forget();
      return { ...idle, latestVersion: CUA_DRIVER_VERSION, updateAvailable: true };
    }
    if (options.connect === false && !this.#client?.connected) return idle;
    // Just looking restarts no daemon before both permissions are there.
    const guide = await this.#inGuide(binaryPath);
    if (guide) return { ...idle, ...guide };
    let client = await this.connect();
    if (!(client instanceof CuaClient)) return idle;
    try {
      const { length: toolCount } = await client.listTools();
      let health = readHealth((await client.callTool("health_report", {})).structuredContent);
      if (allowed(health)) this.#allowed = true;
      else if (health.accessibility !== undefined && health.screenRecording !== undefined) {
        health = { ...health, ...(await this.#permissions(binaryPath)) };
        // The daemon may have started again, and the connection with it.
        client = await this.connect();
      }
      return { ...idle, ...health, connected: client instanceof CuaClient && client.connected, toolCount };
    } catch (error) {
      return { ...idle, error: terminalText(error instanceof Error ? error.message : String(error)) };
    }
  }
}
