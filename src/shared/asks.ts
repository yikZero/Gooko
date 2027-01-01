/** Tools that ask the person. The server knows what came of a question, so asking it again is safe. */
const ASKS: ReadonlySet<string> = new Set(["ask_user"]);
export const asksPerson = (name: string): boolean => ASKS.has(name);
