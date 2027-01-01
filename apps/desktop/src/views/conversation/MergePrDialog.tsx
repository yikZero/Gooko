// Merging a pull request: what goes where, how, and whether it can be now; with the one thing to do about it first. The
// facts come from GitHub while it is open, so each has its place from the start: nothing moves when one changes.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { DropdownMenu } from "@/components/ui/Menu";
import { TextButton } from "@/components/ui/TextButton";
import { toast } from "@/components/ui/Toaster";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import type { SessionStep } from "../../../../../src/protocol.ts";
import type { GookoClient, PrInfo } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { STEP_LABEL } from "../session/sessionSteps.ts";
import { MERGE_METHODS, type MergeMethod, mergeChoices, mergeStatus, methodWords } from "./mergeWords.ts";

/** How often GitHub is asked again while this is open: checks end, and someone else may merge it. */
const LOOK_MS = 20_000;

export interface MergePrDialogProps {
  client: GookoClient;
  conversationId: string;
  workspace?: string;
  pr: PrInfo;
  /** What can be done about it, as the server has it. */
  steps: readonly SessionStep[];
  onClose: () => void;
  onMerged: () => void;
  /** Reads the pull request again; what comes of it arrives as `pr`. */
  onLook: () => void;
  onSendPrompt: (text: string) => void;
  onMergingChange: (merging: boolean) => void;
}

export function MergePrDialog({ client, conversationId, workspace, pr, steps, onClose, onMerged, onLook, onSendPrompt, onMergingChange }: MergePrDialogProps) {
  const t = useT();
  const [mergeMethod, setMergeMethod] = useState<MergeMethod>("squash");
  const [mergeDeleteRemote, setMergeDeleteRemote] = useState(true);
  const [mergeAndFinish, setMergeAndFinish] = useState(false);
  // The pull request as it was when its merge was asked for: GitHub has it merged a moment before the answer comes, and
  // the dialog would offer to be closed meanwhile.
  const [asked, setAsked] = useState<PrInfo>();
  const merging = asked !== undefined;
  const [error, setError] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onMergingChange(false);
    };
  }, [onMergingChange]);

  useEffect(() => {
    onLook();
    const timer = setInterval(onLook, LOOK_MS);
    return () => clearInterval(timer);
  }, [onLook]);

  const confirmMergePr = async () => {
    if (merging) return;
    const targetId = conversationId;
    setAsked(pr);
    setError("");
    onMergingChange(true);
    try {
      await client.request(
        "sessions.pr.merge",
        { id: targetId, ...(workspace ? { workspace } : {}), pr: pr.url, method: mergeMethod, deleteBranch: mergeDeleteRemote },
        undefined,
        90_000,
      );
      toast.success(t("session.mergeSuccess"));
      if (mergeAndFinish) {
        await client.request("tasks.complete", { id: targetId }).catch((reason) => toast.error(reason instanceof Error ? reason.message : String(reason)));
      }
      if (mountedRef.current) {
        onClose();
        onMerged();
      }
    } catch (reason) {
      if (!mountedRef.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
      onLook();
    } finally {
      onMergingChange(false);
      if (mountedRef.current) setAsked(undefined);
    }
  };

  const { merge, step, page, over } = mergeChoices(asked ?? pr, steps);
  const status = mergeStatus(asked ?? pr, t);
  const way = methodWords(mergeMethod, t);
  // How to merge says nothing while that cannot be done.
  const settled = merging || !merge;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !merging && onClose()}
      title={over ? `PR #${pr.number}` : t("session.mergePrTitle", { number: pr.number })}
      description={pr.title || pr.url}
      size="sm"
      closeLabel={t("common.close")}
      error={error}
      footer={
        over ? (
          <Button data-autofocus="" onClick={onClose}>
            {t("common.close")}
          </Button>
        ) : (
          <>
            {!(step && merge) && (
              <Button variant="secondary" disabled={merging} onClick={onClose}>
                {t("common.cancel")}
              </Button>
            )}
            {merge && (
              <Button variant={step ? "secondary" : "primary"} loading={merging} disabled={merge.waits} onClick={() => void confirmMergePr()}>
                {t(merge.label)}
              </Button>
            )}
            {step?.prompt && (
              <Button
                data-autofocus=""
                disabled={merging}
                onClick={() => {
                  onSendPrompt(step.prompt!);
                  onClose();
                }}
              >
                {t(STEP_LABEL[step.kind])}
              </Button>
            )}
            {page && (
              <Button data-autofocus="" onClick={() => window.open(pr.url, "_blank", "noopener,noreferrer")}>
                {t("session.openOnGitHub")}
              </Button>
            )}
          </>
        )
      }
    >
      <div {...stylex.props(styles.body)}>
        <dl {...stylex.props(styles.facts)}>
          <dt {...stylex.props(styles.name)}>{t("session.mergeInto")}</dt>
          <dd {...stylex.props(styles.fact, styles.ends)}>
            <span {...stylex.props(styles.line)}>{pr.baseRef ?? t("session.base")}</span>
            {pr.additions !== undefined && (
              <span {...stylex.props(styles.diff)}>
                <span {...stylex.props(styles.added)}>+{pr.additions}</span>
                <span {...stylex.props(styles.removed)}>−{pr.deletions ?? 0}</span>
              </span>
            )}
          </dd>
          <dt {...stylex.props(styles.name)}>{t("session.mergeHow")}</dt>
          <dd {...stylex.props(styles.fact, styles.ends)}>
            <span {...stylex.props(styles.line)}>{t(mergeDeleteRemote ? "session.mergeWayDelete" : "session.mergeWayKeep", { way: way.does })}</span>
            <DropdownMenu
              aria-label={t("session.mergeMethod")}
              align="end"
              disabled={settled}
              items={[
                ...MERGE_METHODS.map((method) => {
                  const { name, hint } = methodWords(method, t);
                  return { label: name, description: hint, checked: method === mergeMethod, onSelect: () => setMergeMethod(method) };
                }),
                {
                  label: t("session.mergeDeleteRemote"),
                  type: "checkbox" as const,
                  checked: mergeDeleteRemote,
                  divider: true,
                  keepOpen: true,
                  onSelect: () => setMergeDeleteRemote((on) => !on),
                },
              ]}
              trigger={({ triggerProps }) => (
                <TextButton {...triggerProps} size="md">
                  {t("session.mergeChange")}
                </TextButton>
              )}
            />
          </dd>
          <dt {...stylex.props(styles.name)}>{t("session.mergeStatus")}</dt>
          <dd {...stylex.props(styles.fact, styles.status)} aria-live="polite">
            <span {...stylex.props(styles.line, status.tone === "ok" && styles.added, status.tone === "warn" && styles.held)}>{status.text}</span>
            {status.note && <span {...stylex.props(styles.line, styles.note)}>{status.note}</span>}
          </dd>
        </dl>
        <Checkbox checked={mergeAndFinish} disabled={settled} onCheckedChange={(next) => setMergeAndFinish(next)} label={t("tasks.mergeAndDone")} />
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "grid", gap: 12 },
  facts: {
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    columnGap: 16,
    rowGap: 8,
    margin: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
  },
  name: { color: colors.muted },
  fact: { minWidth: 0, margin: 0, color: colors.ink },
  ends: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  // One line whatever it says: a check's name can be long, and the whole of it shows under the pointer.
  line: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  // Room for its note, with or without one.
  status: { display: "flex", flexDirection: "column", minHeight: `calc(${lineHeight.body} + ${lineHeight.small})` },
  note: { color: colors.muted, fontSize: fontSize.small, lineHeight: lineHeight.small },
  held: { color: colors.warn },
  diff: { display: "flex", flexShrink: 0, gap: 6, fontVariantNumeric: "tabular-nums" },
  added: { color: colors.ok },
  removed: { color: colors.danger },
});
