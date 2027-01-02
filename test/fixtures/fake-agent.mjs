// A scripted stand-in for the agent's process (test/host-runtime.test.ts): what src/agent/channel.ts says, no model. The prompt text
// says what the run does: "hold" keeps it running until abort, "crash" exits mid-run, "hang" keeps it running and never answers Stop,
// "linger" keeps it running and ends 400 ms after Stop, as with a tool slow to let go ("linger forever": never),
// "die on stop" keeps it running and exits when Stop asks for the queue,
// "compact" is followed by a compaction like the long-term memory's (no prompt is taken until it ends; "compact forever":
// one that ends only when aborted), "refuse" is refused (as a missing API key would be), "at once" has the answer to
// the prompt and the whole run leave in one write, as a run that ends at once is read. A "slow to queue" sent mid-run is
// in the queue at once and answered 300 ms later (one "read at once" too, which has left the queue and is in the conversation by then; one
// "read and lost" has left it and is stored nowhere, as its agent dies on answering or on being stopped); one "busy when it comes" keeps it from reading anything for 200 ms;
// one "as it ends" comes too late for that run, and begins the next after a compaction. As the real one, it names in its answer
// to clear_queue also the message that it was handed and has no place for yet: one "slow to place" waits for its place for
// 300 ms, one "refused late" is refused then, and one the compaction keeps out has none either. One "slow to start" begins
// its run at once, is stored 300 ms later and answered then.
// FAKE_AGENT_QUEUE_MS: how long any other one is answered after it is in the queue.
// FAKE_AGENT_QUEUE_FILE: where the messages that wait are kept for the next one, as the real one keeps them.
// It keeps nothing else of the turn an earlier one died in: FAKE_AGENT_GO_ON says what going on with it does ("answer", the
// default; "hold"; "crash"; "nothing left"; "late start": the first dies as it begins, and is read to begin after that).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

// The models it can use, read once at start like the real one's snapshot (FAKE_AGENT_MODELS_FILE: a JSON list; FAKE_AGENT_MODELS_MS: how long it takes to say them; FAKE_AGENT_SET_MODEL_MS: to take one).
const models = process.env.FAKE_AGENT_MODELS_FILE ? JSON.parse(readFileSync(process.env.FAKE_AGENT_MODELS_FILE, "utf8")) : [{ provider: "test", id: "mock" }];

const entries = [];
let streaming = false;
let hung = false;
let linger = 0;
let dies = false;
let diesWhenStopped = false;
let compacting = false;
let compactionTimer;
/** Handed over, and neither waiting nor begun with. */
let coming;
let stops = 0;
// What it says of its turn, and how often it has (`turn_state`).
let runs = 0;
let said = 0;
const say = (live) => write({ type: "turn_state", run: runs, n: ++said, ops: [["r", { run: runs, ...live }]], upTo: entries.at(-1)?.id });
const startCompaction = () => {
  compacting = true;
  say({ organizing: "manual" });
  write({ type: "compaction_start", reason: "manual" });
};
const endCompaction = (aborted) => {
  clearTimeout(compactionTimer);
  compacting = false;
  say({});
  write({ type: "compaction_end", reason: "manual", aborted, willRetry: false });
};
let next = 0;
const queueFile = process.env.FAKE_AGENT_QUEUE_FILE;
const queue = queueFile && existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")) : [];
// Whole or not at all: this process is killed at any moment, and the next one reads the file.
const keepQueue = () => {
  if (!queueFile) return;
  writeFileSync(`${queueFile}.tmp`, JSON.stringify(queue));
  renameSync(`${queueFile}.tmp`, queueFile);
};
const waiting = () => queue.map(({ id, mode }) => ({ id, mode }));
// Lines held back to leave in one write ("at once").
let held;
const write = (record) => {
  const line = `${JSON.stringify(record)}\n`;
  if (held) held.push(line);
  else process.stdout.write(line);
};
const entry = (role, text, sentAs) => {
  const id = `e${++next}`;
  entries.push({
    type: "message",
    id,
    parentId: entries.at(-1)?.id ?? null,
    timestamp: new Date().toISOString(),
    ...(sentAs ? { sentAs } : {}),
    message: { role, content: [{ type: "text", text }] },
  });
  write({ type: "message_end", message: { role } });
};
const settle = (aborted = false) => {
  streaming = false;
  if (queue.splice(0).length > 0) write({ type: "queue_update", waiting: [] });
  keepQueue();
  write({ type: "agent_end", messages: [] });
  write({ type: "agent_settled", aborted });
};
const run = (message, role = "user", sentAs) => {
  streaming = true;
  runs += 1;
  say({ at: "answering" });
  write({ type: "agent_start" });
  entry(role, message, sentAs);
  if (message.includes("crash")) return setTimeout(() => process.exit(1), 20);
  if (message.includes("hang")) {
    hung = true;
    return;
  }
  if (message.includes("linger")) {
    linger = message.includes("forever") ? Infinity : 400;
    return;
  }
  if (message.includes("die on stop")) dies = true;
  if (message.includes("hold") || dies) return;
  entry("assistant", `echo ${message}`);
  settle();
  if (message.includes("compact")) {
    startCompaction();
    if (!message.includes("forever")) compactionTimer = setTimeout(() => endCompaction(false), 300);
  }
};

// How long it takes to say how it is (a slow start).
const slow = Number(process.env.FAKE_AGENT_STATE_MS ?? 0);

function handle(command) {
  if (hung && (command.type === "clear_queue" || command.type === "abort")) return;
  const reply = (data) => write({ type: "response", id: command.id, data });
  const refuse = (error) => write({ type: "response", id: command.id, error });
  switch (command.type) {
    case "get_state": {
      const state = {
        model: { provider: "test", id: "mock" },
        thinkingLevel: "off",
        isStreaming: streaming,
        isCompacting: compacting,
        waiting: queue,
        sessionFile: undefined,
      };
      return slow ? setTimeout(() => reply(state), slow) : reply(state);
    }
    case "set_model":
      return setTimeout(() => reply(), Number(process.env.FAKE_AGENT_SET_MODEL_MS ?? 0));
    case "get_entries": {
      const at = command.since ? entries.findIndex((e) => e.id === command.since) : -1;
      return reply({ entries: entries.slice(at + 1), said, upTo: entries.at(-1)?.id });
    }
    case "prompt": {
      if (command.message.startsWith("/")) return reply({ disposition: "handled" });
      coming = command.queue && { id: command.queue.id, mode: command.queue.mode };
      if (compacting) return reply({ disposition: "compacting" });
      if (/slow to place|refused late/.test(command.message) && !command.placed) {
        const before = stops;
        return setTimeout(() => {
          if (command.message.includes("refused late")) return refuse("No API key");
          if (before !== stops) return reply({ disposition: "stopped" });
          handle({ ...command, placed: true });
        }, 300);
      }
      coming = undefined;
      if (command.message.includes("refuse")) return refuse("No API key");
      if (!streaming && command.message.includes("slow to start")) {
        streaming = true;
        return setTimeout(() => {
          const isOver = !streaming;
          reply({ disposition: "started" });
          run(`${command.message}, hold`, "user", command.queue?.id);
          if (isOver) settle(true);
        }, 300);
      }
      if (!streaming) {
        if (command.message.includes("at once")) held = [];
        reply({ disposition: "started" });
        run(command.message, "user", command.queue?.id);
        if (held) {
          const lines = held.join("");
          held = undefined;
          process.stdout.write(lines);
        }
        return;
      }
      if (command.message.includes("busy when it comes")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      queue.push(command.queue);
      keepQueue();
      write({ type: "queue_update", waiting: waiting() });
      if (/read (at once|and lost)/.test(command.message)) {
        const { id } = queue.pop();
        keepQueue();
        write({ type: "queue_update", waiting: waiting(), taken: id });
        if (command.message.includes("and lost")) {
          diesWhenStopped = true;
          return setTimeout(() => {
            reply({ disposition: "queued" });
            process.exit(1);
          }, 300);
        }
        entry("user", command.message, id);
      }
      if (command.message.includes("as it ends")) {
        // As the agent has it: no `agent_settled` while a message waits. The run goes on with it.
        reply({ disposition: "queued" });
        write({ type: "agent_end", messages: [] });
        const { id } = queue.pop();
        keepQueue();
        write({ type: "queue_update", waiting: waiting(), taken: id });
        startCompaction();
        return setTimeout(() => {
          endCompaction(false);
          run(command.message, "user", id);
        }, 300);
      }
      const answers = /slow to queue|read at once/.test(command.message) ? 300 : Number(process.env.FAKE_AGENT_QUEUE_MS ?? 0);
      return answers ? setTimeout(() => reply({ disposition: "queued" }), answers) : reply({ disposition: "queued" });
    }
    case "go_on": {
      const does = process.env.FAKE_AGENT_GO_ON ?? "answer";
      if (does === "nothing left") return reply({ goesOn: false });
      if (does === "late start" && command.time === 1) {
        // Whoever holds its stdout writes after it is gone.
        spawn("sh", ["-c", `sleep 0.1; echo '{"type":"agent_start"}'`], { detached: true, stdio: ["ignore", "inherit", "ignore"] });
        return process.exit(1);
      }
      reply({ goesOn: true });
      next = command.time * 1000; // its entries are new ones
      return run(`go on ${command.time}: ${does}`, "custom");
    }
    case "clear_queue": {
      if (dies) process.exit(1);
      stops += 1;
      const withdrawn = [...waiting(), ...(coming ? [coming] : [])];
      coming = undefined;
      queue.length = 0;
      keepQueue();
      return reply({ withdrawn });
    }
    case "arrange_queue": {
      const order = command.order.flatMap((place) => queue.filter(({ id }) => id === place.id).map((item) => ({ ...item, ...place })));
      const withdrawn = waiting().filter(({ id }) => !order.some((item) => item.id === id));
      queue.splice(0, queue.length, ...order);
      keepQueue();
      return reply({ waiting: waiting(), withdrawn });
    }
    case "abort":
      if (diesWhenStopped) return process.exit(1);
      // Stop ends a compaction too.
      if (compacting) endCompaction(true);
      if (streaming && linger === Infinity) return;
      if (streaming && linger)
        return setTimeout(() => {
          if (streaming) settle(true);
          reply();
        }, linger);
      if (streaming) settle(true);
      return reply();
    case "get_models":
      return setTimeout(() => reply({ models }), Number(process.env.FAKE_AGENT_MODELS_MS ?? 0));
    default:
      return reply();
  }
}

const decoder = new StringDecoder("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += decoder.write(chunk);
  for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
