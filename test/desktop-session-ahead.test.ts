import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { GookoClient } from "../apps/desktop/src/client.ts";
import { askSessionAhead, sessionInfoQuery } from "../apps/desktop/src/views/conversation/useSessionInfo.ts";
import { settle } from "./react-root.ts";

const { QueryClient, QueryObserver } = createRequire(new URL("../apps/desktop/package.json", import.meta.url))("@tanstack/react-query");

test("a session asked about ahead of the click is asked again by its page, and one at work only by its page", async () => {
  const asked: string[] = [];
  const session = { kind: "session", setup: "ready", running: false };
  const client = {
    status: "connected",
    conversations: [
      { ...session, id: "quiet" },
      { ...session, id: "working", running: true },
    ],
    request: async (_method: string, { id }: { id: string }) => {
      asked.push(id);
      return {};
    },
  } as unknown as GookoClient;
  const queryClient = new QueryClient();
  const point = async (id: string) => {
    askSessionAhead(queryClient, client, id);
    await settle();
  };
  try {
    await point("quiet");
    await point("quiet");
    await point("working");
    assert.deepEqual(asked, ["quiet"]);
    // What happened between that answer and the click was told to nobody.
    const close = new QueryObserver(queryClient, sessionInfoQuery(client, "quiet")).subscribe(() => {});
    await settle();
    assert.deepEqual(asked, ["quiet", "quiet"]);
    close();
  } finally {
    queryClient.clear();
  }
});
