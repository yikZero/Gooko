// State hook for the docked ask_user DecisionCard inside a conversation.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnswerItem, PendingDecision } from "../../../../../src/protocol.ts";
import { decisionDrafts, type SendAnswers, type Sent, useDecisionDraft } from "../../decisionDraft.ts";
import { type AskDecisionAnswer, buildAnswerItems, formatUpdateDecisionCard, type PendingDecisionBatch } from "../../decisions.ts";
import { useT } from "../../i18n.ts";

export function useDecisionDock({
  pendingDecision,
  running,
  canAttach,
  sendAnswer,
  confirmUpdate,
}: {
  pendingDecision: PendingDecision | undefined;
  running: boolean;
  canAttach: boolean;
  sendAnswer: (request: string, answers: readonly AnswerItem[], key: string, repeated: boolean) => Promise<Sent>;
  /** The owner's confirmation of a `request_update` card: starts the server update. */
  confirmUpdate: (request: string) => Promise<Sent>;
}) {
  const t = useT();
  const [revealTick, setRevealTick] = useState(0);

  const pendingBatch = useMemo<PendingDecisionBatch | undefined>(() => {
    // A card its running turn waits on, or goes on without, shows now; any other waits for the turn to end.
    if (!canAttach || !pendingDecision || (running && !pendingDecision.inTurn)) return undefined;
    if (pendingDecision.update) {
      return formatUpdateDecisionCard(pendingDecision.callId, pendingDecision.update, {
        header: t("serverUpdate.cardHeader"),
        question: t("serverUpdate.cardQuestion"),
        current: t("serverUpdate.current"),
        target: t("serverUpdate.target"),
        commitsLabel: t("serverUpdate.changes"),
        latestCommit: t("serverUpdate.latestCommit"),
        commits: (count) => t("serverUpdate.commitCount", { count }),
      });
    }
    return pendingDecision.questions.length > 0 ? { callId: pendingDecision.callId, questions: pendingDecision.questions } : undefined;
  }, [pendingDecision, running, canAttach, t]);

  const callId = pendingBatch?.callId;
  const draft = useDecisionDraft(callId);
  const submitting = Boolean(pendingDecision?.submitting);
  // Sent, the card stays away until the server says something newer of it than what was answered: that it takes the
  // answer, or that the card is open again. Shown before, it would flash.
  const answered = useRef<PendingDecision>(undefined);
  useEffect(() => {
    if (!draft.state) answered.current = pendingDecision;
    else if (draft.state === "sent" && callId !== undefined && pendingDecision !== answered.current) decisionDrafts.handedOver(callId);
  }, [callId, pendingDecision, draft.state]);

  const onRevealDecision = useCallback(() => {
    setRevealTick((n) => n + 1);
  }, []);

  const send = useCallback<SendAnswers>(
    (answers, key, repeated) => {
      if (!pendingBatch) return Promise.resolve({});
      const { questions, updateRequest } = pendingBatch;
      // Approving an update card starts the server update itself, which also closes the card.
      if (updateRequest && questions.some((q) => answers[q.id] === "approve")) return confirmUpdate(updateRequest);
      const items = buildAnswerItems(
        questions.map((q) => ({ question: q, answer: answers[q.id]! })),
        { approve: t("decision.approve"), decline: t("decision.decline"), skip: t("decision.skipped"), join: t("common.listJoin") },
      );
      return sendAnswer(pendingBatch.callId, items, key, repeated);
    },
    [pendingBatch, sendAnswer, confirmUpdate, t],
  );
  const onDecide = useCallback(
    (question: string, answer: AskDecisionAnswer) => {
      if (pendingBatch) void decisionDrafts.answer(pendingBatch, question, answer, send);
    },
    [pendingBatch, send],
  );
  const onSendAgain = useCallback(() => {
    if (pendingBatch) void decisionDrafts.send(pendingBatch, send);
  }, [pendingBatch, send]);

  return { pendingBatch, cardShown: pendingBatch !== undefined && !submitting && !draft.state, draft, revealTick, onRevealDecision, onDecide, onSendAgain };
}
