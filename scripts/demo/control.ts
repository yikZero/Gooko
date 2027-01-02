// A demo that runs, from another terminal: `pnpm demo pair | next | offline | down | online`. Each demo listens on a socket in its
// own folder, which only this account can enter.
import { readdirSync } from "node:fs";
import { createServer, request } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";

export interface DemoInfo {
  /** Its folder's. */
  readonly name: string;
  /** Whose code it runs. */
  readonly checkout: string;
  /** The iOS simulator it has. */
  readonly simulator?: string;
}
/** What can be asked of a demo; each answers with a line to print. */
export type DemoCommands = Readonly<Record<string, () => string | Promise<string>>>;

const socketOf = (base: string, name: string) => join(base, name, "control.sock");

/** Lets the demo of the folder `base`/`info.name` be found and asked. Not a reason to stay alive. */
export async function serveControl(base: string, info: DemoInfo, commands: DemoCommands): Promise<void> {
  const server = createServer((req, res) => {
    const name = req.url?.slice(1) ?? "";
    if (!name) return void res.end(JSON.stringify(info));
    const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
    if (!command) return void res.writeHead(404).end(`it can be asked for: ${Object.keys(commands).join(", ")}`);
    Promise.resolve()
      .then(command)
      .then(
        (said) => res.end(said),
        (error: unknown) => res.writeHead(500).end(error instanceof Error ? error.message : String(error)),
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketOf(base, info.name), resolve);
  });
  server.unref();
}

/** Asks a demo for `command` ("": who it is). Rejects with what it says when it cannot, and when it does not run. */
export function askDemo(base: string, name: string, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    request({ socketPath: socketOf(base, name), path: `/${command}` }, (res) => {
      text(res).then((said) => (res.statusCode === 200 ? resolve(said) : reject(new Error(said))), reject);
    })
      .on("error", reject)
      .end();
  });
}

/** The demos that run now, of every checkout. */
export async function runningDemos(base: string): Promise<DemoInfo[]> {
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  const asked = await Promise.allSettled(names.map((name) => askDemo(base, name, "")));
  return asked.flatMap((one) => (one.status === "fulfilled" ? [JSON.parse(one.value) as DemoInfo] : []));
}

/** The one meant: by its name, else the only one of this checkout. */
export function demoMeant(demos: readonly DemoInfo[], checkout: string, name?: string): DemoInfo {
  const fitting = demos.filter((demo) => (name === undefined ? demo.checkout === checkout : demo.name === name));
  if (fitting.length === 1) return fitting[0]!;
  const list = (fitting.length ? fitting : demos).map((demo) => `\n  ${demo.name}  ${demo.checkout}`).join("");
  if (fitting.length) throw new Error(`several demos of this checkout run, say which with --name:${list}`);
  throw new Error(`no demo ${name === undefined ? "of this checkout" : `“${name}”`} runs${list && `. Running:${list}`}`);
}

/** `count` ports nothing listens on. All are open at once before any is let go of, or the same one could come twice. */
export async function freePorts(count: number): Promise<number[]> {
  const probes = await Promise.all(
    Array.from({ length: count }, async () => {
      const probe = createTcpServer();
      await new Promise<void>((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", resolve);
      });
      return probe;
    }),
  );
  const ports = probes.map((probe) => (probe.address() as AddressInfo).port);
  await Promise.all(probes.map((probe) => new Promise((resolve) => probe.close(resolve))));
  return ports;
}
