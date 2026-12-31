// How a command that waits to start says so (extensions/command-room.ts): a mark on the tool's update beside its words, so
// nobody has to tell the reason of a wait from a line the command printed.

/** The `details` of the update of a tool that waits for room on the computer. */
export const WAITS_FOR_ROOM = { waitsForRoom: true } as const;

/** Whether a tool's update (`partialResult`) says that it waits for room. */
export const waitsForRoom = (partial: unknown): boolean =>
  (partial as { details?: { waitsForRoom?: unknown } | null } | null | undefined)?.details?.waitsForRoom === true;
