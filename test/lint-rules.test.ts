// Our own Biome rules (scripts/biome/*.grit) still fire where biome.json says, and only on what they are about: a rule
// that stops matching after a Biome update, or an override whose globs no longer reach the files, is silent otherwise.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Per rule file: where the code stands, code it refuses, and the same code as it should be. */
const CASES: Record<string, readonly (readonly [path: string, refused: string, fine: string])[]> = {
  "desktop-ui-rules.grit": [
    ["apps/desktop/src/x.tsx", "export const a = <dialog>1</dialog>;", "export const a = <div>1</div>;"],
    ["apps/desktop/src/x.tsx", 'export const a = <input type="date" />;', 'export const a = <input type="text" />;'],
    ["apps/desktop/src/x.ts", 'export const a = { cursor: "pointer" };', 'export const a = { cursor: "text" };'],
    ["apps/desktop/src/x.ts", 'export const a = { "[data-open]": 1 };', 'export const a = { "::before": 1 };'],
    ["apps/desktop/src/x.ts", "export const a = (b: string) => ({ border: `1px solid ${b}` });", "export const a = (b: string) => ({ borderColor: `${b}` });"],
    [
      "apps/desktop/src/x.ts",
      'export const a = stylex.keyframes({ to: { rotate: "360deg" } });',
      'export const a = stylex.keyframes({ to: { transform: "rotate(1turn)" } });',
    ],
    [
      "apps/desktop/src/x.tsx",
      'export const a = (b: string) => <button type="button" aria-label={b} title={b} />;',
      'export const a = (b: string) => <button type="button" aria-label={b} />;',
    ],
  ],
  "main-process.grit": [
    ["apps/desktop/electron/x.ts", "export const a = async () => fs.copyFileSync(b, c);", "export const a = async () => fs.promises.copyFile(b, c);"],
    ["apps/desktop/electron/x.ts", "export async function a() { return fs.readSync(b); }", "export function a() { return fs.readSync(b); }"],
    ["apps/desktop/electron/x.ts", 'export const a = (b: unknown) => String(b ?? "");', "export const a = (b: unknown) => String(b);"],
  ],
  "no-double-cast.grit": [["src/x.ts", "export const a = 1 as unknown as string;", 'export const a = "1" as string;']],
  "one-place.grit": [
    ["src/x.ts", 'export const a = () => process.kill(1, "SIGTERM");', 'export const a = () => signalProcess(1, "SIGTERM");'],
    ["extensions/x.ts", 'export const a = import.meta.resolve("ws");', 'export const a = findPackageJSON("ws");'],
    ["src/x.ts", 'import { createInterface } from "node:readline";', 'import { jsonLines } from "./jsonl.ts";'],
    ["src/signals.ts", "", "export const a = () => process.kill(1, 0);"],
  ],
  "request-frame.grit": [["apps/desktop/src/x.ts", 'export const a = { t: "request" };', 'export const a = { t: "hello" };']],
  "stylex-defs-file.grit": [
    ["apps/desktop/src/x.ts", "export const a = stylex.defineVars({});", "export const a = stylex.create({});"],
    ["apps/desktop/src/x.stylex.ts", "", "export const a = stylex.defineVars({});"],
  ],
  "text-cut.grit": [
    ["src/x.ts", "export const a = (b: string) => `${b.slice(0, 9)}…`;", "export const a = (b: string) => `${safeSlice(b, 0, 9)}…`;"],
    ["apps/desktop/src/x.tsx", "export const a = (b: string) => `…${b.slice(-9)}`;", "export const a = (b: string) => `…${safeSlice(b, -9)}`;"],
  ],
  "typed-ipc.grit": [["apps/desktop/electron/x.ts", 'ipcMain.handle("a", b);', "handleIpc(ipcMain, b);"]],
  "visible-text.grit": [["apps/desktop/src/x.tsx", "export const a = <p>Two words</p>;", 'export const a = <p>{t("a")}</p>;']],
  "whole-characters.grit": [
    ["src/x.ts", "export const a = (b: string) => b.trim().slice(0, 9);", "export const a = (b: string) => safeSlice(b.trim(), 0, 9);"],
    ["apps/desktop/src/x.ts", "export const a = (b: Error) => String(b).slice(-9);", "export const a = (b: Error) => safeTail(String(b), 9);"],
  ],
};

test("every Biome rule of ours refuses the code it was written for and lets the right code through", () => {
  assert.deepEqual(
    readdirSync(join(root, "scripts/biome")).filter((name) => !(name in CASES)),
    [],
    "a rule file without a case here",
  );
  // The repository's configuration over a folder of the cases, each under the path it stands for.
  const dir = scratch("lint-rules");
  cpSync(join(root, "biome.json"), join(dir, "biome.json"));
  cpSync(join(root, "scripts/biome"), join(dir, "scripts/biome"), { recursive: true });
  const expected = new Map<string, { code: string; refused: boolean }>();
  let n = 0;
  for (const [path, ...codes] of Object.values(CASES).flat()) {
    codes.forEach((code, i) => {
      if (!code) return;
      // A path of its own for each, except where the rule names the file.
      const file = path.includes("/x.") ? path.replace("/x.", `/x${++n}.`) : path;
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), `${code}\n`);
      expected.set(file, { code, refused: i === 0 });
    });
  }
  const run = spawnSync(
    join(root, "node_modules/.bin/biome"),
    ["lint", "--vcs-enabled=false", "--only=plugin", "--reporter=json", "--max-diagnostics=none", "src", "extensions", "apps"],
    { cwd: dir, encoding: "utf8", timeout: 30_000 },
  );
  const { diagnostics } = JSON.parse(run.stdout) as { diagnostics: { category: string; location: { path: string } }[] };
  const refused = new Set(diagnostics.filter((d) => d.category === "plugin").map((d) => d.location.path));
  for (const [file, { code, refused: wanted }] of expected)
    assert.equal(refused.has(file), wanted, `${file} ${wanted ? "must be refused" : "must pass"}: ${code}`);
});
