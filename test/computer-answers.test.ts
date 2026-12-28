// What the driver's answers mean for the agent (src/computer-errors.ts) and what is kept from them
// (src/computer-snapshots.ts), through the whole of src/computer-control.ts on a stand-in for the driver.
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { ComputerController, type ComputerPeople } from "../src/computer-control.ts";
import { classifyDriverError, readDriverOutcome } from "../src/computer-errors.ts";
import { toolLines, toolSchemas } from "../src/computer-tool-list.ts";
import { HostActivity } from "../src/host-activity.ts";
import { LeaseManager } from "../src/lease.ts";
import { CUA_DRIVER_VERSION } from "../src/shared/cua-driver.ts";
import { scratch } from "./helpers.ts";

test("a driver answer is read as failed with or without isError, with the driver's code and next step", () => {
  const refused = readDriverOutcome(
    {
      structuredContent: { status: "refused", refusal: { code: "window_occluded", message: "…" }, hint: "Raise it first." },
    },
    "another window covers the target",
  );
  assert.deepEqual(refused, { failed: true, code: "window_occluded", hint: "Raise it first." });
  const action = readDriverOutcome({ structuredContent: { effect: "refused", error: { code: "stale", hint: "Read the window again." } } }, "it is stale");
  assert.deepEqual(action, { failed: true, code: "stale", hint: "Read the window again." });
  const gone = readDriverOutcome({ isError: true, structuredContent: { code: "tool_invocation_failed" } }, "it is gone\nNext: list the windows");
  assert.deepEqual(gone, { failed: true, code: "tool_invocation_failed", hint: "list the windows" });
  assert.deepEqual(readDriverOutcome({ structuredContent: { effect: "unverifiable", code: "x" } }, "dispatched click"), { failed: false });

  // A window that is gone (code tool_invocation_failed), and classification by code.
  const classified = classifyDriverError(
    "Window target pid 999999, window_id 1 is stale or no longer running; refresh list_windows.",
    "tool_invocation_failed",
  );
  assert.deepEqual([classified.code, classified.reason, classified.nextStep], ["CUA_UNAVAILABLE", "window_gone", "rediscover_windows"]);
  assert.equal(classifyDriverError("input would land on a prompt", "security_prompt_protected").reason, "security_prompt");
  assert.equal(classifyDriverError("needs a permission", "permission_required").reason, "app_control_not_allowed");
});

/** A stand-in for the driver's program: its release, and an MCP server whose tools are the keys of `tools`, functions in source. */
function driverBinary(dir: string, tools: string, before = ""): string {
  const bin = join(dir, "cua-driver");
  const server = `
if (process.argv[2] === "--version") { console.log("cua-driver ${CUA_DRIVER_VERSION}"); process.exit(0); }
${before}
const tools = ${tools};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "tools/list" ? { tools: Object.keys(tools).map((name) => ({ name, inputSchema: { type: "object", properties: { session: {} } } })) }
    : method === "tools/call" ? (tools[params.name] ?? (() => ({ content: [] })))(params.arguments ?? {})
    : { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`;
  writeFileSync(bin, `#!${process.execPath}\n${server}`);
  chmodSync(bin, 0o755);
  return bin;
}

/** The computer on that program, for one test. */
function computerOn(t: TestContext, bin: string, people?: ComputerPeople, host?: HostActivity): ComputerController {
  const before = process.env.GOOKO_CUA_DRIVER_BIN;
  process.env.GOOKO_CUA_DRIVER_BIN = bin;
  const computer = new ComputerController(new LeaseManager(), people, host);
  t.after(async () => {
    await computer.stop();
    if (before === undefined) delete process.env.GOOKO_CUA_DRIVER_BIN;
    else process.env.GOOKO_CUA_DRIVER_BIN = before;
  });
  return computer;
}

/** A window with a password field: reads as Markdown with or without its elements, as a diff, and at the end of a batch. */
const SIGN_IN = `
let n = 0;
const read = (a) => {
  const snap = "s" + String(++n).padStart(8, "0");
  const head = "window_id=7 pid=42 elements=4 snapshot_id=" + snap;
  const withElements = a.tree_format === "elements" || a.tree_format === "both";
  if (a.since) {
    const diff = a.max_depth === 7 ? "reindexed: rows renumbered" : "no change since " + a.since + "; rows and indices are as before";
    const focused = { element_index: 2, element_token: snap + ":2", role: "AXTextField" };
    return { structuredContent: { snapshot_id: snap, since: a.since, since_status: "no_change", tree_diff: diff, diff_counts: {}, focused_element: focused, ...(withElements ? { elements: [] } : {}) },
      content: [{ type: "text", text: head + "\\n\\n" + diff }] };
  }
  const tree = '- [0] AXWindow\\n  - [1] AXStaticText = "Sign in"\\n  - [2] AXTextField [actions=[confirm]]\\n  - [3] AXButton "OK" [actions=[press]]';
  const elements = [
    { element_index: 2, element_token: snap + ":2", role: "AXTextField", subrole: "AXSecureTextField", screenshot_frame: { x: 100, y: 100, w: 200, h: 20 } },
    { element_index: 3, element_token: snap + ":3", role: "AXButton", label: "OK", frame: { x: 100, y: 140, w: 60, h: 20 } },
  ];
  return { structuredContent: { snapshot_id: snap, screenshot_width: 800, screenshot_height: 600, tree_format: a.tree_format ?? "markdown", tree_markdown: tree, ...(withElements ? { elements } : {}) },
    content: [{ type: "text", text: head + "\\n\\n" + tree }] };
};
`;
const SIGN_IN_TOOLS = `{
  get_window_state: read,
  type_text: () => ({ content: [{ type: "text", text: "done" }] }),
  click: () => ({ content: [{ type: "text", text: "done" }] }),
  run_steps: ({ observe }) => {
    const state = observe.include_accessibility_tree === false ? { snapshot_id: "s99990001" } : read(observe).structuredContent;
    return { structuredContent: { ok: true, observation: { ok: true, state: { ...state, pid: 42, window_id: 7 } } }, content: [{ type: "text", text: "1 step ok" }] };
  },
}`;

const snapshotIn = (data: unknown) => /snapshot_id=(s\d+)/.exec(JSON.stringify(data) ?? "")?.[1];

test("a password field stays one through Markdown reads and diff reads: typing into it is refused", async (t) => {
  const root = scratch("cua-secure");
  const computer = computerOn(t, driverBinary(root, SIGN_IN_TOOLS, SIGN_IN));
  const win = { pid: 42, window_id: 7 };
  const snapshotOf = (answer: { data?: unknown }) => snapshotIn(answer.data);
  const type = (token: string) => computer.callTool("c1", "type_text", { ...win, element_token: token, text: "x", delivery_mode: "background" }, root);

  // The agent reads as the driver's guide says (Markdown by default): the field is still known as a password field.
  const first = await computer.callTool("c1", "get_window_state", win, root);
  const s1 = snapshotOf(first);
  assert.ok(s1);
  assert.equal((await type(`${s1}:2`)).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await computer.callTool("c1", "click", { ...win, x: 150, y: 110 }, root)).code, "SECURE_FIELD_BLOCKED");

  // A diff read names a new snapshot and none of the unchanged rows: row [2] is the same field under the new id.
  const s2 = snapshotOf(await computer.callTool("c1", "get_window_state", { ...win, since: "latest" }, root));
  assert.ok(s2 && s2 !== s1);
  assert.equal((await type(`${s2}:2`)).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await type(`${s2}:3`)).ok, true);

  // Rows renumbered: which one is the field is not known until a full read, which comes with the refusal.
  const s3 = snapshotOf(await computer.callTool("c1", "get_window_state", { ...win, since: "latest", max_depth: 7 }, root));
  assert.ok(s3);
  const full = await type(`${s3}:3`);
  assert.equal(full.code, "STALE_ELEMENT_TOKEN");
  assert.doesNotMatch(JSON.stringify(full.observation), /no change since/);
  const s4 = snapshotIn(full.observation?.data);
  assert.ok(s4);
  assert.equal((await type(`${s4}:2`)).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await type(`${s4}:3`)).ok, true);

  // An action's observe and run_steps' observe read the tree with its elements as well (each in a conversation of its
  // own, so no read before counts).
  const typeIn = (conversation: string, token: string) =>
    computer.callTool(conversation, "type_text", { ...win, element_token: token, text: "x", delivery_mode: "background" }, root);
  const latestSnapshot = async (conversation: string) =>
    snapshotOf(await computer.callTool(conversation, "get_window_state", { ...win, since: "latest", include_screenshot: false }, root));
  await computer.callTool("c1", "release_lease", {}, root);
  const clicked = await computer.callTool("c2", "click", { ...win, x: 150, y: 150, observe: {} }, root);
  assert.equal(clicked.ok, true);
  assert.equal((await typeIn("c2", `${await latestSnapshot("c2")}:2`)).code, "SECURE_FIELD_BLOCKED");
  const steps = { steps: [{ tool: "click", args: { ...win, x: 150, y: 150 } }] };
  await computer.callTool("c2", "release_lease", {}, root);
  assert.equal((await computer.callTool("c3", "run_steps", { ...steps, observe: {} }, root)).ok, true);
  assert.equal((await typeIn("c3", `${await latestSnapshot("c3")}:2`)).code, "SECURE_FIELD_BLOCKED");

  // A screenshot-only observe says nothing of the fields: the read before stands, and its snapshot id gives no token.
  const shot = await computer.callTool("c3", "run_steps", { ...steps, observe: { include_accessibility_tree: false } }, root);
  assert.equal(shot.ok, true);
  assert.equal((await typeIn("c3", "s99990001:3")).code, "STALE_ELEMENT_TOKEN");
});

test("an action with an old token does nothing and answers with the window as it is now, a password field in it still off limits", async (t) => {
  const root = scratch("cua-stale");
  const people: ComputerPeople = {
    holderLabel: () => "someone",
    beforeCapture: async () => undefined,
    foreignPids: async () => new Set([99]),
    running: () => true,
    sessionLabel: (id) => id,
  };
  const program = `${SIGN_IN}
const sent = [];
const said = (text, code) => ({ content: [{ type: "text", text }], ...(code ? { isError: true, structuredContent: { code } } : {}) });`;
  const tools = `{
    get_window_state: (a) => { sent.push("read" + (a.since ? " since " + a.since : "")); return read(a); },
    click: (a) => { sent.push("click " + a.element_token); return a.count === 2 ? said("element_token is stale; call get_window_state again to refresh", "stale_element_token") : said("done"); },
    run_steps: () => { sent.push("steps"); return said("done"); },
    list_windows: () => said(JSON.stringify(sent.splice(0))),
  }`;
  const computer = computerOn(t, driverBinary(root, tools, program), people);
  const call = (name: string, args: object) => computer.callTool("c1", name, { pid: 42, window_id: 7, ...args }, root);
  const sent = async () => (await call("list_windows", {})).data;
  const newId = (answer: { observation?: { data?: unknown } | undefined }) => snapshotIn(answer.observation?.data);

  // The click made the read old. The next one is not sent, with no new token either: it gets what changed since that read.
  await call("get_window_state", {});
  await call("click", { element_token: "s00000001:3" });
  const stale = await call("click", { element_token: "s00000001:3" });
  assert.deepEqual([stale.ok, stale.code], [false, "STALE_ELEMENT_TOKEN"]);
  assert.match(JSON.stringify(stale.observation), /no change since s00000001/);
  assert.deepEqual(await sent(), ["read", "click s00000001:3", "read since s00000001"]);
  assert.equal((await call("click", { element_token: `${newId(stale)}:2` })).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await call("click", { element_token: `${newId(stale)}:3` })).ok, true);

  // A token from a read before the last, and one the driver itself calls old; a batch runs none of its steps.
  const older = await call("click", { element_token: "s00000001:3" });
  assert.match(JSON.stringify(older.observation), /AXButton/, "the whole window");
  const refused = await call("click", { element_token: `${newId(older)}:3`, count: 2 });
  assert.deepEqual([refused.ok, refused.code, refused.driver_code], [false, "STALE_ELEMENT_TOKEN", "stale_element_token"]);
  await sent();
  const batch = await call("run_steps", { steps: [{ tool: "click", args: { element_token: "s00000001:3" } }] });
  assert.equal(batch.code, "STALE_ELEMENT_TOKEN");
  assert.ok(newId(batch));
  assert.deepEqual(await sent(), ["read"]);

  // Rows renumbered in a window with a password field: read whole, since no token of the diff would be taken.
  await call("get_window_state", { max_depth: 7 });
  await call("click", { x: 700, y: 500 });
  const last = snapshotIn((await call("get_window_state", { max_depth: 7 })).data);
  await call("click", { element_token: `${last}:3` });
  await sent();
  const renumbered = await call("click", { element_token: `${last}:3` });
  assert.deepEqual(await sent(), [`read since ${last}`, "read"]);
  assert.equal((await call("click", { element_token: `${newId(renumbered)}:3` })).ok, true);

  // Another person's window is not read for it.
  assert.equal((await call("click", { pid: 99, element_token: "s00000001:3" })).code, "FOREIGN_WINDOW");
  assert.deepEqual(await sent(), [`click ${newId(renumbered)}:3`]);
});

test("the driver's tools are listed in a line each, and by name with what a call takes and nothing else", () => {
  const coordinates = { type: "object", description: "Pixel dimensions of the screenshot your coordinates were read from. ".repeat(3) };
  const tool = (name: string, properties: object) => ({
    name,
    description: `Acts on the window. ${"More about it. ".repeat(40)}`,
    inputSchema: { type: "object", properties: { session: { type: "string" }, ...properties }, required: ["pid"] },
    outputSchema: { type: "object", description: "x".repeat(2_000) },
    annotations: { readOnlyHint: false },
  });
  const pid = { type: "integer", description: "Process id." };
  const tools = [tool("click", { pid, space: coordinates }), tool("drag", { pid, space: coordinates }), tool("scroll", { pid, space: { type: "string" } })];
  assert.deepEqual(toolLines(tools)[0], { name: "click", description: "Acts on the window." });

  const [click, drag, scroll] = toolSchemas(tools);
  assert.deepEqual(click, {
    name: "click",
    description: tools[0]!.description,
    inputSchema: { type: "object", properties: { pid, space: coordinates }, required: ["pid"] },
  });
  assert.deepEqual((drag!.inputSchema as { properties: object }).properties, { pid, space: { description: "As in click." } });
  assert.deepEqual((scroll!.inputSchema as { properties: object }).properties, { pid, space: { type: "string" } }, "written otherwise, so said again");
});

test("the read at the end of a batch keeps a password field off limits, whatever little of the window it shows", async (t) => {
  const root = scratch("cua-batch-read");
  const field = '{ element_token: "s1:1", role: "AXTextField", subrole: "AXSecureTextField", screenshot_frame: { x: 100, y: 300, w: 200, h: 40 } }';
  const computer = computerOn(
    t,
    driverBinary(
      root,
      `{
        get_window_state: (a) => a.include_accessibility_tree === false
          ? { structuredContent: { screenshot_width: 400, screenshot_height: 300 }, content: [] }
          : { structuredContent: { snapshot_id: "s1", screenshot_width: 800, screenshot_height: 600, elements: [${field}] }, content: [] },
        click: () => ({ content: [{ type: "text", text: "done" }] }),
        run_steps: ({ observe }) => {
          const seen = observe.include_accessibility_tree === false ? {} : { snapshot_id: "s2", elements: [{ element_token: "s2:1", role: "AXButton", label: "OK" }] };
          return { structuredContent: { ok: true, observation: { ok: true, state: { pid: 42, window_id: 7, screenshot_width: 400, screenshot_height: 300, ...seen } } }, content: [] };
        },
      }`,
    ),
  );
  const win = { pid: 42, window_id: 7 };
  const call = (name: string, args: object) => computer.callTool("c1", name, { ...win, ...args }, root);
  const clickAt = async (x: number, y: number) => (await call("click", { x, y })).code;
  const steps = [{ tool: "click", args: { x: 1, y: 1 } }];

  await call("get_window_state", {});
  assert.equal(await clickAt(200, 320), "SECURE_FIELD_BLOCKED");
  // Narrowed to a button: the field is still on screen, and the picture is half the size.
  assert.equal((await call("run_steps", { steps, observe: { query: "OK" } })).ok, true);
  assert.equal(await clickAt(100, 160), "SECURE_FIELD_BLOCKED");

  // Only a picture, from a batch or by itself: points count in that one now.
  await call("get_window_state", {});
  await call("run_steps", { steps, observe: { include_accessibility_tree: false } });
  assert.equal(await clickAt(100, 160), "SECURE_FIELD_BLOCKED");
  await call("get_window_state", {});
  await call("get_window_state", { include_accessibility_tree: false });
  assert.equal(await clickAt(100, 160), "SECURE_FIELD_BLOCKED");
});

test("a batch cannot read another person's browser, nor come to the front while someone types", async (t) => {
  const root = scratch("cua-batch-others");
  const people: ComputerPeople = {
    holderLabel: () => "someone",
    beforeCapture: async () => undefined,
    foreignPids: async () => new Set([99]),
    // Stopped while it waits for the person at the keyboard.
    running: () => false,
    sessionLabel: (id) => id,
  };
  const typing = new HostActivity({ readIdleMs: async () => 0 });
  const computer = computerOn(t, driverBinary(root, "{ run_steps: () => ({ content: [] }), bring_to_front: () => ({ content: [] }) }"), people, typing);
  const batch = async (tool: string, more = {}) =>
    (await computer.callTool("c1", "run_steps", { steps: [{ tool, args: { pid: 42, window_id: 7 } }], ...more }, root)).code;

  assert.equal(await batch("hover", { observe: { pid: 99, window_id: 1 } }), "FOREIGN_WINDOW");
  assert.equal(await batch("hover", { observe: { target: { kind: "window", pid: 99, window_id: 1 } } }), "FOREIGN_WINDOW");
  assert.equal(await batch("bring_to_front"), "CANCELLED");
});

test("the computer counts a refusal without isError as a failure, and passes the driver's code and next step on", async (t) => {
  const root = scratch("cua-computer");
  const answers = {
    // A window that is gone, and an action refused before it was done (no isError).
    get_window_state: {
      isError: true,
      structuredContent: { code: "tool_invocation_failed" },
      content: [{ type: "text", text: "Window target pid 999999, window_id 1 is stale or no longer running; refresh list_windows." }],
    },
    click: {
      structuredContent: { status: "refused", refusal: { code: "target_occluded", message: "another window covers the target" }, hint: "Raise it first." },
      content: [{ type: "text", text: "another window covers the target" }],
    },
    browser_cdp: { content: [{ type: "text", text: "{}" }] },
  };
  const tools = Object.entries(answers).map(([name, answer]) => `${name}: () => (${JSON.stringify(answer)})`);
  const computer = computerOn(t, driverBinary(root, `{ ${tools.join(", ")} }`));

  const gone = await computer.callTool("c1", "get_window_state", { pid: 999999, window_id: 1 }, root);
  assert.deepEqual(
    [gone.ok, gone.code, gone.reason, gone.next_step, gone.driver_code],
    [false, "CUA_UNAVAILABLE", "window_gone", "rediscover_windows", "tool_invocation_failed"],
  );

  const refused = await computer.callTool("c1", "click", { pid: 1, window_id: 2, x: 5, y: 5 }, root);
  assert.equal(refused.ok, false);
  assert.equal(refused.driver_code, "target_occluded");
  assert.match(refused.error ?? "", /another window covers the target\nNext: Raise it first\./);

  // Neither offered nor run: the browser has a tool of its own.
  const listed = await computer.listTools();
  assert.ok("tools" in listed && listed.tools);
  assert.equal(
    listed.tools.some((tool) => tool.name === "browser_cdp"),
    false,
  );
  assert.equal((await computer.callTool("c1", "browser_cdp", {}, root)).code, "USE_BROWSER_TOOL");
});
