// Property-based tests for desktop pure state modules: historyMerge, clientLive, and commands.
import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { diffRevisions } from "@earendil-works/chord/delta";
import { takeTurn } from "../apps/desktop/src/clientLive.ts";
import type { CommandResult, ConversationView } from "../apps/desktop/src/clientTypes.ts";
import { Commands } from "../apps/desktop/src/commands.ts";
import { mergeSnapshotEntries } from "../apps/desktop/src/historyMerge.ts";
import type { ProjectedEntry } from "../src/protocol.ts";
import type { LiveTurn } from "../src/shared/live-turn.ts";

Object.assign(globalThis, { localStorage: { getItem: () => "en" } });

const makeEntry = (seq: number): ProjectedEntry => ({
  seq,
  id: `e-${seq}`,
  kind: "user",
  text: `m-${seq}`,
});

const emptyView = (): ConversationView => ({
  loaded: true,
  entries: [],
  total: 0,
  state: { running: true, streaming: true },
  unsent: [],
  loadingHistory: false,
});

const turnOf = (text: string): LiveTurn => ({
  id: "e-1",
  clock: { since: 1 },
  now: { is: "saying", part: "1:0", since: 1 },
  answer: { at: 1, parts: [{ type: "text", id: "1:0", text }] },
  steps: {},
});

propTest(
  "mergeSnapshotEntries keeps strictly increasing unique seqs and only preserves older entries on matching overlapping epoch",
  property(
    gen.int(1, 8),
    gen.int(1, 6),
    gen.int(0, 6),
    gen.int(1, 3),
    gen.int(1, 3),
    gen.bool(),
    (prevStart, prevLen, offset, prevEpoch, nextEpoch, prevLoaded) => {
      const prevEntries = Array.from({ length: prevLen }, (_, i) => makeEntry(prevStart + i));
      const snapStart = prevStart + offset;
      const snapEntries = Array.from({ length: 4 }, (_, i) => makeEntry(snapStart + i));
      const merged = mergeSnapshotEntries({ loaded: prevLoaded, epoch: prevEpoch, entries: prevEntries }, { epoch: nextEpoch, entries: snapEntries });
      const seqs = merged.map((e) => e.seq);

      assert.equal(new Set(seqs).size, seqs.length, `duplicate seqs: ${seqs.join(",")}`);
      for (let i = 1; i < seqs.length; i += 1) {
        assert.ok(seqs[i]! > seqs[i - 1]!, `unsorted seqs: ${seqs.join(",")}`);
      }
      const overlaps = prevEntries.some((e) => e.seq === snapEntries[0]!.seq);
      if (prevLoaded && prevEpoch === nextEpoch && overlaps && offset > 0) {
        assert.equal(seqs[0], prevStart);
      } else {
        assert.deepEqual(
          seqs,
          snapEntries.map((e) => e.seq),
        );
      }
    },
  ),
);

propTest(
  "takeTurn has what the server has after every frame, whatever was written and stored in it, and no entry twice",
  property(
    gen.array(
      gen.record({
        text: gen.string({ minLength: 1, maxLength: 16, charset: "unicode" }),
        does: gen.constantFrom("writes", "writes anew", "stores", "stores again", "ends"),
      }),
      { minLength: 1, maxLength: 24 },
    ),
    (moves) => {
      let view: ConversationView = { ...emptyView(), entries: [makeEntry(1)], total: 1 };
      let server: LiveTurn | undefined;
      const stored = [makeEntry(1)];
      for (const { text, does } of moves) {
        const before = server;
        const entries: ProjectedEntry[] = [];
        const written = server?.answer?.parts[0]?.text ?? "";
        if (does === "writes") server = turnOf(written + text);
        else if (does === "writes anew") server = turnOf(text);
        else if (does === "ends") server = undefined;
        else {
          const seq = does === "stores" ? stored.length + 1 : stored.length;
          entries.push({ ...makeEntry(seq), ...(does === "stores again" ? { text } : {}) } as ProjectedEntry);
          stored[seq - 1] = entries[0]!;
          if (server) server = { id: server.id!, clock: server.clock, now: { is: "thinking", since: 2 }, steps: {} };
        }
        const ops = diffRevisions((before ?? null) as never, (server ?? null) as never);
        view = takeTurn(view, { t: "turn", conversation: "c", epoch: 1, seq: 1, now: 0, ops, ...(entries.length > 0 ? { entries } : {}) } as never);
        assert.deepEqual(view.turn, server);
        assert.deepEqual(view.entries, stored);
        assert.equal(view.total, stored.length);
      }
    },
  ),
);

propTest(
  "whatever the connection does, the server takes each message once and in order, and every one of them is answered",
  property(gen.array(gen.constantFrom("send", "lose what is said", "lose the answers", "drop", "connect"), { maxLength: 24 }), async (steps) => {
    const line = { up: true, arrives: true, answers: true };
    const taken: string[] = [];
    const results: Promise<CommandResult>[] = [];
    const commands: Commands = new Commands(
      async (message) => {
        if (!line.up || message.t !== "command") return false;
        if (!line.arrives) return true;
        const again = taken.includes(message.key);
        if (!again) taken.push(message.key);
        if (line.answers) queueMicrotask(() => commands.ack({ t: "ack", key: message.key, status: again ? "duplicate" : "accepted" }));
        return true;
      },
      async (_conversation, key) => ({ received: taken.includes(key) }),
    );
    const connect = () => {
      Object.assign(line, { up: true, arrives: true, answers: true });
      commands.connected();
    };
    connect();
    const sent: string[] = [];
    for (const step of [...steps, "drop", "connect"]) {
      if (step === "send" && line.up) {
        sent.push(`k${sent.length}`);
        results.push(commands.send("c", { type: "prompt", message: "hi" }, sent.at(-1)!));
      } else if (step === "lose what is said") line.arrives = false;
      else if (step === "lose the answers") line.answers = false;
      else if (step === "drop") {
        line.up = false;
        commands.disconnected(false);
      } else if (step === "connect" && !line.up) connect();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok((await Promise.all(results)).every(({ status }) => status === "accepted" || status === "duplicate"));
    assert.deepEqual(taken, sent);
  }),
);
