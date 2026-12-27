// Which model providers the install can reach: the one place that says so, for the pickers and for who runs on what.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GookoHome } from "../home.ts";

/**
 * Providers Gooko's Pi is signed in to (auth.json's keys; nothing else is read from it) or that its models.json sets up
 * (a local or custom one). Undefined when there is none: then none can be told from another.
 */
export function reachedProviders(home: Pick<GookoHome, "piDir">): ReadonlySet<string> | undefined {
  const providers = new Set([...keysOf(join(home.piDir, "auth.json")), ...keysOf(join(home.piDir, "models.json"), "providers")]);
  return providers.size > 0 ? providers : undefined;
}

/** The names last read from each file, for as long as it stays as it was: every list of conversations asks. */
const read = new Map<string, { readonly stamp: string; readonly keys: readonly string[] }>();

function keysOf(file: string, within?: string): readonly string[] {
  try {
    const { ino, mtimeMs, size } = statSync(file);
    const stamp = `${ino} ${mtimeMs} ${size}`;
    const last = read.get(file);
    if (last?.stamp === stamp) return last.keys;
    const json = JSON.parse(readFileSync(file, "utf8"));
    const keys = Object.keys((within ? json[within] : json) ?? {});
    read.set(file, { stamp, keys });
    return keys;
  } catch {
    return [];
  }
}
