// What a turn kept, in each of its states: the line under a reply as it is, and the card it opens, already open.
import * as stylex from "@stylexjs/stylex";
import { colors, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import { GookoClient } from "../client.ts";
import type { MaintenanceReceipt } from "../receipts.ts";
import { ReceiptPreviewContent } from "../views/conversation/PreviewCards.tsx";
import { ReceiptLine } from "../views/conversation/ReceiptLine.tsx";
import type { Section } from "./Foundations.tsx";

const JAN_2 = new Date(2026, 0, 2, 10).getTime();
const schedule = { kind: "schedule", section: "routines" } as const;

const STATES: readonly { readonly state: string; readonly receipt: MaintenanceReceipt }[] = [
  {
    state: "New",
    receipt: {
      ...schedule,
      key: "new",
      target: "Beta feedback",
      changes: [
        { field: "when", when: { to: { kind: "once", runAt: JAN_2 } } },
        { field: "description", to: "Reads the new beta feedback and says what to fix first" },
        // Not shown: how it works is for its settings page.
        { field: "timeout", to: "20" },
        { field: "prompt", to: "Read the new beta feedback and rank it." },
      ],
    },
  },
  {
    state: "New, without a description",
    receipt: {
      ...schedule,
      key: "bare",
      target: "内测反馈",
      changes: [
        { field: "when", when: { to: { kind: "cron", cronExpr: "0 10 * * 5" } } },
        { field: "prompt", to: "读新的内测反馈，按影响人数排出先修什么，每条附上原文。\n\n没有新反馈就不用通知。" },
      ],
    },
  },
  {
    state: "Changed",
    receipt: {
      ...schedule,
      key: "changed",
      target: "Morning summary",
      changes: [
        { field: "when", when: { from: { kind: "cron", cronExpr: "0 9 * * *" }, to: { kind: "cron", cronExpr: "0 10 * * 1-5" } } },
        { field: "timeout", from: "10", to: "20" },
        {
          field: "prompt",
          to: "Check the inbox.\nList three, with links.",
          pieces: [{ removed: "List the five most urgent.", added: "List the three most urgent, each with a link to it." }],
          more: 2,
        },
      ],
    },
  },
  {
    state: "A long name and long texts",
    receipt: {
      key: "long",
      kind: "skill",
      section: "skills",
      target: "weekly-digest-of-everything-that-happened-in-every-project-with-links-to-the-pull-requests-and-the-people",
      changes: [
        { field: "description", to: "Collects what happened in every project over the week, groups it by who has to do something about it, ".repeat(3).trim() },
        { field: "body", to: "Not shown for a new skill." },
      ],
    },
  },
  {
    state: "A project of several folders",
    receipt: {
      key: "project",
      kind: "project",
      section: "project:sample",
      target: "Paperboat",
      changes: [
        { field: "worktree", folder: "app", from: "false", to: "true" },
        { field: "envValues", to: "API_URL, SENTRY_DSN" },
      ],
    },
  },
  {
    state: "Profile",
    receipt: {
      key: "profile",
      kind: "profile",
      section: "personalization",
      target: "USER.md",
      changes: [{ field: "profile", to: "- Tabs", pieces: [{ removed: "- Spaces", added: "- Tabs" }] }],
    },
  },
  {
    state: "From an older server: the text alone",
    receipt: {
      key: "older",
      kind: "profile",
      section: "personalization",
      target: "USER.md",
      detail: "42 chars",
      preview: { mode: "write", content: "# About me\n\n- Writes TypeScript\n- Prefers short answers" },
    },
  },
  { state: "Nothing to show: no card", receipt: { ...schedule, key: "none", target: "Daily" } },
];

/** Never connects. */
const client = new GookoClient();

function ReceiptSamples() {
  return (
    <div {...stylex.props(styles.grid)}>
      {STATES.map(({ state, receipt }) => (
        <div key={receipt.key} {...stylex.props(styles.sample)}>
          <span {...stylex.props(styles.state)}>{state}</span>
          <ReceiptLine receipt={receipt} client={client} onOpenSettings={() => undefined} />
          <div {...stylex.props(styles.card)}>
            <ReceiptPreviewContent receipt={receipt} client={client} />
          </div>
        </div>
      ))}
    </div>
  );
}

export const RECEIPT_SECTIONS: readonly Section[] = [
  {
    title: "Receipts",
    note: "What a turn kept for good: the line under the reply, which opens its settings page, and under it the card that pointing at the line shows.",
    Body: ReceiptSamples,
  },
];

const styles = stylex.create({
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: 24, alignItems: "start" },
  sample: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4, minWidth: 0 },
  state: { fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  card: {
    // As wide as the hover card lets it be.
    maxWidth: 360,
    borderRadius: radii.lg,
    boxShadow: { default: shadows.hairline, ":empty": "none" },
    overflow: "hidden",
  },
});
