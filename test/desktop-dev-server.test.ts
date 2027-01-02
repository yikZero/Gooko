// The desktop app's development server (apps/desktop/vite.config.ts), which `pnpm demo --dev` and `pnpm test:pages` open.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scratch } from "./temp.ts";

const desktop = fileURLToPath(new URL("../apps/desktop/", import.meta.url));

interface DevServer {
  transformRequest(url: string): Promise<{ readonly code: string } | null>;
  close(): Promise<void>;
}

// Asked within the first 50 ms, Vite counted the file among those its dependencies wait for, while the file waited for
// them: the window stayed empty.
test("a file asked for while the dependencies are still prepared is answered", async (t) => {
  const before = process.cwd();
  t.after(() => process.chdir(before));
  // Where `vite` runs: StyleX looks for its packages from there.
  process.chdir(desktop);
  process.env.GOOKO_DEV_CACHE = scratch("vite");
  const vite = (await import(pathToFileURL(createRequire(join(desktop, "package.json")).resolve("vite")).href)) as {
    createServer(config: object): Promise<DevServer>;
  };
  const server = await vite.createServer({ root: desktop, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false } });
  t.after(() => server.close());
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error("no answer in 30 s")), 30_000);
  // Its import of StyleX is one of the prepared dependencies.
  const file = await Promise.race([server.transformRequest("/src/theme/tokens.stylex.ts"), late.promise]).finally(() => clearTimeout(timer));
  assert.match(file?.code ?? "", /--gooko-page/);
});
