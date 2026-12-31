import assert from "node:assert/strict";
import test from "node:test";
import { bareGithubPr, decodeMarkdownUrl, formatBytes, prRepoLabel } from "../apps/desktop/src/format.ts";
import { firstSentence, plainPreview } from "../src/shared/plain-preview.ts";
import sizes from "./fixtures/file-sizes.json" with { type: "json" };

test("a file has the same size on the desktop as on iOS", () => {
  for (const [bytes, text] of sizes.cases) assert.equal(formatBytes(Number(bytes)), text);
});

test("plainPreview unwraps markdown links, images, and inline formatting", () => {
  assert.equal(plainPreview("PR [#12345](https://github.com/org/repo/pull/12345) 已经处理到只差人工审批"), "PR #12345 已经处理到只差人工审批");
  assert.equal(
    plainPreview("查看 [**#12345**](https://example.com/pr/1) 与 [`fix`](https://example.com/c) 和 ![预览图](https://example.com/a.png)"),
    "查看 #12345 与 fix 和 预览图",
  );
  assert.equal(plainPreview("## 标题\n- 第一项 ~~旧~~"), "标题 第一项 旧");
  // A path with spaces is written in `<…>`, and a title may follow the address.
  assert.equal(plainPreview('![图](</Users/me/a b.png>) 见 [表](</Users/me/c d.xlsx>) 和 ![二](/a.png "标题")'), "图 见 表 和 二");
});

test("plainPreview unwraps a link to a path with spaces, and emphasis in single marks, but no glob or name", () => {
  assert.equal(plainPreview("见 [报告](/Users/me/My Files/r.pdf)。"), "见 报告。");
  assert.equal(plainPreview("This is *important* and _new_, ***both***"), "This is important and new, both");
  for (const text of ["*.ts and *.js", "2 * 3 * 4", "a_b_c", "src/_old_/x"]) assert.equal(plainPreview(text), text);
});

test("plainPreview is bounded without halving an emoji, which the iPhone would not read", () => {
  assert.ok(plainPreview(`${"a".repeat(4095)}😀`).isWellFormed());
});

test("plainPreview leaves a table out, unless there is nothing else", () => {
  const table = "按人数算。\n\n| 方案 | 离线 |\n|---|:---:|\n| 自己托管 | 支持 |";
  assert.equal(plainPreview(table), "按人数算。");
  assert.equal(plainPreview(`${table}\n\n推荐自己托管。`), "按人数算。 推荐自己托管。");
  assert.equal(plainPreview(`${table}\n推荐自己托管。\n\na | b 是或`), "按人数算。 推荐自己托管。 a | b 是或");
  assert.equal(plainPreview(`先看 a | b。\n${table.slice(table.indexOf("|"))}\n${table.slice(table.indexOf("|"))}\n\n好了。`), "先看 a | b。 好了。");
  assert.equal(plainPreview(`\`\`\`md\n${table.slice(table.indexOf("|"))}\n\`\`\``), "方案 | 离线 自己托管 | 支持");
  // Stored on one line: no word around the table is lost with it.
  assert.equal(plainPreview(`${table} 推荐自己托管。`.replace(/\s+/g, " ")), "按人数算。 | 方案 | 离线 自己托管 | 支持 | 推荐自己托管。");
  assert.equal(plainPreview(table.slice(table.indexOf("|"))), "方案 | 离线 自己托管 | 支持");
  assert.equal(plainPreview("用 `ls | wc -l` 数一下"), "用 ls | wc -l 数一下");
});

test("plainPreview cleans up partial markdown links truncated by older stored previews", () => {
  assert.equal(plainPreview("PR [#12345](https://github.com/org/repo/pull/12345"), "PR #12345");
  assert.equal(plainPreview("附图 ![桌面原图](https://example.com/very-long-url"), "附图 桌面原图");
  assert.equal(plainPreview("见 [Tree](https://en.wikipedia.org/wiki/Tree_(data_structure)) 和 `__init__`"), "见 Tree 和 __init__");
  assert.equal(plainPreview("见 [Tree](https://en.wikipedia.org/wiki/Tree_(data_structure)_trunc"), "见 Tree");
  assert.equal(plainPreview("[![](https://a.com/badge.png)](https://a.com) 完成"), "完成");
  assert.equal(plainPreview("改完了。\n- **SOUL.md**：新加规则\n```ts\nconst a = 1;\n```"), "改完了。 SOUL.md：新加规则");
  assert.equal(plainPreview("已提交。\n```diff\n+unclosed fence when truncated"), "已提交。");
});

test("prRepoLabel names the repository of a PR URL", () => {
  assert.equal(prRepoLabel({ url: "https://github.com/org/repo/pull/12", number: 12 }), "repo#12");
  assert.equal(prRepoLabel({ url: "not a url", number: 7 }), "#7");
});

test("a bare GitHub PR link becomes repo#number; a link with its own words stays", () => {
  const url = "https://github.com/acme/app/pull/3";
  assert.deepEqual(bareGithubPr(url, url), { url, number: 3, label: "app#3" });
  assert.deepEqual(bareGithubPr(`${url}/files`, `${url}/files`)?.label, "app#3");
  assert.equal(bareGithubPr(url, "the PR"), undefined);
  assert.equal(bareGithubPr("https://github.com/acme/app/issues/3", "https://github.com/acme/app/issues/3"), undefined);
});

test("decodeMarkdownUrl restores a host path the Markdown renderer percent-encoded", () => {
  const path = "/Users/me/.gooko/sessions/main_u1/tmp/Acme-API-Key-迁移到公司账号 v2.pdf";
  assert.equal(decodeMarkdownUrl(encodeURI(path)), path);
  assert.equal(decodeMarkdownUrl(path), path);
  assert.equal(decodeMarkdownUrl("/tmp/100%.txt"), "/tmp/100%.txt");
});

test("the first sentence of a text is one plain line: the opened text draws its Markdown, the line does not", () => {
  assert.equal(firstSentence("\n- 改了 **preferences.md** 和 [money.md](/m.md)。\n- 下次在周日"), "改了 preferences.md 和 money.md");
  assert.equal(firstSentence("x".repeat(80)).length, 64);
});
