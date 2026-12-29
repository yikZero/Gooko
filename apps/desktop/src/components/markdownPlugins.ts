// What a reply (Markdown.tsx) and a message bubble (BubbleMarkdown.tsx) are both parsed with.
import { defaultRehypePlugins, type StreamdownProps } from "streamdown";
import { prepareBubbleText, remarkKeepTyped, remarkTyped } from "../bubbleText.ts";
import { remarkBreakTags, remarkLineBreaks } from "../markdownBreaks.ts";
import { remarkDefaults, remarkStripCjkSpacing } from "../markdownCjk.ts";
import { escapeCurrencyDollars } from "../markdownMath.ts";
import { MENTION_TAG, type MentionTarget, remarkMentions } from "../mentions.ts";

export const STATIC_REMARK_PLUGINS = [...remarkDefaults, remarkBreakTags, remarkStripCjkSpacing];

/** For a message bubble, where a break tag is text like any other. */
export const bubbleRemarkPlugins = (targets: readonly MentionTarget[]): NonNullable<StreamdownProps["remarkPlugins"]> => [
  ...remarkDefaults,
  remarkStripCjkSpacing,
  remarkKeepTyped,
  remarkTyped,
  [remarkMentions, targets],
  remarkLineBreaks,
];

/** An opening bracket or quote, and the full-width marks, which end in a blank of their own. */
const NO_GAP_AFTER = /[([{"'“‘/（［【〔《〈「『、，。；：！？]$/;

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** A link right after one of those gets no space before its mark (`MarkGap`). */
function rehypeTightLinks() {
  const walk = (node: HastNode) => {
    node.children?.forEach((child, i, all) => {
      if (child.tagName === "a" && NO_GAP_AFTER.test(all[i - 1]?.value ?? "")) child.properties = { ...child.properties, dataTight: "" };
      walk(child);
    });
  };
  return walk;
}

// Links open in the default browser (Electron hands them over); Streamdown's own confirmation dialog is off.
export const LINKS = { enabled: false } as const;

/** One of Streamdown's own plugins. Without the sanitizer a message's HTML would go into the page as it is, so a missing one is an error. */
function builtIn(name: "raw" | "sanitize" | "undoubleClobberPrefix" | "harden") {
  const plugin = defaultRehypePlugins[name];
  if (!plugin) throw new Error(`Streamdown has no ${name} plugin any more`);
  return plugin;
}

// Extend Streamdown's default sanitize schema at module scope instead of passing `allowedTags`:
// non-empty `allowedTags` disables Streamdown's incremental streaming block-prefix cache (`Qr`).
// Explicitly allow lowercase `"gooko"` (no trailing colon) in `protocols.href` and `protocols.src`.
export const REHYPE_PLUGINS: NonNullable<StreamdownProps["rehypePlugins"]> = (() => {
  const sanitizeEntry = builtIn("sanitize");
  const sanitizeWithGooko = Array.isArray(sanitizeEntry)
    ? ([
        sanitizeEntry[0],
        (() => {
          const base = sanitizeEntry[1] as {
            tagNames?: string[];
            attributes?: Record<string, unknown>;
            protocols?: { href?: string[]; src?: string[]; [key: string]: unknown };
            [key: string]: unknown;
          };
          const baseHref = base?.protocols?.href ?? ["http", "https", "irc", "ircs", "mailto", "xmpp", "tel", "streamdown"];
          const baseSrc = base?.protocols?.src ?? ["http", "https", "streamdown"];
          return {
            ...base,
            tagNames: [...(base?.tagNames ?? []), MENTION_TAG],
            attributes: { ...base?.attributes, [MENTION_TAG]: ["target"] },
            protocols: {
              ...base?.protocols,
              href: baseHref.includes("gooko") ? baseHref : [...baseHref, "gooko"],
              src: baseSrc.includes("gooko") ? baseSrc : [...baseSrc, "gooko"],
            },
          };
        })(),
      ] as typeof sanitizeEntry)
    : sanitizeEntry;
  return [builtIn("raw"), sanitizeWithGooko, builtIn("undoubleClobberPrefix"), builtIn("harden"), rehypeTightLinks];
})();

/** The text rewrites run before Streamdown parses a reply (each one leaves fenced code as written). */
export function prepareMarkdown(text: string): string {
  return escapeCurrencyDollars(prepareBubbleText(text));
}
