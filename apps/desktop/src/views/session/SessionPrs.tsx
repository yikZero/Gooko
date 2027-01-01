// A task's pull requests in its details, each with what can be done about it: one alone, or the newest open one, as a
// card; the others a line each under it, that opens where it is.

import * as stylex from "@stylexjs/stylex";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardFooter, CardRow } from "@/components/ui/Card";
import { FoldChevron } from "@/components/ui/Fold";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCheckCircle2, IconClock, IconExclamationTriangle, IconSquareArrowTopRight } from "@/icons/central";
import type { PrInfo, SessionStep } from "../../../../../src/protocol.ts";
import type { SessionInfo, SessionPr } from "../../../../../src/shared/rpc-results.ts";
import type { ConversationInfo, GookoClient } from "../../client.ts";
import { PrMark } from "../../components/PrMark.tsx";
import { PR_BADGE_TONE, prStateKey } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { sessionStyles } from "./session.styles.ts";
import { runStep, STEP_LABEL, stepsLeft } from "./sessionSteps.ts";

export interface SessionPrsProps {
  client: GookoClient;
  info: ConversationInfo;
  data?: SessionInfo;
  prs: readonly SessionPr[];
  controlsDisabled: boolean;
  onRefresh: () => void;
  onSendPrompt: (text: string) => void;
  onOpenMerge: (pr: PrInfo) => void;
  onDone: () => void;
}

export function SessionPrs({ prs, ...rest }: SessionPrsProps) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [first, ...others] = prs;
  if (!first) return null;
  // Alone, finishing the task after its merge is offered with it.
  const finish = others.length === 0 ? stepsLeft(rest.data, Boolean(rest.info.doneAt)).filter((step) => step.kind === "finish") : [];
  const toggle = (url: string) =>
    setOpened((before) => {
      const next = new Set(before);
      if (!next.delete(url)) next.add(url);
      return next;
    });
  return (
    <>
      <Card xstyle={[sessionStyles.branchCard, sessionStyles.prCard]}>
        <div {...stylex.props(sessionStyles.prCardMeta)}>
          <span {...stylex.props(sessionStyles.prCardId)} data-tone={first.tone}>
            <PrMark number={first.number} tone={first.tone} />
            <PrState pr={first} />
          </span>
          <Tooltip content="GitHub" side="top">
            <a {...stylex.props(sessionStyles.prCardExt)} href={first.url} target="_blank" rel="noreferrer" aria-label={`PR #${first.number}`}>
              <Icon icon={IconSquareArrowTopRight} />
            </a>
          </Tooltip>
        </div>
        <PrBody key={first.url} {...rest} pr={first} steps={[...first.steps, ...finish]} />
      </Card>
      {others.length > 0 && (
        <Card flush>
          {others.map((pr) => {
            const open = opened.has(pr.url);
            return (
              <Fragment key={pr.url}>
                <CardRow xstyle={sessionStyles.prRow} aria-expanded={open} onClick={() => toggle(pr.url)}>
                  <PrMark number={pr.number} tone={pr.tone} />
                  <span {...stylex.props(sessionStyles.prRowWords)}>
                    {open ? (
                      <PrState pr={pr} />
                    ) : (
                      <span {...stylex.props(sessionStyles.prRowTitle, pr.state !== "OPEN" && sessionStyles.prRowOver)}>{pr.title}</span>
                    )}
                  </span>
                  <FoldChevron open={open} down xstyle={sessionStyles.inspectorDisclosureChev} />
                </CardRow>
                {open && (
                  <div {...stylex.props(sessionStyles.prRowBody)}>
                    <PrBody {...rest} pr={pr} steps={pr.steps} />
                  </div>
                )}
              </Fragment>
            );
          })}
        </Card>
      )}
    </>
  );
}

/** Its state in a word; its checks say so themselves, a line below. */
function PrState({ pr }: { pr: SessionPr }) {
  const t = useT();
  if (pr.tone === "failed" || pr.tone === "pending") return null;
  return (
    <Badge size="sm" tone={PR_BADGE_TONE[pr.tone]}>
      {t(prStateKey(pr.tone))}
    </Badge>
  );
}

/** What it is called, what holds it up, the switch that has Gooko look after it, and what can be done. */
function PrBody({
  client,
  info,
  data,
  pr,
  steps,
  controlsDisabled,
  onRefresh,
  onSendPrompt,
  onOpenMerge,
  onDone,
}: Omit<SessionPrsProps, "prs"> & { pr: SessionPr; steps: readonly SessionStep[] }) {
  const t = useT();
  const [checksOpen, setChecksOpen] = useState(false);
  // Local override scoped to the current `data` snapshot; clears automatically on the next fetched sessions.get.
  const [prFollowOverride, setPrFollowOverride] = useState<{ data: SessionInfo | undefined; value: boolean } | null>(null);
  const activeIdRef = useRef(info.id);
  useLayoutEffect(() => {
    activeIdRef.current = info.id;
  }, [info.id]);
  const followOn = (prFollowOverride && prFollowOverride.data === data ? prFollowOverride.value : undefined) ?? pr.followed;
  const toggleFollow = async (enabled: boolean) => {
    const targetId = info.id;
    setPrFollowOverride({ data, value: enabled });
    try {
      await client.request("sessions.pr.setFollowed", { id: targetId, enabled, pr: pr.url });
      if (activeIdRef.current === targetId) onRefresh();
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        setPrFollowOverride(null);
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    }
  };

  const hasPrHealth = Boolean(
    pr.checks || pr.reviewDecision === "APPROVED" || pr.reviewDecision === "CHANGES_REQUESTED" || pr.mergeable === "CONFLICTING" || (pr.commentCount ?? 0) > 0,
  );
  const checksToneStyle = pr.checks
    ? pr.checks.failed > 0
      ? sessionStyles.toneWarning
      : pr.checks.pending > 0
        ? undefined
        : sessionStyles.toneSuccess
    : undefined;

  const does = { onSendPrompt, onOpenMerge, onDone };
  return (
    <>
      {pr.title && (
        <a {...stylex.props(sessionStyles.prCardTitle)} href={pr.url} target="_blank" rel="noreferrer">
          {pr.title}
        </a>
      )}
      {hasPrHealth && (
        <CardContent xstyle={sessionStyles.prCardBody}>
          <div {...stylex.props(sessionStyles.prHealthRow)}>
            {pr.checks && (
              <button
                type="button"
                {...stylex.props(sessionStyles.prSignal, sessionStyles.prSignalBtn, checksToneStyle)}
                data-tone={pr.checks.failed > 0 ? "warning" : pr.checks.pending > 0 ? "neutral" : "success"}
                onClick={() => setChecksOpen((v) => !v)}
                aria-expanded={checksOpen}
              >
                <span
                  {...stylex.props(sessionStyles.prSignalDot, pr.checks.pending > 0 && sessionStyles.prSignalDotLive)}
                  data-live={pr.checks.pending > 0 ? "" : undefined}
                  aria-hidden="true"
                />
                <span>
                  {pr.checks.failed > 0
                    ? t("session.checksFailed", { count: pr.checks.failed })
                    : pr.checks.pending > 0
                      ? t("session.checksPending", { count: pr.checks.pending })
                      : t("session.checksPassed", { count: pr.checks.passed })}
                </span>
                <FoldChevron open={checksOpen} down xstyle={sessionStyles.prSignalChev} />
              </button>
            )}
            {pr.reviewDecision === "APPROVED" && (
              <span {...stylex.props(sessionStyles.prSignal, sessionStyles.toneSuccess)} data-tone="success">
                {t("session.reviewApproved")}
              </span>
            )}
            {pr.reviewDecision === "CHANGES_REQUESTED" && (
              <span {...stylex.props(sessionStyles.prSignal, sessionStyles.toneWarning)} data-tone="warning">
                {t("session.reviewChangesRequested")}
              </span>
            )}
            {pr.mergeable === "CONFLICTING" && (
              <span {...stylex.props(sessionStyles.prSignal, sessionStyles.toneWarning)} data-tone="warning">
                {t("session.mergeConflict")}
              </span>
            )}
            {(pr.commentCount ?? 0) > 0 && <span {...stylex.props(sessionStyles.prSignal)}>{t("session.prComments", { count: pr.commentCount! })}</span>}
          </div>
          {checksOpen && pr.checks && (
            <ul {...stylex.props(sessionStyles.prChecksList)}>
              {pr.checks.items.map((chk, idx) => (
                <li key={`${chk.name}-${idx}`} {...stylex.props(sessionStyles.prChecksItem)} data-status={chk.status}>
                  <Icon
                    icon={chk.status === "pass" ? IconCheckCircle2 : chk.status === "fail" ? IconExclamationTriangle : IconClock}
                    className={stylex.props(chk.status === "pass" && sessionStyles.toneSuccess, chk.status === "fail" && sessionStyles.toneWarning).className}
                  />
                  {chk.url ? (
                    <a {...stylex.props(sessionStyles.prChecksLink)} href={chk.url} target="_blank" rel="noreferrer">
                      {chk.name}
                    </a>
                  ) : (
                    <span {...stylex.props(sessionStyles.prChecksName)}>{chk.name}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      )}
      {pr.state === "OPEN" && info.setup === "ready" && (
        <div {...stylex.props(sessionStyles.prFollowRow)}>
          <Switch
            size="sm"
            placement="end"
            label={t("session.prFollow")}
            description={t("session.prFollowHint")}
            checked={followOn}
            disabled={controlsDisabled}
            onCheckedChange={(next) => void toggleFollow(next)}
          />
        </div>
      )}
      {steps.length > 0 && (
        <CardFooter xstyle={sessionStyles.prCardFoot}>
          {steps.map((step) => (
            <Button
              key={step.kind}
              size="sm"
              variant={step.kind === pr.next || step.kind === "finish" ? "primary" : "secondary"}
              disabled={controlsDisabled}
              onClick={() => runStep(step, does, pr)}
            >
              {t(STEP_LABEL[step.kind])}
            </Button>
          ))}
        </CardFooter>
      )}
    </>
  );
}
