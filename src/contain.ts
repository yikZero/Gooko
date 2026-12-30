/**
 * Does `work` and only logs an error of it. For what a timer, a socket or a child process has the server do: nobody
 * awaits it there, so a throw (a store that takes no write) would end the server and everybody's turns.
 */
export function contain(what: string, work: () => void): void {
  try {
    work();
  } catch (error) {
    console.error(`${what} failed:`, error);
  }
}
