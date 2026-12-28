// A task named in a reply is a link to it: `[its title](gooko://tasks/<id>)`, written by the model with the id a tool gave
// it. What the model wrote is not trusted: as the text goes to the apps, a link to a task of the reader's own says the
// title that task has now, and any other id leaves only the words, so nobody learns of someone else's task by its id.
//
// The apps show the title and the state of the tasks they were sent (`TaskInfo`), so a name changed later changes in what
// they already have. Those are every open task and the ones finished in the last days: a link to one that is not among
// them is to a finished task, under the title written here.

import { type RewrittenTarget, rewriteMarkdownTargets } from "../files/markdown-rewrite.ts";
import type { Store } from "../store.ts";

/** What a link to the task `id` is for `userId`. */
export function taskTarget(store: Store, userId: string | undefined, id: string): RewrittenTarget {
  const task = store.tasks.get(id);
  return task && task.userId === userId ? { kind: "task", title: task.title } : { kind: "words" };
}

/** A conversation's text with its links to tasks as its person's apps get them; its other links stay as they are. */
export function linkTasks(store: Store, conversationId: string, markdown: string): string {
  if (!/gooko:\/\/tasks\//i.test(markdown)) return markdown;
  const userId = store.conversation(conversationId)?.userId;
  return rewriteMarkdownTargets(markdown, ({ gookoUri }) => (gookoUri?.kind === "task" ? taskTarget(store, userId, gookoUri.id) : undefined)).text;
}
