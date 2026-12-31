// The scroll lab's scenarios about a step while its command runs: nothing it prints, nor a wait before it starts, moves
// what is around it.
import type { LiveEvent, ProjectedEntry } from "../../../../src/protocol.ts";
import { toolStepOf } from "../../../../src/shared/tool-step.ts";
import { reduceClientLiveEvent } from "../clientLive.ts";
import type { ConversationView } from "../clientTypes.ts";

interface Lab {
  readonly history: ProjectedEntry[];
  /** A person's message, and the turn it begins. */
  readonly turn: ProjectedEntry[];
  readonly working: ConversationView["state"];
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly apply: (change: (view: ConversationView) => ConversationView) => Promise<unknown>;
  readonly snap: (name: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly truthy: (name: string, ok: boolean, detail?: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
}

/** The step says that it waits, in the language of the machine. */
const SAYS_WAITING = /Computer busy, waiting to start|电脑正忙，等待开始/;
/** Longer than any delay after which a step could begin to show more of itself. */
const WHILE_MS = 1500;

export const stepOutputScenarios = (lab: Lab): Record<string, () => Promise<unknown>> => ({
  /** A command waits for room, starts, prints for a while: its row and all around it stay as they were. */
  async stepKeepsItsHeight() {
    await lab.mount(lab.history);
    const send = (event: LiveEvent) => lab.apply((view) => reduceClientLiveEvent(view, event));
    const told = (tail: string, waits = false) =>
      send({ type: "tool_execution_update", toolCallId: "runs", tail, ...(waits ? { waitsForRoom: true as const } : {}) });
    await lab.apply((v) => ({ ...v, entries: [...v.entries, lab.turn[0]!], total: v.total + 1, state: lab.working }));
    const args = { command: "pnpm test", description: "Run the tests" };
    await send({ type: "tool_execution_start", toolCallId: "runs", toolName: "bash", args, step: toolStepOf("bash", args) });
    await lab.sleep(500);
    const steps = () => lab.box().querySelector<HTMLElement>('[data-active="true"]')!;
    const height = () => steps().getBoundingClientRect().height;
    const was = height();
    await told("Waiting for other work: the computer is overloaded", true);
    await lab.sleep(WHILE_MS);
    await lab.snap("step-waits");
    lab.truthy("the step says that it waits", SAYS_WAITING.test(steps().textContent), steps().textContent);
    lab.atMost("waiting takes no room", Math.abs(height() - was), 0);
    await told("");
    lab.truthy("started, it no longer says so", !SAYS_WAITING.test(steps().textContent), steps().textContent);
    const moved: number[] = [];
    for (const line of ["ok 1 - boot", "ok 2 - login", "ok 3 - search"]) {
      await told(line);
      await lab.sleep(WHILE_MS / 3);
      moved.push(Math.abs(height() - was));
    }
    await lab.snap("step-prints");
    lab.atMost("output takes no room", Math.max(...moved), 0);
  },
});
