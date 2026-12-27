// `server/bin/secret-get`: the stable command Pi's MCP servers run for a saved secret (src/mcp/agent.ts secretCommand).
// It is written at every start, so it always runs this install's Node and code, wherever an update put them (the app's
// copy sits under a path with spaces: every path is quoted).
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { keyFilePath } from "./master-key.ts";

export const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export const secretGetPath = (root: string): string => join(root, "server", "bin", "secret-get");

/**
 * The shell's way to run one of this install's files that opens the vault, from an environment that carries a project's
 * variables: `clean` drops what could load other code into Node or point it at another key, `run` sets Gooko's own
 * home and key file and becomes that process.
 */
export function ownNodeCommand(root: string, entry: URL): { readonly clean: string; readonly run: string } {
  const keyFile = process.env.GOOKO_VAULT_KEY_FILE?.trim() ? keyFilePath(root) : undefined;
  return {
    clean: "unset NODE_OPTIONS NODE_PATH GOOKO_VAULT_KEY GOOKO_VAULT_KEY_FILE",
    run: `GOOKO_HOME=${shellQuote(root)} ${keyFile ? `GOOKO_VAULT_KEY_FILE=${shellQuote(keyFile)} ` : ""}exec ${shellQuote(process.execPath)} ${shellQuote(fileURLToPath(entry))}`,
  };
}

export function writeSecretGet(root: string): void {
  const path = secretGetPath(root);
  const { clean, run } = ownNodeCommand(root, new URL("./secret-get.ts", import.meta.url));
  const script = ["#!/bin/sh", "# Written by the Gooko server at start: prints one saved secret for Pi's MCP servers.", clean, `${run} "$@"`, ""].join("\n");
  let current = "";
  try {
    current = readFileSync(path, "utf8");
  } catch {}
  if (current === script) return;
  mkdirSync(join(root, "server", "bin"), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, script, { mode: 0o700 });
  chmodSync(tmp, 0o700);
  renameSync(tmp, path);
}
