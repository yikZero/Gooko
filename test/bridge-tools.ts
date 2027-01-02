// The tools the bridge (extensions/gooko-bridge.ts) gives each kind of conversation, registered on a stand-in for Pi.

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import gookoBridge from "../extensions/gooko-bridge.ts";
import type { BridgeAudience } from "../src/shared/bridge-methods.ts";
import "./clean-env.mjs";

export const AUDIENCES: readonly BridgeAudience[] = ["main", "assistant", "session", "run"];

type Handler = (event: unknown, ctx: unknown) => unknown;

/** The tools and event handlers the bridge registers in a conversation launched with `env`. */
export function inspectBridge(env: Record<string, string>): { tools: Map<string, ToolDefinition>; handlers: Map<string, Handler[]> } {
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, Handler[]>();
  const nothing = () => undefined;
  const pi = new Proxy(
    {
      registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
      on: (event: string, handler: Handler) => {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      getAllTools: () => [],
      getActiveTools: () => [],
    } as Record<string, unknown>,
    {
      get: (target, key: string) => target[key] ?? nothing,
    },
  ) as unknown as ExtensionAPI;
  const keys = Object.keys(process.env).filter((key) => key.startsWith("GOOKO_"));
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, env);
  try {
    gookoBridge(pi);
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, before);
  }
  return { tools, handlers };
}

/** Reminders and Calendar turned on (they are off by default, and never a member's: test/mac-apps.test.ts). */
const MAC_APPS = { GOOKO_MAC_APPS: "reminders,calendar,shortcuts" };

/** Where a conversation keeps the logs of its background work; a run has none. */
const JOBS = { GOOKO_JOBS_DIR: "/nowhere/jobs" };

/** Another computer the person's agents may use (none by default: test/machines.test.ts). */
const MACHINES = { GOOKO_MACHINES: JSON.stringify([{ id: "there", name: "Laptop" }]) };

/** The environment each kind of conversation is launched with, everything it can have turned on. */
export const LAUNCH: Record<BridgeAudience, Record<string, string>> = {
  main: { ...JOBS, ...MAC_APPS, ...MACHINES, GOOKO_KIND: "main", GOOKO_MEMBERS: JSON.stringify([{ name: "Bob", assistant: "Gooko" }]) },
  assistant: { ...JOBS, ...MAC_APPS, ...MACHINES, GOOKO_KIND: "assistant" },
  session: { ...JOBS, ...MAC_APPS, ...MACHINES, GOOKO_KIND: "session", GOOKO_PROJECT: "app" },
  run: { ...MAC_APPS, GOOKO_KIND: "run", GOOKO_ROUTINE_SECRETS: "1" },
};
