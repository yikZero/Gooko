import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { endCommand, killCommand, killEnding, signalProcess } from "../src/signals.ts";
import { gone } from "./scenarios/control.ts";

/** A command as Gooko starts it, whose child is in a process group of its own and ignores SIGTERM. */
async function commandWithChild(): Promise<{ readonly pid: number; readonly child: number }> {
  const inner = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); process.stdout.write(String(process.pid));`;
  const outer = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(inner)}], { detached: true, stdio: "inherit" });`;
  const command = spawn(process.execPath, ["-e", outer], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const [out] = (await once(command.stdout, "data")) as [Buffer];
  return { pid: command.pid!, child: Number(out) };
}

for (const [name, end] of [
  ["killed", killCommand],
  ["asked to end", (pid: number) => endCommand(pid, 50)],
  [
    "asked to end as the server stops",
    (pid: number) => {
      endCommand(pid, 60_000);
      killEnding();
    },
  ],
] as const)
  test(`a command that is ${name} leaves nothing running that it had put in a group of its own`, async (t) => {
    const { pid, child } = await commandWithChild();
    t.after(() => signalProcess(child, "SIGKILL"));
    end(pid);
    assert.ok(await gone(child));
    assert.ok(await gone(pid));
  });
