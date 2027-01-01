// Settings as each person has them (docs/multi-user.md §0): the instance's are the owner's to change and everyone's to
// read; on top, everyone has their own profile and model defaults.

import { saveUserContext } from "../assistant.ts";
import { type ClientLanguage, clientError, invalidParams } from "../client-errors.ts";
import { proxyFor, withoutPassword } from "../home.ts";
import { captureFromNow } from "../memory/capture.ts";
import { modelAuthAnswers } from "../model-auth/requests.ts";
import { mainOf } from "../people.ts";
import { validateBranchPrefix } from "../projects.ts";
import type { ClientContext } from "../protocol.ts";
import { checkProxy } from "../proxy-check.ts";
import type { PushService } from "../push/service.ts";
import { runningRelease } from "../release.ts";
import { saveReplyLanguage } from "../reply-language.ts";
import {
  assertUsable,
  assistantUses,
  DEFAULT_MODEL_KEYS,
  installDefaults,
  listenAddress,
  loadPersonSettings,
  loadSettings,
  mainUses,
  networkOpening,
  normalizeClockHHMM,
  onlyOnItsMachine,
  PERSONAL_SWITCHES,
  type PersonalSwitch,
  parseAutomationControl,
  proxyUrl,
  savePersonSettings,
  saveSettings,
  settingsFor,
  THINKING_LEVELS,
} from "../settings.ts";
import { diagnostics, doctorChecks, optionalTools } from "../setup/doctor.ts";
import { dismissOnboarding, readOnboarding } from "../setup/onboarding.ts";
import { setupStatus, skipStep } from "../setup/status.ts";
import type { DeviceInfo } from "../shared/rpc-results.ts";
import type { Store } from "../store.ts";
import type { Answers, RawParams, RequestCall } from "./answers.ts";
import { makeParamHelpers } from "./helpers.ts";
import type { GookoRequestContext } from "./requests.ts";

export const invalidProxy = () =>
  clientError(
    "Enter the proxy as http://host:port or https://host:port without a username or password (for an authenticated proxy, set the GOOKO_HTTP_PROXY environment variable on the computer running Gooko)",
    "代理地址请填写 http://地址:端口 或 https://地址:端口，不要包含用户名和密码（需要认证的代理请在运行 Gooko 的电脑上通过环境变量 GOOKO_HTTP_PROXY 设置）",
  );

/** What Settings shows a person: the settings as they get them, their usage (the owner: everyone's), their devices. */
export function settingsSnapshot(
  home: GookoRequestContext["home"],
  store: Store,
  userId: string,
  extra: { devices: readonly DeviceInfo[]; push?: PushService },
) {
  const owner = store.accounts.user(userId)?.role === "owner";
  const own = loadPersonSettings(home, userId);
  const proxy = proxyFor(home);
  const pushConfig = extra.push?.configView(owner);
  const effectiveSettings = settingsFor(home, userId);
  const visibleSettings = owner ? effectiveSettings : { ...effectiveSettings, push: undefined };
  return {
    settings: visibleSettings,
    // The proxy's address (never a password in it) and where it comes from: env, settings, direct or unset.
    ...(proxy.url ? { httpProxy: withoutPassword(proxy.url) } : {}),
    httpProxySource: proxy.source,
    // `settings.listenOnNetwork` comes from GOOKO_BIND (env, and Settings cannot change it) or the owner's setting.
    listenOnNetworkSource: listenAddress(home).source,
    ownDefaults: own.defaults,
    sharedDefaults: installDefaults(loadSettings(home)),
    routinesPaused: own.routinesPaused,
    quietHours: own.quietHours,
    aiTimeSensitive: own.aiTimeSensitive,
    autoFollowPrs: own.autoFollowPrs,
    midTurn: own.midTurn,
    // The language they named for replies; absent: the one they write in.
    ...(own.replyLanguage ? { replyLanguage: own.replyLanguage } : {}),
    push: own.push,
    ...(pushConfig ? { pushConfig } : {}),
    usage: store.usageToday(owner ? undefined : userId),
    usageHistory: store.usageRecent(7, owner ? undefined : userId),
    ...(owner
      ? {
          people: store.accounts
            .listUsers()
            .filter((u) => u.status !== "disabled")
            .map((u) => ({
              id: u.id,
              name: u.name,
              role: u.role,
              ...store.usageToday(u.id),
              recent: store.usageRecent(7, u.id).reduce((sum, d) => ({ tokens: sum.tokens + d.tokens, cost: sum.cost + d.cost }), { tokens: 0, cost: 0 }),
            })),
        }
      : {}),
    devices: extra.devices,
  };
}

/**
 * Saves what the caller may change (access.ts lets a member through with their profile, switches and model defaults only). The
 * conversations that follow a default move with it, for everyone whose defaults changed.
 */
export async function saveSettingsRequest(ctx: GookoRequestContext, params: RawParams<"settings.update">, client: ClientContext): Promise<void> {
  const { typed, str, strings } = makeParamHelpers(params);
  const owner = client.role === "owner";
  const patch: Record<string, unknown> = {};
  for (const name of ["branchPrefix", "worktreeRoot", ...DEFAULT_MODEL_KEYS] as const) if (str(name) !== undefined) patch[name] = str(name);
  if (typeof patch.branchPrefix === "string") patch.branchPrefix = validateBranchPrefix(patch.branchPrefix);
  for (const key of ["thinkingLevel", "assistantThinkingLevel"] as const) {
    const thinking = str(key);
    if (thinking === undefined || thinking === "" || (key === "assistantThinkingLevel" && thinking === "default")) continue;
    if (!(THINKING_LEVELS as readonly string[]).includes(thinking))
      throw clientError(`Invalid thinking level: ${thinking}`, `无效的思考深度：${thinking}`, "invalid_params");
  }
  // The install's two defaults are independent: where the assistants' one still stands on the sessions', it is written
  // down as it is before that changes. A person's own say nothing about each other.
  if (owner) {
    const current = loadSettings(ctx.home);
    if (patch.model && current.assistantModel === undefined) patch.assistantModel ??= current.model;
    if (patch.thinkingLevel !== undefined && current.assistantThinkingLevel === undefined) patch.assistantThinkingLevel ??= current.thinkingLevel ?? "default";
  }
  const chosen = [str("model"), str("assistantModel")].filter((m): m is string => Boolean(m));
  for (const m of chosen) if (!/^[^/\s]+\/\S+$/.test(m)) throw clientError(`Use the format provider/model: ${m}`, `模型格式应为 provider/model：${m}`);
  // A member picks from the owner's list.
  for (const m of owner ? [] : chosen) assertUsable(ctx.home, m);
  if (chosen.length) await knownModels(ctx, chosen);
  const models = strings("models");
  if (models) {
    const bad = models.filter((m) => !/^[^/\s]+\/\S+$/.test(m));
    if (bad.length) throw clientError(`Use the format provider/model: ${bad.join(", ")}`, `模型格式应为 provider/model：${bad.join("、")}`);
    patch.models = models;
  }
  const browseRoots = strings("browseRoots");
  if (browseRoots) patch.browseRoots = [...new Set(browseRoots.map((r) => r.trim()).filter(Boolean))];
  const publicUrls = strings("publicUrls");
  if (publicUrls) patch.publicUrls = publicUrls;
  // The proxy: "" is a direct connection. Not while GOOKO_HTTP_PROXY decides it.
  const proxy = str("httpProxy");
  if (proxy !== undefined) {
    if (ctx.home.httpProxy) {
      throw clientError(
        "The proxy is set by the GOOKO_HTTP_PROXY environment variable. Change it on the computer running Gooko.",
        "代理由环境变量 GOOKO_HTTP_PROXY 指定，请在运行 Gooko 的电脑上修改",
      );
    }
    const url = proxy.trim() ? proxyUrl(proxy) : null;
    if (url === undefined) throw invalidProxy();
    patch.httpProxy = url;
  }
  // Whether the server's own requests take the proxy too; the owner's to choose also while GOOKO_HTTP_PROXY decides
  // the address.
  const scope = str("httpProxyScope");
  if (scope !== undefined) {
    if (scope !== "all" && scope !== "conversations") throw invalidParams("httpProxyScope must be all or conversations");
    patch.httpProxyScope = scope;
  }
  // The network or this machine alone (the server applies it before it answers). Not while GOOKO_BIND decides it, and
  // no wider than `networkOpening` lets it.
  const listenOnNetwork = typed("listenOnNetwork", "boolean");
  if (listenOnNetwork !== undefined) {
    if (listenAddress(ctx.home).source === "env") {
      throw clientError(
        "Where the server listens is set by the GOOKO_BIND environment variable. Change it on the computer running Gooko.",
        "监听地址由环境变量 GOOKO_BIND 指定，请在运行 Gooko 的电脑上修改",
      );
    }
    const opening = listenOnNetwork ? networkOpening(ctx.home) : { listenOnNetwork };
    if (!opening) throw onlyOnItsMachine();
    Object.assign(patch, opening);
  }
  // What Gooko does without being asked, `{ enabled }` each: the caller's own, the owner's too. On which model it runs is
  // the instance's and not changed here.
  const switches: Partial<Record<PersonalSwitch, boolean>> = {};
  for (const key of PERSONAL_SWITCHES) {
    const raw = typed(key, "object") as Record<string, unknown> | undefined;
    if (raw === undefined) continue;
    if (typeof raw.enabled !== "boolean" || Object.keys(raw).some((k) => k !== "enabled")) {
      throw clientError(`${key} takes only { enabled: true or false }`, `${key} 只能设置 { enabled: true 或 false }`);
    }
    switches[key] = raw.enabled;
  }
  if (Object.keys(switches).length > 0) {
    if (switches.memoryCapture && !settingsFor(ctx.home, client.userId).memoryCapture.enabled) captureFromNow(ctx.store, client.userId);
    savePersonSettings(ctx.home, client.userId, { switches: { ...loadPersonSettings(ctx.home, client.userId).switches, ...switches } });
  }
  // The language this person's conversations answer in; "" or null: the one they write in again.
  if (params.replyLanguage === null) saveReplyLanguage(ctx.home, client.userId, "");
  else {
    const replyLanguage = str("replyLanguage");
    if (replyLanguage !== undefined) saveReplyLanguage(ctx.home, client.userId, replyLanguage);
  }
  const userContext = str("userContext");
  if (userContext !== undefined) saveUserContext(ctx.home, client.userId, userContext);
  const routinesPaused = typed("routinesPaused", "boolean");
  if (routinesPaused !== undefined) savePersonSettings(ctx.home, client.userId, { routinesPaused });
  const quietRaw = typed("quietHours", "object") as { enabled?: unknown; start?: unknown; end?: unknown } | undefined;
  if (quietRaw !== undefined) {
    const curQuiet = loadPersonSettings(ctx.home, client.userId).quietHours;
    if (quietRaw.enabled !== undefined && typeof quietRaw.enabled !== "boolean") throw invalidParams("quietHours.enabled must be a boolean");
    const start = quietRaw.start === undefined ? curQuiet.start : normalizeClockHHMM(quietRaw.start);
    const end = quietRaw.end === undefined ? curQuiet.end : normalizeClockHHMM(quietRaw.end);
    if (!start || !end) throw clientError("Quiet hours must be HH:MM (24-hour)", "免打扰时间需为 HH:MM（24 小时制）");
    savePersonSettings(ctx.home, client.userId, {
      quietHours: { enabled: quietRaw.enabled ?? curQuiet.enabled, start, end },
    });
  }
  const aiTimeSensitive = typed("aiTimeSensitive", "boolean");
  if (aiTimeSensitive !== undefined) savePersonSettings(ctx.home, client.userId, { aiTimeSensitive });
  const autoFollowPrs = typed("autoFollowPrs", "boolean");
  if (autoFollowPrs !== undefined) savePersonSettings(ctx.home, client.userId, { autoFollowPrs });
  const midTurn = str("midTurn");
  if (midTurn !== undefined) {
    if (midTurn !== "steer" && midTurn !== "follow_up") throw invalidParams("midTurn must be steer or follow_up");
    savePersonSettings(ctx.home, client.userId, { midTurn });
  }
  const pushRaw = typed("push", "object") as { enabled?: unknown; alwaysPushToPhone?: unknown; sessionAskUser?: unknown } | undefined;
  if (pushRaw !== undefined) {
    const curPush = loadPersonSettings(ctx.home, client.userId).push;
    if (pushRaw.enabled !== undefined && typeof pushRaw.enabled !== "boolean") throw invalidParams("push.enabled must be a boolean");
    if (pushRaw.alwaysPushToPhone !== undefined && typeof pushRaw.alwaysPushToPhone !== "boolean") {
      throw invalidParams("push.alwaysPushToPhone must be a boolean");
    }
    if (pushRaw.sessionAskUser !== undefined && typeof pushRaw.sessionAskUser !== "boolean") {
      throw invalidParams("push.sessionAskUser must be a boolean");
    }
    savePersonSettings(ctx.home, client.userId, {
      push: {
        enabled: pushRaw.enabled ?? curPush.enabled,
        alwaysPushToPhone: pushRaw.alwaysPushToPhone ?? curPush.alwaysPushToPhone,
        sessionAskUser: pushRaw.sessionAskUser ?? curPush.sessionAskUser,
      },
    });
  }
  if (Object.keys(patch).length === 0) return;

  if (owner) {
    const proxyBefore = proxyFor(ctx.home).url;
    saveSettings(ctx.home, patch);
    // A Pi child keeps the environment it started with: renew every conversation, each between its turns. (The proxy's
    // scope is not in it: that is read where the server sends something itself.)
    if (proxyFor(ctx.home).url !== proxyBefore) for (const row of ctx.store.listConversations()) void ctx.host.recycle(row.id).catch(() => undefined);
  } else {
    // A member's own defaults; an empty one follows the instance's again.
    const defaults: Record<string, string> = { ...loadPersonSettings(ctx.home, client.userId).defaults };
    for (const key of DEFAULT_MODEL_KEYS) {
      const value = patch[key];
      if (value === "") delete defaults[key];
      else if (typeof value === "string") defaults[key] = value;
    }
    savePersonSettings(ctx.home, client.userId, { defaults });
  }
  if ([...DEFAULT_MODEL_KEYS, "models"].some((key) => key in patch)) await settleModels(ctx);
  // Only what can bring a model within reach: each time may cost a test.
  if ([...DEFAULT_MODEL_KEYS, "httpProxy", "httpProxyScope"].some((key) => key in patch)) ctx.modelsReady();
}

/** One model for tasks and assistants on the whole install, the owner's Gooko included. */
export async function saveDefaultModel(ctx: ModelsContext, model: string): Promise<void> {
  const owner = ctx.store.accounts.owner().id;
  const { mainModel: _, ...defaults } = loadPersonSettings(ctx.home, owner).defaults;
  savePersonSettings(ctx.home, owner, { defaults });
  saveSettings(ctx.home, { model, assistantModel: model });
  await settleModels(ctx);
}

type ModelsContext = Pick<GookoRequestContext, "home" | "host" | "store" | "assistants">;

/**
 * Puts every Gooko and assistant on what it is to run on (`assistantUses`), once something that decides it changed: a
 * default, the list of models, a sign-in, who takes part.
 */
export async function settleModels(ctx: ModelsContext): Promise<void> {
  const settle = async (id: string, uses: ReturnType<typeof assistantUses>) => {
    const row = ctx.store.conversation(id);
    if (!row || (row.model === uses.model && row.thinking === uses.thinking)) return;
    await ctx.host.setModel(id, uses.model, uses.thinking).catch(() => undefined);
  };
  const people = new Set(ctx.store.accounts.listUsers().flatMap((user) => (user.status === "disabled" ? [] : [user.id])));
  for (const userId of people) await settle(mainOf(userId), mainUses(ctx.home, userId));
  for (const a of ctx.assistants()) if (people.has(a.userId)) await settle(a.conversationId, assistantUses(ctx.home, a.userId, a));
}

const setupState = (ctx: GookoRequestContext, language?: ClientLanguage) =>
  setupStatus({ home: ctx.home, store: ctx.store, providers: () => ctx.modelAuth.providers(), firstModel: (l) => ctx.firstModel.view(l), language });

async function knownModels(ctx: Pick<GookoRequestContext, "host">, models: readonly string[]): Promise<void> {
  const known = await ctx.host.availableModels();
  for (const m of models)
    if (!known.some((k) => `${k.provider}/${k.id}` === m)) throw clientError(`Model not found: ${m}`, `找不到这个模型：${m}`, "not_found");
}

const onboardingDeps = (ctx: GookoRequestContext) => ({ home: ctx.home, store: ctx.store, taskCount: (userId: string) => ctx.tasks.list(userId).length });

/** Settings, the first-run checks, model sign-ins, and the managed browser and computer control. */
export function settingsAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"settings"> {
  return {
    "settings.get": () => ctx.settingsSnapshot(client.userId),
    "settings.update": async ({ params }) => {
      await saveSettingsRequest(ctx, params, client);
      return ctx.settingsSnapshot(client.userId);
    },
    "automation.get": () => ctx.automationStatus(),
    "proxy.check": async ({ str }) => {
      // A candidate address before it is saved ("" checks a direct connection), else what conversations use now; the
      // same for its scope (the server reaches GitHub without the proxy when that is for conversations only).
      const candidate = str("httpProxy");
      const proxy = candidate === undefined ? proxyFor(ctx.home).url : candidate.trim() ? proxyUrl(candidate) : undefined;
      if (candidate?.trim() && !proxy) throw invalidProxy();
      const scope = str("httpProxyScope") ?? loadSettings(ctx.home).httpProxyScope;
      return { results: await checkProxy(proxy, scope === "all" ? "all" : "conversations") };
    },
    ...modelAuthAnswers(ctx, client),
    "setup.get": () => setupState(ctx, client.language),
    "setup.setSkipped": ({ need, params }) => {
      skipStep(ctx.store, need("step"), params.skip !== false);
      // Left for later with an account already there: nobody is asked which model any more.
      if (params.step === "model" && params.skip !== false) ctx.modelsReady();
      return setupState(ctx, client.language);
    },
    "setup.setModel": async ({ str }) => {
      const model = str("model");
      if (model) await knownModels(ctx, [model]);
      ctx.firstModel.choose(model);
      return setupState(ctx, client.language);
    },
    "onboarding.get": () => readOnboarding(onboardingDeps(ctx), client.userId),
    "onboarding.dismiss": () => dismissOnboarding(onboardingDeps(ctx), client.userId),
    "setup.diagnose": async ({ bool }) => {
      // The server's own view (its PATH, its environment); `export`: the diagnostics file's text too.
      const status = await setupState(ctx);
      const live = { running: true, detail: `pid ${process.pid}`, release: runningRelease().id };
      const tools = await optionalTools();
      const checks = doctorChecks({ home: ctx.home, status, live, language: client.language, tools });
      // The file is for whoever helps, in English.
      const shared = () => diagnostics({ home: ctx.home, status, live, checks: doctorChecks({ home: ctx.home, status, live, tools }) });
      return { checks, ...(bool("export") ? { diagnostics: shared() } : {}) };
    },
    "automation.update": ({ params }) => {
      const current = loadSettings(ctx.home);
      const patch: Record<string, unknown> = {};
      if (params.browserControl !== undefined) patch.browserControl = parseAutomationControl(params.browserControl, current.browserControl);
      if (params.computerControl !== undefined) patch.computerControl = parseAutomationControl(params.computerControl, current.computerControl);
      if (params.keepAwake !== undefined) {
        if (params.keepAwake !== "off" && params.keepAwake !== "running" && params.keepAwake !== "always") {
          throw invalidParams("keepAwake must be off, running, or always");
        }
        patch.keepAwake = params.keepAwake;
        ctx.keepAwake.setMode(params.keepAwake);
      }
      if (Object.keys(patch).length > 0) {
        saveSettings(ctx.home, patch);
        // Recycle idle children when browser/computer scopes change so their next turn reloads the matching tool list.
        if (patch.browserControl !== undefined || patch.computerControl !== undefined) {
          for (const conv of ctx.host.list()) {
            if (!conv.running) void ctx.host.recycle(conv.id).catch(() => undefined);
          }
        }
      }
      return ctx.automationStatus();
    },
    "browser.openLogin": async () => {
      await ctx.browser.openForLogin();
      return ctx.automationStatus();
    },
    "browser.stop": async () => {
      await ctx.browser.stop();
      return ctx.automationStatus();
    },
    "computer.install": () => {
      ctx.computer.install();
      return ctx.automationStatus();
    },
    "computer.restart": async () => {
      await ctx.computer.restart();
      return ctx.automationStatus();
    },
    "computer.grant": () => {
      ctx.computer.grant();
      return ctx.automationStatus();
    },
  };
}
