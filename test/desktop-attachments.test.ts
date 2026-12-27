import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_LIMITS, sortIncoming, splitFileName } from "../apps/desktop/src/attachments.ts";
import { createDraftStore } from "../apps/desktop/src/drafts.ts";
import { uploadFileViaBridge } from "../apps/desktop/src/files/resolver.ts";
import incoming from "./fixtures/incoming-files.json" with { type: "json" };

const file = (name: string, size: number) => ({ name, size });
const names = (files: readonly { readonly name: string }[]) => files.map((f) => f.name);

test("which of the added files go up, and whether some were left out for want of room, as on iOS", () => {
  for (const { name, limits, held, sizes, taken, tooMany } of incoming.cases) {
    const files = sizes.map((size, index) => ({ size, index }));
    const sorted = sortIncoming(files, held, limits);
    const indexes = (list: readonly { readonly index: number }[]) => list.map((it) => it.index);
    assert.deepEqual(indexes(sorted.take), taken, name);
    assert.deepEqual(indexes(sorted.tooLarge), indexes(files.filter((it) => it.size > limits.maxFileBytes)), name);
    assert.equal(sorted.tooMany, tooMany, name);
  }
});

test("nothing is refused while the server has not said what it takes", () => {
  const sorted = sortIncoming([file("huge.zip", 2 ** 40)], 50, NO_LIMITS);
  assert.deepEqual([names(sorted.take), sorted.tooLarge.length, sorted.tooMany], [["huge.zip"], 0, false]);
});

test("taking an attachment out of the draft stops its upload, and only its own", async () => {
  const stopped: string[] = [];
  const keys: string[] = [];
  const bridge = {
    uploadBinary: ({ uploadKey }: { readonly uploadKey: string }) => {
      keys.push(uploadKey);
      return new Promise<never>(() => undefined);
    },
    cancelUpload: (key: string) => void stopped.push(key),
  };
  const drafts = createDraftStore({ storage: null });
  for (const id of ["a", "b"]) {
    const stop = new AbortController();
    drafts.appendAttachment("main", { id, name: id, size: 1, isImage: false, status: "uploading", cancel: () => stop.abort() });
    void uploadFileViaBridge(bridge, "main", new File(["x"], id), { signal: stop.signal });
  }
  while (keys.length < 2) await new Promise((resolve) => setImmediate(resolve));
  drafts.removeAttachment("main", "b");
  assert.deepEqual(stopped, [keys[1]]);
});

test("a long file name keeps its end, and no character is lost or halved", () => {
  assert.deepEqual(splitFileName("notes.md"), ["notes.md", ""]);
  const name = "🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪季度报告🧪.zip";
  const [head, tail] = splitFileName(name);
  assert.equal(head + tail, name);
  assert.ok(tail.endsWith("报告🧪.zip"));
  assert.ok(head.isWellFormed() && tail.isWellFormed());
});
