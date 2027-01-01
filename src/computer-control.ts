// The computer for conversations (Scheme B, after Cindy's computer-use guardrails; no Cindy code, see NOTICE): its
// tools (`computer_list_tools` / `computer_call`), one conversation at a time, and what a call has to pass before the
// driver (src/computer-driver.ts) gets it: no lock or log-out chords, no password fields, nobody else's windows, not
// against a person who is using the Mac.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AppAccess } from "./computer-app-access.ts";
import {
  batchObservation,
  batchState,
  checkCall,
  MUTATING_TOOLS,
  type NormalizedStep,
  type Refused,
  readSteps,
  takesForeground,
  withTarget,
} from "./computer-batch.ts";
import { DriverHost, type DriverSetup, type DriverStatus } from "./computer-driver.ts";
import { classifyDriverError, readDriverOutcome, record } from "./computer-errors.ts";
import { CuaSessions, SESSION_TOOLS } from "./computer-sessions.ts";
import { type ReadScope, SnapshotTracker, withElements } from "./computer-snapshots.ts";
import { toolLines, toolSchemas } from "./computer-tool-list.ts";
import { CuaClient, type McpCallResponse } from "./cua-client.ts";
import { DRIVER_BROWSER_TOOLS } from "./cua-daemon.ts";
import { HostActivity } from "./host-activity.ts";
import type { LeaseInfo, LeaseManager } from "./lease.ts";
import { safeSlice } from "./shared/message-format.ts";

const HUMAN_YIELD_MS = 3_000;
/** How long an action waits for someone at the keyboard or mouse to stop, then for the computer to be free. */
const HUMAN_WAIT_MS = 20_000;
const QUEUE_WAIT_MS = 90_000;
const MAX_TEXT_CHARS = 24_000;
const STALE = "STALE_ELEMENT_TOKEN";

/** What the computer needs to know about the people sharing this Mac (src/gooko.ts). */
export interface ComputerPeople {
  /** How the conversation holding the computer is named to a conversation waiting for it. */
  holderLabel(holder: string, waiting: string): string;
  /** Before an action whose result may show the screen: hide other people's managed Chrome. */
  beforeCapture(conversationId: string): Promise<void>;
  /** Process ids of other people's managed Chrome: never acted on for this conversation. */
  foreignPids(conversationId: string): Promise<ReadonlySet<number>>;
  /** Whether the conversation's turn is still running (it still wants the computer after waiting). */
  running(conversationId: string): boolean;
  /** The name on the conversation's cursor: whose it is and which conversation. */
  sessionLabel(conversationId: string): string;
}

const NO_PEOPLE: ComputerPeople = {
  holderLabel: (holder) => `conversation ${holder}`,
  beforeCapture: async () => undefined,
  foreignPids: async () => new Set(),
  running: () => true,
  sessionLabel: (id) => id,
};

/** Tools an agent is not given: Gooko runs its session, web pages have a tool of their own, and settings are everyone's. */
function withheld(tool: string): Refused | undefined {
  if (SESSION_TOOLS.has(tool)) return { ok: false, code: "NOT_AVAILABLE", error: "Gooko runs this conversation's session itself." };
  if (tool === "check_for_update")
    return { ok: false, code: "NOT_AVAILABLE", error: "Gooko works with one release of the driver, and your person changes it in Settings." };
  if (tool === "set_config") return { ok: false, code: "NOT_AVAILABLE", error: "The driver's settings are the same for everyone on this computer." };
  if (!DRIVER_BROWSER_TOOLS.has(tool)) return undefined;
  return { ok: false, code: "USE_BROWSER_TOOL", error: "Web pages go through the browser tool (browser_call), on your person's own browser." };
}

const RELEASE_LEASE = {
  name: "release_lease",
  description: "Release this conversation's exclusive computer-use lease early when done.",
  inputSchema: { type: "object", properties: {} },
};

export type ComputerStatus = DriverStatus & { readonly lease?: LeaseInfo };

export interface ComputerCallResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly next_step?: string;
  /** The driver's own code for a failure (`stale_element_token`, `tool_invocation_failed`, …). */
  readonly driver_code?: string;
  readonly error?: string;
  readonly data?: unknown;
  readonly observation?: {
    readonly ok: boolean;
    readonly data?: unknown;
    readonly screenshotPath?: string;
    readonly error?: string;
  };
  readonly imagePath?: string;
  readonly mimeType?: "image/png" | "image/jpeg";
}

/** Caps agent-facing JSON or text payloads returned by computer_call so huge accessibility trees do not flood context. */
export function boundComputerData(value: unknown, maxChars = MAX_TEXT_CHARS): unknown {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    return value.length > maxChars ? `${safeSlice(value, 0, maxChars)}\n… (truncated)` : value;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return value;
  }
  if (serialized.length <= maxChars) return value;
  return {
    truncated: true,
    total_chars: serialized.length,
    preview: `${safeSlice(serialized, 0, maxChars)}\n… (truncated; narrow query, max_elements, or max_depth)`,
  };
}

function parseMcpContent(
  resp: McpCallResponse,
  evidenceDir: string,
  prefix: string,
): { text?: string; parsed?: unknown; imagePath?: string; mimeType?: "image/png" | "image/jpeg" } {
  const texts: string[] = [];
  let imagePath: string | undefined;
  let mimeType: "image/png" | "image/jpeg" | undefined;
  for (const block of resp.content ?? []) {
    if (block.type === "text" && typeof block.text === "string") {
      texts.push(block.text);
    } else if (block.type === "image" && typeof block.data === "string" && !imagePath) {
      const mt = block.mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
      const ext = mt === "image/jpeg" ? "jpg" : "png";
      mkdirSync(evidenceDir, { recursive: true });
      imagePath = join(evidenceDir, `${prefix}-${Date.now()}-${randomBytes(3).toString("hex")}.${ext}`);
      writeFileSync(imagePath, Buffer.from(block.data, "base64"));
      mimeType = mt;
    }
  }
  const joined = texts.join("\n").trim();
  let parsed: unknown;
  if (joined) {
    try {
      parsed = JSON.parse(joined);
    } catch {
      parsed = joined.length > MAX_TEXT_CHARS ? `${safeSlice(joined, 0, MAX_TEXT_CHARS)}\n… (truncated)` : joined;
    }
  }
  return { text: joined, parsed, imagePath, mimeType };
}

const scopeOf = ({ query, max_elements, max_depth }: Readonly<Record<string, unknown>>): ReadScope => ({
  ...(typeof query === "string" ? { query } : {}),
  ...(typeof max_elements === "number" ? { max_elements } : {}),
  ...(typeof max_depth === "number" ? { max_depth } : {}),
});

function failure(message: string, driver: { readonly code?: string; readonly hint?: string } = {}): ComputerCallResult {
  const { code, reason, nextStep } = classifyDriverError(message, driver.code);
  const hint = driver.hint && !message.includes(driver.hint) ? `\nNext: ${driver.hint}` : "";
  return { ok: false, code, reason, next_step: nextStep, ...(driver.code ? { driver_code: driver.code } : {}), error: `${message}${hint}` };
}

export class ComputerController {
  readonly #leases: LeaseManager;
  readonly #people: ComputerPeople;
  readonly #host: HostActivity;
  readonly #driver: DriverHost;
  readonly #sessions: CuaSessions;
  readonly #snapshots = new SnapshotTracker();
  readonly #appAccess = new AppAccess();
  /** Each conversation's running recording, by its folder. */
  readonly #recordings = new Map<string, string>();

  constructor(leases: LeaseManager, people: ComputerPeople = NO_PEOPLE, host: HostActivity = new HostActivity(), setup: DriverSetup = {}) {
    this.#leases = leases;
    this.#people = people;
    this.#host = host;
    this.#driver = new DriverHost(setup);
    this.#sessions = new CuaSessions((id) => people.sessionLabel(id));
  }

  install(): void {
    this.#driver.install();
  }

  grant(): void {
    this.#driver.grant();
  }

  restart(): Promise<void> {
    return this.#driver.restart();
  }

  async status(options: { connect?: boolean } = {}): Promise<ComputerStatus> {
    return { ...(await this.#driver.status(options)), lease: this.#leases.inspect("computer") };
  }

  releaseConversation(conversationId: string): void {
    this.#recordings.delete(conversationId);
    this.#leases.release("computer", conversationId);
    void this.#sessions.end(conversationId);
    this.#snapshots.clearConversation(conversationId);
  }

  async stop(): Promise<void> {
    this.#recordings.clear();
    this.#leases.forceRelease("computer");
    await this.#driver.stop();
  }

  async listTools(names?: readonly string[]) {
    const client = await this.#driver.connect();
    if (!(client instanceof CuaClient)) return client;
    const tools = [...(await client.listTools()).filter((t) => !withheld(t.name)), RELEASE_LEASE];
    if (Array.isArray(names) && names.length > 0) {
      const wanted = new Set(names);
      return { ok: true, tools: toolSchemas(tools.filter((t) => wanted.has(t.name))), missing: names.filter((n) => !tools.some((t) => t.name === n)) };
    }
    return {
      ok: true,
      tools: toolLines(tools),
      hint: "Call computer_list_tools with `names` for how to call the tools you need, all of them at once, then invoke computer_call. Prefer `run_steps` (with native `observe: {}`) when the next steps are already known. Use `agent_display` + `set_window_frame` to work on an off-screen 1:1 virtual display without disturbing the main screen, and `start_recording` (`record_video: true`) / `stop_recording` for visual replay.",
    };
  }

  async callTool(conversationId: string, name: string, rawArgs: Readonly<Record<string, unknown>>, evidenceDir: string): Promise<ComputerCallResult> {
    if (name === "release_lease") return { ok: true, data: { released: this.#leases.release("computer", conversationId) } };
    const refused = withheld(name);
    if (refused) return refused;
    const client = await this.#driver.ready();
    if (!(client instanceof CuaClient)) return client;
    const closed = this.#appAccess.before(conversationId, name);
    if (closed) return closed;

    // 1. The call itself, and each step of a batch: what was read as a step is what is sent as one.
    const steps = name === "run_steps" ? readSteps(rawArgs) : [];
    if (!steps) return { ok: false, code: "INVALID_ARGS", error: "run_steps needs steps: [{ tool, args }, …]." };
    const deps = {
      foreignPids: await this.#people.foreignPids(conversationId),
      withheld,
      validateMutation: (args: Readonly<Record<string, unknown>>) => this.#snapshots.validateMutation(conversationId, args),
    };
    // The read at the end of a batch may name a window of its own.
    const reading = name === "run_steps" ? record(rawArgs.observe) : undefined;
    const calls = [{ tool: name, args: rawArgs }, ...steps];
    for (const call of reading ? [...calls, { tool: "get_window_state", args: reading }] : calls) {
      const no = checkCall(call.tool, call.args, deps);
      if (no?.code === STALE) return await this.#withWindowNow(client, conversationId, no, call.args, deps.foreignPids, evidenceDir, rawArgs.observe);
      if (no) return no;
    }

    // 2. Someone at the keyboard or mouse: input that takes them waits until they stop, then for its turn.
    if (calls.some((call) => call.tool === "bring_to_front" || takesForeground(withTarget(call.args)))) {
      const no = await this.#awaitPerson(conversationId);
      if (no) return no;
    }
    const busy = await this.#awaitLease(conversationId);
    if (busy) return busy;
    await this.#people.beforeCapture(conversationId);

    try {
      const result = await this.#send(client, conversationId, name, name === "run_steps" ? { ...rawArgs, steps } : rawArgs, evidenceDir);
      // Only of a single action: of a batch, the steps before it are done.
      if (result.code !== STALE || name === "run_steps") return result;
      return await this.#withWindowNow(client, conversationId, result, rawArgs, deps.foreignPids, evidenceDir, rawArgs.observe);
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * An action refused for its old token, with the window as it is now: the agent would read that next. It finds its
   * element there itself. Nothing is done with a new token here: the row may be another element by now.
   */
  async #withWindowNow(
    client: CuaClient,
    conversationId: string,
    refused: ComputerCallResult,
    rawArgs: Readonly<Record<string, unknown>>,
    foreignPids: ReadonlySet<number>,
    evidenceDir: string,
    observe: unknown,
  ): Promise<ComputerCallResult> {
    const window = this.#snapshots.staleWindow(conversationId, withTarget(rawArgs));
    if (!window || foreignPids.has(window.pid)) return refused;
    if (await this.#awaitLease(conversationId)) return refused;
    await this.#people.beforeCapture(conversationId);
    const { observation, image } = await this.#observe(client, conversationId, window.pid, window.window_id, record(observe) ?? {}, evidenceDir, window.since);
    if (!observation?.ok) return { ...refused, observation };
    return {
      ...refused,
      error:
        "The element token is from an earlier read, so nothing was done. `observation` is the window as it is now, or what changed since that read. Check that your element is still there and call again with its new token, `<snapshot_id>:<row>`.",
      observation,
      ...(image?.imagePath ? { imagePath: image.imagePath, mimeType: image.mimeType ?? "image/png" } : {}),
    };
  }

  async #awaitPerson(conversationId: string): Promise<ComputerCallResult | undefined> {
    const deadline = Date.now() + HUMAN_WAIT_MS;
    while ((await this.#host.personActive(HUMAN_YIELD_MS)) && Date.now() < deadline && this.#people.running(conversationId)) await sleep(1_000);
    if (!this.#people.running(conversationId)) return { ok: false, code: "CANCELLED", error: "The turn was stopped." };
    if (!(await this.#host.personActive(HUMAN_YIELD_MS))) return undefined;
    return {
      ok: false,
      code: "USER_INPUT_ACTIVE",
      error:
        "Someone has been using this computer's keyboard or mouse for the last 20 seconds. Foreground input is paused so as not to fight them; prefer background actions (the default delivery, set_value, agent_display, CLI/files) or retry later.",
    };
  }

  /** Waits (up to QUEUE_WAIT_MS, in turn) for the computer; undefined once it is this conversation's. */
  async #awaitLease(conversationId: string): Promise<ComputerCallResult | undefined> {
    const lease = await this.#leases.acquireInTurn("computer", conversationId, {
      timeoutMs: QUEUE_WAIT_MS,
      wanted: () => this.#people.running(conversationId),
    });
    if (lease.ok) return undefined;
    return {
      ok: false,
      code: "RESOURCE_BUSY",
      error: lease.holder
        ? `The computer is in use by ${this.#people.holderLabel(lease.holder, conversationId)} (free in at most ~${Math.ceil(lease.retryAfterMs / 1000)}s). Do something else meanwhile or try again later.`
        : "Other conversations are waiting for the computer. Try again later.",
    };
  }

  async #send(
    client: CuaClient,
    conversationId: string,
    name: string,
    rawArgs: Readonly<Record<string, unknown>>,
    evidenceDir: string,
  ): Promise<ComputerCallResult> {
    const batch = name === "run_steps";
    const mutating = batch || MUTATING_TOOLS.has(name);
    const args: Record<string, unknown> = { ...rawArgs };
    // On a single action `observe` is Gooko's: a read of the window in the same turn. A batch has its own.
    const observe = batch ? undefined : record(args.observe);
    if (!batch) delete args.observe;
    else {
      if (args.observe) args.observe = withElements(record(args.observe) ?? {});
      // As its last step it is the read at the end.
      args.steps = (args.steps as readonly NormalizedStep[]).map((step) =>
        step.tool === "get_window_state" ? { ...step, args: withElements(step.args) } : step,
      );
    }
    const { pid, window_id: windowId } = withTarget(args);
    const reads = name === "get_window_state" && args.include_accessibility_tree !== false;
    if (reads) {
      args.tree_format = withElements(args).tree_format;
      args.since = this.#snapshots.sinceFor(conversationId, pid, windowId, args.since);
      if (args.since === undefined) delete args.since;
    }
    if (name === "start_recording") {
      // Into this conversation's evidence folder, so that it is found there.
      const dir = typeof args.output_dir === "string" ? args.output_dir.trim() : "";
      args.output_dir = dir ? resolve(evidenceDir, dir) : join(evidenceDir, "recordings", `rec-${Date.now()}-${randomBytes(3).toString("hex")}`);
      mkdirSync(args.output_dir as string, { recursive: true });
    }

    // Anything that moves the pointer or types is the agent's input, not a person's (src/host-activity.ts).
    const inputDone = mutating || name === "hover" ? await this.#host.agentInput() : undefined;
    let resp: McpCallResponse;
    try {
      resp = await this.#sessions.call(client, conversationId, name, args);
    } finally {
      inputDone?.();
    }
    const refused = this.#appAccess.after(conversationId, name, resp);
    if (refused) return refused;
    const answer = parseMcpContent(resp, evidenceDir, `cua-${name}`);
    // A batch that failed part way has acted as well, and read the window after it.
    if (batch) this.#afterBatch(conversationId, args.steps as readonly NormalizedStep[], record(args.observe) ?? {}, resp);
    const outcome = readDriverOutcome(resp, answer.text ?? "");
    if (outcome.failed) return failure(answer.text || `cua-driver ${name} failed`, outcome);

    let data: unknown = answer.parsed ?? { ok: true };
    if (name === "start_recording") {
      this.#recordings.set(conversationId, args.output_dir as string);
      data = { output_dir: args.output_dir, result: data };
    } else if (name === "stop_recording") {
      const dir = this.#recordings.get(conversationId);
      this.#recordings.delete(conversationId);
      const video = join(dir ?? "", "recording.mp4");
      if (dir) data = { output_dir: dir, ...(existsSync(video) ? { video_path: video } : {}), result: data };
    }

    // What was read stays known by its tokens and password fields, from the structured content: the text has neither.
    if (reads) this.#snapshots.recordObservation(conversationId, pid, windowId, resp.structuredContent, scopeOf(args));
    else if (name === "get_window_state") this.#snapshots.recordPicture(conversationId, pid, windowId, resp.structuredContent);
    else if (name === "get_desktop_state" && args.metadata_only === undefined && args.display_only !== true)
      this.#snapshots.recordDesktop(conversationId, resp.structuredContent);
    else if (mutating && !batch) this.#snapshots.invalidate(conversationId, pid, windowId);

    const after =
      observe && mutating && pid !== undefined && windowId !== undefined
        ? await this.#observe(client, conversationId, pid, windowId, observe, evidenceDir)
        : {};
    const image = after.image ?? answer;
    return {
      ok: true,
      data: boundComputerData(data),
      ...(after.observation ? { observation: after.observation } : {}),
      ...(image.imagePath ? { imagePath: image.imagePath, mimeType: image.mimeType ?? "image/png" } : {}),
    };
  }

  #afterBatch(conversationId: string, steps: readonly NormalizedStep[], observe: Readonly<Record<string, unknown>>, resp: McpCallResponse): void {
    for (const step of steps) {
      const { pid, window_id } = withTarget(step.args);
      this.#snapshots.invalidate(conversationId, pid, window_id);
      if (step.tool === "get_window_state") this.#snapshots.recordPicture(conversationId, pid, window_id, undefined);
    }
    // Its pictures are not in the answer: which one points on the screen count in now is not known.
    if (steps.some((step) => step.tool === "get_desktop_state")) this.#snapshots.recordDesktop(conversationId, undefined);
    const seen = batchObservation(resp.structuredContent);
    const state = batchState(resp.structuredContent);
    if (seen) this.#snapshots.recordObservation(conversationId, seen.pid, seen.window_id, seen, scopeOf(observe));
    else if (state) this.#snapshots.recordPicture(conversationId, state.pid, state.window_id, state);
  }

  /** The window as it is now (after an action: Cindy's `observe: {}` pattern), read as it was before unless asked otherwise; with `since`, what changed. */
  async #observe(
    client: CuaClient,
    conversationId: string,
    pid: unknown,
    windowId: unknown,
    observe: Readonly<Record<string, unknown>>,
    evidenceDir: string,
    since?: string,
  ): Promise<{ readonly observation?: ComputerCallResult["observation"]; readonly image?: ReturnType<typeof parseMcpContent> }> {
    const scope = { ...this.#snapshots.getScope(conversationId, pid, windowId), ...scopeOf(observe) };
    try {
      const resp = await this.#sessions.call(client, conversationId, "get_window_state", {
        tree_format: "both",
        pid,
        window_id: windowId,
        ...scope,
        ...(since ? { since } : {}),
        include_screenshot: observe.include_screenshot === true,
      });
      const seen = parseMcpContent(resp, evidenceDir, "cua-observe");
      if (readDriverOutcome(resp, seen.text ?? "").failed) return { observation: { ok: false, error: seen.text || "Follow-up get_window_state failed" } };
      this.#snapshots.recordObservation(conversationId, pid, windowId, resp.structuredContent, scope);
      // Rows it cannot match to those it knew: no token of it would be taken.
      if (since && !this.#snapshots.sinceFor(conversationId, pid, windowId, "latest"))
        return await this.#observe(client, conversationId, pid, windowId, observe, evidenceDir);
      return {
        observation: { ok: true, data: boundComputerData(seen.parsed), ...(seen.imagePath ? { screenshotPath: seen.imagePath } : {}) },
        ...(seen.imagePath ? { image: seen } : {}),
      };
    } catch (error) {
      return { observation: { ok: false, error: error instanceof Error ? error.message : String(error) } };
    }
  }
}
