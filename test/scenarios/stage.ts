// A behaviour scenario drives a whole Gooko (test/e2e/prompt-lab.ts: the real server object, real agent processes, a
// stand-in for the model's API) through its public surface, as a person's app and the model do, and checks what each of
// them gets: the messages, what shows while a turn runs, and what the model is sent.
//
//   node --test test/scenarios/<area>.test.ts                                      one area
//   node --test --test-name-pattern="<area>/<name>" test/scenarios/<area>.test.ts  one scenario
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ClientContext, Command, ServerMessage } from "../../src/protocol.ts";
import { type LabOptions, type PromptLab, promptLab } from "../e2e/prompt-lab.ts";
import type { WireReply, WireRequest } from "../fixtures/mock-anthropic.ts";
import { until } from "../helpers.ts";
import { TurnWatch } from "../turn-reader.ts";

/** Where this copy of Gooko is. */
export const REPO = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

export interface Stage extends PromptLab {
  readonly client: ClientContext;
  /** A coding session in the lab's project, ready to be written in. */
  session(title?: string): Promise<string>;
  /** Sends a command as the person's device does; the answer. */
  send(conversation: string, command: Command, key?: string): Promise<ServerMessage>;
  /** What an app that has the conversation open gets, from the first call on (done for every one a scenario names first). */
  watch(conversation: string): readonly ServerMessage[];
  /** How many frames of this live type the watcher has. */
  seen(conversation: string, type: string): number;
  until(ready: () => boolean, what: string, ms?: number): Promise<void>;
  /** Resolves when the conversation settled `times` more turns than when it was called, after `action`. */
  settles(conversation: string, action: () => Promise<unknown>, times?: number, ms?: number): Promise<void>;
  /** The next answers, in order, for this conversation's requests (then the scripted ones again). */
  plan(conversation: string, replies: readonly (WireReply | string | undefined)[]): void;
  readonly requests: (conversation: string) => WireRequest[];
}

export interface ScenarioOptions extends LabOptions {
  readonly timeout?: number;
}

/** A whole Gooko to play on, and what its watched conversations showed so far. */
export async function openStage(name: string, options: LabOptions = {}) {
  const lab = await promptLab(name, { mcp: false, ...options });
  const frames = new Map<string, ServerMessage[]>();
  const followed = new Map<string, TurnWatch>();
  const plans = new Map<string, (WireReply | string | undefined)[]>();
  const client: ClientContext = {
    deviceId: "lab-device",
    userId: lab.owner,
    role: "owner",
    deviceName: "Lab Mac",
    isLocal: true,
    platform: "macos",
    remoteAddress: "127.0.0.1",
    connectedAt: 0,
    lastActiveAt: 0,
  };
  lab.api.reply = (request) => plans.get(request.conversation ?? "")?.shift();
  let key = 0;
  const watch = (conversation: string) => {
    const known = frames.get(conversation);
    if (known) return known;
    const list: ServerMessage[] = [];
    frames.set(conversation, list);
    lab.host.watchConversation(conversation, (frame) => list.push(frame));
    const fresh = () => lab.host.snapshot(conversation, undefined, true);
    const turns = new TurnWatch(fresh);
    turns.take(fresh());
    lab.host.watchConversation(conversation, (frame) => void turns.take(frame), true);
    followed.set(conversation, turns);
    return list;
  };
  const seen = (conversation: string, type: string) =>
    watch(conversation).filter((frame) => frame.t === "live" && (frame.event as { type?: string }).type === type).length;
  const stage: Stage = {
    ...lab,
    client,
    until,
    watch,
    seen,
    session: async (title = "Lab session") => {
      const id = lab.gooko.createSession({ userId: lab.owner, project: lab.project, title, origin: "owner" });
      await until(() => lab.store.conversation(id)?.status === "ready", "the session's folder");
      watch(id);
      return id;
    },
    send: (conversation, command, as) => {
      watch(conversation);
      key += 1;
      return lab.host.command(as ?? `sent-${key}`, conversation, command, client);
    },
    settles: async (conversation, action, times = 1, ms = 60_000) => {
      const before = seen(conversation, "agent_settled");
      await action();
      await until(() => seen(conversation, "agent_settled") >= before + times && !lab.host.isBusy(conversation), `${conversation} to settle`, ms);
    },
    plan: (conversation, replies) => void plans.set(conversation, [...(plans.get(conversation) ?? []), ...replies]),
    requests: (conversation) => lab.api.requests.filter((request) => request.conversation === conversation),
  };
  return { stage, frames, followed };
}

/** Whether an app was told that a turn is over before it had the answer it streamed as a message: it would blink away. */
function blinks(frames: readonly ServerMessage[]): boolean {
  let answering = false;
  for (const frame of frames) {
    if (frame.t === "entry" && frame.entry.kind === "assistant") answering = false;
    else if (frame.t === "live" && (frame.event as { type?: string }).type === "message_update") answering = true;
    else if (frame.t === "state" && !frame.state.streaming && answering) return true;
  }
  return false;
}

export function scenario(name: string, options: ScenarioOptions, play: (stage: Stage) => Promise<void>): void {
  test(name, { timeout: options.timeout ?? 120_000 }, async () => {
    const { stage, frames, followed } = await openStage(name.replaceAll("/", "-"), options);
    try {
      await play(stage);
      await stage.until(() => !stage.store.listConversations().some((row) => stage.host.isRunning(row.id)), "every turn to end", 60_000);
      for (const [id, list] of frames) assert.equal(blinks(list), false, `an answer in ${id} left the screen before it was stored`);
      for (const [id, turns] of followed) assert.equal(turns.problems.join("\n"), "", `what an app is told of the turns of ${id}`);
    } finally {
      await stage.close();
    }
  });
}
