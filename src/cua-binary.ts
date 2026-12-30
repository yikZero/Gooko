// Which cua-driver is on this computer: its path, and whether it is the release Gooko works with.
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CUA_DRIVER_VERSION } from "./shared/cua-driver.ts";

const execFileAsync = promisify(execFile);

const MACOS_CANDIDATES = ["/Applications/CuaDriver.app/Contents/MacOS/cua-driver", "/opt/homebrew/bin/cua-driver", "/usr/local/bin/cua-driver"];
/** Where the driver's Linux installer puts it (cua.ai/docs/cua-driver), before PATH. */
const linuxCandidates = (env: NodeJS.ProcessEnv) => [join(env.HOME || homedir(), ".local", "bin", "cua-driver"), "/usr/local/bin/cua-driver"];
const candidates = (env: NodeJS.ProcessEnv) => (process.platform === "darwin" ? MACOS_CANDIDATES : linuxCandidates(env));

/** `installed`: where its installers put it, looked at before PATH. */
export function findCuaDriverBinary(env: NodeJS.ProcessEnv = process.env, installed: readonly string[] = candidates(env)): string | undefined {
  const override = env.GOOKO_CUA_DRIVER_BIN?.trim();
  // The one it names, or none: not another one that happens to be there.
  if (override) return existsSync(override) ? override : undefined;
  const onPath = (env.PATH ?? "").split(":").flatMap((dir) => (dir ? [join(dir, "cua-driver")] : []));
  return [...installed, ...onPath].find((path) => existsSync(path));
}

const versions = new Map<string, string>();

/** The release of the driver at `bin` (`cua-driver --version`), asked again when the file was replaced; undefined: it did not say. */
export async function driverVersion(bin: string): Promise<string | undefined> {
  try {
    const { mtimeMs, size } = statSync(bin);
    const key = `${bin}\0${mtimeMs}\0${size}`;
    let version = versions.get(key);
    if (version === undefined) {
      const { stdout } = await execFileAsync(bin, ["--version"], { timeout: 10_000 });
      version = /\d+(?:\.\d+)+\S*/.exec(stdout)?.[0];
      if (version !== undefined) versions.set(key, version);
    }
    return version;
  } catch {
    return undefined;
  }
}

export const isDriverRelease = async (bin: string): Promise<boolean> => (await driverVersion(bin)) === CUA_DRIVER_VERSION;
