import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { GookoClient } from "../apps/desktop/src/client.ts";
import { type ModelLoginFlow, useModelLogin } from "../apps/desktop/src/views/settings/useModelLogin.ts";
import { useSetupPoll } from "../apps/desktop/src/views/setup/useSetupPoll.ts";
import type { ModelLoginView, ModelProvider } from "../src/model-auth/types.ts";
import { focusManager, QueryClient, QueryClientProvider } from "./react-query.ts";
import { createElement, reactRoot, settle } from "./react-root.ts";

// Which language the interface is in.
Object.assign(globalThis, { localStorage: { getItem: () => null } });

const closing: (() => void)[] = [];
beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  // The person is in the browser, or in an installer: the window is not seen.
  focusManager.setFocused(false);
});
afterEach(() => {
  for (const close of closing.splice(0)) close();
  focusManager.setFocused(undefined);
  mock.timers.reset();
});

async function pass(ms: number) {
  await settle();
  mock.timers.tick(ms);
  // Query tells its observers in a timer.
  for (let i = 0; i < 4; i += 1) {
    await settle();
    mock.timers.tick(1);
  }
  await settle();
}

/** A server whose answers are given by hand, in any order. */
function server() {
  const asks: { readonly method: string; readonly params: unknown; answer(value: unknown): Promise<void>; fail(): Promise<void> }[] = [];
  const client = {
    isLocal: true,
    onChange: () => () => {},
    request: (method: string, params: unknown) =>
      new Promise((resolve, reject) => {
        asks.push({
          method,
          params,
          answer: (value) => {
            resolve(value);
            return pass(0);
          },
          fail: () => {
            reject(new Error("offline"));
            return pass(0);
          },
        });
      }),
  } as unknown as GookoClient;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: "always" } } });
  const root = reactRoot();
  closing.push(() => {
    root.unmount();
    queryClient.clear();
  });
  return {
    asks,
    client,
    draw: (component: unknown, props: object) => {
      root.draw(createElement(QueryClientProvider, { client: queryClient, children: createElement(component, props) }));
      return pass(0);
    },
  };
}

function Setup({ client, on, onAnswer }: { client: GookoClient; on: boolean; onAnswer: (next: unknown) => void }) {
  useSetupPoll(client, on, 1000, onAnswer);
  return null;
}

test("setup is asked about until it is over, each answer is told, and one from the try before is not taken for this one's", async () => {
  const { asks, client, draw } = server();
  const told: unknown[] = [];
  const onAnswer = (next: unknown) => told.push(next);
  await draw(Setup, { client, on: true, onAnswer });
  await asks[0]!.answer({ at: "testing" });
  await pass(1000);
  await asks[1]!.answer({ at: "testing" });
  assert.equal(told.length, 2, "one that says the same is told too");
  await pass(1000);
  await asks[2]!.fail();
  await pass(1000);
  assert.equal(asks.length, 4, "asked again after one that failed");
  // The test is over by another way, and the person tries again while the last question is still out.
  await draw(Setup, { client, on: false, onAnswer });
  await pass(5000);
  assert.equal(asks.length, 4);
  await draw(Setup, { client, on: true, onAnswer });
  await asks[3]!.answer({ at: "failed" });
  assert.equal(asks.length, 5);
  await asks[4]!.answer({ at: "testing" });
  assert.deepEqual(told, [{ at: "testing" }, { at: "testing" }, { at: "testing" }]);
});

test("a step of setup does not start with the last answer of the step before it", async () => {
  const { asks, client, draw } = server();
  const told: unknown[] = [];
  const onAnswer = (next: unknown) => told.push(next);
  await draw(Setup, { key: "git", client, on: true, onAnswer });
  await asks[0]!.answer({ at: "git" });
  told.length = 0;
  await draw(Setup, { key: "model", client, on: true, onAnswer });
  assert.deepEqual(told, []);
  await asks[1]!.answer({ at: "testing" });
  assert.deepEqual(told, [{ at: "testing" }]);
});

function Login({ client, onFlow, onSignedIn }: { client: GookoClient; onFlow: (flow: ModelLoginFlow) => void; onSignedIn: () => void }) {
  onFlow(useModelLogin(client, onSignedIn));
  return null;
}

/** A sign-in just started, asking for a code. */
async function login() {
  const { asks, client, draw } = server();
  let flow!: ModelLoginFlow;
  let signedIn = 0;
  const onFlow = (next: ModelLoginFlow) => {
    flow = next;
  };
  const onSignedIn = () => {
    signedIn += 1;
  };
  await draw(Login, { client, onFlow, onSignedIn });
  flow.start({ id: "acme", name: "Acme" } as ModelProvider, "oauth");
  await pass(0);
  const view: ModelLoginView = {
    loginId: "l1",
    provider: "acme",
    method: "oauth",
    state: "waiting",
    prompt: { id: 1, type: "text", message: "Code" },
    messages: [],
  };
  await asks[0]!.answer(view);
  return { asks, view, flow: () => flow, signedIn: () => signedIn };
}

test("a model sign-in is asked about until its models are in, and a state from before an answer does not undo it", async () => {
  const { asks, view, flow, signedIn } = await login();
  assert.equal(asks.length, 1, "what the start said is not asked for again at once");
  await pass(1000);
  assert.equal(asks[1]!.method, "models.auth.get");
  flow().submit(undefined, "1234");
  await pass(0);
  assert.equal(asks[2]!.method, "models.auth.answer");
  await asks[2]!.answer({ ...view, prompt: undefined, state: "done", refreshing: true });
  await asks[1]!.answer(view);
  assert.equal(flow().login?.state, "done");
  assert.equal(signedIn(), 0);
  await pass(1000);
  await asks[3]!.answer({ ...view, prompt: undefined, state: "done" });
  assert.equal(signedIn(), 1);
  await pass(5000);
  assert.equal(asks.length, 4);
});

test("a model sign-in outlives a lost connection, and ends when the server has it no more", async () => {
  const { asks, flow } = await login();
  await pass(1000);
  await asks[1]!.fail();
  assert.equal(asks[2]!.method, "models.auth.list");
  await asks[2]!.fail();
  assert.equal(flow().login?.state, "waiting");
  await pass(1000);
  await asks[3]!.fail();
  await asks[4]!.answer({ providers: [] });
  assert.deepEqual([flow().login?.state, flow().login?.error], ["error", "offline"]);
  await pass(5000);
  assert.equal(asks.length, 5);
});
