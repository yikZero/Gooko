// Gooko-wide settings (~/.gooko/settings.json): defaults every project and session can override. Edited from the app.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { homedir, type NetworkInterfaceInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.ts";
import { clientError } from "./client-errors.ts";
import type { GookoHome } from "./home.ts";
import { log } from "./log.ts";
import { type SavedMachines, savedMachines } from "./machines/saved.ts";
import { reachedProviders } from "./model-auth/reach.ts";
import { collectHostLanAddresses, isLoopbackBind, isMeshVpnAddress, isPrivateAddress } from "./pairing.ts";
import { personDir } from "./people.ts";
import type {
  AutomationControlSettings,
  KeepAwakeMode,
  MacAppId,
  McpRoleScope,
  PersonPushSettings,
  QueueMode,
  QuietHoursSettings,
  TrustedShortcut,
} from "./protocol.ts";
import { cliCommand } from "./release.ts";
import { safeSlice } from "./shared/message-format.ts";
import { normalizeServerUrl } from "./shared/pairing-text.ts";
import type { DictationCorrection } from "./shared/rpc-results.ts";
import { supportedThinkingLevels, THINKING_LEVELS, USUAL_THINKING_LEVEL } from "./shared/thinking.ts";
import { wallClockMinutes } from "./time-zone.ts";

export { supportedThinkingLevels, THINKING_LEVELS };

export type ProxyScope = "all" | "conversations";

export interface Settings {
  /** Branch names of new worktrees start with this (e.g. "me/"). */
  readonly branchPrefix: string;
  /** New worktrees go to <worktreeRoot>/<project id>/<name>. */
  readonly worktreeRoot: string;
  /** Where "New project" looks for folders. */
  readonly browseRoots: readonly string[];
  /** provider/model for new sessions (and everything that names no model of its own). */
  readonly model: string;
  readonly thinkingLevel?: string;
  /**
   * provider/model and thinking of Gooko and the specialist assistants that name none of their own. Omitted: the
   * sessions' (settings from before the split); the app pins them when the sessions' change. `"default"` thinking: the
   * model's own.
   */
  readonly assistantModel?: string;
  readonly assistantThinkingLevel?: string;
  /** provider/id of the models the pickers offer (empty: every model of a logged-in provider). */
  readonly models: readonly string[];
  /** Extra remote `wss://host[:port]` addresses (a private network, a tunnel) embedded in generated pairing links. */
  readonly publicUrls: readonly string[];
  /**
   * The HTTP proxy (`http(s)://host:port`, no password); `null`: the owner chose none; absent: never asked (also
   * none). `GOOKO_HTTP_PROXY` overrides it (src/home.ts). Model requests always go through it.
   */
  readonly httpProxy?: string | null;
  /**
   * What else goes through the proxy besides conversations (model requests, and the commands they run, which inherit
   * it). `conversations` (the default): nothing; what the server sends out itself (its git and gh, push notifications) uses
   * the host's own network. `all`: those too. Also holds for a proxy from `GOOKO_HTTP_PROXY`.
   */
  readonly httpProxyScope: ProxyScope;
  /** Managed persistent Chrome automation on the host Mac. */
  readonly browserControl: AutomationControlSettings;
  /** Managed CuaDriver desktop control on the host Mac. */
  readonly computerControl: AutomationControlSettings;
  /** Reminders, Calendar and Shortcuts of the host Mac (src/mac-apps): off until the owner turns one on. */
  readonly macApps: Readonly<Record<MacAppId, AutomationControlSettings>>;
  /** The shortcuts the owner chose to always let run (src/mac-apps/dialog.ts asks about the others). */
  readonly trustedShortcuts: readonly TrustedShortcut[];
  /** Host sleep prevention mode (macOS caffeinate -i -s): off, while runs are active, or always. */
  readonly keepAwake: KeepAwakeMode;
  /**
   * Whether the client API listens on every network interface (other devices can reach it, each still pairing) or on
   * loopback only (this Mac alone). A new home starts with false, and one that does not say
   * is off too (`pinListenOnNetwork`); pairing another device turns it on (`openForPairing`). `GOOKO_BIND` overrides it: then this
   * says whether that address is reachable from other devices, and Settings cannot change it.
   */
  readonly listenOnNetwork: boolean;
  /**
   * The one address of this machine to listen on, beside loopback, instead of every interface while `listenOnNetwork`
   * is on. Set on the machine itself (`gooko-server listen`) or when a server that is no Mac opens for pairing.
   */
  readonly listenOn?: string;
  /** What a self-update tracks instead of the install checkout's upstream (src/update). */
  readonly update: { readonly remote?: string; readonly branch?: string };
  // The five below: `enabled` is what holds for a person who has not chosen for themselves (`PersonSettings.switches`,
  // laid over it by `settingsFor`); the model and thinking are the instance's.
  /**
   * The memory tidy-up (src/memory/dream.ts): on unless `enabled: false`; by default on the assistant's own model with
   * low thinking (its provider's terms already cover what it remembers).
   */
  readonly memoryDream: { readonly enabled: boolean; readonly model?: string; readonly thinking?: string };
  /** Automatic per-turn recall from the assistant's own memory/ (src/memory/related.ts): on unless `enabled: false`. */
  readonly memoryRecall: { readonly enabled: boolean };
  /** Background memory capture from quiet conversations (src/memory/capture.ts): on unless `enabled: false`. */
  readonly memoryCapture: { readonly enabled: boolean; readonly model?: string; readonly thinking?: string };
  /**
   * A second read of a coding session's run before it settles (extensions/settle-check.ts): off unless `enabled: true`;
   * by default on the session's own model with low thinking. One more model request for each run that changed
   * something, and the session may go back to work once.
   */
  readonly settleCheck: { readonly enabled: boolean; readonly model?: string; readonly thinking?: string };
  /** Work worth doing that Gooko, the assistants and routines put forward unasked (src/tasks/dialog.ts): on unless `enabled: false`. */
  readonly suggestions: { readonly enabled: boolean };
  /** Instance-level APNs direct push configuration (non-secret identifiers; .p8 key is sealed in server vault). */
  readonly push?: { readonly keyId: string; readonly teamId: string; readonly defaultTopic: string };
}

/** The install's model and thinking for assistants (Gooko, a specialist, their routines): where it names none, the sessions'. */
export function assistantDefaults(settings: Pick<Settings, "model" | "thinkingLevel" | "assistantModel" | "assistantThinkingLevel">): {
  readonly model: string;
  readonly thinking?: string;
} {
  const thinking = settings.assistantThinkingLevel === "default" ? undefined : (settings.assistantThinkingLevel ?? settings.thinkingLevel);
  return { model: settings.assistantModel ?? settings.model, ...(thinking ? { thinking } : {}) };
}

export const DEFAULT_MCP_SCOPE: McpRoleScope = { main: true, session: true, run: false };
export const DEFAULT_AUTOMATION_CONTROL: AutomationControlSettings = { enabled: true, scopes: { main: true, session: true, run: false } };
const DEFAULT_MAC_APP: AutomationControlSettings = { enabled: false, scopes: { main: true, session: false, run: false } };
/** Off until the person turns them on; the window is where the pickers start. */
export const DEFAULT_QUIET_HOURS: QuietHoursSettings = { enabled: false, start: "22:00", end: "09:00" };
export const DEFAULT_PERSON_PUSH: PersonPushSettings = { enabled: true, alwaysPushToPhone: false, sessionAskUser: true };

export function parsePersonPush(raw: unknown, fallback: PersonPushSettings = DEFAULT_PERSON_PUSH): PersonPushSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : fallback.enabled,
    alwaysPushToPhone: typeof obj.alwaysPushToPhone === "boolean" ? obj.alwaysPushToPhone : fallback.alwaysPushToPhone,
    sessionAskUser: typeof obj.sessionAskUser === "boolean" ? obj.sessionAskUser : fallback.sessionAskUser,
  };
}

function parseInstancePush(raw: unknown): Settings["push"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const keyId = typeof obj.keyId === "string" ? obj.keyId.trim() : "";
  const teamId = typeof obj.teamId === "string" ? obj.teamId.trim() : "";
  const defaultTopic = typeof obj.defaultTopic === "string" ? obj.defaultTopic.trim() : "";
  if (!keyId || !teamId || !defaultTopic) return undefined;
  return { keyId, teamId, defaultTopic };
}

const CLOCK_HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function normalizeClockHHMM(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return CLOCK_HHMM_RE.test(trimmed) ? trimmed : undefined;
}

export function parseQuietHours(raw: unknown, fallback: QuietHoursSettings = DEFAULT_QUIET_HOURS): QuietHoursSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : fallback.enabled,
    start: normalizeClockHHMM(obj.start) ?? fallback.start,
    end: normalizeClockHHMM(obj.end) ?? fallback.end,
  };
}

/**
 * True when `now`, on the wall clock of `timeZone` (the person's, src/time-zone.ts; the host's when it is missing or
 * invalid), falls inside the enabled quiet-hours window (supports overnight ranges like 22:00–09:00).
 */
export function isInQuietHours(quietHours: QuietHoursSettings, now = Date.now(), timeZone?: string): boolean {
  if (!quietHours.enabled) return false;
  const start = normalizeClockHHMM(quietHours.start);
  const end = normalizeClockHHMM(quietHours.end);
  if (!start || !end) return false;
  const startMin = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
  const endMin = Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5));
  if (startMin === endMin) return false;
  const curMin = wallClockMinutes(now, timeZone);
  return startMin < endMin ? curMin >= startMin && curMin < endMin : curMin >= startMin || curMin < endMin;
}

/** `raw` over `fallback`, field by field: a file with only some of them, or a client's change of one. */
export function parseAutomationControl(raw: unknown, fallback: AutomationControlSettings = DEFAULT_AUTOMATION_CONTROL): AutomationControlSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const obj = raw as Record<string, unknown>;
  const scopesRaw = obj.scopes && typeof obj.scopes === "object" && !Array.isArray(obj.scopes) ? (obj.scopes as Record<string, unknown>) : {};
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : fallback.enabled,
    scopes: {
      main: typeof scopesRaw.main === "boolean" ? scopesRaw.main : fallback.scopes.main,
      session: typeof scopesRaw.session === "boolean" ? scopesRaw.session : fallback.scopes.session,
      run: typeof scopesRaw.run === "boolean" ? scopesRaw.run : fallback.scopes.run,
    },
  };
}

/** The apps' switches as `raw` has them over `fallback`: the settings file, or a client's change of one. */
export function parseMacApps(raw: unknown, fallback?: Settings["macApps"]): Settings["macApps"] {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const app = (id: MacAppId) => parseAutomationControl(value[id], fallback?.[id] ?? DEFAULT_MAC_APP);
  return { reminders: app("reminders"), calendar: app("calendar"), shortcuts: app("shortcuts") };
}

function parseTrustedShortcuts(raw: unknown): TrustedShortcut[] {
  return (Array.isArray(raw) ? (raw as Partial<TrustedShortcut>[]) : []).flatMap((item) =>
    typeof item?.id === "string" && typeof item.name === "string" ? [{ id: item.id, name: item.name }] : [],
  );
}

function parseMcpScopes(raw: unknown): Record<string, McpRoleScope> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, McpRoleScope> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const obj = value as Record<string, unknown>;
    out[name] = {
      main: typeof obj.main === "boolean" ? obj.main : DEFAULT_MCP_SCOPE.main,
      session: typeof obj.session === "boolean" ? obj.session : DEFAULT_MCP_SCOPE.session,
      run: typeof obj.run === "boolean" ? obj.run : DEFAULT_MCP_SCOPE.run,
    };
  }
  return out;
}

/** `~/…` expanded; anything not absolute afterwards is refused (a relative path would mean different things to Node and git). */
export const expandPath = (path: string) => (path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
const absolute = (path: string | undefined) => (path && isAbsolute(expandPath(path)) ? expandPath(path) : undefined);

let unreadable: string | undefined;
const rawSettingsCache = new Map<string, { mtimeMs: number; size: number; raw: Record<string, unknown> }>();

function readRawSettings(file: string): Record<string, unknown> {
  try {
    if (!existsSync(file)) {
      rawSettingsCache.delete(file);
      return {};
    }
    const st = statSync(file);
    const cached = rawSettingsCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.raw;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const raw = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    if (rawSettingsCache.size >= 32) rawSettingsCache.clear();
    rawSettingsCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, raw });
    unreadable = undefined;
    return raw;
  } catch (error) {
    // Read many times a minute, and said once.
    if (unreadable !== String(error)) log.error("settings", "settings.json cannot be read: the defaults hold", { error: String(error) });
    unreadable = String(error);
    return {};
  }
}

/** An IP address or nothing: a name could resolve to anything by the next start. */
const listenOnAddress = (value: unknown) => (typeof value === "string" && isIP(value.trim()) !== 0 ? value.trim() : undefined);

export function loadSettings(home: Pick<GookoHome, "root">, env: NodeJS.ProcessEnv = process.env): Settings {
  const file = join(home.root, "settings.json");
  const raw = readRawSettings(file);
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : undefined);
  return {
    branchPrefix: text("branchPrefix") ?? "",
    worktreeRoot: absolute(text("worktreeRoot")) ?? expandPath("~/Code/gooko-worktrees"),
    browseRoots: Array.isArray(raw.browseRoots)
      ? raw.browseRoots.map((r) => absolute(typeof r === "string" ? r : undefined)).filter((r): r is string => Boolean(r))
      : [expandPath("~/Code")],
    model: env.GOOKO_MODEL ?? text("model") ?? "anthropic/claude-sonnet-5-5",
    thinkingLevel: text("thinkingLevel") || undefined,
    assistantModel: text("assistantModel") || undefined,
    assistantThinkingLevel: text("assistantThinkingLevel") || undefined,
    models: Array.isArray(raw.models) ? raw.models.filter((m): m is string => typeof m === "string") : [],
    publicUrls: Array.isArray(raw.publicUrls)
      ? [...new Set(raw.publicUrls.map((u) => (typeof u === "string" ? normalizeServerUrl(u) : undefined)).filter((u): u is string => Boolean(u)))]
      : [],
    ...(raw.httpProxy === null
      ? { httpProxy: null }
      : typeof raw.httpProxy === "string" && proxyUrl(raw.httpProxy)
        ? { httpProxy: proxyUrl(raw.httpProxy) }
        : {}),
    httpProxyScope: raw.httpProxyScope === "all" ? "all" : "conversations",
    browserControl: parseAutomationControl(raw.browserControl),
    computerControl: parseAutomationControl(raw.computerControl),
    macApps: parseMacApps(raw.macApps),
    trustedShortcuts: parseTrustedShortcuts(raw.trustedShortcuts),
    keepAwake: raw.keepAwake === "off" || raw.keepAwake === "running" || raw.keepAwake === "always" ? raw.keepAwake : "running",
    // Only a file that says so opens it: one that does not say, or does not read, keeps the server to its own computer.
    listenOnNetwork: env.GOOKO_BIND !== undefined ? !isLoopbackBind(env.GOOKO_BIND) : raw.listenOnNetwork === true,
    listenOn: listenOnAddress(raw.listenOn),
    update: parseUpdateSettings(raw.update),
    memoryDream: parseMemoryDream(raw.memoryDream),
    memoryRecall: parseMemoryRecall(raw.memoryRecall),
    memoryCapture: parseMemoryDream(raw.memoryCapture),
    settleCheck: parseModelSwitch(raw.settleCheck, false),
    suggestions: { enabled: parseModelSwitch(raw.suggestions, true).enabled },
    ...(parseInstancePush(raw.push) ? { push: parseInstancePush(raw.push) } : {}),
  };
}

function parseMemoryRecall(raw: unknown): Settings["memoryRecall"] {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { enabled: value.enabled !== false };
}

function parseMemoryDream(raw: unknown): Settings["memoryDream"] {
  return parseModelSwitch(raw, true);
}

/** Work on the model that can be switched off or on, with its own model and thinking; `enabled` unless written otherwise. */
function parseModelSwitch(raw: unknown, onByDefault: boolean): { readonly enabled: boolean; readonly model?: string; readonly thinking?: string } {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const model = typeof value.model === "string" && /^[^/\s]+\/\S+$/.test(value.model) ? value.model : undefined;
  const thinking = THINKING_LEVELS.find((level) => level === value.thinking);
  const enabled = onByDefault ? value.enabled !== false : value.enabled === true;
  return { enabled, ...(model ? { model } : {}), ...(thinking ? { thinking } : {}) };
}

/**
 * What Gooko does without being asked and each person turns on or off for themselves, as `{ enabled }` in Settings: the
 * memory work (src/memory/), the sessions' settle check and the suggestions nobody asked for (src/tasks/dialog.ts).
 */
export const PERSONAL_SWITCHES = ["memoryCapture", "memoryRecall", "memoryDream", "settleCheck", "suggestions"] as const;
export type PersonalSwitch = (typeof PERSONAL_SWITCHES)[number];

function parseUpdateSettings(raw: unknown): Settings["update"] {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const name = (key: string) => (typeof value[key] === "string" && /^[\w./-]+$/.test(value[key]) ? value[key] : undefined);
  const remote = name("remote");
  const branch = name("branch");
  return { ...(remote ? { remote } : {}), ...(branch ? { branch } : {}) };
}

/**
 * A proxy address as Gooko keeps it: `http://` or `https://`, a host, an optional port, nothing else; undefined if it
 * is not one. A password in it is refused by the caller (it would land in settings.json); use `GOOKO_HTTP_PROXY`.
 */
export function proxyUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname || url.password || url.username) return undefined;
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) return undefined;
  return `${url.protocol}//${url.host}`;
}

/** Where people usually keep code, in the order the first one found becomes the parent of session worktrees. */
const CODE_FOLDERS = ["~/Code", "~/Developer", "~/Projects", "~/src", "~/dev", "~/GitHub", "~/repos"];

/**
 * The folders "New project" lists and session worktrees go under, chosen once from what this Mac has and written to
 * settings.json, so they never move later (a project's worktrees are found under the root). An install that never set
 * them keeps the values it ran with: `~/Code` exists wherever worktrees were made under the old default.
 */
export function pinFolderDefaults(home: GookoHome, exists: (path: string) => boolean = existsSync): void {
  const file = join(home.root, "settings.json");
  let raw: Record<string, unknown> = {};
  if (exists(file)) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      // A file that does not read is left for the owner to see, not rewritten at startup.
      return;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  }
  const patch: Record<string, unknown> = {};
  const found = CODE_FOLDERS.filter((folder) => exists(expandPath(folder)));
  // One entry per folder: on a case-insensitive disk ~/Projects and ~/projects are the same one.
  const seen = new Set<string>();
  const roots = found.filter((folder) => {
    let key = expandPath(folder).toLowerCase();
    try {
      key = realpathSync(expandPath(folder)).toLowerCase();
    } catch {}
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!("worktreeRoot" in raw)) patch.worktreeRoot = `${roots[0] ?? "~/Developer"}/gooko-worktrees`;
  if (!("browseRoots" in raw)) patch.browseRoots = roots.length > 0 ? roots : ["~"];
  if (Object.keys(patch).length > 0) saveSettings(home, patch);
}

/** Every interface: other devices on the network can reach the server. */
export const NETWORK_BIND = "0.0.0.0";
/** This Mac alone (the host's own app connects to 127.0.0.1). */
export const LOOPBACK_BIND = "127.0.0.1";

/** Where the client API listens and what decides it: `GOOKO_BIND` in the environment, else the settings. */
export interface ListenAddress {
  readonly address: string;
  readonly source: "env" | "settings";
}

/** The machine a listen address is chosen for: this one, unless a test says otherwise. */
export interface ListenHost {
  readonly platform?: NodeJS.Platform;
  readonly interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>;
}

export function listenAddress(home: Pick<GookoHome, "root">, env: NodeJS.ProcessEnv = process.env): ListenAddress {
  if (env.GOOKO_BIND !== undefined) return { address: env.GOOKO_BIND, source: "env" };
  const settings = loadSettings(home, env);
  return { address: settings.listenOnNetwork ? (settings.listenOn ?? NETWORK_BIND) : LOOPBACK_BIND, source: "settings" };
}

/**
 * Writes `listenOnNetwork: false` where the settings do not say, before the server or a command opens the database, so
 * that the file shows what is in force. Returns whether an install that is not new was given it: one from before the
 * setting existed listened on every interface, and its other devices need it turned on again. A settings file that does
 * not read is left alone, and opens nothing either (`loadSettings`).
 */
export function pinListenOnNetwork(home: GookoHome): boolean {
  const file = join(home.root, "settings.json");
  if (existsSync(file)) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return false;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || "listenOnNetwork" in raw) return false;
  }
  saveSettings(home, { listenOnNetwork: false });
  return existsSync(join(home.root, "server", "app.sqlite"));
}

/**
 * What lets other devices in: every interface on a Mac that sits on a home or office network. A Mac with a public
 * address (a rented one) and a server that is no Mac open on their mesh VPN address alone, or on the address chosen on
 * the machine itself; with neither, undefined: only `gooko-server listen` on that machine opens it.
 */
export function networkOpening(home: Pick<GookoHome, "root">, { platform = process.platform, interfaces }: ListenHost = {}): NetworkOpening | undefined {
  const chosen = loadSettings(home, {}).listenOn;
  if (chosen) return { listenOnNetwork: true };
  const addresses = collectHostLanAddresses(interfaces);
  if (platform === "darwin" && addresses.every((address) => isPrivateAddress(address) || isMeshVpnAddress(address))) return { listenOnNetwork: true };
  const mesh = addresses.find(isMeshVpnAddress);
  return mesh ? { listenOnNetwork: true, listenOn: mesh } : undefined;
}

/** Why a client cannot open a server that has no address it may open by itself (`networkOpening`). */
export const onlyOnItsMachine = () =>
  clientError(
    `The server listens on its own computer only, and has no mesh VPN address (such as Tailscale’s) to open. Choose an address there with ${cliCommand()} listen.`,
    `服务端目前仅在本机监听，也没有可开放的组网地址（如 Tailscale）。请在那台电脑上运行 ${cliCommand()} listen 指定监听地址。`,
    "not_configured",
  );

export interface NetworkOpening {
  readonly listenOnNetwork: true;
  readonly listenOn?: string;
}

/**
 * Before a pairing link for another device is made: a server the settings keep on loopback is let onto the network
 * (`networkOpening`; the running server applies it). `GOOKO_BIND` is left as it is, and so is a server that may only be
 * opened on its own machine. Returns where it is to listen now and whether this changed it.
 */
export function openForPairing(home: GookoHome, env: NodeJS.ProcessEnv = process.env, host: ListenHost = {}): ListenAddress & { readonly turnedOn: boolean } {
  const now = listenAddress(home, env);
  if (now.source === "env" || !isLoopbackBind(now.address)) return { ...now, turnedOn: false };
  const opening = networkOpening(home, host);
  if (!opening) return { ...now, turnedOn: false };
  saveSettings(home, opening);
  return { ...listenAddress(home, env), turnedOn: true };
}

/** What a settings file holds before a change is written over it. One that does not parse is kept beside it: it may be written by hand. */
function settingsToChange(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8");
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {}
  const kept = `${file}.broken-${Date.now()}`;
  writeFileAtomic(kept, text, 0o600);
  log.warn("settings", "settings.json does not parse and is written anew: what was in it is kept", { kept });
  return {};
}

/** Merges `patch` into settings.json (unknown keys kept). */
export function saveSettings(home: GookoHome, patch: Partial<Record<keyof Settings, unknown>>): Settings {
  if (typeof patch.worktreeRoot === "string" && !isAbsolute(expandPath(patch.worktreeRoot)))
    throw clientError("Enter a full path for the worktree folder (you can start with ~/)", "worktree 位置请填写完整路径（可以 ~/ 开头）");
  if (Array.isArray(patch.browseRoots)) {
    for (const root of patch.browseRoots) {
      if (typeof root !== "string" || !isAbsolute(expandPath(root)))
        throw clientError("Enter a full path for the project folder (you can start with ~/)", "项目目录请填写完整路径（可以 ~/ 开头）");
    }
  }
  const normalizedPatch: Record<string, unknown> = { ...patch };
  if (Array.isArray(patch.publicUrls)) {
    const cleaned: string[] = [];
    for (const entry of patch.publicUrls) {
      if (typeof entry !== "string") throw clientError("Use the format wss://host:port for remote addresses", "远程地址格式应为 wss://地址:端口");
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const normalized = normalizeServerUrl(trimmed);
      if (!normalized)
        throw clientError(
          `Invalid remote address (wss://host:port, without a path or credentials): ${trimmed}`,
          `无效的远程地址（需为 wss://地址:端口 且不含路径或凭据）：${trimmed}`,
          "invalid_params",
        );
      if (!cleaned.includes(normalized)) cleaned.push(normalized);
    }
    normalizedPatch.publicUrls = cleaned;
  }
  const file = join(home.root, "settings.json");
  const next: Record<string, unknown> = { ...settingsToChange(file), ...normalizedPatch };
  if (next.thinkingLevel === "") delete next.thinkingLevel;
  if (next.assistantModel === "") delete next.assistantModel;
  if (next.assistantThinkingLevel === "") delete next.assistantThinkingLevel;
  writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
  rawSettingsCache.delete(file);
  return loadSettings(home);
}

/** The two default models with their thinking levels: the install's in its settings, a person's own in theirs. */
export const DEFAULT_MODEL_KEYS = ["model", "thinkingLevel", "assistantModel", "assistantThinkingLevel"] as const;

/** What a person may choose for themselves: their defaults over the instance's (the owner's), and their Gooko's own model. */
const PERSONAL_MODEL_KEYS = [...DEFAULT_MODEL_KEYS, "mainModel", "mainThinkingLevel"] as const;
type PersonalModelKey = (typeof PERSONAL_MODEL_KEYS)[number];

/** One person's own settings (`users/<id>/settings.json`, docs/multi-user.md §4.2). */
export interface PersonSettings {
  /** Which of their MCP servers reach which conversations. */
  readonly mcpScopes: Readonly<Record<string, McpRoleScope>>;
  /** Skill ids they turned off (format: `<scope>:<name>` or `project:<projectId>:<name>`). */
  readonly disabledSkills: readonly string[];
  /** Their own model defaults; one left out follows the instance's. */
  readonly defaults: Readonly<Partial<Record<PersonalModelKey, string>>>;
  /** What they turned on or off for themselves; one left out is as the instance has it. */
  readonly switches: Readonly<Partial<Record<PersonalSwitch, boolean>>>;
  /** Shared MCP servers this person turned off for themselves. */
  readonly sharedMcpOff: readonly string[];
  /** The language their conversations answer in, as they named it ("Simplified Chinese"); unset: the one they write in. */
  readonly replyLanguage?: string;
  /** Their scheduled tasks are all on hold: nothing of theirs runs on its own until they resume (src/routines/scheduler.ts). */
  readonly routinesPaused: boolean;
  /** Do Not Disturb: notifications arrive silently on every device; an emergency still sounds. */
  readonly quietHours: QuietHoursSettings;
  /** An assistant may mark a notification time-sensitive on its own judgment (capped, src/push/time-sensitive.ts); default on. */
  readonly aiTimeSensitive: boolean;
  /** Pull requests their sessions open are followed without asking, unless a project says otherwise (src/sessions/pr-follow.ts); default off. */
  readonly autoFollowPrs: boolean;
  /** Where what they send while the agent works goes, unless they say otherwise with it: read at its next step (default), or once it is done. */
  readonly midTurn: QueueMode;
  /** Personal iOS push notification preferences. */
  readonly push: PersonPushSettings;
  /** The computers their agents may work on, beside the one Gooko runs on (src/machines). */
  readonly machines: SavedMachines;
  /** What dictation writes in place of what it heard, the newest first (src/dictation). */
  readonly dictationCorrections: readonly DictationCorrection[];
}

export const MAX_DICTATION_CORRECTIONS = 200;

function parseDictationCorrections(raw: unknown): DictationCorrection[] {
  if (!Array.isArray(raw)) return [];
  const pairs = raw.flatMap((one: { heard?: unknown; meant?: unknown } | null) =>
    typeof one?.heard === "string" && one.heard && typeof one.meant === "string" && one.meant ? [{ heard: one.heard, meant: one.meant }] : [],
  );
  return pairs.slice(0, MAX_DICTATION_CORRECTIONS);
}

const personSettingsFile = (home: Pick<GookoHome, "root">, userId: string) => join(personDir(home, userId), "settings.json");

export function loadPersonSettings(home: Pick<GookoHome, "root">, userId: string): PersonSettings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(personSettingsFile(home, userId), "utf8")) as Record<string, unknown>;
  } catch {}
  const defaults = raw.defaults && typeof raw.defaults === "object" ? (raw.defaults as Record<string, unknown>) : {};
  const switches = raw.switches && typeof raw.switches === "object" ? (raw.switches as Record<string, unknown>) : {};
  return {
    mcpScopes: parseMcpScopes(raw.mcpScopes),
    disabledSkills: Array.isArray(raw.disabledSkills) ? [...new Set(raw.disabledSkills.filter((s): s is string => typeof s === "string" && Boolean(s)))] : [],
    defaults: Object.fromEntries(PERSONAL_MODEL_KEYS.flatMap((key) => (typeof defaults[key] === "string" && defaults[key] ? [[key, defaults[key]]] : []))),
    switches: Object.fromEntries(PERSONAL_SWITCHES.flatMap((key) => (typeof switches[key] === "boolean" ? [[key, switches[key]]] : []))),
    sharedMcpOff: Array.isArray(raw.sharedMcpOff) ? raw.sharedMcpOff.filter((s): s is string => typeof s === "string") : [],
    ...(typeof raw.replyLanguage === "string" && raw.replyLanguage.trim()
      ? { replyLanguage: safeSlice(raw.replyLanguage.replace(/\s+/g, " ").trim(), 0, 60) }
      : {}),
    routinesPaused: raw.routinesPaused === true,
    quietHours: parseQuietHours(raw.quietHours),
    aiTimeSensitive: raw.aiTimeSensitive !== false,
    autoFollowPrs: raw.autoFollowPrs === true,
    midTurn: raw.midTurn === "follow_up" ? "follow_up" : "steer",
    push: parsePersonPush(raw.push),
    machines: savedMachines(raw.machines),
    dictationCorrections: parseDictationCorrections(raw.dictationCorrections),
  };
}

export function savePersonSettings(home: Pick<GookoHome, "root">, userId: string, patch: Partial<PersonSettings>): PersonSettings {
  const file = personSettingsFile(home, userId);
  const next = { ...settingsToChange(file), ...patch };
  writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  return loadPersonSettings(home, userId);
}

/** The settings as one person gets them. */
export interface PersonalSettings extends Settings {
  /** provider/model and thinking of their Gooko, each on its own (omitted: their default for assistants). */
  readonly mainModel?: string;
  readonly mainThinkingLevel?: string;
}

/*
 * Which model a conversation runs on: the one chosen for the assistant or the routine, else the person's default, else
 * the instance's. A choice that cannot be used now (`usableModel`) is passed over with the thinking level chosen for it,
 * and counts again once it can. A session keeps the model it began with.
 */

/** The instance's settings with the person's own switches and model defaults on top. */
export function settingsFor(home: Pick<GookoHome, "root" | "piDir">, userId: string): PersonalSettings {
  const settings = loadSettings(home);
  const person = loadPersonSettings(home, userId);
  const own: Partial<Record<PersonalModelKey, string>> = { ...person.defaults };
  for (const [model, thinking] of [
    ["model", "thinkingLevel"],
    ["mainModel", "mainThinkingLevel"],
    ["assistantModel", "assistantThinkingLevel"],
  ] as const) {
    if (!own[model] || usableModel(home, own[model])) continue;
    delete own[model];
    delete own[thinking];
  }
  return {
    ...settings,
    ...Object.fromEntries(Object.entries(person.switches).map(([key, enabled]) => [key, { ...settings[key as PersonalSwitch], enabled }])),
    ...installDefaults(settings),
    ...own,
  };
}

/** The instance's own defaults, the assistants' said also where they stand on the sessions': a person's may differ there. */
export function installDefaults(settings: Settings) {
  const { model, thinking = "default" } = assistantDefaults(settings);
  return { model: settings.model, thinkingLevel: settings.thinkingLevel, assistantModel: model, assistantThinkingLevel: thinking };
}

/** The models the instance offers: those on its list, then its own defaults. Undefined: every model. */
export const offeredModels = ({ models, model, assistantModel }: Settings): ReadonlySet<string> | undefined =>
  models.length === 0 ? undefined : new Set([...models, model, ...(assistantModel ? [assistantModel] : [])]);

/** Whether `model` can be chosen and run now: the instance offers it, and its provider is signed in. */
export const usableModel = (home: Pick<GookoHome, "root" | "piDir">, model: string): boolean =>
  (offeredModels(loadSettings(home))?.has(model) ?? true) && (reachedProviders(home)?.has(model.split("/")[0] ?? "") ?? true);

interface ModelChoice {
  readonly model?: string;
  readonly thinking?: string;
}

/** What of a choice counts now: nothing where its model cannot be used. */
export const usableChoice = (home: Pick<GookoHome, "root" | "piDir">, chosen: ModelChoice): ModelChoice =>
  chosen.model && !usableModel(home, chosen.model) ? {} : chosen;

/** Refuses a model that cannot be chosen; the one already there (`now`) may be saved again. */
export function assertUsable(home: Pick<GookoHome, "root" | "piDir">, model: string | undefined, now?: string | null): void {
  if (!model || model === now || usableModel(home, model)) return;
  throw clientError(
    `${model} isn’t available right now. It’s turned off, or its provider is signed out.`,
    `「${model}」暂时用不了，模型已关闭，或服务商已退出登录`,
  );
}

/**
 * What an assistant runs on. Always a level, as a running Pi keeps the last one until told another: where nobody chose,
 * the usual one.
 */
export function assistantUses(home: Pick<GookoHome, "root" | "piDir">, userId: string, own: ModelChoice = {}): Required<ModelChoice> {
  return overDefaults(settingsFor(home, userId), usableChoice(home, own));
}

function overDefaults(settings: PersonalSettings, chosen: ModelChoice): Required<ModelChoice> {
  const defaults = assistantDefaults(settings);
  return { model: chosen.model ?? defaults.model, thinking: chosen.thinking ?? defaults.thinking ?? USUAL_THINKING_LEVEL };
}

/** What a person's own Gooko runs on. */
export function mainUses(home: Pick<GookoHome, "root" | "piDir">, userId: string): ReturnType<typeof assistantUses> {
  const settings = settingsFor(home, userId);
  return overDefaults(settings, { model: settings.mainModel, thinking: settings.mainThinkingLevel });
}

/**
 * A model named for Gooko in the instance's settings, from before each person chose their own, held everyone's Gooko and
 * showed nowhere. Each of the two becomes the owner's choice, unless they made one.
 */
export function moveMainModel(home: GookoHome, ownerId: string): void {
  const file = join(home.root, "settings.json");
  const { mainModel, mainThinkingLevel, ...rest } = readRawSettings(file);
  if (mainModel === undefined && mainThinkingLevel === undefined) return;
  const { defaults } = loadPersonSettings(home, ownerId);
  const moved = Object.fromEntries(Object.entries({ mainModel, mainThinkingLevel }).filter(([, value]) => typeof value === "string" && value));
  savePersonSettings(home, ownerId, { defaults: { ...moved, ...defaults } });
  // Named here it was offered without being on the list, and would be passed over now.
  if (moved.mainModel && Array.isArray(rest.models) && rest.models.length > 0) rest.models = [...new Set([...rest.models, moved.mainModel])];
  writeFileAtomic(file, `${JSON.stringify(rest, null, 2)}\n`, 0o600);
  rawSettingsCache.delete(file);
}
