// The model of the demo: a stand-in for Anthropic's Messages API on this computer, so the demo needs no sign-in and
// sends nothing anywhere. A session that has `answers` (story.ts, scenes.ts) gets them one after the other; everything
// else gets one answer for all.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Answer, Story } from "./story.ts";

/** The header Pi sends with the conversation it runs (seed.ts, models.json). */
export const CONVERSATION_HEADER = "x-demo-conversation";
/** How long one summary takes: long enough to be seen. Tidying a conversation up in the middle of a turn asks for two. */
const SUMMARY_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Writes one answer; whether all of it arrived. */
async function stream(res: ServerResponse, model: unknown, { blocks, open, tokens = 900 }: Answer): Promise<boolean> {
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const usage = { input_tokens: tokens, output_tokens: 1 };
  send("message_start", {
    message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage },
  });
  for (const [index, block] of blocks.entries()) {
    if (res.closed) return false;
    if ("thinking" in block) {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: block.thinking } });
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: "demo" } });
    } else if ("text" in block) {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const text of block.text.match(/.{1,4}/gsu) ?? []) {
        if (res.closed) return false;
        send("content_block_delta", { index, delta: { type: "text_delta", text } });
        await sleep(25);
      }
    } else {
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${Date.now()}_${index}`, name: block.tool, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    }
    // Still writing: the session stays at work until the demo is closed.
    if (open && index === blocks.length - 1) {
      if (res.closed) return false;
      const beat = setInterval(() => send("ping", {}), 10_000);
      await new Promise((resolve) => res.once("close", resolve));
      clearInterval(beat);
      return false;
    }
    send("content_block_stop", { index });
  }
  const stop_reason = blocks.some((block) => "tool" in block) ? "tool_use" : "end_turn";
  send("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 40 } });
  send("message_stop", {});
  res.end();
  return !res.closed;
}

export interface DemoModel {
  readonly url: string;
  /** Gives the answers that are held back now; how many those were. */
  readonly next: () => number;
}

/** Starts it on `port` (0: any). */
export async function startModel(story: Story, port: number): Promise<DemoModel> {
  const scripts = new Map(
    story.sessions.map(({ id, answers = [] }) => [id, answers.map((answer) => ({ ...answer }) as { -readonly [K in keyof Answer]: Answer[K] })]),
  );
  const held = new Set<() => void>();

  const answer = async (res: ServerResponse, conversation: string, { model, tools }: { model?: unknown; tools?: readonly unknown[] }): Promise<void> => {
    const script = scripts.get(conversation);
    // Asked without tools it is not a turn, but a summary of the conversation.
    const now = tools?.length ? script?.[0] : undefined;
    if (!script || !now) {
      if (script && !tools?.length) await sleep(SUMMARY_MS);
      await stream(res, model, { blocks: [{ text: story.canned }] });
      return;
    }
    if (now.held) {
      await new Promise<void>((resolve) => {
        held.add(resolve);
        res.once("close", () => {
          held.delete(resolve);
          resolve();
        });
      });
      // Its server is gone: the next one asks for the same answer, and is to wait for it too.
      if (res.closed) return;
      now.held = false;
    }
    if (now.refused) {
      now.refused -= 1;
      res.writeHead(529, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
      return;
    }
    // One that was cut off on its way is asked for again.
    if ((await stream(res, model, now)) && script[0] === now) script.shift();
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end();
      const asked = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: unknown; tools?: readonly unknown[] };
      answer(res, String(req.headers[CONVERSATION_HEADER] ?? ""), asked).catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  server.unref();
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    next: () => {
      const waiting = [...held];
      held.clear();
      for (const go of waiting) go();
      return waiting.length;
    },
  };
}
