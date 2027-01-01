// Every way a turn goes that an app has to draw, played on a real server and a real agent with a model that does as it
// is told (test/fixtures/scripted-turn-ext.ts), and followed as an app does (test/turn-reader.ts).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gaveWay } from "../../src/agent/giving-way.ts";
import { askUserDialog } from "../../src/conversation-asks.ts";
import type { ClientContext, Command, ServerMessage } from "../../src/protocol.ts";
import type { LiveTurn } from "../../src/shared/live-turn.ts";
import { type ScriptPart, script } from "../fixtures/scripted-turn-ext.ts";
import { until } from "../helpers.ts";
import { type Facts, TurnWatch } from "../turn-reader.ts";
import { type RealPi, realPi } from "./harness.ts";

interface Player {
  readonly pi: RealPi;
  send(key: string, command: Command): Promise<ServerMessage>;
  ask(key: string, ...answers: readonly (readonly ScriptPart[])[]): Promise<ServerMessage>;
  /** The turn as the apps have it now. */
  turn(): LiveTurn | undefined;
  until(ready: (turn: LiveTurn) => boolean, what: string): Promise<void>;
  /** Nothing goes on, and the apps know it. */
  over(): Promise<void>;
  /** The id of the card the turn waits on. */
  card(): Promise<string>;
  kill(): void;
}

interface Scene {
  readonly name: string;
  readonly about: string;
  readonly settings?: object;
  /** How long a question is waited for before the turn rests on it. */
  readonly askWaitMs?: number;
  readonly extensions?: readonly string[];
  /** What it is doing, one after the other, when nothing else is to come between. */
  readonly goes: readonly string[];
  play(player: Player): Promise<void>;
}

const bash = (command: string, description?: string): ScriptPart => ({ call: ["bash", { ...(description ? { description } : {}), command }] });
const wait = (args: { ms: number; says?: string; fails?: boolean; waitsForRoom?: number; image?: string }): ScriptPart => ({ call: ["wait", args] });
const asks = (how: { keep_working?: boolean } = {}): ScriptPart => ({
  call: ["ask_user", { ...how, questions: [{ question: "Which?", options: [{ label: "a" }, { label: "b" }] }] }],
});
const B = [{ question: "Which?", answer: "b" }];
/** Long enough for a part of it to be summed up: Pi keeps the last 20,000 tokens. Left out of what is kept of a scene. */
const FILLER = "pad ".repeat(25_000);
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export const SCENES: readonly Scene[] = [
  {
    name: "usual",
    about: "it thinks, speaks, writes a command, runs it and answers",
    goes: ["starting", "thinking", "saying", "writing", "working", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask(
        "m1",
        [{ think: "Let me look at the folder first." }, { say: "I look at the folder." }, bash("echo one; sleep 0.4; echo two", "Look around")],
        [{ think: "It is fine, so I can answer." }, { say: "All is well in there, nothing to change." }],
      );
      await it.over();
    },
  },
  {
    name: "parallel",
    about: "three steps at once, which do not end in the order they were asked for",
    goes: ["starting", "thinking", "writing", "working", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      const calls = [wait({ ms: 500, says: "a" }), wait({ ms: 200, says: "b" }), wait({ ms: 800, fails: true })];
      await it.ask("m1", [{ think: "Three at once." }, ...calls], [{ say: "One of the three failed." }]);
      await it.over();
    },
  },
  {
    name: "wordless",
    about: "it thinks and answers, without a step",
    goes: ["starting", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ think: "Easy." }, { say: "That makes four, as you said." }]);
      await it.over();
    },
  },
  {
    name: "writes-long",
    about: "a long file is written: its name is known long before it is whole",
    goes: ["starting", "thinking", "writing", "working", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask(
        "m1",
        [{ call: ["write", { path: "notes/plan.md", content: "A line of the plan. ".repeat(16) }] }, { ms: 15 }],
        [{ say: "It is written and can be read." }],
      );
      await it.over();
    },
  },
  {
    name: "ask",
    about: "a question is answered while the turn waits on it",
    goes: ["starting", "thinking", "saying", "writing", "asking", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ say: "I need to know." }, asks()], [{ say: "Thanks, then I take that one." }]);
      const request = await it.card();
      await sleep(600);
      await it.send("a1", { type: "answer", request, answers: B });
      await it.over();
    },
  },
  {
    name: "rest",
    about: "the turn rests on a question, and is answered later",
    askWaitMs: 500,
    goes: ["starting", "thinking", "writing", "asking", "closing", "-", "starting", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [asks()], [{ say: "Thanks, late but good to know." }]);
      const request = await it.card();
      await it.over();
      await sleep(700);
      await it.send("a1", { type: "answer", request, answers: B });
      await until(() => it.pi.shape().at(-1) === "message:assistant", "the answer");
      await it.over();
    },
  },
  {
    name: "ask-and-go-on",
    about: "a question is put while the turn goes on, and answered in a message of its own",
    goes: [
      ...["starting", "thinking", "writing", "thinking", "writing", "working", "thinking", "saying", "closing", "-"],
      ...["starting", "thinking", "saying", "closing", "-"],
    ],
    play: async (it) => {
      const answers = [{ say: "Done so far, one thing is open." }, { say: "Then b it is, and that is all." }];
      await it.ask("m1", [asks({ keep_working: true })], [wait({ ms: 300 })], ...answers.map((answer) => [answer]));
      await it.over();
      const request = it.pi.store.attention.openItems(it.pi.conv)[0]!.id;
      await it.send("a1", { type: "answer", request, answers: B });
      await until(() => it.pi.shape().filter((shape) => shape === "message:assistant").length > 3, "what it makes of the answer");
      await it.over();
    },
  },
  {
    name: "retry",
    about: "the model fails twice, and is asked again until it answers",
    settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 500 } },
    goes: ["starting", "thinking", "retrying", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ error: "529 overloaded" }, { error: "503 still overloaded" }, { think: "Again." }, { say: "Now it works, as it should." }]);
      await it.over();
    },
  },
  {
    name: "error",
    about: "the model fails for good",
    settings: { retry: { enabled: false } },
    goes: ["starting", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ say: "I begin with what is there" }, { error: "400 bad request" }]);
      await it.over();
    },
  },
  {
    name: "organize",
    about: "its memory is organized on the way",
    goes: ["starting", "thinking", "saying", "closing", "-", "starting", "thinking", "writing", "working", "organizing", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.send("m0", { type: "prompt", message: `${FILLER}\n${script([{ say: "Read, all of it, to the end." }])}` });
      await it.over();
      const long = script([{ think: "A long one." }, bash("echo big"), { tokens: 120_000 }], [{ say: "On I go with what is left." }]);
      await it.send("m1", { type: "prompt", message: `${FILLER}\n${long}` });
      await it.over();
    },
  },
  {
    name: "organize-first",
    about: "its memory is organized before the message that would no longer fit: the turn before is not at work again",
    goes: [
      ...["starting", "thinking", "saying", "closing", "-", "starting", "thinking", "saying", "writing", "working", "stopping", "-"],
      ...["starting", "organizing", "starting", "thinking", "saying", "closing", "-"],
    ],
    play: async (it) => {
      await it.send("m0", { type: "prompt", message: `${FILLER}\n${script([{ say: "Read, all of it, to the end." }])}` });
      await it.over();
      const long = script([{ say: "A long one." }, bash("echo big; sleep 20"), { tokens: 260_000 }]);
      await it.send("m1", { type: "prompt", message: `${FILLER}\n${long}` });
      await it.until(({ now }) => now.is === "working", "the step");
      await it.send("s1", { type: "abort" });
      await it.over();
      await sleep(1500);
      await it.ask("m2", [{ say: "On I go, with less to remember." }]);
      await it.over();
    },
  },
  {
    name: "woken-unseen",
    about: "what nobody is shown wakes it once its turn is over: that is a turn of its own, with a clock of its own",
    extensions: ["wake-ext.ts"],
    goes: ["starting", "thinking", "saying", "closing", "-", "starting", "-", "starting", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ say: "Sign in first, then I go on." }]);
      await it.over();
      await sleep(1500);
      await it.send("w1", { type: "prompt", message: `/e2e-wake ${script([{ say: "You are signed in, so here it is." }])}` });
      await until(() => it.pi.shape().filter((shape) => shape === "message:assistant").length > 1, "what it says then");
      await it.over();
    },
  },
  {
    name: "stop",
    about: "a Stop while it thinks",
    goes: ["starting", "thinking", "stopping", "-"],
    play: async (it) => {
      await it.ask("m1", [{ think: "A thought that takes long ".repeat(8) }, { say: "never" }]);
      await it.until(({ now }) => now.is === "thinking" && now.part !== undefined, "a thought");
      await sleep(200);
      await it.send("s1", { type: "abort" });
      await it.over();
    },
  },
  {
    name: "stop-step",
    about: "a Stop while a step runs",
    goes: ["starting", "thinking", "writing", "working", "stopping", "-"],
    play: async (it) => {
      await it.ask("m1", [{ think: "Run it." }, bash("echo begun; sleep 20")]);
      await it.until(({ now }) => now.is === "working", "the step");
      await sleep(300);
      await it.send("s1", { type: "abort" });
      await it.over();
    },
  },
  {
    name: "steer",
    about: "its person writes while a step runs",
    goes: ["starting", "thinking", "writing", "working", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ think: "Two steps." }, bash("sleep 0.6; echo a")], [{ say: "never" }]);
      await it.until(({ now }) => now.is === "working", "the step");
      await it.send("m2", { type: "steer", message: script([{ think: "They want it short." }, { say: "Short, as you want it to be." }]) });
      await it.over();
    },
  },
  {
    name: "give-way",
    about: "its person writes while it answers: it stops at the end of the sentence",
    goes: ["starting", "thinking", "saying", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      // Too long to end by itself before it is told of the message.
      const long = ["This is the first sentence.", ...Array.from({ length: 40 }, (_, i) => `And number ${i + 2}, that nobody waits for.`)].join(" ");
      await it.ask("m1", [{ think: "I explain at length." }, { say: long }]);
      await it.until(({ now }) => now.is === "saying", "words");
      await sleep(120);
      await it.send("m2", { type: "steer", message: script([{ say: "Short, as you want it to be." }]) });
      await it.over();
      const stored = it.pi.store.entries(it.pi.conv, 500).map(({ entry }) => entry as { message?: { role?: string; diagnostics?: unknown } });
      const answer = stored.find(({ message }) => message?.role === "assistant")?.message;
      assert.ok(answer && gaveWay(answer), "it gave way");
    },
  },
  {
    name: "follow-up",
    about: "a message comes as the turn ends",
    goes: ["starting", "thinking", "saying", "closing", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ say: "First of all, the first thing." }]);
      await it.until(({ now }) => now.is === "closing", "the end");
      await it.send("m2", { type: "follow_up", message: script([{ say: "Second, the other thing you asked." }]) });
      await it.over();
    },
  },
  {
    name: "died",
    about: "its agent dies while a step runs, and the next one goes on",
    goes: ["starting", "thinking", "writing", "working", "starting", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ think: "Run it." }, bash("echo begun; sleep 1.5; echo over")], [{ say: "I go on where the other left off." }]);
      await it.until(({ now }) => now.is === "working", "the step");
      await sleep(300);
      it.kill();
      await until(() => it.pi.shape().filter((shape) => shape === "message:assistant").length > 1, "it to go on");
      await it.over();
    },
  },
  {
    name: "died-writing",
    about: "its agent dies while it answers, and the next one answers anew",
    goes: ["starting", "thinking", "saying", "starting", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [{ think: "I write." }, { say: "These are words that were read before it died, quite a few of them in fact. ".repeat(2) }]);
      await it.until(({ answer }) => (answer?.parts.at(-1)?.text.length ?? 0) > 30, "words");
      it.kill();
      await until(() => it.pi.shape().at(-1) === "message:assistant", "it to go on");
      await it.over();
    },
  },
  {
    name: "room",
    about: "a step waits for room on the computer",
    goes: ["starting", "thinking", "writing", "working", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [wait({ ms: 300, waitsForRoom: 400 })], [{ say: "Done, it had to wait a bit." }]);
      await it.until(({ steps }) => Object.values(steps).some((step) => step.waitsForRoom), "the wait");
      await it.until(({ steps }) => Object.values(steps).some((step) => step.is === "runs" && !step.waitsForRoom), "its end");
      await it.over();
    },
  },
  {
    name: "picture",
    about: "a step gives a picture",
    goes: ["starting", "thinking", "writing", "working", "thinking", "saying", "closing", "-"],
    play: async (it) => {
      await it.ask("m1", [wait({ ms: 100, image: PIXEL })], [{ say: "Here it is, a very small one." }]);
      await it.over();
    },
  },
  {
    name: "by-hand",
    about: "its memory is organized because its person asked, without a turn",
    extensions: ["compact-ext.ts"],
    goes: [
      ...["starting", "thinking", "saying", "closing", "-"],
      ...["starting", "thinking", "saying", "closing", "-"],
      // The message is a command, which the agent takes without a turn.
      ...["starting", "-", "organizing", "-"],
    ],
    play: async (it) => {
      await it.send("m0", { type: "prompt", message: `${FILLER}\n${script([{ say: "Read, all of it, to the end." }])}` });
      await it.over();
      await it.send("m1", { type: "prompt", message: `${FILLER}\n${script([{ say: "Read again, the same as before." }])}` });
      await it.over();
      await it.send("c1", { type: "prompt", message: "/e2e-compact" });
      await until(() => it.pi.shape().includes("compaction:"), "the summary");
      await it.over();
    },
  },
];

export interface Played {
  readonly watch: TurnWatch;
  /** Every frame the app got, and what it then had to show. */
  readonly frames: readonly { readonly frame: ServerMessage; readonly facts: Facts }[];
  /** What is kept of it. */
  readonly stored: readonly unknown[];
}

/**
 * What `nows` has that is not in `goes` at that place: something the turn was not doing, or that it went back to. What was
 * over by the time it could be told is not told, as happens on a busy machine: how long a thing took says nothing.
 */
export function strayIn(nows: readonly string[], goes: readonly string[]): string | undefined {
  let at = 0;
  for (const [i, now] of nows.entries()) {
    const found = goes.indexOf(now, at);
    if (found < 0) return `${now} after ${nows.slice(0, i).join(", ") || "nothing"}`;
    at = found + 1;
  }
  return at === goes.length ? undefined : `${nows.at(-1)} at the end`;
}

/** Plays a scene, with an app that has the conversation open all the time. `first`: what is done to its server before. */
export async function playScene(scene: Scene, { first }: { readonly first?: (pi: RealPi) => void } = {}): Promise<Played> {
  const pi = await realPi(`turn-${scene.name}`, ["scripted-turn-ext.ts", ...(scene.extensions ?? [])], {
    ...(scene.askWaitMs ? { options: { askWaitMs: scene.askWaitMs } } : {}),
    hooks: (host, store) => ({
      dialog: async (row, method, payload) => (method === "ask_user" ? askUserDialog({ store, host }, row, (payload ?? {}) as never) : null),
    }),
  });
  if (scene.settings) {
    const folder = join(pi.store.conversation(pi.conv)!.cwd, ".pi");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "settings.json"), JSON.stringify(scene.settings));
  }
  first?.(pi);
  const fresh = () => pi.host.snapshot(pi.conv);
  const watch = new TurnWatch(fresh);
  const frames: { frame: ServerMessage; facts: Facts }[] = [];
  const hear = (frame: ServerMessage) => {
    const facts = watch.take(frame);
    frames.push({ frame: structuredClone(frame), facts });
  };
  hear(fresh());
  const unwatch = pi.host.watchConversation(pi.conv, hear);
  // As from an app: an answer gives way only to what its person wrote.
  const client: ClientContext = {
    deviceId: "scene-device",
    userId: pi.store.accounts.owner().id,
    role: "owner",
    deviceName: "Scene Mac",
    isLocal: true,
    platform: "macos",
    remoteAddress: "127.0.0.1",
    connectedAt: 0,
    lastActiveAt: 0,
  };
  const send = (key: string, command: Command) => pi.host.command(key, pi.conv, command, client);
  const turn = () => watch.view.turn;
  const player: Player = {
    pi,
    send,
    ask: (key, ...answers) => send(key, { type: "prompt", message: script(...answers) }),
    turn,
    until: (ready, what) => until(() => turn() !== undefined && ready(turn()!), what),
    over: () => until(() => !pi.host.isBusy(pi.conv) && !turn(), "the turn to end", 20_000),
    card: async () => {
      await until(() => turn()?.now.is === "asking", "the card");
      const now = turn()!.now;
      return now.is === "asking" ? now.callId : "";
    },
    kill: () => process.kill(pi.host.pgid(pi.conv)!, "SIGKILL"),
  };
  try {
    await scene.play(player);
    watch.reopened();
    return { watch, frames, stored: pi.store.entries(pi.conv, 500).map(({ entry }) => entry) };
  } finally {
    unwatch();
    await pi.close();
  }
}
