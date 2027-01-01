// The work of a turn, from its first message until nothing is left to do, or until all that is left is a question.
import type { Submission } from "@earendil-works/pi-durable";
import type { RunStep } from "../shared/live-turn.ts";
import type { Input } from "./notes.ts";

/** From a run's first message until nothing is left to do. */
export interface Run {
  /** Another one once an extension has stopped the model and the run goes on with what waits. */
  stop: AbortController;
  /** Where it is. `answering`: Durable is at work on it. */
  at: RunStep;
  /** All it has left is a question to its person (`Rests`): what goes on after that is another run. */
  readonly rested: PromiseWithResolvers<void>;
  /** Steers handed over between two requests. */
  readonly asked: { readonly submission: Submission; readonly input: Input }[];
}

export const newRun = (at: RunStep): Run => ({ stop: new AbortController(), at, rested: Promise.withResolvers(), asked: [] });
