import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { it } from "node:test";
import { freePorts } from "../scripts/demo/control.ts";
import { startNetwork } from "../scripts/demo/network.ts";

it("an app loses the demo's server while the network is cut, and the server goes on and is there again after", async (t) => {
  const [port, target] = (await freePorts(2)) as [number, number];
  const seen: Socket[] = [];
  const server = createServer((socket) => {
    seen.push(socket);
    socket.on("error", () => undefined);
    socket.on("data", (data) => socket.write(`answer to ${data}`));
  });
  await new Promise<void>((resolve) => server.listen(target, "127.0.0.1", resolve));
  const network = await startNetwork(port, target);
  t.after(async () => {
    await network.cut();
    server.close();
  });
  const ask = async (words: string) => {
    const app = connect(port, "127.0.0.1");
    app.write(words);
    const [data] = (await once(app, "data")) as [Buffer];
    return { app, said: String(data) };
  };

  const { app, said } = await ask("one");
  assert.equal(said, "answer to one");
  const gone = Promise.all([once(app, "close"), once(seen[0]!, "close")]);
  await network.cut();
  await gone;
  assert.equal(network.isCut(), true);
  await assert.rejects(ask("two"), /ECONNREFUSED/);
  assert.equal(server.listening, true);

  // Somebody else has the port for a moment: it is still cut, and can be restored later.
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
  await assert.rejects(network.restore(), /EADDRINUSE/);
  assert.equal(network.isCut(), true);
  await new Promise((resolve) => other.close(resolve));

  await network.restore();
  const again = await ask("three");
  assert.equal(again.said, "answer to three");
  again.app.destroy();
});
