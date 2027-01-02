// The network between the demo's server and its apps, so that it can be cut while both go on.
import { connect, createServer, type Server, type Socket } from "node:net";

export interface Network {
  /** Ends every connection and refuses new ones. */
  readonly cut: () => Promise<void>;
  readonly restore: () => Promise<void>;
  readonly isCut: () => boolean;
}

/** Passes what comes to `port` on to `target`, both on this computer, as it is: the apps' TLS ends at the server. */
export async function startNetwork(port: number, target: number): Promise<Network> {
  const open = new Set<Socket>();
  let listener: Server | undefined;
  const restore = async () => {
    if (listener) return;
    const starting = createServer((app) => {
      const server = connect(target, "127.0.0.1");
      for (const [one, other] of [
        [app, server],
        [server, app],
      ] as const) {
        open.add(one);
        one.on("error", () => undefined); // It closes too.
        one.on("close", () => {
          open.delete(one);
          other.destroy();
        });
        one.pipe(other);
      }
    });
    await new Promise<void>((resolve, reject) => starting.once("error", reject).listen(port, "127.0.0.1", resolve));
    listener = starting;
  };
  await restore();
  return {
    restore,
    cut: async () => {
      const ending = listener;
      if (!ending) return;
      listener = undefined;
      const closed = new Promise((resolve) => ending.close(resolve));
      for (const socket of open) socket.destroy();
      await closed;
    },
    isCut: () => !listener,
  };
}
