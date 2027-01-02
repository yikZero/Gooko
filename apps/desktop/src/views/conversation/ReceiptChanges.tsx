// What saving something changed in it, field by field (`ToolReceipt.changes`), in the card over its receipt.
import * as stylex from "@stylexjs/stylex";
import type { ReceiptChange, ReceiptDiffChunk, ReceiptField } from "../../../../../src/shared/receipts.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { levelLabel } from "../../models.ts";
import { useRoutineText } from "../routines/useRoutineText.ts";
import { conversationStyles as styles } from "./conversation.styles.ts";

const FIELD_LABEL: Record<ReceiptField, PlainMessageKey> = {
  name: "routines.name",
  enabled: "receipt.fieldEnabled",
  when: "routines.kind",
  firstCheck: "routines.watchFrom",
  timezone: "routines.timezone",
  description: "skills.description",
  project: "routines.project",
  assistant: "routines.assistant",
  task: "receipt.fieldTask",
  delivery: "routines.delivery",
  model: "routines.model",
  thinking: "picker.thinking",
  timeout: "routines.timeout",
  notifyLimit: "routines.notifyLimit",
  timeSensitive: "routines.timeSensitive",
  prompt: "routines.prompt",
  precheck: "routines.precheck",
  body: "receipt.fieldBody",
  manualOnly: "skills.manualOnly",
  profile: "settings.personalization",
  replyLanguage: "settings.replyLanguage",
  title: "project.name",
  folders: "project.sourceFolders",
  worktree: "project.worktreeDefault",
  base: "project.base",
  branchPrefix: "project.prefix",
  warmPool: "project.warmPool",
  copyFiles: "project.copyFiles",
  setupScript: "project.setup",
  archiveScript: "project.archiveScript",
  startScript: "project.startScript",
  env: "project.env",
  envValues: "receipt.fieldEnvValues",
  instructions: "project.instructions",
};

/** Texts of several lines, shown as written; the others are put in words. */
const LONG: ReadonlySet<ReceiptField> = new Set([
  "description",
  "prompt",
  "precheck",
  "body",
  "profile",
  "folders",
  "copyFiles",
  "setupScript",
  "archiveScript",
  "startScript",
  "env",
  "instructions",
]);

export function ReceiptChanges({ changes, client }: { changes: readonly ReceiptChange[]; client: GookoClient }) {
  const { t, cadence, when: momentOf } = useRoutineText();
  const own = useGookoIdentity();
  const projects = useClient(client, () => client.projects);
  const assistants = useClient(client, () => client.assistants);
  const tasks = useClient(client, () => client.tasks);
  const say = (field: ReceiptField, value: string | undefined): string => {
    if (field === "project") return value ? (projects.find((project) => project.id === value)?.title ?? value) : t("routines.projectAll");
    if (field === "assistant") return value ? (assistants.find((assistant) => assistant.id === value)?.name ?? value) : own.name;
    if (field === "task" && value) return tasks.find((task) => task.id === value)?.title ?? value;
    if (field === "model") return value ?? t("routines.modelDefault");
    if (field === "replyLanguage") return value ?? t("settings.replyLanguageAutomatic");
    if (value === undefined) return t("receipt.unset");
    if (value === "true" || value === "false") return t(value === "true" ? "receipt.on" : "receipt.off");
    if (field === "firstCheck") return momentOf(Number(value), Date.now());
    if (field === "thinking") return levelLabel(value, t);
    if (field === "timeout") return `${value} ${t("routines.minutesUnit")}`;
    if (field === "delivery")
      return t(value === "conversation" ? "routines.deliveryConversation" : value === "record" ? "routines.deliveryRecord" : "routines.deliveryFindings");
    return value;
  };
  return (
    <div {...stylex.props(styles.receiptChanges)}>
      {changes.map((change) => {
        const { field, folder, when, pieces } = change;
        const name = t(FIELD_LABEL[field] ?? "receipt.fieldOther");
        const label = folder ? `${name} · ${folder}` : name;
        // The profile's text is all it has: the line under the card names it.
        if (pieces || field === "profile") {
          return (
            <div key={`${field}:${folder}`} {...stylex.props(styles.receiptChangeLong)}>
              {field !== "profile" && <span {...stylex.props(styles.receiptChangeLabel)}>{label}</span>}
              {pieces ? <DiffChunks chunks={pieces} more={change.more} /> : <span {...stylex.props(styles.receiptChangeText)}>{change.to}</span>}
            </div>
          );
        }
        if (LONG.has(field)) {
          return (
            <div key={`${field}:${folder}`} {...stylex.props(styles.receiptChange)}>
              <span {...stylex.props(styles.receiptChangeLabel)}>{label}</span>
              <span {...stylex.props(styles.receiptChangeText)}>{change.to}</span>
            </div>
          );
        }
        const from = when ? when.from && cadence(when.from) : change.from === undefined ? undefined : say(field, change.from);
        const to = when ? cadence(when.to) : say(field, change.to);
        return (
          <div key={`${field}:${folder}`} {...stylex.props(styles.receiptChange)}>
            <span {...stylex.props(styles.receiptChangeLabel)}>{label}</span>
            <span {...stylex.props(styles.receiptChangeText)}>
              {from !== undefined && from !== to && <span {...stylex.props(styles.receiptChangeFrom)}>{from} → </span>}
              {to}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Pieces of a text that changed, what went before what came; `more`: how many are not among them. */
export function DiffChunks({ chunks, more }: { chunks: readonly ReceiptDiffChunk[]; more?: number | undefined }) {
  const t = useT();
  return (
    <div {...stylex.props(styles.receiptPreviewDiffs)}>
      {chunks.map((chunk, idx) => (
        <div key={idx} {...stylex.props(styles.receiptPreviewChunk)}>
          {chunk.removed?.split("\n").map((line, lIdx) => (
            <div key={`r-${lIdx}`} {...stylex.props(styles.receiptPreviewLine, styles.receiptPreviewLineDel)}>
              <span {...stylex.props(styles.receiptPreviewSign, styles.receiptPreviewSignDel)} aria-hidden="true">
                −
              </span>
              <span>{line || " "}</span>
            </div>
          ))}
          {chunk.added?.split("\n").map((line, lIdx) => (
            <div key={`a-${lIdx}`} {...stylex.props(styles.receiptPreviewLine, styles.receiptPreviewLineAdd)}>
              <span {...stylex.props(styles.receiptPreviewSign, styles.receiptPreviewSignAdd)} aria-hidden="true">
                +
              </span>
              <span>{line || " "}</span>
            </div>
          ))}
        </div>
      ))}
      {more ? <span {...stylex.props(styles.receiptChangeLabel)}>{t("receipt.moreChanges", { count: more })}</span> : null}
    </div>
  );
}
