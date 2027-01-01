// TanStack Query as the desktop's hooks import it: `require` loads another copy, with a React context of its own.
import { createRequire } from "node:module";

const path = createRequire(new URL("../apps/desktop/package.json", import.meta.url)).resolve("@tanstack/react-query");
const query = await import(path.replace(/\.cjs$/, ".js"));
export const { focusManager, QueryClient, QueryClientProvider } = query;
// It looked for a `window` as it loaded, which may be before react-root.ts made one; on a server nothing is polled.
query.environmentManager.setIsServer(() => false);
