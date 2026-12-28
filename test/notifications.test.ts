import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { createAvatarStore, createNotificationController, describeAssistant, fnv1aHex } = require("../apps/desktop/electron/notifications.ts") as {
  fnv1aHex: (input: string) => string;
  describeAssistant: (
    conversation: Record<string, unknown>,
    assistants: readonly Record<string, unknown>[],
  ) => { title: string; avatar: { preset?: string; cacheKey?: string } };
  createNotificationController: (deps: Record<string, unknown>) => {
    restore: (saved: { notifications?: boolean }) => void;
    enabled: () => boolean;
    setEnabled: (on: boolean) => void;
    show: (
      notification: { conversationId: string; title: string; body: string; quiet?: boolean; timeSensitive?: boolean; reply?: object },
      lists?: { conversations?: readonly Record<string, unknown>[]; assistants?: readonly Record<string, unknown>[] },
    ) => void;
    takeOver: (launch: unknown) => Promise<void>;
    clear: () => void;
  };
  createAvatarStore: (opts: {
    presetDir: string;
    cacheDir: string;
    nativeImage: { createFromBuffer: (buf: Buffer) => { size: number; isEmpty: () => boolean } };
  }) => {
    saveDataUrl: (key: string, dataUrl: string) => boolean;
    resolve: (descriptor: { preset?: string; cacheKey?: string } | undefined) => { size: number; isEmpty: () => boolean } | undefined;
  };
};

describe("long-term assistant desktop notifications", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "gooko-notifications-"));
  after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const assistants = [
    { id: "biscuit", name: "Biscuit", conversationId: "assistant_u1_biscuit", avatar: { kind: "image", fileId: "b".repeat(64) } },
    { id: "pip", name: "皮皮", conversationId: "assistant_u1_pip" },
    { id: "star", name: "Starlight", conversationId: "assistant_u1_star", avatar: { kind: "image", fileId: "a".repeat(64) } },
  ];

  it("resolves preset, chosen and specialist monogram descriptors", () => {
    const own = describeAssistant({ id: "main_u1", kind: "main", title: "My Gooko", avatar: { kind: "image", fileId: "c".repeat(64) } }, assistants);
    assert.equal(own.title, "My Gooko");
    // Gooko's own picture stands in until the renderer has drawn the chosen one.
    assert.deepEqual(own.avatar, { preset: "gooko", cacheKey: `img:${fnv1aHex("c".repeat(64))}` });

    // A chosen picture is the PNG the renderer drew of it, looked up by its key.
    const chosen = describeAssistant({ id: "assistant_u1_star", kind: "assistant", title: "Starlight" }, assistants);
    assert.deepEqual(chosen.avatar, { cacheKey: `img:${fnv1aHex("a".repeat(64))}` });

    const mono = describeAssistant({ id: "assistant_u1_pip", kind: "assistant", title: "Fallback" }, assistants);
    assert.equal(mono.title, "皮皮");
    assert.equal(mono.avatar.cacheKey, `mono:${fnv1aHex("pip\n皮皮")}`);

    // A preset this app no longer ships shows the default: Gooko's picture for a person's own Gooko, the initials for an assistant.
    const mainRetired = describeAssistant({ id: "main_u1", kind: "main", title: "Gooko", avatar: { kind: "preset", id: "retired" } }, assistants);
    assert.deepEqual(mainRetired.avatar, { preset: "gooko" });
    const retired = [{ id: "pip", name: "皮皮", conversationId: "assistant_u1_pip", avatar: { kind: "preset", id: "retired" } }];
    const assistantRetired = describeAssistant({ id: "assistant_u1_pip", kind: "assistant", title: "Fallback" }, retired);
    assert.deepEqual(assistantRetired.avatar, { cacheKey: `mono:${fnv1aHex("pip\n皮皮")}` });
  });

  it("loads bundled preset PNGs and validates/persists dynamic avatar PNG cache entries", () => {
    const presetDir = resolve("apps/desktop/electron/avatars");
    const cacheDir = join(tempRoot, "avatar-cache");
    const fakeNativeImage = {
      createFromBuffer: (buf: Buffer) => ({ size: buf.length, isEmpty: () => buf.length === 0 }),
    };
    const store = createAvatarStore({ presetDir, cacheDir, nativeImage: fakeNativeImage });

    // Bundled preset PNGs load cleanly.
    const own = store.resolve({ preset: "gooko" });
    assert.ok(own && own.size > 100);
    // A preset with no PNG here resolves to nothing rather than a broken image.
    assert.equal(store.resolve({ preset: "retired" }), undefined);

    // Rejects invalid keys, non-PNG data URLs, and forged headers.
    assert.equal(store.saveDataUrl("../evil", "data:image/png;base64,iVBORw0KGgo="), false);
    assert.equal(store.saveDataUrl("img:12345678", "data:image/svg+xml;base64,PHN2Zz4="), false);
    assert.equal(store.saveDataUrl("img:12345678", `data:image/png;base64,${Buffer.from("not-a-png-at-all-1234567890").toString("base64")}`), false);

    // Valid PNG persists to disk and survives creating a fresh store instance.
    const realPng = readFileSync(join(presetDir, "gooko.png"));
    const key = "img:deadbeef";
    assert.equal(store.saveDataUrl(key, `data:image/png;base64,${realPng.toString("base64")}`), true);

    const reloadedStore = createAvatarStore({ presetDir, cacheDir, nativeImage: fakeNativeImage });
    const resolved = reloadedStore.resolve({ preset: "gooko", cacheKey: key });
    assert.equal(resolved?.size, realPng.length);
  });

  it("draws the notification the server sent: its words, the conversation's avatar; nothing while off or in front", () => {
    const shown: { title: string; body: string; groupId: string; silent: boolean }[] = [];
    let opened: string | undefined;
    let click: (() => void) | undefined;
    class FakeNotification {
      static isSupported = () => true;
      readonly options: { title: string; body: string; groupId: string; silent: boolean };
      constructor(options: { title: string; body: string; groupId: string; silent: boolean }) {
        this.options = options;
      }
      on(event: string, listener: () => void) {
        if (event === "click") click = listener;
      }
      show() {
        shown.push(this.options);
      }
    }
    let focused = false;
    const controller = createNotificationController({
      app: { getPath: () => tempRoot },
      Notification: FakeNotification,
      nativeImage: { createFromBuffer: () => undefined },
      presetDir: tempRoot,
      isFocused: () => focused,
      viewing: () => "main_u1",
      onOpenConversation: (id: string) => {
        opened = id;
      },
    });
    const lists = { conversations: [{ id: "main_u1", kind: "main", title: "Gooko" }], assistants };
    const reply = { conversationId: "main_u1", title: "Gooko", body: "Done" };
    controller.show(reply, lists);
    assert.deepEqual(shown, [{ title: "Gooko", body: "Done", groupId: "main_u1", silent: false }]);
    click?.();
    assert.equal(opened, "main_u1");
    // A session's question, which the lists have no avatar for, is drawn too.
    controller.show({ conversationId: "s1", title: "Fix login", body: "Which branch?" });
    assert.equal(shown.length, 2);

    // The window came forward since the server decided: nothing.
    focused = true;
    controller.show(reply, lists);
    assert.equal(shown.length, 2);
    focused = false;

    controller.setEnabled(false);
    assert.equal(controller.enabled(), false);
    controller.show(reply, lists);
    assert.equal(shown.length, 2);
    controller.restore({ notifications: true });
    controller.show(reply, lists);
    assert.equal(shown.length, 3);

    // In the person's quiet hours: shown all the same, without a sound.
    controller.show({ ...reply, quiet: true }, lists);
    assert.equal(shown.length, 4);
    assert.equal(shown[3]!.silent, true);

    // An emergency sounds in quiet hours too, and shows with the window in front unless that conversation is on screen.
    controller.show({ ...reply, quiet: true, timeSensitive: true }, lists);
    assert.equal(shown[4]!.silent, false);
    focused = true;
    controller.show({ conversationId: "s1", title: "Deploy", body: "Down", timeSensitive: true });
    assert.equal(shown.length, 6);
    controller.show({ ...reply, timeSensitive: true }, lists);
    assert.equal(shown.length, 6);
  });

  it("offers on a Mac what the server says can be sent: a field, two choices as buttons, more of them in writing", async () => {
    const { shown, answers, opened, controller } = macNotifications();
    controller.show({ conversationId: "main_u1", title: "Gooko", body: "Done", reply: {} });
    assert.equal(shown[0]!.options.hasReply, true);
    shown[0]!.emit("reply", { reply: "Thanks" });

    const question = { request: "ask-1", question: "Which branch?", options: ["main", "dev"] };
    controller.show({ conversationId: "s1", title: "Fix login", body: "Which branch?", reply: { question } });
    const { actions, hasReply } = shown[1]!.options;
    assert.deepEqual([actions?.map(({ text }) => text), hasReply], [["main", "dev"], undefined], "Electron takes buttons or a field, not both");
    shown[1]!.emit("action", { actionIndex: 1 });

    // A banner shows two buttons: with a third choice hidden, the two would pass for all there is.
    const three = { ...question, options: ["main", "dev", "release"] };
    controller.show({ conversationId: "s1", title: "Fix login", body: "Which branch?", reply: { question: three } });
    assert.deepEqual([shown[2]!.options.actions, shown[2]!.options.hasReply], [undefined, true]);
    assert.equal(shown[2]!.options.body, "Which branch?\nmain / dev / release");
    shown[2]!.emit("reply", { reply: "release" });
    assert.deepEqual(answers, [
      { conversationId: "main_u1", text: "Thanks" },
      { conversationId: "s1", text: "dev", question, chosen: true },
      { conversationId: "s1", text: "release", question: three },
    ]);

    // An approval, or a server from before: nothing to press.
    controller.show({ conversationId: "s1", title: "Fix login", body: "Delete the branch?" });
    assert.deepEqual([shown[3]!.options.actions, shown[3]!.options.hasReply], [undefined, undefined]);
    assert.deepEqual(opened, []);
  });

  it("an earlier run's notification still sends what is written on it, also when that starts the app; its choice opens the conversation", async () => {
    const before = macNotifications();
    before.controller.show({ conversationId: "main_u1", title: "Gooko", body: "Done", reply: {} });
    const identifier = before.shown[0]!.options.id;

    const left = Object.assign(new EventEmitter(), { groupId: "s1" });
    const { answers, opened, controller } = macNotifications([left]);
    await controller.takeOver({ identifier, actionIdentifier: "reply", userText: "Go on" });
    left.emit("reply", { reply: "Later" });
    assert.deepEqual(answers, [
      { conversationId: "main_u1", text: "Go on" },
      { conversationId: "s1", text: "Later" },
    ]);
    left.emit("action", { actionIndex: 0 });
    await macNotifications().controller.takeOver({});
    await controller.takeOver({ identifier, actionIdentifier: "default" });
    assert.deepEqual(opened, ["s1", "main_u1"]);
  });

  it("leaves nothing of a person in Notification Center once this Mac is not theirs, from an earlier run neither", () => {
    const { controller, center } = macNotifications([new EventEmitter()]);
    controller.show({ conversationId: "main_u1", title: "Gooko", body: "Done", reply: {} });
    assert.equal(center.length, 2);
    controller.clear();
    assert.deepEqual(center, []);
  });
});

interface MacOptions {
  id?: string;
  title: string;
  body: string;
  hasReply?: boolean;
  actions?: { text: string }[];
}

/** The controller on a Mac, whose Notification Center still has `left` from an earlier run. */
function macNotifications(left: EventEmitter[] = []) {
  const shown: (EventEmitter & { options: MacOptions })[] = [];
  const answers: unknown[] = [];
  const opened: string[] = [];
  const center = [...left];
  class FakeNotification extends EventEmitter {
    static isSupported = () => true;
    static getHistory = async () => left;
    static removeAll = () => void center.splice(0);
    readonly options: MacOptions;
    constructor(options: MacOptions) {
      super();
      this.options = options;
    }
    show() {
      shown.push(this);
      center.push(this);
    }
    close() {
      this.emit("close");
    }
  }
  const controller = createNotificationController({
    app: { getPath: () => tmpdir() },
    Notification: FakeNotification,
    nativeImage: { createFromBuffer: () => undefined },
    presetDir: tmpdir(),
    isFocused: () => false,
    onOpenConversation: (id: string) => opened.push(id),
    onAnswer: (answer: unknown) => answers.push(answer),
  });
  return { shown, center, answers, opened, controller };
}
