// Why a file could not be sent, in words for the person (apps/desktop/electron/file-upload.ts).
import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import test from "node:test";
import { uploadBinaryPinned } from "../apps/desktop/electron/file-upload.ts";
import { say } from "../apps/desktop/electron/main-text.ts";
import { destroyPinnedAgents } from "../apps/desktop/electron/pinned-https.ts";

const file = { conversation: "main", name: "a.txt", bytes: Buffer.from("a") };
const at = (port: number) => ({ baseUrl: `https://127.0.0.1:${port}`, fp: "00", token: "t" });

test("a file sent without a server, or cut off on the way, says so and not the network's own words", async (ctx) => {
  ctx.after(() => destroyPinnedAgents());
  const server = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await assert.rejects(uploadBinaryPinned(at(port), file), { message: say("transferCut") });
  server.close();
  await once(server, "close");
  await assert.rejects(uploadBinaryPinned(at(port), file), { message: say("notConnected") });
  await assert.rejects(uploadBinaryPinned(undefined, file), { message: say("notConnected") });
});
