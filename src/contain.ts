import { type LogArea, type LogFields, log } from "./log.ts";

/**
 * Does `work` and only logs an error of it. For what a timer, a socket or a child process has the server do: nobody
 * awaits it there, so a throw (a store that takes no write) would end the server and everybody's turns.
 */
export function contain(area: LogArea, what: string, work: () => void, about?: LogFields): void {
  try {
    work();
  } catch (error) {
    log.error(area, `${what} failed`, { ...about, error });
  }
}

/** The same for a conversation's own things. */
export const containIn = (id: string, what: string, work: () => void): void => contain("conversation", what, work, { conversation: id });
