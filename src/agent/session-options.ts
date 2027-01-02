// What a session is opened with, and what goes with a message to it.
import type { ImageContent } from "@earendil-works/pi-ai";
import type { Disposition, QueuedPlace } from "./channel.ts";
import type { CoreOptions } from "./core.ts";
import type { ToolChoice } from "./loadout.ts";

export interface PromptOptionsIn {
  readonly images?: readonly ImageContent[] | undefined;
  /** Its name and place among the waiting messages when a turn is running; refused then without it. */
  readonly queue?: (Omit<QueuedPlace, "id"> & { readonly id?: string }) | undefined;
  /** The question it answers: a turn that rests on it goes on with the answer, which the question's call then asks for. */
  readonly answers?: string | undefined;
  readonly source: "rpc" | "extension";
  /** Called as soon as it is known what becomes of the message. */
  readonly taken?: (disposition: Disposition) => void;
}

export interface SessionOptions extends CoreOptions {
  readonly file: string;
  readonly cwd: string;
  /** For a session that does not exist yet. */
  readonly id: string;
  readonly tools: ToolChoice;
  /** `goOn` comes next: a run with a script in it is left as it is until then. */
  readonly goesOn?: boolean | undefined;
  /** The size, by the model's window, at which a run is compacted between two of its requests; without it, Pi's own. */
  readonly compactAt?: ((contextWindow: number) => number) | undefined;
  /** The store takes nothing any more, or what it has is not known here: only a new process can go on. */
  readonly onBroken: (error: unknown) => void;
}
