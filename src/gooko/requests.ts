// What the apps ask the server for, one request at a time (`Gooko.handle`): the draining refusal, then the handler
// of the request's area. Each area answers its own requests next to the rest of its code; the few that belong to no
// area are answered here.

import type { SaveAssistantInput } from "../assistant.ts";
import { familyChoices } from "../avatar/family.ts";
import { withTint } from "../avatar-hue.ts";
import { resolveAvatarInput } from "../avatar-store.ts";
import type { BrowserController } from "../browser-control.ts";
import { clientError, invalidParams, type LocalText } from "../client-errors.ts";
import { restartingError } from "../command-refusals.ts";
import type { ComputerController } from "../computer-control.ts";
import { parseQueueEdit, parseQueueOrder } from "../conversation-queue.ts";
import { conversationRecords, RECORD_KINDS } from "../conversation-records.ts";
import type { ConversationHost } from "../conversations.ts";
import { dictationAnswers } from "../dictation/requests.ts";
import type { GookoHome } from "../home.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { KeepAwakeController } from "../keep-awake.ts";
import type { MacApps } from "../mac-apps/helper.ts";
import { macAppsAnswers } from "../mac-apps/requests.ts";
import type { Machines } from "../machines/machines.ts";
import { machineAnswers } from "../machines/requests.ts";
import type { McpLive } from "../mcp/live.ts";
import { mcpAnswers } from "../mcp/requests.ts";
import type { McpLoginManager } from "../mcp.ts";
import type { ModelAuthManager } from "../model-auth/manager.ts";
import { reachedProviders } from "../model-auth/reach.ts";
import { projectAnswers } from "../projects/requests.ts";
import type { Project } from "../projects.ts";
import type { AssistantInfo, AutomationStatusResponse, ClientContext, RequestMethod, ScheduleInfo, SearchResultKind, SetupProgress } from "../protocol.ts";
import type { ReadGate } from "../push/reads.ts";
import { pushAnswers } from "../push/requests.ts";
import type { PushService } from "../push/service.ts";
import { routineAnswers } from "../routines/requests.ts";
import type { RoutineScheduler, ScheduleInput } from "../routines/scheduler.ts";
import type { AddSessionWorktreeOptions } from "../sessions/lifecycle.ts";
import type { PrFollower } from "../sessions/pr-follow.ts";
import type { PrLook } from "../sessions/pr-look.ts";
import { sessionAnswers } from "../sessions/requests.ts";
import type { SessionRunner } from "../sessions/runner.ts";
import { assertUsable, assistantUses, loadSettings, offeredModels, savePersonSettings, settingsFor, supportedThinkingLevels } from "../settings.ts";
import { type MethodArea, type MethodsIn, methodSpec } from "../shared/methods.ts";
import type { AddedSessionWorktree, DeviceInfo } from "../shared/rpc-results.ts";
import type { ConversationRow, Store } from "../store.ts";
import { taskAnswers } from "../tasks/requests.ts";
import type { Tasks } from "../tasks/tasks.ts";
import { secretAnswers } from "../vault/requests.ts";
import type { SecretVault } from "../vault/secrets.ts";
import { type Answers, type AreaAnswers, answer, type RequestCall } from "./answers.ts";
import { assistantMemory, assistantMemoryFile, assistantProfile, keepAssistantModel, saveAssistantProfile } from "./assistant-profile.ts";
import type { FirstModel } from "./first-model.ts";
import type { CreateSession } from "./helpers.ts";
import { settingsAnswers, type settingsSnapshot } from "./settings-requests.ts";
import { skillAnswers } from "./skill-requests.ts";

export interface GookoRequestContext {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly runner: SessionRunner;
  readonly background: Jobs;
  readonly stopJob: (row: ConversationRow, jobId: string) => void;
  readonly scheduler: RoutineScheduler;
  readonly mcpLogin: McpLoginManager;
  readonly mcp: McpLive;
  readonly modelAuth: ModelAuthManager;
  /** Default models changed or a connectivity test passed: conversations waiting for a model may now greet. */
  readonly modelsReady: () => void;
  readonly firstModel: Pick<FirstModel, "choose" | "view">;
  readonly browser: BrowserController;
  readonly computer: Pick<ComputerController, "install" | "grant" | "restart">;
  readonly macApps: MacApps;
  readonly machines: Machines;
  readonly keepAwake: KeepAwakeController;
  readonly secrets: SecretVault;
  readonly syncingSessions: Set<string>;
  readonly archivingSessions: ReadonlySet<string>;
  readonly isDraining: () => boolean;
  readonly isStopping: () => boolean;
  readonly assistants: () => AssistantInfo[];
  readonly createSession: (request: CreateSession) => string;
  readonly revive: (id: string) => LocalText | undefined; // sets a finished session's folder up again (src/sessions/revive.ts)
  readonly addSessionWorktree: (id: string, options: AddSessionWorktreeOptions) => Promise<AddedSessionWorktree>;
  readonly saveAssistant: (input: SaveAssistantInput) => Promise<AssistantInfo>;
  /** Tells the apps after an assistant was changed without it. */
  readonly assistantsChanged: () => void;
  readonly deleteAssistant: (userId: string, id: string) => Promise<void>;
  readonly saveSchedule: (input: ScheduleInput) => ScheduleInfo;
  readonly project: (id: string) => Project;
  readonly projectsChanged: () => void;
  readonly scheduleWarmRefill: (projectId: string) => void;
  readonly cancelWarmRefill: (projectId: string) => Promise<void>;
  readonly prLook: Pick<PrLook, "look" | "recent">;
  readonly prFollow: Pick<PrFollower, "follows" | "setEnabled">;
  readonly buildSetupProgress: (row: ConversationRow, project?: Project, log?: string) => SetupProgress | undefined;
  readonly handleSetupAction: (id: string, action: "retry" | "skip" | "cancel") => Promise<{ ok: true; setup: string }>;
  readonly settingsSnapshot: (userId: string) => ReturnType<typeof settingsSnapshot>;
  readonly automationStatus: () => Promise<AutomationStatusResponse>;
  readonly disconnectDevice: (deviceId: string) => void;
  readonly renameDevice: (deviceId: string, name: string) => void;
  readonly devicesSnapshot: () => DeviceInfo[];
  readonly push: PushService;
  readonly reads: ReadGate;
  readonly tasks: Tasks; // what was handed to assistants (src/tasks/tasks.ts)
}

// Which module answers which requests is the `area` column of src/shared/methods.ts.
const AREAS: { readonly [A in Exclude<MethodArea, "connection">]: AreaAnswers<A> } = {
  core: coreAnswers,
  sessions: sessionAnswers,
  projects: projectAnswers,
  routines: routineAnswers,
  tasks: taskAnswers,
  skills: skillAnswers,
  mcp: mcpAnswers,
  settings: settingsAnswers,
  macApps: macAppsAnswers,
  machines: machineAnswers,
  push: pushAnswers,
  secrets: secretAnswers,
  dictation: dictationAnswers,
};

export async function handleGookoRequest(
  ctx: GookoRequestContext,
  method: RequestMethod,
  params: Readonly<Record<string, unknown>>,
  key: string,
  client: ClientContext,
): Promise<unknown> {
  const { area, whileRestarting } = methodSpec(method);
  if (whileRestarting === "refuse" && ctx.isDraining()) throw restartingError();
  // What needs the connection itself (pairing, drafts, presence) is answered in src/server.ts before it gets here.
  if (area === "connection") throw invalidParams(`unknown request ${method}`);
  // `method` is one of its area's by the table, which the compiler cannot follow from one variable to the other.
  return await answer(AREAS[area] as AreaAnswers<MethodArea>, ctx, method as MethodsIn<MethodArea>, { params, key, client });
}

/** Assistants, a conversation's model, queue and read state, search, and the person's devices. */
function coreAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"core"> {
  return {
    "assistants.save": async ({ str, need, params }) => {
      const assistant = await ctx.saveAssistant({
        id: str("id") || undefined,
        name: need("name"),
        description: str("description"),
        soul: str("soul"),
        avatar: await resolveAvatarInput(ctx.home, ctx.store, client.userId, params.avatar, "assistant", { allowHostPath: false }),
        color: params.color === null ? null : str("color"),
        model: str("model"),
        thinking: str("thinking"),
        userId: client.userId,
      });
      return { assistant: withTint(ctx.home, assistant) };
    },
    "assistants.reorder": ({ strings }) => {
      // One deleted meanwhile on another device is passed over, and so is what is not theirs.
      const assistantOrder = [...new Set(strings("conversationIds"))].filter((id) => {
        const row = ctx.store.conversation(id);
        return row?.userId === client.userId && (row.kind === "main" || row.kind === "assistant") && row.status !== "archived";
      });
      if (assistantOrder.length === 0) throw clientError("Assistant not found", "找不到这个助手", "not_found");
      savePersonSettings(ctx.home, client.userId, { assistantOrder });
      ctx.host.listChanged();
      return {};
    },
    "assistants.profile.get": ({ need }) => assistantProfile(ctx, need("conversationId")),
    "assistants.profile.save": ({ need, params }) => saveAssistantProfile(ctx, need("conversationId"), params),
    "assistants.memory.list": ({ need }) => assistantMemory(ctx, need("conversationId")),
    "assistants.memory.get": ({ need }) => assistantMemoryFile(ctx, need("conversationId"), need("file")),
    "assistants.avatars.list": async () => ({ avatars: await familyChoices() }),
    "assistants.delete": async ({ need }) => {
      await ctx.deleteAssistant(client.userId, need("id"));
      return { ok: true };
    },
    "conversations.unsent.dismiss": ({ need, params }) => {
      const keys = Array.isArray(params.keys) ? params.keys.filter((key): key is string => typeof key === "string") : [];
      ctx.host.dismissInterrupted(need("id"), keys);
      return {};
    },
    "conversations.commands.get": ({ need }) => ctx.host.received(need("key"), need("id"), client.language),
    "conversations.markRead": ({ need }) => {
      // Only a device someone is at reads; from an away one the read waits for them (src/push/reads.ts).
      const outcome = ctx.reads.markRead(client.userId, client.deviceId, need("id"));
      return outcome === "kept" ? { pending: true } : {};
    },
    "conversations.setModel": async ({ str, need }) => {
      const [conversation, thinking] = [need("id"), str("thinking") || undefined];
      const row = ctx.store.conversation(conversation);
      const longTerm = row?.kind === "main" || row?.kind === "assistant";
      // An assistant follows its person's default again.
      const followed = longTerm && str("model") === "" ? assistantUses(ctx.home, row.userId) : undefined;
      const model = followed?.model ?? need("model");
      assertUsable(ctx.home, model, followed?.model ?? row?.model);
      await ctx.host.setModel(conversation, model, thinking ?? followed?.thinking);
      if (longTerm) {
        keepAssistantModel(ctx, conversation, followed ? "" : model, thinking);
        ctx.assistantsChanged();
        ctx.host.listChanged();
      }
      return {};
    },
    "models.list": async ({ bool }) => {
      const settings = settingsFor(ctx.home, client.userId);
      const providers = reachedProviders(ctx.home);
      const all = await ctx.host.availableModels();
      const usable = (providers ? all.filter((m) => providers.has(m.provider)) : all).map((m) => ({
        ...m,
        thinkingLevels: supportedThinkingLevels(m),
      }));
      // `assistantDefault`, `assistantThinking`: what an assistant that names none of its own uses (Models → Assistants).
      const forAssistants = assistantUses(ctx.home, client.userId);
      const defaults = {
        default: settings.model,
        assistantDefault: forAssistants.model,
        assistantThinking: forAssistants.thinking,
        thinking: settings.thinkingLevel,
      };
      if (bool("all")) return { models: usable, ...defaults };
      // The owner's list, in its order.
      const offered = offeredModels(loadSettings(ctx.home));
      const models = offered ? [...offered].map((ref) => usable.find((m) => `${m.provider}/${m.id}` === ref)).filter((m) => m !== undefined) : usable;
      return { models, ...defaults };
    },
    "devices.rename": ({ need }) => {
      const id = need("id");
      const name = need("name");
      const updated = ctx.store.renameDevice(id, name);
      if (!updated) throw clientError("Device not found, or it has already been removed", "找不到这台设备，或设备已被移除", "not_found");
      ctx.renameDevice(id, updated.name);
      ctx.machines.renamed(updated);
      return { devices: ctx.devicesSnapshot() };
    },
    "devices.revoke": ({ need }) => {
      const id = need("id");
      const device = ctx.store.listDevices().find((one) => one.id === id);
      if (!device || !ctx.store.revokeDevice(id))
        throw clientError("Device not found, or it has already been removed", "找不到这台设备，或设备已被移除", "not_found");
      ctx.push.unregister(id);
      ctx.machines.revoked(device);
      ctx.disconnectDevice(id);
      return { devices: ctx.devicesSnapshot() };
    },
    "conversations.search": ({ str, params }) => {
      const query = str("query") ?? "";
      const rawScope = str("scope");
      const conversationId = str("conversationId")?.slice(0, 200);
      if (rawScope === "conversation" && !conversationId) {
        throw invalidParams("conversation scope requires conversationId");
      }
      const scope = rawScope === "conversation" ? "conversation" : "all";
      const rawKinds = Array.isArray(params.kinds) ? params.kinds : undefined;
      const validKinds = new Set<SearchResultKind>(["conversation", "message", "link", "pr", "ticket", "file"]);
      const kinds = rawKinds ? rawKinds.filter((k): k is SearchResultKind => typeof k === "string" && validKinds.has(k as SearchResultKind)) : undefined;
      const includeArchived = typeof params.includeArchived === "boolean" ? params.includeArchived : true;
      const project = str("projectId")?.slice(0, 200);
      const site = str("site")?.slice(0, 200);
      const rawRole = str("role");
      const role = rawRole === "user" || rawRole === "assistant" ? rawRole : undefined;
      const sinceMs = typeof params.sinceMs === "number" && Number.isFinite(params.sinceMs) ? params.sinceMs : undefined;
      const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? params.limit : undefined;
      return ctx.store.search(
        {
          query,
          scope,
          ...(conversationId ? { conversationId } : {}),
          ...(kinds !== undefined ? { kinds } : {}),
          includeArchived,
          ...(project ? { project } : {}),
          ...(site ? { site } : {}),
          ...(role ? { role } : {}),
          ...(sinceMs !== undefined ? { sinceMs } : {}),
          ...(limit !== undefined ? { limit } : {}),
          userId: client.userId,
        },
        (id) => (ctx.store.conversation(id)?.status === "archived" ? undefined : ctx.store.prs.badge(id)),
      );
    },
    "conversations.records.list": ({ str, need, params }) => {
      const conversation = need("id");
      const kind = RECORD_KINDS.find((k) => k === params.kind);
      if (!kind) throw invalidParams("kind is required");
      const num = (key: "sinceMs" | "untilMs" | "limit") => (typeof params[key] === "number" && Number.isFinite(params[key]) ? params[key] : undefined);
      return conversationRecords(ctx.store.searchIndex, {
        conversationId: conversation,
        kind,
        query: str("query"),
        sinceMs: num("sinceMs"),
        untilMs: num("untilMs"),
        cursor: str("cursor"),
        limit: num("limit"),
      });
    },
    "conversations.history.getAround": ({ need, params }) => {
      const conversation = need("id");
      const rawSeq = params.seq ?? 0;
      if (typeof rawSeq !== "number" || !Number.isSafeInteger(rawSeq) || rawSeq < 0) {
        throw clientError("Invalid message position", "无效的消息位置", "invalid_params");
      }
      const before = typeof params.before === "number" && Number.isFinite(params.before) ? params.before : 25;
      const after = typeof params.after === "number" && Number.isFinite(params.after) ? params.after : 25;
      return ctx.host.historyAround(conversation, rawSeq, before, after);
    },
    "conversations.queue.edit": ({ need, params }) => ctx.host.updateQueue(need("id"), parseQueueEdit(need("itemId"), params)),
    "conversations.queue.delete": ({ need, bool }) =>
      ctx.host.updateQueue(need("id"), { action: "delete", itemId: need("itemId"), giveBack: bool("giveBack") === true }),
    "conversations.queue.reorder": ({ need, params }) => ctx.host.updateQueue(need("id"), { action: "reorder", itemIds: parseQueueOrder(params.itemIds) }),
    "conversations.queue.sendNow": ({ need }) => ctx.host.updateQueue(need("id"), { action: "steer_now", itemId: need("itemId") }),
    "conversations.queue.clear": ({ need, bool }) =>
      ctx.host.updateQueue(need("id"), { action: "clear_all", ...(bool("keepSteer") ? { keepSteer: true } : {}) }),
    "jobs.list": ({ need }) => {
      const conversation = need("conversationId");
      const row = ctx.store.conversation(conversation);
      if (!row) throw clientError(`Conversation not found: ${conversation}`, `找不到这个对话：${conversation}`, "not_found");
      return { jobs: ctx.background.listForClient(row) };
    },
    "jobs.stop": ({ need }) => {
      const conversation = need("conversationId");
      const jobId = need("id");
      const row = ctx.store.conversation(conversation);
      if (!row) throw clientError(`Conversation not found: ${conversation}`, `找不到这个对话：${conversation}`, "not_found");
      ctx.stopJob(row, jobId);
      return { ok: true, jobs: ctx.background.listForClient(row) };
    },
  };
}
