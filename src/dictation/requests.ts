// The iPhone's dictation (apps/ios/Gooko/Features/Chat/Dictation): the words it is to expect, and a person's
// corrections, which the app writes in place of what was heard. What is said never comes here.
import { clientError } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import { readIdentity } from "../gooko/identity.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import { loadProjects } from "../projects.ts";
import { loadPersonSettings, MAX_DICTATION_CORRECTIONS, savePersonSettings } from "../settings.ts";
import type { DictationCorrection } from "../shared/rpc-results.ts";
import { dictationWords } from "./words.ts";

const MAX_HEARD_CHARS = 40;
const MAX_MEANT_CHARS = 60;

export function dictationAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"dictation"> {
  const corrections = () => loadPersonSettings(ctx.home, client.userId).dictationCorrections;
  const save = (next: readonly DictationCorrection[]) => ({
    corrections: savePersonSettings(ctx.home, client.userId, { dictationCorrections: next }).dictationCorrections,
  });
  const without = (heard: string) => corrections().filter((one) => one.heard.toLowerCase() !== heard.toLowerCase());
  return {
    "dictation.get": ({ str }) => {
      const mine = <T extends { readonly userId: string }>(things: readonly T[]) => things.filter((thing) => thing.userId === client.userId);
      return {
        corrections: corrections(),
        words: dictationWords(ctx.store, client.userId, {
          conversationId: str("conversationId") || undefined,
          corrected: corrections().map((one) => one.meant),
          names: [
            readIdentity(ctx.home, client.userId).name,
            ...mine(ctx.assistants()).map((assistant) => assistant.name),
            ...mine(loadProjects(ctx.home)).map((project) => project.title),
          ],
          taskTitles: ctx.tasks.list(client.userId).map((task) => task.title),
        }),
      };
    },
    "dictation.corrections.save": ({ need }) => {
      const [heard, meant] = [need("heard").trim(), need("meant").trim()];
      if (!heard || !meant || /[\r\n]/.test(heard + meant))
        throw clientError("Enter what is heard and what to replace it with", "请填写听错的词和要替换成的词", "invalid_params");
      if (heard === meant) throw clientError("Enter two different words", "请填写两个不同的词", "invalid_params");
      if (heard.length > MAX_HEARD_CHARS || meant.length > MAX_MEANT_CHARS) throw clientError("That’s too long for a word", "这个词太长了", "invalid_params");
      const others = without(heard);
      if (others.length >= MAX_DICTATION_CORRECTIONS)
        throw clientError(
          `You can have up to ${MAX_DICTATION_CORRECTIONS} corrections. Delete one first.`,
          `最多 ${MAX_DICTATION_CORRECTIONS} 个纠错词，请先删除一个`,
          "conflict",
        );
      return save([{ heard, meant }, ...others]);
    },
    "dictation.corrections.delete": ({ need }) => save(without(need("heard"))),
  };
}
