// Before a build or a test run starts, the server is asked whether the computer has room for it (src/jobs/room.ts). Any
// other command starts at once: it is over soon, and may be what ends the overload.
import type { AgentToolUpdateCallback } from "@earendil-works/pi-coding-agent";
import { WAITS_FOR_ROOM } from "../src/shared/room-wait.ts";
import { runsBuildOrTests } from "../src/shared/tool-step.ts";
import { askUntil, type HostCall } from "./host.ts";

export interface RoomCall {
  readonly signal?: AbortSignal | undefined;
  /** Whether its person has written something the model is to read: then the wait ends, and the command starts. */
  readonly steered: () => boolean;
  /** The tool's own: tells the person that it waits, and when that is over. */
  readonly onUpdate?: AgentToolUpdateCallback<unknown> | undefined;
}

/** Returns when the command may start; a server that cannot say holds nothing back. Throws when the call is stopped. */
export async function waitForRoom(host: HostCall, command: string, { signal, steered, onUpdate }: RoomCall): Promise<void> {
  if (!runsBuildOrTests(command)) return;
  let told = false;
  try {
    const answer = await host<{ held?: string }>("command_room", {}, signal);
    if (!answer?.held) return;
    onUpdate?.({ content: [{ type: "text", text: answer.held }], details: WAITS_FOR_ROOM });
    told = true;
    await askUntil((stop) => host("command_room", { wait: true }, stop), { signal, steered });
  } catch {
    // stopped, or the server cannot say
  }
  if (signal?.aborted) throw new Error("aborted");
  // A command can run for long before it prints anything.
  if (told) onUpdate?.({ content: [], details: undefined });
}
