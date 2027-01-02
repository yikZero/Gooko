// Pi's own bash tool, re-registered with an optional `description` the apps show instead of the raw command, run in
// order with the other calls of its message, and moved to the background when it takes long.
import { type AgentToolUpdateCallback, type BashToolDetails, createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type MoveCall, MovedToBackground, type MoveOptions, movingBashOperations, runningTwin } from "./bash-to-background.ts";
import { waitForRoom } from "./command-room.ts";
import type { HostCall } from "./host.ts";

interface Moving extends MoveOptions, Pick<MoveCall, "steered"> {
  readonly host: HostCall;
}

const PARAMETERS = Type.Object({
  description: Type.Optional(
    Type.String({
      description:
        "What this command does, in a few words, in the language your person writes in (for example: Run the unit tests). Shown to your person in place of the command.",
    }),
  ),
  command: Type.String({ description: "Shell command to execute" }),
  timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })),
});
/** The same where a command can go on in the background: a run's cannot. */
const MOVING_PARAMETERS = Type.Object({
  ...PARAMETERS.properties,
  // True is what lets them run: a model that fills in what it did not think about writes false or null.
  later_calls_independent: Type.Optional(
    Type.Boolean({
      description:
        "true: no later call in this message needs what this command prints, makes or changes, so they run even when it goes on in the background. Left out or false, they are not run then. When unsure, false.",
    }),
  ),
});

/** Pi gives a call made by another tool the id `<calling id>/<n>`. */
const isNested = (toolCallId: string) => toolCallId.includes("/");

/**
 * Pi's bash with a short description the apps show instead of the raw command. Execution, output and rendering stay
 * Pi's (docs/pi-reuse.md); approval still looks at `command` only.
 *
 * Sequential: Pi runs a message's calls at the same time unless one of them is, and models put a command and what
 * depends on it in one message (make an image and read it, wait and then look at a page), as they would where commands
 * run in order. With bash in it, the message's calls run one after another, in the order written.
 *
 * With `moving`, a command that takes long goes on in the background (extensions/bash-to-background.ts). What follows it
 * in its message is then not run, since it may have been written for the result, unless the model said with the command
 * that nothing was (`later_calls_independent: true`). Only the model knows: nothing here guesses it from the calls. A
 * codemode script's command does not move: the script needs its exit code. Either way a build or test run waits to start
 * while the computer is overloaded (extensions/command-room.ts).
 */
export function registerDescribedBash(pi: ExtensionAPI, moving?: Moving) {
  const bash = createBashToolDefinition(process.cwd());
  /** The commands of this message that went on in the background: one that what follows may need, and any. */
  let neededId: string | undefined;
  let movedId: string | undefined;
  if (moving) {
    pi.on("turn_start", () => {
      neededId = undefined;
      movedId = undefined;
    });
    pi.on("tool_call", ({ toolCallId }) => {
      // Of a script that runs already: it is not cut off half way.
      if (isNested(toolCallId)) return undefined;
      // A message to be read now goes before what was written without knowing it.
      const id = neededId ?? (moving.steered() ? movedId : undefined);
      if (!id) return undefined;
      return {
        block: true,
        reason: `Not run: the command before it in this message still runs (${id}). Do this once it has ended, or now if it does not depend on it.`,
      };
    });
  }
  pi.registerTool<typeof MOVING_PARAMETERS, BashToolDetails | undefined>({
    ...bash,
    ...(moving
      ? { description: `${bash.description} One that takes longer than a minute goes on in the background: you get its job id, and are told when it ends.` }
      : {}),
    executionMode: "sequential",
    parameters: (moving ? MOVING_PARAMETERS : PARAMETERS) as typeof MOVING_PARAMETERS,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { description, later_calls_independent: independent, ...input } = params;
      if (!moving) return bash.execute(toolCallId, input, signal, onUpdate, ctx);
      const nested = isNested(toolCallId);
      const twin = nested ? undefined : runningTwin(moving.dir, input.command, ctx.cwd);
      if (twin) {
        throw new Error(
          `Not started: this same command still runs in the background as ${twin}, and a message comes when it ends. To run it anew, stop_job ${twin} first.`,
        );
      }
      const { steered } = moving;
      await waitForRoom(moving.host, input.command, { signal, steered, onUpdate: onUpdate as AgentToolUpdateCallback<unknown> | undefined });
      if (nested) return bash.execute(toolCallId, input, signal, onUpdate, ctx);
      const call: MoveCall = {
        steered,
        handOver: (command) => moving.host("adopt_job", { ...command, description: description ?? "" }),
        stop: (id) => moving.host("stop_job", { id }),
      };
      try {
        return await createBashToolDefinition(ctx.cwd, { operations: movingBashOperations(moving, call) }).execute(toolCallId, input, signal, onUpdate, ctx);
      } catch (error) {
        if (!(error instanceof MovedToBackground)) throw error;
        movedId = error.id;
        if (independent !== true) neededId = error.id;
        // For scripts, whose commands are never moved; but a result without it is reported as a fault of the tool.
        const structuredContent = { output: error.text, truncated: false, exit_code: -1, wall_time_seconds: 0 };
        return { content: [{ type: "text", text: error.text }], details: undefined, structuredContent };
      }
    },
  });
}
