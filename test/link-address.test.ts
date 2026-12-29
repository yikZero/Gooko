// What a link shows of where it leads (apps/desktop/src/linkAddress.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkAddress } from "../apps/desktop/src/linkAddress.ts";

test("a link tells where it leads, also when its text names another address", () => {
  assert.equal(linkAddress("https://example.com/a?b=1#c", "the page"), "https://example.com/a?b=1#c");
  assert.equal(linkAddress("https://evil.example/login", "https://example.com/login"), "https://evil.example/login");
  assert.equal(linkAddress("https://example.com/%E5%8F%91%E5%B8%83", "notes"), "https://example.com/发布");
});

test("an address that hides characters is shown as it is sent", () => {
  // U+202E turns the text after it around: decoded, `gpj.exe` would read `exe.jpg`.
  assert.equal(linkAddress("https://example.com/%E2%80%AEgpj.exe", "picture"), "https://example.com/%E2%80%AEgpj.exe");
  assert.equal(linkAddress("https://example.com/a%20b", "file"), "https://example.com/a%20b");
  assert.equal(linkAddress("https://example.com/%zz", "broken"), "https://example.com/%zz");
});

test("nothing is said twice, nor of a link that leads to no page", () => {
  assert.equal(linkAddress("https://example.com", "https://example.com"), undefined);
  assert.equal(linkAddress("https://example.com/发布", "https://example.com/发布"), undefined);
  assert.equal(linkAddress("mailto:alice@example.com", "Alice"), undefined);
  assert.equal(linkAddress("#part", "Part"), undefined);
  assert.equal(linkAddress(undefined, "x"), undefined);
});
