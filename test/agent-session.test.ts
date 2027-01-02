// A conversation of an agent at its awkward moments (src/agent/session.ts): what the person or an extension sent is in
// the conversation or back with whoever sent it, whatever happens meanwhile.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StatementSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import type { Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { readRetryAfter } from "../src/agent/requests.ts";
import type { SentEntry } from "../src/agent/transcript.ts";
import { agentLab, type Reply } from "./fixtures/agent-lab.ts";
import { until, WAITS_FOR_GO } from "./helpers.ts";

const COMPACTS = { compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 60 } };
/** A request so long that the next one needs a compaction first. */
const FULL = 90_000;
const bash = (command: string) => ({ id: command, name: "bash", arguments: { command } });

const RETRIES = (baseDelayMs: number) => ({ retry: { enabled: true, maxRetries: 2, baseDelayMs } });
const BUSY = { error: "529 overloaded" };

/** A picture that takes a moment to be made smaller. */
function largePicture(width = 3000, height = 2000) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = deflateSync(Buffer.alloc((width * 3 + 1) * height), { level: 1 });
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
  return { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" };
}

test("a message stopped while it is prepared stays in the conversation", async () => {
  const preparing = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<void>();
  const lab = await agentLab({
    replies: [],
    extension: (pi) =>
      pi.on("before_agent_start", () => {
        preparing.resolve();
        return prepared.promise;
      }),
  });
  const sent = lab.send("hello");
  await preparing.promise;
  const stopped = lab.session.abort();
  prepared.resolve();
  await stopped;
  await sent.over;
  assert.equal(await sent.became, "started");
  assert.deepEqual(lab.said(), ["user: hello", "assistant: Request was aborted"]);
});

test("each message is stored with the id it was sent under, so two with the same words are told apart", async () => {
  const lab = await agentLab({ replies: [{ calls: [bash(WAITS_FOR_GO)] }] });
  const ids = (one: typeof lab) =>
    one.session.transcript
      .getEntries()
      .flatMap((entry: SentEntry | SessionEntry) => (entry.type === "message" && entry.message.role === "user" ? [(entry as SentEntry).sentAs] : []));
  const { over } = lab.send("go", { queue: { id: "k1", mode: "followUp" } });
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.send("ok", { queue: { id: "k2", mode: "steer" } }).became;
  await lab.send("ok", { queue: { id: "k3", mode: "followUp" } }).became;
  lab.go();
  await over;
  assert.deepEqual(ids(lab), ["k1", "k2", "k3"]);
  assert.deepEqual(ids(await agentLab({ replies: [], after: lab })), ["k1", "k2", "k3"], "the next agent of the conversation says the same");
});

test("steers are read together at the next step, each a message of its own; follow-ups wait for the end, one by one", async () => {
  const lab = await agentLab({ replies: [{ calls: [bash(WAITS_FOR_GO)] }] });
  const { over } = lab.send("go");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.send("later one").became;
  for (const id of ["one", "two", "three"]) await lab.send(id, { queue: { id, mode: "steer" } }).became;
  await lab.send("later two").became;
  lab.go();
  await over;
  const of = (request: number) =>
    lab.requests[request]!.flatMap(({ role, content }) =>
      role === "user" ? [typeof content === "string" ? content : (content[0] as { text: string }).text] : [],
    );
  assert.deepEqual(of(1), ["go", "one", "two", "three"]);
  assert.deepEqual(of(2).slice(4), ["later one"]);
  assert.deepEqual(of(3).slice(5), ["later two"]);
  assert.equal(lab.requests.length, 4);
});

test("what waits is to be read now if it was sent so or made so later; that is what a long command gives way to", async () => {
  const lab = await agentLab({ replies: [{ hangs: true }] });
  const { over } = lab.send("go");
  await until(() => lab.requests.length === 1);
  await lab.send("later").became;
  await lab.send("/compact", { queue: { id: "/compact", mode: "steer" } }).became;
  assert.equal(lab.session.isSteered, false, "nor is a /compact something to read");
  await lab.session.arrangeQueue([{ id: "later", mode: "steer" }]);
  assert.equal(lab.session.isSteered, true);
  await Promise.all([lab.session.stop(), over]);
});

test("a /compact between two steers is done between them", async () => {
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [bash(WAITS_FOR_GO)] }, { text: "read" }, { text: "summary" }],
  });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  for (const id of ["before", "/compact", "after"]) await lab.send(id, { queue: { id, mode: "steer", now: true } }).became;
  lab.go();
  await over;
  assert.equal(
    lab
      .said()
      .filter((line) => line.startsWith("assistant: "))
      .at(-2),
    "assistant: read",
    "the first is answered before the memory is organized",
  );
  assert.deepEqual(
    lab.said().filter((line) => line === "user: before" || line === "user: after" || line === "user: /compact"),
    ["user: before", "user: after"],
  );
  assert.equal(lab.session.pendingCount, 0);
  assert.equal(lab.events.filter((event) => event.type === "compaction_end" && event.result).length, 1);
});

test("a steer withdrawn as the one before it is stored leaves no message without an answer", async () => {
  const answer = Promise.withResolvers<{ text: string }>();
  const lab = await agentLab({
    replies: [answer.promise],
    extension: (pi) => pi.on("message_end", ({ message }) => void (JSON.stringify(message).includes("first of two") && void lab.session.clearQueue())),
  });
  const { over } = lab.send("go");
  await until(() => lab.requests.length === 1);
  for (const id of ["first of two", "second"]) await lab.send(id, { queue: { id, mode: "steer" } }).became;
  answer.resolve({ text: "done" });
  await over;
  assert.equal(lab.requests.length, 2);
  assert.equal(lab.said().at(-1), "assistant: ok");
});

test("steers of a process that died are read together by the next one", async () => {
  const died = await agentLab({ replies: [{ text: "hi" }, { hangs: true }] });
  await died.send("hello").over;
  void died.send("go").over;
  await until(() => died.requests.length === 2);
  for (const id of ["one", "two"]) await died.send(id, { queue: { id, mode: "steer" } }).became;
  const lab = await agentLab({ replies: [], after: died });
  await lab.session.goOn(Date.now(), () => undefined);
  assert.deepEqual(lab.said().slice(-3), ["user: one", "user: two", "assistant: ok"]);
  assert.equal(lab.requests.length, 1);
});

test("a queued message the model was about to get stays in the conversation when the run is stopped", async () => {
  const lab = await agentLab({ replies: [{ calls: [bash(WAITS_FOR_GO)] }] });
  const { over } = lab.send("go");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.send("wait", { queue: { id: "wait", mode: "steer" } }).became;
  const look = lab.send("look", { images: [largePicture()], queue: { id: "look", mode: "steer" } });
  assert.equal(await look.became, "queued");
  lab.go();
  // The first is in the conversation. The second is taken from the queue, and its picture is being made to fit.
  await until(() => lab.session.pendingCount === 0);
  assert.deepEqual(await lab.session.clearQueue(), []);
  await lab.session.abort();
  await over;
  const said = lab.said();
  assert.deepEqual(
    said.filter((line) => line.startsWith("user: ")).map((line) => line.replace(/\s*\[.*/s, "").trim()),
    ["user: go", "user: wait", "user: look"],
  );
  assert.equal(said.at(-1), "assistant: Request was aborted");
});

test("a queued message is answered when an extension stops the run during the compaction before it", async () => {
  let ctx: ExtensionContext | undefined;
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [bash(WAITS_FOR_GO)], tokens: FULL }, { hangs: true }],
    extension: (pi) =>
      pi.on("agent_start", (_event, given) => {
        ctx = given;
      }),
  });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  await lab.send("steer", { queue: { id: "steer", mode: "steer" } }).became;
  lab.go();
  await until(() => lab.session.isCompacting);
  ctx!.abort();
  await over;
  assert.deepEqual(lab.said().slice(-2), ["user: steer", "assistant: ok"]);
  assert.deepEqual(await lab.session.clearQueue(), []);
  assert.equal(lab.events.filter(({ type }) => type === "agent_settled").length, 2, "once for each message that began a run");
});

/** With a message that waits for the run an extension is about to end. */
async function endedByAnExtension(end: (ctx: ExtensionContext) => void) {
  let ctx: ExtensionContext | undefined;
  const lab = await agentLab({
    replies: [{ hangs: true }],
    extension: (pi) =>
      pi.on("agent_start", (_event, given) => {
        ctx = given;
      }),
  });
  const { over } = lab.send("first");
  await until(() => lab.requests.length === 1);
  return { lab, over, end: () => end(ctx!), settled: () => lab.events.filter((event) => event.type === "agent_settled") };
}

test("what waits is answered before the compaction an extension asks for in the middle of a run", async () => {
  const { lab, over, end, settled } = await endedByAnExtension((ctx) => ctx.compact());
  await lab.send("second").became;
  end();
  await over;
  assert.ok(lab.said().join().endsWith("user: second,assistant: ok"), lab.said().join());
  assert.equal(settled().length, 1);
});

test("a run an extension ended is told as broken off when only a compaction had waited for it", async () => {
  const { lab, over, end, settled } = await endedByAnExtension((ctx) => ctx.abort());
  await lab.send("/compact").became;
  end();
  await over;
  assert.deepEqual(settled(), [{ type: "agent_settled", aborted: true }]);
});

test("what waits is answered in the same run also when something fails in it", async () => {
  const answered = Promise.withResolvers<Reply>();
  const lab = await agentLab({ replies: () => (lab.requests.length === 1 ? answered.promise : { text: "ok" }) });
  const { over } = lab.send("first");
  await until(() => lab.requests.length === 1);
  const steps: string[] = [];
  const { push } = lab.events;
  // The word that the model has nothing more to do does not get through, and a message came just then.
  lab.events.push = (event) => {
    if (event.type !== "agent_end" || steps.length > 0) return push.call(lab.events, event);
    steps.push("failed");
    void lab.send("second").became.catch(() => undefined);
    throw new Error("nobody hears it");
  };
  answered.resolve({ text: "one" });
  await assert.rejects(over, /nobody hears it/);
  assert.ok(lab.said().join().endsWith("user: second,assistant: ok"), lab.said().join());
  assert.equal(lab.events.filter((event) => event.type === "agent_settled").length, 1);
});

test("a Stop after an extension ended the run keeps what waited from being answered", async () => {
  let ctx: ExtensionContext | undefined;
  const lab = await agentLab({
    replies: [{ hangs: true }],
    extension: (pi) =>
      pi.on("agent_start", (_event, given) => {
        ctx = given;
      }),
  });
  const { over } = lab.send("first");
  await until(() => lab.requests.length === 1);
  await lab.send("second").became;
  ctx!.abort();
  await Promise.all([lab.session.stop(), over]);
  assert.ok(!lab.said().includes("user: second"));
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "second", mode: "followUp" }]);
});

test("a Stop while an extension still looks at the message ends it before it begins", async () => {
  const looking = Promise.withResolvers<void>();
  const looked = Promise.withResolvers<undefined>();
  const lab = await agentLab({
    replies: [],
    extension: (pi) =>
      pi.on("input", () => {
        looking.resolve();
        return looked.promise;
      }),
  });
  const sent = lab.send("first");
  await looking.promise;
  // It is handed back with what waits, in the answer to the same question: nobody would know of it otherwise.
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "first", mode: "followUp" }]);
  const stopped = lab.session.stop();
  looked.resolve(undefined);
  await stopped;
  assert.equal(await sent.became, "stopped");
  await sent.over;
  assert.deepEqual(lab.said(), []);
  assert.equal(await lab.send("second").became, "started");
});

test("a message an extension queued stays when the person changes theirs", async () => {
  let api: ExtensionAPI | undefined;
  const lab = await agentLab({
    replies: [{ calls: [bash(WAITS_FOR_GO)] }],
    extension: (pi) => {
      api = pi;
    },
  });
  const { over } = lab.send("first");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  api!.sendUserMessage("from the extension", { deliverAs: "followUp" });
  await lab.send("mine").became;
  assert.deepEqual((await lab.session.arrangeQueue([{ id: "mine", mode: "steer" }])).withdrawn, []);
  lab.go();
  await over;
  assert.deepEqual(
    lab.said().filter((line) => line.startsWith("user")),
    ["user: first", "user: mine", "user: from the extension"],
  );
});

test("an extension's own system prompt is the one the model gets, for that run", async () => {
  let theirs: string | undefined = "Only say yes.";
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("before_agent_start", () => (theirs ? { systemPrompt: theirs } : undefined)) });
  await lab.send("first").over;
  theirs = undefined;
  await lab.send("second").over;
  const [forced, usual] = lab.requests.map((messages) => messages.filter(({ role }) => role === "system"));
  assert.deepEqual(
    forced!.map((message) => message.content),
    ["Only say yes."],
  );
  assert.ok(!usual!.some((message) => message.content === "Only say yes."));
});

test("a message that comes while the extensions hear of the end of a run is answered in it", async () => {
  const heard = Promise.withResolvers<void>();
  const lab = await agentLab({ replies: [{ text: "one" }, { text: "two" }], extension: (pi) => pi.on("agent_end", () => heard.promise) });
  const { over } = lab.send("first");
  await until(() => lab.events.some(({ type }) => type === "agent_end"));
  assert.equal(await lab.send("second").became, "queued");
  heard.resolve();
  await over;
  assert.deepEqual(lab.said(), ["user: first", "assistant: one", "user: second", "assistant: two"]);
  assert.equal(lab.session.pendingCount, 0);
});

test("a run is not called over while a message waits for it, whenever that came", async () => {
  // Called over first and begun again a moment later, the server took the conversation for idle: it could stop the
  // process, and the message with it, for another conversation that waits for room.
  for (let steps = 0; steps < 120; steps += 3) {
    const ending = Promise.withResolvers<void>();
    const lab = await agentLab({ replies: [{ text: "one" }, { text: "two" }], extension: (pi) => pi.on("agent_before_settle", () => ending.resolve()) });
    const { over } = lab.send("first");
    await ending.promise;
    for (let step = 0; step < steps; step += 1) await undefined;
    const late = lab.send("second");
    const became = await late.became;
    await Promise.all([over, late.over]);
    await until(() => lab.said().length === 4, `the answer to one sent ${steps} steps into the end`);
    assert.equal(lab.session.pendingCount, 0);
    // One that waited is answered in the run it waited for; any other began one of its own.
    assert.equal(lab.events.filter(({ type }) => type === "agent_settled").length, became === "queued" ? 1 : 2, `${steps} steps into the end, ${became}`);
  }
});

for (const how of ["stop", "close"] as const)
  test(`a ${how} as a run ends leaves what came just before where it waits`, async () => {
    let wasWaiting = 0;
    for (let steps = 0; steps < 120; steps += 3) {
      const ending = Promise.withResolvers<void>();
      const lab = await agentLab({ replies: [{ text: "one" }, { text: "two" }], extension: (pi) => pi.on("agent_before_settle", () => ending.resolve()) });
      const { over } = lab.send("first");
      await ending.promise;
      for (let step = 0; step < steps; step += 1) await undefined;
      const late = lab.send("second");
      await late.became;
      const waits = lab.session.pendingCount === 1;
      const ended = lab.session[how]();
      await Promise.all([over, late.over, ended]);
      if (!waits) continue;
      wasWaiting += 1;
      await sleep(20);
      assert.equal(lab.requests.length, 1);
      assert.equal(lab.session.pendingCount, 1);
    }
    assert.ok(wasWaiting > 0, "one of them came at that moment");
  });

test("a store that cannot be written any more is reported, not talked past", async (t) => {
  const lab = await agentLab({ replies: [] });
  await lab.send("first").over;
  t.mock.method(StatementSync.prototype, "run", () => {
    throw new Error("database or disk is full");
  });
  await lab.send("while the disk is full").over.catch(() => undefined);
  await until(() => lab.broken.length > 0);
});

test("a /compact sent while the agent works is done between two of its steps, and the model reads nothing of it", async () => {
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [bash(WAITS_FOR_GO)] }, { text: "summary" }, { text: "done" }],
  });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.said().includes("assistant: [toolCall]"));
  const sent = lab.send("/compact the numbers", { queue: { id: "c", mode: "steer" } });
  assert.equal(await sent.became, "queued");
  lab.go();
  await over;
  assert.equal(lab.requests.length, 4);
  assert.match(JSON.stringify(lab.requests[2]), /the numbers/, "what to keep in view goes with the request for a summary");
  assert.ok(!JSON.stringify(lab.requests[3]).includes("the numbers"));
  assert.equal(lab.said().at(-1), "assistant: done", "the work goes on");
  assert.equal(lab.events.filter((event) => event.type === "compaction_end" && event.result).length, 1);
});

test("a summary that fails in the middle of a run is not asked for again before each of its requests", async () => {
  let steps = 0;
  const lab = await agentLab({
    settings: COMPACTS,
    compactAt: () => 50_000,
    replies: () => {
      if (lab.session.isCompacting) return BUSY;
      steps += 1;
      if (steps === 1) return { text: "one ".repeat(300) };
      return steps < 5 ? { calls: [{ ...bash("true"), id: `call-${steps}` }], tokens: 60_000 } : { text: "done", tokens: 60_000 };
    },
  });
  const tried = () => lab.events.filter(({ type }) => type === "compaction_start").length;
  await lab.send("first").over;
  await lab.send("second").over;
  assert.equal(lab.said().at(-1), "assistant: done", "the work goes on");
  assert.equal(tried(), 1);
  // The next run may try again.
  steps = 3;
  await lab.send("third").over;
  assert.equal(tried(), 2);
});

test("a message comes in between the two halves of a Stop no more: it was handed back with the first", async () => {
  const looking = Promise.withResolvers<void>();
  const looked = Promise.withResolvers<undefined>();
  const lab = await agentLab({
    replies: [{ hangs: true }],
    extension: (pi) =>
      pi.on("input", ({ text }) => {
        if (text !== "second") return undefined;
        looking.resolve();
        return looked.promise;
      }),
  });
  const { over } = lab.send("first");
  await until(() => lab.requests.length === 1);
  const second = lab.send("second");
  await looking.promise;
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "second", mode: "followUp" }]);
  looked.resolve(undefined);
  assert.equal(await second.became, "stopped");
  assert.deepEqual(lab.session.waiting, []);
  await Promise.all([lab.session.stop(), over, second.over]);
  assert.ok(!lab.said().includes("user: second"));
});

test("a message that was refused is not handed back by a later Stop: its sender has it", async () => {
  const lab = await agentLab({
    replies: [],
    extension: (pi) => pi.on("input", () => Promise.resolve({ action: "transform" as const, text: "changed" })),
  });
  lab.session.choice.checkSignIn = () => Promise.reject(new Error("not signed in"));
  const { became, over } = lab.send("hello");
  await Promise.all([assert.rejects(became, /not signed in/), assert.rejects(over, /not signed in/)]);
  assert.deepEqual(await lab.session.clearQueue(), []);
});

test("a Stop hands back neither a command that runs nor a message that a turn is beginning with", async () => {
  const [running, done] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const preparing = Promise.withResolvers<void>();
  const lab = await agentLab({
    replies: [],
    extension: (pi) => {
      pi.registerCommand("tidy", {
        handler: async () => {
          running.resolve();
          await done.promise;
        },
      });
      pi.on("before_agent_start", () => preparing.resolve());
    },
  });
  const command = lab.send("/tidy");
  await running.promise;
  assert.deepEqual(await lab.session.clearQueue(), []);
  done.resolve();
  assert.equal(await command.became, "handled");
  const sent = lab.send("hello");
  await preparing.promise;
  assert.deepEqual(await lab.session.clearQueue(), []);
  await Promise.all([lab.session.stop(), sent.over]);
  assert.equal(lab.said()[0], "user: hello");
});

test("a /compact that waits is given back on Stop, as a message is", async () => {
  const lab = await agentLab({ settings: COMPACTS, replies: [{ text: "one ".repeat(300) }, { hangs: true }] });
  await lab.send("first").over;
  const { over } = lab.send("second");
  await until(() => lab.requests.length === 2);
  await lab.send("/compact").became;
  await Promise.all([lab.session.stop(), over]);
  assert.deepEqual(await lab.session.clearQueue(), [{ id: "/compact", mode: "followUp" }]);
  assert.ok(!lab.events.some((event) => event.type === "compaction_start"));
});

test("a compaction an extension asks for in vain harms nothing", async () => {
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("agent_settled", (_event, ctx) => ctx.compact()) });
  // An unhandled rejection would fail this test.
  await lab.send("short").over;
  await until(() => lab.events.some(({ type }) => type === "compaction_end"));
  await sleep(10);
});

test("of two compactions asked for at once the later one is done, and a Stop reaches it", async () => {
  const told: string[] = [];
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { text: "two ".repeat(300) }, { hangs: true }, { hangs: true }],
    extension: (pi) =>
      pi.on("agent_settled", (_event, ctx) => {
        if (lab.requests.length !== 2) return;
        for (const name of ["first", "second"]) ctx.compact({ onComplete: () => told.push(`${name} done`), onError: () => told.push(`${name} ended`) });
      }),
  });
  const compactions = () => lab.events.flatMap(({ type }) => (type.startsWith("compaction_") ? [type] : []));
  await lab.send("first ".repeat(100)).over;
  await lab.send("second ".repeat(100)).over;
  await until(() => compactions().length === 3);
  assert.deepEqual(compactions(), ["compaction_start", "compaction_end", "compaction_start"]);
  assert.ok(lab.session.isCompacting);
  await lab.session.stop();
  await until(() => told.length === 2);
  assert.deepEqual(told, ["first ended", "second ended"]);
  assert.equal(compactions().at(-1), "compaction_end");
  assert.ok(!lab.session.isCompacting);
});

test("only the compaction its person asked for is stored as asked: any other is a step of the turn it came in", async () => {
  const replies = [
    { text: "one ".repeat(300) },
    { text: "two ".repeat(300) },
    { text: "by hand" },
    { text: "three ".repeat(300) },
    { text: "by an extension" },
  ];
  const lab = await agentLab({ settings: COMPACTS, replies: [...replies, { text: "of a cut turn" }, { text: "spare" }] });
  await lab.send("first ".repeat(100)).over;
  await lab.send("second ".repeat(100)).over;
  await lab.send("/compact").over;
  await lab.send("third ".repeat(100)).over;
  await lab.session.compact();
  const asked = lab.session.transcript.getEntries().flatMap((entry) => (entry.type === "compaction" ? [(entry as { asked?: true }).asked] : []));
  assert.deepEqual(asked, [true, undefined]);
});

test("a run that is due a compaction waits for the one its person asked for, and makes no second one", async () => {
  let api: ExtensionAPI | undefined;
  const written = Promise.withResolvers<{ text: string }>();
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [
      { text: "one ".repeat(300) },
      { text: "two ".repeat(300), tokens: FULL },
      BUSY,
      written.promise,
      { text: "and of the cut turn" },
      { text: "third" },
    ],
    extension: (pi) => {
      api = pi;
    },
  });
  await lab.send("first ".repeat(100)).over;
  await lab.send("second ".repeat(100)).over;
  // The one that was due after that answer failed, so the next run is due one.
  const before = lab.events.length;
  const asked = lab.session.compact("only the numbers");
  await until(() => lab.session.isCompacting);
  api!.sendMessage({ customType: "news", content: "news", display: true }, { triggerTurn: true });
  await sleep(20);
  written.resolve({ text: "summary" });
  assert.match((await asked).summary, /summary/);
  await until(() => lab.said().includes("assistant: third"));
  assert.equal(lab.events.slice(before).filter(({ type }) => type === "compaction_start").length, 1);
});

test("a Stop during a compaction between two requests begins no other one", async () => {
  const lab = await agentLab({ settings: COMPACTS, replies: [{ text: "one ".repeat(300), tokens: FULL }, { hangs: true }, { hangs: true }] });
  lab.send("first ".repeat(100));
  assert.equal(await lab.send("second").became, "queued");
  await until(() => lab.session.isCompacting);
  await lab.session.clearQueue();
  lab.session.stop();
  await until(() => !lab.session.isStreaming);
  assert.equal(lab.events.filter(({ type }) => type === "compaction_start").length, 1);
});

test("a Stop also stops a compaction asked for during a turn whose tool is slow to let go", async () => {
  const letGo = Promise.withResolvers<void>();
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { calls: [{ id: "slow", name: "slow", arguments: {} }] }, { text: "summary" }],
    extension: (pi) =>
      pi.registerTool({
        ...{ name: "slow", label: "slow", description: "slow", parameters: { type: "object", properties: {} } as never },
        execute: async () => {
          await letGo.promise;
          return { content: [{ type: "text", text: "done" }], details: undefined };
        },
      }),
  });
  await lab.send("first ".repeat(100)).over;
  const { over } = lab.send("second");
  await until(() => lab.events.some(({ type }) => type === "tool_execution_start"));
  const asked = lab.session.compact().then(
    () => "compacted",
    (error) => String(error),
  );
  const stopped = lab.session.stop();
  letGo.resolve();
  await Promise.all([over, stopped]);
  assert.match(await asked, /cancelled/);
  assert.ok(!lab.events.some(({ type }) => type === "compaction_start"));
});

test("a cut-off answer whose recovery was stopped leaves no result without its call", async () => {
  const lab = await agentLab({
    settings: COMPACTS,
    replies: [{ text: "one ".repeat(300) }, { stop: "length", calls: [bash("ls")], tokens: FULL }, { hangs: true }, { text: "summary" }],
  });
  await lab.send("first ".repeat(100)).over;
  const { over } = lab.send("write the file");
  await until(() => lab.session.isCompacting);
  await lab.session.abort();
  await over;
  await lab.send("go on").over;
  const last = lab.requests.at(-1)!;
  const calls = last.flatMap((message) => (message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])) : []));
  const results = last.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : []));
  assert.deepEqual(results, calls);
});

test("an answer that failed is asked for again once the extensions are done with the failure", async () => {
  const heard: string[] = [];
  const lab = await agentLab({
    settings: RETRIES(1),
    replies: [BUSY, { text: "at last" }],
    extension: (pi) => {
      // Longer than the wait before the next try.
      pi.on("turn_end", async ({ outcome }) => {
        await sleep(50);
        heard.push(`turn ${outcome}`);
        return { entries: outcome === "error" ? [{ type: "custom_message", customType: "note", content: "said of the failure", display: false }] : [] };
      });
      pi.on("agent_start", () => void heard.push("start"));
      pi.on("agent_end", () => void heard.push("end"));
    },
  });
  await lab.send("hello").over;
  assert.deepEqual(heard, ["start", "turn error", "end", "start", "turn completed", "end"]);
  assert.match(JSON.stringify(lab.requests[1]), /said of the failure/, "what an extension adds goes with the next try");
  assert.ok(!lab.requests[1]!.some(({ role }) => role === "assistant"), "the model does not read its failed answer");
});

test("an agent that died while it waited to ask again does not ask when it is started", async () => {
  const lab = await agentLab({ settings: RETRIES(60_000), replies: [BUSY] });
  const { over } = lab.send("hello");
  await until(() => lab.live().retry !== undefined);
  await sleep(20);
  const next = await agentLab({ settings: RETRIES(1), replies: [], after: lab });
  await Promise.all([lab.session.stop(), over]);
  await sleep(300);
  assert.equal(next.requests.length, 0, "nobody is there who would see the answer");
  await next.send("still there?").over;
  assert.deepEqual(next.said(), ["user: hello", "assistant: 529 overloaded", "user: still there?", "assistant: ok"]);
});

test("a Stop during the wait before the next try ends it, and leaves nothing of it for the next message", async () => {
  const lab = await agentLab({ settings: RETRIES(60_000), replies: [BUSY] });
  const { over } = lab.send("hello");
  await until(() => lab.live().retry !== undefined);
  await Promise.all([lab.session.stop(), over]);
  assert.equal(lab.requests.length, 1);
  assert.deepEqual(lab.events.at(-1), { type: "agent_settled", aborted: true });
  lab.events.length = 0;
  await lab.send("and now?").over;
  assert.deepEqual(lab.said(), ["user: hello", "assistant: 529 overloaded", "user: and now?", "assistant: ok"]);
  assert.equal(lab.events.filter(({ type }) => type === "agent_start").length, 1);
});

test("a turn whose model is gone ends with a reason", async () => {
  const lab = await agentLab({ replies: [] });
  lab.services.modelRuntime.unregisterProvider("acme");
  await lab.send("hello").over;
  assert.match(lab.said().at(-1)!, /^assistant: .+/);
});

test("each message sent while a run settles gets its own answer", async (t) => {
  const lab = await agentLab({ replies: [], extension: (pi) => pi.on("agent_settled", () => sleep(50)) });
  const first = lab.send("first");
  await until(() => lab.events.some(({ type }) => type === "agent_end"));
  await sleep(10);
  const { modelRuntime } = lab.services;
  // Signed out for the second alone.
  t.mock.method(modelRuntime, "hasConfiguredAuth", () => false, { times: 1 });
  t.mock.method(modelRuntime, "checkAuth", async () => undefined, { times: 1 });
  const [second, third] = [lab.send("second"), lab.send("third")];
  await assert.rejects(second.became, /API key/);
  assert.equal(await third.became, "started");
  await Promise.all([first.over, third.over]);
  assert.deepEqual(lab.said(), ["user: first", "assistant: ok", "user: third", "assistant: ok"]);
});

test("an agent goes on with the turn the last one was killed in: what it ran is not run again, and the model is told", async () => {
  const first = await agentLab({ replies: [{ calls: [bash("echo ran >> count; sleep 30")] }] });
  const { over } = first.send("run it");
  const count = join(dirname(first.file), "work", "count");
  await until(() => existsSync(count));
  const next = await agentLab({ replies: [{ text: "It had run." }], after: first });
  await first.session.abort();
  await over;
  const goesOn: boolean[] = [];
  await next.session.goOn(1, (answer) => goesOn.push(answer));
  assert.deepEqual(goesOn, [true]);
  assert.equal(next.requests.length, 1);
  assert.equal(readFileSync(count, "utf8"), "ran\n");
  assert.equal(existsSync(join(dirname(next.file), "work", "count")), false, "nor by the next one");
  const asked = next.requests[0]!;
  assert.equal(asked.filter((message) => message.role === "toolResult" && message.isError).length, 1, "a call without a result would show as running");
  assert.match(JSON.stringify(asked.at(-1)), /did not stop you/);
  assert.equal(next.said().at(-1), "assistant: It had run.");
  // One more death after that: there is an answer, and nothing to go on with.
  const last = await agentLab({ replies: [], after: next });
  await last.session.goOn(2, (answer) => goesOn.push(answer));
  assert.deepEqual(goesOn, [true, false]);
  assert.equal(last.requests.length, 0);
});

test("a Stop as an agent takes a turn up ends it", async () => {
  const first = await agentLab({ replies: [{ calls: [bash("touch ran; sleep 30")] }] });
  const { over } = first.send("run it");
  await until(() => existsSync(join(first.cwd, "ran")));
  const next = await agentLab({ replies: [{ text: "Going on." }], after: first });
  await first.session.abort();
  await over;
  const goesOn = next.session.goOn(1, () => undefined);
  await next.session.stop();
  await goesOn;
  assert.equal(next.requests.length, 0);
});

test("an answer that was being written when the agent was killed is written anew", async () => {
  const first = await agentLab({ replies: [{ hangs: true }] });
  const { over } = first.send("tell me");
  await until(() => first.requests.length === 1);
  const next = await agentLab({ replies: [{ text: "Here." }], after: first });
  await first.session.abort();
  await over;
  await next.session.goOn(1, () => undefined);
  assert.equal(next.requests.length, 1);
  assert.equal(next.said().filter((line) => line === "user: tell me").length, 1);
  assert.equal(next.said().at(-1), "assistant: Here.");
});

test("a turn cut off because its agent is asked to end is not called over, so the next one goes on with it", async () => {
  const lab = await agentLab({ replies: [{ hangs: true }] });
  const { over } = lab.send("tell me");
  await until(() => lab.requests.length === 1);
  await lab.session.close();
  await over;
  assert.ok(!lab.events.some(({ type }) => type === "agent_settled"));
  const next = await agentLab({ replies: [{ text: "Here." }], after: lab });
  await next.session.goOn(1, () => undefined);
  assert.equal(next.said().at(-1), "assistant: Here.");
});

test("the wait a provider asks for is read in each way providers write it", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(readRetryAfter({ "retry-after": "2.5" }, now), 2_500);
  assert.equal(readRetryAfter({ "retry-after": "Thu, 01 Jan 2026 00:00:30 GMT" }, now), 30_000);
  assert.equal(readRetryAfter({ "retry-after": "60", "retry-after-ms": "300" }, now), 300);
  // A date gone by asks for no wait, and nonsense is no wait either: NaN would be no delay at all.
  assert.equal(readRetryAfter({ "retry-after": "Wed, 31 Dec 2025 23:59:00 GMT" }, now), 0);
  assert.equal(readRetryAfter({ "retry-after": "soon" }, now), undefined);
});

// An answer gives way to what its person writes meanwhile.
const text = (words: string) => ({ type: "text" as const, text: words });
const thought = { type: "thinking" as const, thinking: "Which of the two", thinkingSignature: "s1" };
const now = (id: string) => ({ queue: { id, mode: "steer" as const, now: true } });
const texts = (messages: readonly Message[] | undefined) =>
  (messages ?? []).flatMap(({ role, content }) =>
    role === "system" ? [] : [[role, typeof content === "string" ? content : content.map((part) => ("text" in part ? part.text : part.type)).join("|")]],
  );

test("a person's message is answered at once while the model thinks or prepares a call, and nothing of either stays", async () => {
  for (const soFar of [undefined, [thought], [thought, text("Let me look."), { type: "toolCall" as const, ...bash("echo no") }]]) {
    const lab = await agentLab({ replies: [{ hangs: true, ...(soFar ? { soFar } : {}) }, { text: "Blue it is." }] });
    const { over } = lab.send("paint it");
    await until(() => lab.requests.length === 1);
    await lab.send("in blue", now("in blue")).became;
    await over;
    const kept = soFar?.some((part) => part.type === "text") ? [["assistant", "Let me look."]] : [];
    const asked = texts(lab.requests[1]).filter(([role, words]) => role !== "assistant" || words);
    assert.deepEqual(asked, [["user", "paint it"], ...kept, ["user", "in blue"]]);
    const shown = lab.session.transcript.messages.flatMap((message) => (message.role === "assistant" ? message.content.map(({ type }) => type) : []));
    assert.deepEqual(shown, [...(kept.length > 0 ? ["thinking", "text"] : []), "text"], "the thought before the words that stay is still there to read");
    assert.equal(lab.said().at(-1), "assistant: Blue it is.");
    assert.equal(lab.events.filter(({ type }) => type === "agent_settled").length, 1, "one turn to its person");
  }
});

test("an answer given up before it began is written down when it was given up, not later by the time it was waited for", async () => {
  const lab = await agentLab({ replies: [{ hangs: true }, { text: "Blue it is." }] });
  const { over } = lab.send("paint it");
  await until(() => lab.requests.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await lab.send("in blue", now("in blue")).became;
  await over;
  const times = lab.session.transcript
    .getEntries()
    .flatMap((entry) => (entry.type === "message" && entry.message.role !== "system" ? [Date.parse(entry.timestamp)] : []));
  assert.equal(times.length, 4);
  assert.deepEqual(
    times,
    times.toSorted((a, b) => a - b),
    "each message after the one before it",
  );
});

test("an answer ends its sentence before it gives way, and keeps all that was shown of it", async () => {
  const cases: [string, readonly string[], string][] = [
    ["The search is slow because it sor", ["ts 0", ".", "5 million rows.", " Next I", " will"], "The search is slow because it sorts 0.5 million rows."],
    ["先看一下", ["现在的搜索", "。然后"], "先看一下现在的搜索。"],
    ["Done with the first.", [" Now"], "Done with the first."],
    ["Two things.\n\n**1", [".** Fix the bug", ".\n"], "Two things.\n\n**1.** Fix the bug."],
    ["Use a tool, e", [".g. ripgrep", ". Then"], "Use a tool, e.g. ripgrep."],
    ["```ts\nconst a = 1; // one. two", ["\nconst b"], "```ts\nconst a = 1; // one. two"],
  ];
  for (const [before, after, kept] of cases) {
    let write: ((words: string) => void) | undefined;
    const lab = await agentLab({ replies: [{ hangs: true, soFar: [text(before)], writes: (more) => (write = more) }] });
    const { over } = lab.send("go");
    await until(() => write !== undefined);
    await new Promise(setImmediate);
    await lab.send("wait", now("wait")).became;
    for (const words of after) {
      write!(words);
      await new Promise(setImmediate);
    }
    await over;
    assert.deepEqual(lab.said(), ["user: go", `assistant: ${kept}`, "user: wait", "assistant: ok"]);
  }
});

test("an answer that does not come to the end of its sentence trails off", async () => {
  const lab = await agentLab({ replies: [{ hangs: true, soFar: [text("It could be that the")] }] });
  const { over } = lab.send("go");
  await until(() => lab.live().answer !== undefined);
  await lab.send("wait", now("wait")).became;
  await over;
  assert.deepEqual(lab.said(), ["user: go", "assistant: It could be that the…", "user: wait", "assistant: ok"]);
});

test("an answer gives way to a message only when its person waits for it: not to an assistant's, one that is queued or a /compact", async () => {
  const lab = await agentLab({ replies: [{ hangs: true, soFar: [thought] }] });
  lab.send("go");
  await until(() => lab.requests.length === 1);
  await lab.send("a report", { queue: { id: "a report", mode: "steer" } }).became;
  await lab.send("later", { queue: { id: "later", mode: "followUp", now: true } }).became;
  await lab.send("/compact", now("/compact")).became;
  await sleep(50);
  assert.equal(lab.requests.length, 1);
  // Sent now after all.
  await lab.session.arrangeQueue([
    { id: "a report", mode: "steer" },
    { id: "later", mode: "steer" },
  ]);
  await until(() => lab.said().includes("user: later"));
  await lab.session.close();
});

test("a message that waited when the last process died is sent now as any other", async () => {
  const died = await agentLab({ replies: [{ text: "hi" }, { hangs: true }] });
  await died.send("hello").over;
  void died.send("go").over;
  await until(() => died.requests.length === 2);
  await died.send("later", { queue: { id: "later", mode: "followUp", now: true } }).became;
  const lab = await agentLab({ replies: [{ hangs: true, soFar: [thought] }], after: died });
  const over = lab.session.goOn(Date.now(), () => undefined);
  await until(() => lab.requests.length === 1);
  await lab.session.arrangeQueue([{ id: "later", mode: "steer" }]);
  await over;
  assert.deepEqual(lab.said().slice(-2), ["user: later", "assistant: ok"]);
});

test("a message taken back once the answer has given way does not end the work, but a Stop that empties the queue does", async () => {
  for (const stops of [false, true]) {
    const takeBack = () => (stops ? lab.session.clearQueue() : lab.session.arrangeQueue([]));
    const lab = await agentLab({
      replies: [{ hangs: true, soFar: [thought] }],
      extension: (pi) => pi.on("message_end", async ({ message }) => void (message.role === "assistant" && (await takeBack()))),
    });
    const { over } = lab.send("go");
    await until(() => lab.requests.length === 1);
    await lab.send("wait", now("wait")).became;
    await over;
    if (stops) assert.equal(lab.requests.length, 1);
    else {
      assert.match(texts(lab.requests[1]).at(-1)![1]!, /taken back/);
      assert.equal(lab.said().at(-1), "assistant: ok");
    }
  }
});

test("a message taken back while the answer ends its sentence for it leaves the answer whole", async () => {
  let write: ((words: string) => void) | undefined;
  const lab = await agentLab({ replies: [{ hangs: true, soFar: [text("The search is slow")], writes: (more) => (write = more) }] });
  const { over } = lab.send("go");
  await until(() => lab.live().answer !== undefined);
  await lab.send("wait", now("wait")).became;
  await lab.session.arrangeQueue([]);
  write!(" because it sorts. Next");
  // Longer than an answer has to end its sentence.
  await sleep(1_700);
  write!(" I add an index.");
  await new Promise(setImmediate);
  assert.equal(lab.requests.length, 1);
  await lab.send("and now", now("and now")).became;
  await over;
  assert.deepEqual(lab.said(), ["user: go", "assistant: The search is slow because it sorts. Next I add an index.", "user: and now", "assistant: ok"]);
});

test("a turn whose agent died after its answer gave way goes on: with the message, or without it when that was taken back", async () => {
  for (const takenBack of [false, true]) {
    const died = await agentLab({
      replies: [{ hangs: true, soFar: [text("Let me look.")] }],
      extension: (pi) => pi.on("turn_end", () => new Promise<never>(() => {})),
    });
    void died.send("go").over;
    await until(() => died.live().answer !== undefined);
    await died.send("wait", now("wait")).became;
    await until(() => died.said().includes("assistant: Let me look."));
    if (takenBack) await died.session.arrangeQueue([]);
    const lab = await agentLab({ replies: [], after: died });
    let goesOn: boolean | undefined;
    await lab.session.goOn(1, (does) => (goesOn = does));
    assert.equal(goesOn, true);
    assert.equal(lab.requests.length, 1);
    assert.match(texts(lab.requests[0]).at(-1)![1]!, takenBack ? /go on from where you were/ : /^wait$/);
    assert.equal(lab.said().at(-1), "assistant: ok");
  }
});
