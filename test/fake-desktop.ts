// A desktop client without the app around it, for tests of what it makes of the server's messages.
import type test from "node:test";
import type { ConnectionStatus } from "../apps/desktop/src/client.ts";
import type { ClientMessage, Dock, ServerMessage } from "../src/protocol.ts";

/** Nothing waits and nothing is asked. */
export const NO_DOCK: Dock = { queue: [], handoff: [], notes: [], attention: [], notices: [] };

/** A desktop client on a fake bridge: `send` sees what it sends, `onMessage`/`onStatus` play the server. */
export async function fakeClient(
  ctx: test.TestContext,
  send: (message: ClientMessage, reply: (message: ServerMessage) => void) => void,
  bridgeExtra: Record<string, unknown> = {},
) {
  const bridge: { onStatus: (status: ConnectionStatus, isLocal?: boolean) => void; onMessage: (message: ServerMessage) => void } = {
    onStatus: () => {},
    onMessage: () => {},
  };
  const globals = {
    document: { documentElement: { dataset: {} } },
    localStorage: { getItem: () => "en" },
    window: {
      addEventListener() {},
      gooko: {
        state: async () => undefined,
        onStatus: (listener: (status: ConnectionStatus, isLocal?: boolean) => void) => {
          bridge.onStatus = listener;
          return () => undefined;
        },
        onMessage: (listener: (message: ServerMessage) => void) => {
          bridge.onMessage = listener;
          return () => undefined;
        },
        send: async (message: ClientMessage) => {
          send(message, (reply) => queueMicrotask(() => bridge.onMessage(reply)));
          return true;
        },
        ...bridgeExtra,
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    ctx.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const { GookoClient } = await import("../apps/desktop/src/client.ts");
  const client = new GookoClient();
  ctx.after(() => client.dispose());
  return { client, bridge };
}
