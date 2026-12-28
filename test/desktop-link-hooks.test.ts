// A link or a notification that opens the desktop app before it has heard from its server (apps/desktop/src/linkHooks.ts):
// what it holds then are the lists of its last connection.
import assert from "node:assert/strict";
import test from "node:test";
import type { GookoClient } from "../apps/desktop/src/client.ts";
import { useNamedProject, usePendingSelect } from "../apps/desktop/src/linkHooks.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

function setup(start: object, use: (client: GookoClient, log: unknown[]) => void) {
  const log: unknown[] = [];
  const listeners = new Set<() => void>();
  const store = { status: "offline", conversations: [], projects: [], hostInfo: undefined, ...start };
  const client = Object.assign(store, {
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    consumeSelect: () => change({ pendingSelect: undefined }),
    hasConversation: async (id: string) => {
      log.push(`asked ${id}`);
      return false;
    },
  }) as unknown as GookoClient;
  const change = (patch: object) => {
    Object.assign(client, patch);
    for (const listener of listeners) listener();
  };
  const root = reactRoot();
  root.draw(
    createElement(() => {
      use(client, log);
      return null;
    }),
  );
  return {
    log,
    change: async (patch: object) => {
      change(patch);
      await settle();
    },
    unmount: root.unmount,
  };
}

test("a conversation asked for opens as soon as a list has it, also without a connection", async () => {
  const { log, change, unmount } = setup({ pendingSelect: "s_1" }, (client, log) =>
    usePendingSelect(client, { open: (id) => log.push(`open ${id}`), gone: () => log.push("gone") }),
  );
  await settle();
  assert.deepEqual(log, []);
  await change({ conversations: [{ id: "s_1" }] });
  assert.deepEqual(log, ["open s_1"]);
  await change({ pendingSelect: "s_2" });
  await change({ status: "connected" });
  assert.deepEqual(log.slice(1), ["asked s_2", "gone"]);
  unmount();
});

test("a link's project is called missing only once the server's own list lacks it", async () => {
  let find: ((name: string | undefined) => void) | undefined;
  const { log, change, unmount } = setup({ projects: [{ id: "p1", title: "Old" }] }, (client, log) => {
    find = useNamedProject(client, { found: ({ id }) => log.push(id), missing: () => log.push("missing") });
  });
  await settle();
  find?.("New app");
  await settle();
  assert.deepEqual(log, []);
  await change({ hostInfo: {}, projects: [{ id: "p2", title: "New App" }] });
  assert.deepEqual(log, ["p2"]);
  find?.("other");
  await settle();
  assert.deepEqual(log, ["p2", "missing"]);
  unmount();
});
