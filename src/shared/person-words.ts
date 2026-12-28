// The person's own words that go along with work an assistant hands out, under its brief. This is the one place that
// writes them into that message for the model and takes them out of it again for people, who read the two apart.

/** Between two of their messages: quoted, a paragraph break inside one message would look the same. */
export const MESSAGE_BREAK = "\n\n---\n\n";

/** What tells the model whose words follow. Messages already stored hold it: change it only together with `HANDED`. */
const INTRO =
  "Your person's own words that led to this, word for word. The brief above is your task; this is for their wording and the details a retelling loses, not for taking on parts of it the brief did not give you.";
/** The last such block, which reaches to the end of the message. */
const HANDED = /^([\s\S]*)\n\n---\nYour person's own words that led to this, word for word\.[^\n]*\n\n((?:>[^\n]*(?:\n|$))+)$/;

/**
 * The first message of work an assistant hands out, with the person's own words under its brief: a session reads the
 * request as it was made, not only as it was retold. Left as it is when the brief already quotes them.
 */
export function briefWithPersonWords(brief: string, said: string | undefined): string {
  if (!said || brief.includes(said)) return brief;
  const quoted = said
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${brief}\n\n---\n${INTRO}\n\n${quoted}`;
}

/** The brief, and what the person said, a text for each of their messages: none when nothing went along. */
export function splitPersonWords(message: string): { readonly brief: string; readonly said: readonly string[] } {
  const [, brief, quoted] = HANDED.exec(message) ?? [];
  if (brief === undefined || quoted === undefined) return { brief: message, said: [] };
  const said = quoted.replace(/^> ?/gm, "").trimEnd().split(MESSAGE_BREAK);
  return { brief, said: said.filter((text) => text.trim()) };
}

/**
 * A handed-out message as the apps get it. `said` is there with files too: an assistant's own message has none, so
 * those with it are the person's, as the words are.
 */
export function handedOut(message: string, hasFiles: boolean): { readonly text: string; readonly said?: readonly string[] } {
  const { brief, said } = splitPersonWords(message);
  return said.length > 0 || hasFiles ? { text: brief, said } : { text: brief };
}

/** A handed-out message as people search it and see its first words: without the line meant for the model. */
export function withoutModelIntro(message: string): string {
  const { brief, said } = splitPersonWords(message);
  return [brief, ...said].join("\n\n");
}
