import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { identityAvatar, readIdentity, readSoul, saveIdentity, saveIdentityFrom, soulForPrompt } from "../src/gooko/identity.ts";
import { personGookoDir } from "../src/people.ts";
import { scratch, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

test("a person shapes their own Gooko: name, avatar and impression, each kept until changed", async () => {
  const dir = scratch("identity");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  assert.deepEqual(readIdentity(home, TEST_USER), { name: "Gooko" });
  const picture = { kind: "image", fileId: "a".repeat(64) } as const;
  saveIdentity(home, TEST_USER, { name: "  小蛙  ", avatar: picture, soul: "# 小蛙\n\n说话简短。" });
  assert.equal(readIdentity(home, TEST_USER).name, "小蛙");
  assert.deepEqual(readIdentity(home, TEST_USER).avatar, picture);
  assert.equal(readSoul(home, TEST_USER), "# 小蛙\n\n说话简短。\n");
  // Only what is given changes (a new name also reaches the impression's title); null goes back to the default avatar.
  saveIdentity(home, TEST_USER, { name: "Frog" });
  assert.equal(readSoul(home, TEST_USER), "# Frog\n\n说话简短。\n");
  assert.equal(readIdentity(home, TEST_USER).avatar?.kind, "image");
  saveIdentity(home, TEST_USER, { avatar: null });
  assert.equal(readIdentity(home, TEST_USER).avatar, undefined);
  assert.throws(() => saveIdentity(home, TEST_USER, { name: "   " }), zhError(/名字不能为空/));

  assert.deepEqual(await saveIdentityFrom(home, store, TEST_USER, { name: "Pip" }), { name: "Pip", relaunch: true, renamed: true });
  // One of the family is kept as a picture; Gooko's own is the default, so it is not stored.
  await saveIdentityFrom(home, store, TEST_USER, { avatar: { kind: "family", id: "cloud" } });
  assert.equal(identityAvatar(home, TEST_USER).avatar?.kind, "image");
  await saveIdentityFrom(home, store, TEST_USER, { avatar: { kind: "preset", id: "gooko" } });
  assert.deepEqual(identityAvatar(home, TEST_USER), {});
  await assert.rejects(() => saveIdentityFrom(home, store, TEST_USER, { avatar: { kind: "monogram" } }), zhError(/头像设置无效/));
  // A preset Gooko no longer ships, still in identity.json, reads as Gooko's own picture; a client cannot choose it anew.
  const retired = { kind: "preset", id: "retired" };
  writeFileSync(join(personGookoDir(home, TEST_USER), "identity.json"), `${JSON.stringify({ name: "Pip", avatar: retired }, null, 2)}\n`);
  assert.deepEqual(readIdentity(home, TEST_USER), { name: "Pip" });
  assert.deepEqual(identityAvatar(home, TEST_USER), {});
  await assert.rejects(() => saveIdentityFrom(home, store, TEST_USER, { avatar: retired }), zhError(/头像设置无效/));
  assert.equal(JSON.parse(readFileSync(join(personGookoDir(home, TEST_USER), "identity.json"), "utf8")).avatar.id, "retired");
  store.close();
});

test("a rename reaches the template's lines of the impression and leaves what the person wrote", async () => {
  const home = testHome(scratch("identity-rename"));
  const soul = "# Gooko\n\nYou are Gooko, one person's long-term assistant.\n你是 Gooko，一个人的长期助手。\n\nGooko likes tea.\n";
  saveIdentity(home, TEST_USER, { soul });
  saveIdentity(home, TEST_USER, { name: "Pip" });
  assert.equal(readSoul(home, TEST_USER), "# Pip\n\nYou are Pip, one person's long-term assistant.\n你是 Pip，一个人的长期助手。\n\nGooko likes tea.\n");
  // A title that is not just the old name stays.
  saveIdentity(home, TEST_USER, { soul: "# Pip's notes\n" });
  saveIdentity(home, TEST_USER, { name: "Pea" });
  assert.equal(readSoul(home, TEST_USER), "# Pip's notes\n");
  // An app may send the impression with the name: the template lines follow the new name there too.
  await saveIdentityFrom(home, testStore(join(home.root, "app.sqlite")), TEST_USER, {
    name: "Fern",
    avatar: null,
    soul: "# Pea\n\nYou are Pea, kind.\nPea likes tea.\n",
  });
  assert.equal(readSoul(home, TEST_USER), "# Fern\n\nYou are Fern, kind.\nPea likes tea.\n");
  // An impression a rename never reached reads with the current name in the prompt.
  assert.equal(soulForPrompt("# Gooko\nYou are Gooko, kind.", "Fern"), "# Fern\nYou are Fern, kind.");
});
