// Bundles Electron's main process and its preload (electron/) into dist-electron/, the files the app runs:
// main.cjs with the packages it needs left as requires, and preload.cjs as the one file a sandboxed preload must be.
//   node scripts/build-electron.mjs
import { mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "rolldown";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "electron");
const out = join(root, "dist-electron");
/** What the main process loads at run time from node_modules (scripts/package.mjs stages it). */
export const ELECTRON_MAIN_DEPS = ["ws"];

/** A sandboxed preload can load `electron` and nothing else: anything left as a require would fail in the window. */
function assertSelfContainedPreload(file) {
  const foreign = [...readFileSync(file, "utf8").matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]).filter((id) => id !== "electron");
  if (foreign.length) throw new Error(`dist-electron/preload.cjs requires ${[...new Set(foreign)].join(", ")}; a sandboxed preload may only require electron`);
}

export async function buildElectron() {
  // Built elsewhere and put in place whole: another app of this checkout may be starting from these files.
  const fresh = join(root, "node_modules", `.electron-${process.pid}`);
  mkdirSync(out, { recursive: true });
  try {
    await Promise.all([
      build({
        input: join(source, "main.ts"),
        platform: "node",
        logLevel: "warn",
        external: ["electron", "original-fs", ...ELECTRON_MAIN_DEPS, /^node:/],
        output: { file: join(fresh, "main.cjs"), format: "cjs" },
      }),
      build({
        input: join(source, "preload.ts"),
        platform: "node",
        logLevel: "warn",
        external: ["electron"],
        output: { file: join(fresh, "preload.cjs"), format: "cjs" },
      }),
    ]);
    assertSelfContainedPreload(join(fresh, "preload.cjs"));
    for (const file of ["main.cjs", "preload.cjs"]) renameSync(join(fresh, file), join(out, file));
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildElectron();
  console.log("electron: built dist-electron/");
}
