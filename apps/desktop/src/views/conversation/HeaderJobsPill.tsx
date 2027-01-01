// How many background commands run, beside the conversation's title, over a list of them: what each does, how long it has
// run, the end of its log, and a button to stop it. It says a number and no name, and is there while one runs or its list
// is open.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dot } from "@/components/ui/Dot";
import { Facts } from "@/components/ui/Facts";
import { PathText } from "@/components/ui/PathText";
import { Popover } from "@/components/ui/Popover";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { colors, fontSize, layout, lineHeight, motion, radii, typography } from "@/theme/tokens.stylex";
import type { BackgroundJobInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { language, useT } from "../../i18n.ts";
import { formatSeconds, formatTurnDuration } from "../../turnFolding.ts";
import { HeaderButton } from "./HeaderButton.tsx";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
const POLL_MS = 2000;

const dotPulse = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.35 },
});

const styles = stylex.create({
  liveDot: {
    backgroundColor: colors.ink,
    animationName: { default: dotPulse, [REDUCED_MOTION]: "none" },
    animationDuration: "1.6s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  // Out of the page once it has faded, so nothing takes its room and no key reaches it.
  pill: {
    display: "flex",
    flexShrink: 0,
    opacity: { default: 1, "@starting-style": 0 },
    transitionProperty: "opacity, display",
    transitionBehavior: "allow-discrete",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  pillGone: { display: "none", opacity: 0, pointerEvents: "none" },
  // As wide with other words as with a number: the list under it may stand by its right edge.
  words: { display: "grid", justifyItems: "start" },
  layer: { gridArea: "1 / 1" },
  room: { visibility: "hidden" },
  popup: {
    userSelect: "text",
    width: 348,
    maxWidth: "calc(100vw - 16px)",
    padding: 12,
    borderRadius: radii.lg,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  popupHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.muted,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    maxHeight: "min(420px, 60vh)",
    overflowY: "auto",
  },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: 10,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    backgroundColor: colors.page,
    minWidth: 0,
  },
  itemTop: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  desc: {
    flexGrow: 1,
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    flexShrink: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  metaFailed: {
    color: colors.ink,
  },
  cmd: {
    margin: 0,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tail: {
    margin: 0,
    paddingBlock: 6,
    paddingInline: 8,
    borderRadius: radii.xs,
    backgroundColor: colors.codeBg,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: 120,
    overflowY: "auto",
  },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  logPath: {
    flexGrow: 1,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
  },
  empty: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    paddingBlock: 4,
  },
});

const jobsKey = (conversationId: string) => ["background-jobs", conversationId];

function JobCard({ client, conversationId, job, now }: { client: GookoClient; conversationId: string; job: BackgroundJobInfo; now: number }) {
  const t = useT();
  const queryClient = useQueryClient();
  const stop = useMutation({
    mutationFn: () => client.stopJob(conversationId, job.id),
    onSuccess: async (jobs) => {
      // A list asked for before the stop must not land after its answer.
      await queryClient.cancelQueries({ queryKey: jobsKey(conversationId) });
      queryClient.setQueryData(jobsKey(conversationId), jobs);
    },
    onError: (error) => toast.error(error.message),
  });
  const running = job.state === "running";
  const failed = !running && (job.state !== "exited" || (job.exitCode ?? 0) !== 0);
  const elapsedMs = Math.max(0, (job.endedAt ?? now) - job.startedAt);
  const lang = language();
  const elapsed = elapsedMs >= 1000 ? formatTurnDuration(elapsedMs, lang) : formatSeconds(0, lang);
  // That the assistant has not read it yet is said once, in the head of the list.
  const outcome =
    job.state === "exited" && job.exitCode !== undefined
      ? job.exitCode === 0
        ? t("chat.resultDone")
        : t("chat.jobExitCode", { code: job.exitCode })
      : t(job.state === "stopped" ? "chat.resultStopped" : "chat.step.failed");

  return (
    <div {...stylex.props(styles.item)}>
      <div {...stylex.props(styles.itemTop)}>
        <Dot tone="idle" xstyle={running && styles.liveDot} />
        <span {...stylex.props(styles.desc)}>{job.description}</span>
        <span {...stylex.props(styles.meta, failed && styles.metaFailed)}>
          <Facts of={[!running && outcome, elapsed]} />
        </span>
        {running && (
          <Button size="sm" variant="secondary" loading={stop.isPending} onClick={() => stop.mutate()}>
            {t("composer.stop")}
          </Button>
        )}
      </div>
      <div {...stylex.props(styles.cmd)}>{job.command}</div>
      {job.tail && <pre {...stylex.props(styles.tail)}>{job.tail}</pre>}
      <div {...stylex.props(styles.foot)}>
        <PathText path={job.logPath} xstyle={styles.logPath} />
        <CopyButton value={job.logPath} label={t("chat.copyLogPath")} />
      </div>
    </div>
  );
}

/** The commands and how long each has run, asked for again every 2 s while the popover shows them. */
function JobList({ client, conversationId }: { client: GookoClient; conversationId: string }) {
  const t = useT();
  const { data: jobs = [], isPending } = useQuery({
    queryKey: jobsKey(conversationId),
    queryFn: () => client.listJobs(conversationId),
    refetchInterval: POLL_MS,
    // Opened again, it starts over: a list from before would show commands that ended since as running.
    gcTime: 0,
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  if (jobs.length === 0) return <div {...stylex.props(styles.empty)}>{isPending ? t("chat.loading") : t("chat.runningJobsEmpty")}</div>;
  return jobs.map((job) => <JobCard key={job.id} client={client} conversationId={conversationId} job={job} now={now} />);
}

export const HeaderJobsPill = memo(function HeaderJobsPill({
  client,
  conversationId,
  count,
  pendingCount = 0,
}: {
  client: GookoClient;
  conversationId: string;
  count: number;
  /** Ended, and the assistant has not read how: said in the list only. */
  pendingCount?: number;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const running = t("chat.runningJobsActive", { count: Math.max(count, 1) });
  const ended = t("chat.jobsEnded");
  const shows = count > 0 || open;
  // While it fades it goes on saying what it said.
  const now = count > 0 ? running : ended;
  const [said, setSaid] = useState<string>();
  if (shows && said !== now) setSaid(now);
  if (said === undefined) return null;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <span {...stylex.props(styles.pill, !shows && styles.pillGone)}>
        <Tooltip content={t("chat.backgroundJobs")} side="bottom" disabled={open}>
          <Popover.Trigger render={<HeaderButton pressed={open} />}>
            <Dot tone="idle" xstyle={said !== ended && styles.liveDot} />
            <span {...stylex.props(styles.words)}>
              <span {...stylex.props(styles.layer)}>{said}</span>
              <span aria-hidden="true" {...stylex.props(styles.layer, styles.room)}>
                {running}
              </span>
            </span>
          </Popover.Trigger>
        </Tooltip>
      </span>
      <Popover.Panel data-menu="" xstyle={styles.popup}>
        <div {...stylex.props(styles.popupHead)}>
          <span>{t("chat.backgroundJobs")}</span>
          <span>
            <Facts of={[count > 0 && running, pendingCount > 0 && t("chat.pendingJobsActive", { count: pendingCount })]} />
          </span>
        </div>
        <div {...stylex.props(styles.list)}>
          <JobList client={client} conversationId={conversationId} />
        </div>
      </Popover.Panel>
    </Popover.Root>
  );
});
