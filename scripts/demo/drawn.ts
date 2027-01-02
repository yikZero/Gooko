// Which turns React draws again, counted in the page: what a turn costs when it is drawn for nothing is not seen on it.
import type { Page } from "playwright-core";

interface Fiber {
  readonly type: { readonly name?: string } | string | null;
  readonly flags: number;
  readonly memoizedProps: { readonly scopeKey?: string } | null;
  readonly alternate: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
}
declare global {
  interface Window {
    /** The turns drawn since it was emptied, each as often as it was. */
    drawnTurns?: string[];
  }
}

/** From the next load of the page on. React tells its developer tools of each commit, and this stands in for them. */
export async function countTurns(page: Page): Promise<{ readonly reset: () => Promise<void>; readonly drawn: () => Promise<readonly string[]> }> {
  await page.addInitScript(() => {
    const drawn: string[] = [];
    window.drawnTurns = drawn;
    const look = (first: Fiber | null) => {
      for (let fiber = first; fiber; fiber = fiber.sibling) {
        // `PerformedWork`: its function ran in this commit.
        if (fiber.flags & 1 && typeof fiber.type === "function" && (fiber.type as { name: string }).name === "TurnWork")
          drawn.push(fiber.memoizedProps?.scopeKey ?? "");
        // The same children: nothing under it was drawn.
        if (fiber.child !== fiber.alternate?.child) look(fiber.child);
      }
    };
    Object.assign(window, {
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        renderers: new Map(),
        supportsFiber: true,
        inject: () => 1,
        checkDCE() {},
        onScheduleFiberRoot() {},
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
        onCommitFiberRoot: (_: number, root: { readonly current: Fiber }) => look(root.current),
      },
    });
  });
  return {
    reset: () => page.evaluate(() => void window.drawnTurns!.splice(0)),
    drawn: () => page.evaluate(() => window.drawnTurns!),
  };
}
