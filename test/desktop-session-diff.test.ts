import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { GookoClient, SessionDiffResponse } from "../apps/desktop/src/client.ts";
import { type SessionDiff, type SessionDiffOptions, useSessionDiff } from "../apps/desktop/src/views/session/useSessionDiff.ts";
import { QueryClient, QueryClientProvider } from "./react-query.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

interface Ask {
  readonly params: { readonly scope: string; readonly file?: string; readonly fileOnly?: boolean };
  answer(files: readonly string[], selectedFile?: string): Promise<void>;
  fail(): Promise<void>;
}

function Tab({ client, options, onDraw }: { client: GookoClient; options: SessionDiffOptions; onDraw: (shown: SessionDiff) => void }) {
  onDraw(useSessionDiff(client, options));
  return null;
}

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

/** The changes of a session as its tab has them, with the server's answers given by hand. */
function tab() {
  const asks: Ask[] = [];
  const client = {
    request: (_method: string, params: Ask["params"]) =>
      new Promise((resolve, reject) => {
        asks.push({
          params,
          answer: (files, selectedFile = params.file ?? files[0]) => {
            resolve({ scope: params.scope, files: files.map((path) => ({ path })), selectedFile, patch: `of ${selectedFile}` });
            return pause();
          },
          fail: () => {
            reject(new Error("offline"));
            return pause();
          },
        });
      }),
  } as unknown as GookoClient;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: "always" } } });
  let shown: SessionDiff;
  const onDraw = (next: SessionDiff) => {
    shown = next;
  };
  let options: SessionDiffOptions = { conversationId: "c1", scope: "working", setup: "ready", refreshTick: 1, loading: false, asking: false };
  const root = reactRoot();
  const draw = (next: Partial<SessionDiffOptions> = {}) => {
    options = { ...options, ...next };
    root.draw(createElement(QueryClientProvider, { client: queryClient, children: createElement(Tab, { client, options, onDraw }) }));
    return pause();
  };
  closing.push(() => {
    root.unmount();
    queryClient.clear();
  });
  return {
    asks,
    draw,
    /** The session is left, and opened again later. */
    reopen: async (next: Partial<SessionDiffOptions>) => {
      root.draw(createElement(QueryClientProvider, { client: queryClient, children: null }));
      await pause();
      await draw(next);
    },
    queryClient,
    now: () => shown,
    files: () => shown.diff?.files.map((file: SessionDiffResponse["files"][number]) => file.path),
  };
}

/** Query tells its observers in a timer. */
async function pause() {
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 2));
  await settle();
}

test("a file clicked while all the changes are being read asks for all of them again, and one clicked later only for itself", async () => {
  const { asks, draw, now, files } = tab();
  await draw();
  assert.equal(asks.length, 1, "the first read is one request");
  await asks[0]!.answer(["a", "b"]);
  await draw({ refreshTick: 2 });
  assert.equal(asks.length, 2);
  now().pickFile("b");
  await pause();
  assert.equal(now().selectedFile, "b");
  assert.deepEqual(asks[2]!.params, { id: "c1", scope: "working", file: "b" });
  // And the next click while that one is on its way.
  now().pickFile("a");
  await pause();
  assert.deepEqual(asks[3]!.params, { id: "c1", scope: "working", file: "a" });
  await asks[3]!.answer(["a", "b", "new"]);
  // The reads it took the place of come back late.
  await asks[1]!.answer(["a"]);
  await asks[2]!.answer(["b"]);
  assert.deepEqual(files(), ["a", "b", "new"]);
  assert.equal(now().selectedFile, "a");
  now().pickFile("new");
  await pause();
  assert.deepEqual(asks[4]!.params, { id: "c1", scope: "working", file: "new", fileOnly: true });
  // Gone meanwhile: the server picks another.
  await asks[4]!.answer(["a", "b"], "a");
  assert.equal(now().selectedFile, "a");
  assert.equal(asks.length, 5);
});

test("nothing is read before the first answer about the session, which may move the scope, and then it is read once", async () => {
  const { asks, draw } = tab();
  await draw({ refreshTick: 0, loading: true, asking: true });
  assert.equal(asks.length, 0);
  await draw({ refreshTick: 1, loading: false, asking: false, scope: "branch" });
  assert.deepEqual(
    asks.map((ask) => ask.params.scope),
    ["branch"],
  );
  await asks[0]!.fail();
  // Asked for by hand after a failure.
  await draw({ loading: true, asking: true });
  await draw({ loading: false, asking: false, refreshTick: 2 });
  assert.equal(asks.length, 2);
});

test("what changed while the first read was on its way is read", async () => {
  const { asks, draw, files } = tab();
  await draw({ asking: true });
  assert.equal(asks.length, 1, "nothing to show: it does not wait for the answer about the session");
  await draw({ asking: false, refreshTick: 2 });
  assert.equal(asks.length, 2);
  await asks[1]!.answer(["a", "new"]);
  await asks[0]!.answer(["a"]);
  assert.deepEqual(files(), ["a", "new"]);
});

test("a read that failed keeps what it showed and is done again with the connection, and an answer about the session that failed reads nothing", async () => {
  const { asks, draw, now, files, queryClient } = tab();
  await draw();
  await asks[0]!.answer(["a", "b"]);
  await draw({ asking: true });
  await draw({ asking: false });
  assert.equal(asks.length, 1);
  now().pickFile("b");
  await pause();
  await asks[1]!.fail();
  assert.deepEqual([now().error, now().selectedFile, files()], ["offline", "b", ["a", "b"]]);
  // What the app does when the connection is back (App.tsx).
  void queryClient.refetchQueries({ type: "active", predicate: (query: { state: { status: string } }) => query.state.status === "error" });
  await pause();
  assert.deepEqual(asks[2]!.params, { id: "c1", scope: "working", file: "b" });
  assert.equal(now().error, "", "no error beside a read under way");
  await asks[2]!.answer(["a", "b"]);
  assert.equal(now().diff?.patch, "of b");
  assert.equal(asks.length, 3);
});

test("each scope keeps its own answer and file, and an answer that comes late stays with the scope it was for", async () => {
  const { asks, draw, now, files } = tab();
  await draw();
  await asks[0]!.answer(["a", "b"]);
  now().pickFile("b");
  await pause();
  await draw({ scope: "branch" });
  assert.equal(now().diff, undefined);
  assert.deepEqual(asks[2]!.params, { id: "c1", scope: "branch" }, "asked for once, without the other's file");
  await asks[1]!.answer(["a", "b"]);
  assert.equal(now().diff, undefined);
  await asks[2]!.answer(["z"]);
  assert.deepEqual([files(), now().selectedFile], [["z"], "z"]);
  await draw({ scope: "working" });
  assert.deepEqual([files(), now().selectedFile], [["a", "b"], "b"], "shown at once");
  assert.deepEqual(asks[3]!.params, { id: "c1", scope: "working", file: "b" });
  assert.equal(asks.length, 4);
});

test("a scope whose last read failed is read once when it is chosen again, and after the answer about the session if that is asked for", async () => {
  const { asks, draw } = tab();
  await draw();
  await asks[0]!.answer(["a"]);
  await draw({ refreshTick: 2 });
  await asks[1]!.fail();
  await draw({ scope: "branch" });
  await asks[2]!.answer(["z"]);
  await draw({ scope: "working" });
  assert.equal(asks.length, 4);
  await asks[3]!.fail();
  await draw({ scope: "branch" });
  await asks[4]!.answer(["z"]);
  await draw({ scope: "working", asking: true });
  assert.equal(asks.length, 5, "it waits");
  await draw({ asking: false, refreshTick: 3 });
  assert.equal(asks.length, 6);
});

test("a session opened again does not start with the error it was left with", async () => {
  const { asks, draw, now, reopen } = tab();
  await draw();
  await asks[0]!.fail();
  assert.equal(now().error, "offline");
  await reopen({ loading: true, asking: true });
  assert.equal(now().error, "");
  await draw({ loading: false, asking: false });
  await asks[1]!.fail();
  assert.equal(now().error, "offline");
  assert.equal(asks.length, 2);
});
