// First-run setup's code, in a file of its own: most windows never need it. Fetched by the welcome page before it is
// wanted.
import { viewCode } from "../../lazyView.ts";

export const setupCode = viewCode(() => import("./FirstRunSetup.tsx").then((m) => m.FirstRunSetup));
