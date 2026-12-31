// Whether the person reads a turn's reply on a phone (src/gooko/client-context.ts), which is when it is kept short.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { clientContext } from "../src/gooko/client-context.ts";
import type { DevicePlatform, InputIntent, InputOrigin } from "../src/protocol.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

test("a reply is for a phone when its person last wrote from one, not when an assistant asked for it", () => {
  const root = scratch("phone-reply");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const id = "work-1";
  store.upsertConversation({ id, kind: "session", cwd: root, title: "Work", userId: TEST_USER, origin: "gooko", ownerConversation: TEST_MAIN });
  let platform: DevicePlatform = "ios";
  let n = 0;
  let isKnown = true;
  const lastClient = () =>
    isKnown
      ? {
          deviceId: platform,
          userId: TEST_USER,
          role: "owner" as const,
          deviceName: platform,
          isLocal: false,
          platform,
          remoteAddress: "192.168.1.20",
          connectedAt: 0,
          lastActiveAt: 0,
        }
      : undefined;
  const onPhone = () => clientContext({ home, store, host: { lastClient }, onlineDevices: () => [] } as never, store.conversation(id)!).readsOnPhone;
  const input = (origin: InputOrigin, intent: InputIntent, runId: string | undefined = "run") => {
    n += 1;
    store.recordCommand(`c${n}`, id, { type: "prompt", message: "hello" }, { origin, intent, runId });
    return `c${n}`;
  };

  // Handed out from the phone: the assistant's device is its person's, the report is for the assistant.
  input(`assistant:${TEST_MAIN}`, "peer");
  assert.equal(onPhone(), false);
  // A card of that work answered on the phone, and a command that ended: still the assistant's report.
  input("owner", "answer");
  input("system", "job");
  assert.equal(onPhone(), false);
  // The person writes there themselves, then what they asked for ends in the background.
  input("owner", "chat");
  assert.equal(onPhone(), true);
  input("system", "job");
  assert.equal(onPhone(), true);
  // The same words from another device.
  for (const [device, expected] of [
    ["macos", false],
    ["android", true],
    ["web", false],
    ["unknown", false],
  ] as const) {
    platform = device;
    assert.equal(onPhone(), expected, device);
  }
  platform = "ios";
  // An assistant's message that came to nothing, or still waits, does not take the conversation over.
  for (const state of ["cancelled", "failed", "interrupted", "dismissed"] as const) {
    store.setCommandState(input(`assistant:${TEST_MAIN}`, "peer"), state);
    assert.equal(onPhone(), true, state);
  }
  store.setCommandRunId(input(`assistant:${TEST_MAIN}`, "peer"), null);
  assert.equal(onPhone(), true, "waiting");
  // A new server knows no device until they write: not said, rather than "not on a phone".
  isKnown = false;
  assert.equal(onPhone(), undefined);
  // An assistant's turn is not for a phone whatever the device; a slash command of its person is not a question.
  input(`assistant:${TEST_MAIN}`, "peer");
  assert.equal(onPhone(), false);
  isKnown = true;
  store.setCommandState(input("owner", "chat"), "sent", undefined, "handled");
  assert.equal(onPhone(), false);
  store.close();
});
