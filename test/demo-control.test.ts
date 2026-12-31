import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { askDemo, demoMeant, freePorts, runningDemos, serveControl } from "../scripts/demo/control.ts";
import { scratch } from "./temp.ts";

it("gives each demo ports of its own: none twice, and none another demo listens on", async () => {
  const first = await freePorts(3);
  assert.equal(new Set(first).size, 3);
  const listening = await Promise.all(
    first.map(async (port) => {
      const server = createServer();
      await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
      return server;
    }),
  );
  try {
    // As many as would soon hit one of those by chance.
    const others = await freePorts(200);
    assert.deepEqual(
      others.filter((port) => first.includes(port)),
      [],
    );
  } finally {
    for (const server of listening) server.close();
  }
});

it("finds the demos that run and passes a command to the one meant; a folder a demo left behind is none", async (t) => {
  // Short: a socket's path may have some hundred characters.
  const base = mkdtempSync("/tmp/demos-");
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const name of ["en-1", "en-2", "zh-CN-3", "left"]) mkdirSync(join(base, name));
  const asked: string[] = [];
  const serve = (name: string, checkout: string) =>
    serveControl(
      base,
      { name, checkout },
      { pair: () => `link of ${name}`, next: () => Promise.reject(new Error("nothing is held back")), offline: () => String(asked.push(name)) },
    );
  await serve("en-1", "/a");
  await serve("en-2", "/a");
  await serve("zh-CN-3", "/b");
  const demos = await runningDemos(base);
  assert.deepEqual(demos.map(({ name }) => name).sort(), ["en-1", "en-2", "zh-CN-3"]);

  assert.equal(await askDemo(base, demoMeant(demos, "/b").name, "pair"), "link of zh-CN-3");
  assert.equal(await askDemo(base, demoMeant(demos, "/b", "en-2").name, "pair"), "link of en-2");
  // Not a guess: the other one may be somebody's who looks at it now.
  assert.throws(() => demoMeant(demos, "/a"), /en-1[\s\S]*en-2/);
  assert.throws(() => demoMeant(demos, "/c"), /no demo of this checkout[\s\S]*zh-CN-3/);
  await assert.rejects(askDemo(base, "en-1", "next"), /nothing is held back/);
  await assert.rejects(askDemo(base, "en-1", "constructor"), /pair, next, offline/);
  assert.deepEqual(asked, []);
});

it("two development servers of one checkout run side by side, each with a cache of its own", { timeout: 40_000 }, async (t) => {
  const desktop = fileURLToPath(new URL("../apps/desktop", import.meta.url));
  const ports = await freePorts(2);
  for (const port of ports) {
    const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort"], {
      cwd: desktop,
      env: { ...process.env, GOOKO_DEV_CACHE: scratch("vite") },
      stdio: ["ignore", "ignore", "pipe"],
    });
    t.after(() => vite.kill("SIGKILL"));
    const said = text(vite.stderr);
    const answers = () =>
      fetch(`http://localhost:${port}`).then(
        ({ ok }) => ok,
        () => false,
      );
    const up = async () => {
      while (vite.exitCode === null && !(await answers())) await sleep(50);
      return "up";
    };
    // The second would end here, naming the first.
    assert.equal(await Promise.race([up(), once(vite, "exit").then(() => said)]), "up");
  }
});
