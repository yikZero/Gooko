// The person's own words that go along with work an assistant hands out. They are kept beside its brief, one text for
// each of their messages, never in it: people read the two apart, and only the model gets them as one text, written here.

/** Between two of their messages: quoted, a paragraph break inside one message would look the same. */
export const MESSAGE_BREAK = "\n\n---\n\n";

/** The words that go along with `brief`: none when it already quotes them. */
export function wordsBeside(brief: string, said: readonly string[] | undefined): readonly string[] | undefined {
  return said?.length && !brief.includes(said.join(MESSAGE_BREAK)) ? said : undefined;
}

/**
 * What the model gets: the brief with the person's words under it. A session reads the request as it was made, not only
 * as it was retold.
 */
export function briefWithPersonWords(brief: string, said: readonly string[] | undefined): string {
  if (!said?.length) return brief;
  const quoted = said
    .join(MESSAGE_BREAK)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${brief}\n\n---\nYour person's own words that led to this, word for word. The brief above is your task; this is for their wording and the details a retelling loses, not for taking on parts of it the brief did not give you.\n\n${quoted}`;
}

/** How the apps get them with an assistant's message. Its files are the person's too, so files alone are said as well. */
export function handedWith(said: readonly string[] | undefined, files: readonly unknown[] | undefined): { readonly said?: readonly string[] } {
  return said || files?.length ? { said: said ?? [] } : {};
}

/** All that was written in one text, for what reads a message without showing whose words they are: search, memory. */
export function briefAndWords(brief: string, said: readonly string[] | undefined): string {
  return [brief, ...(said ?? [])].join("\n\n");
}

/** The words of a stored message; undefined for anything else. */
export function parseSaid(raw: unknown): readonly string[] | undefined {
  return Array.isArray(raw) && raw.length > 0 && raw.every((text) => typeof text === "string") ? (raw as string[]) : undefined;
}
