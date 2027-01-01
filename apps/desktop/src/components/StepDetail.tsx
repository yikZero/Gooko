// What a step's line opens on: the thought that led to it, what it was given, what came back.

import * as stylex from "@stylexjs/stylex";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { Facts } from "@/components/ui/Facts";
import type { XStyle } from "@/components/ui/sx";
import { mergeStylexClass } from "@/theme/shared.styles";
import type { GookoClient } from "../client.ts";
import { language, useT } from "../i18n.ts";
import type { NestedCall } from "../toolSummary.ts";
import { formatStepDuration, formatTurnDuration, previewText } from "../turnFolding.ts";
import type { ToolStep } from "../turnWork.ts";
import { usePersistedOpen } from "../views/conversation/expandState.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { Markdown } from "./Markdown.tsx";
import { stepDetailStyles as styles } from "./stepDetail.styles.ts";
import { riskText } from "./stepWords.ts";

const INPUT_LINES = 4;
const INPUT_CHARS = 300;
const OUTPUT_LINES = 10;
const OUTPUT_CHARS = 800;
/** A thought taller than this is cut to `detailThoughtCut`: well past it, so that "Show all" shows more than its own line. */
const THOUGHT_LONG_PX = 144;
type T = ReturnType<typeof useT>;

export function scopedPersistKey(scopeKey: string | undefined, kind: string, stepKey: string): string | undefined {
  return scopeKey && `${scopeKey}:${kind}:${stepKey}`;
}

export const ToolRowDetail = memo(function ToolRowDetail({ step, client, scopeKey }: { step: ToolStep; client?: GookoClient; scopeKey?: string }) {
  const t = useT();
  const command = typeof step.args === "object" && step.args && "command" in step.args && typeof step.args.command === "string" ? step.args.command : undefined;
  const input = command ?? (typeof step.args === "string" ? step.args : JSON.stringify(step.args ?? {}, null, 2));
  const output = step.error ?? step.result;
  const meta = [
    output ? t("chat.step.lines", { count: output.trimEnd().split("\n").length }) : undefined,
    typeof step.duration === "number" && step.status !== "running" ? formatStepDuration(step.duration, language()) : undefined,
    // Said only here: the turn says by itself that it was stopped.
    step.interrupted ? t("chat.step.interrupted") : undefined,
  ].filter((fact) => fact !== undefined);
  const nested = step.nested;
  const persist = (kind: string) => scopedPersistKey(scopeKey, kind, step.key);
  return (
    <div {...stylex.props(styles.detail)}>
      {step.thought && <DetailThought thought={step.thought} client={client} persistKey={persist("toolThought")} />}
      <div {...stylex.props(styles.detailTitle, styles.detailTitleBar, step.thought && styles.detailRule)}>
        <span {...stylex.props(styles.detailTitleText)}>
          <Facts of={[...(command ? [t("chat.step.command")] : [step.name, t("chat.step.input")]), riskText(t, step.label)]} />
        </span>
        {command && <CopyButton value={command} label={t("chat.step.copyCommand")} />}
      </div>
      <DetailText text={input} lines={INPUT_LINES} chars={INPUT_CHARS} from="head" persistKey={persist("toolWhole")} />
      {nested && (
        <>
          <div {...stylex.props(styles.detailTitle, styles.detailRule)}>
            {nested.complete
              ? t("chat.step.calls", { count: nested.calls.length })
              : t("chat.step.callsNoted", { calls: t("chat.step.calls", { count: nested.calls.length }), note: t("chat.step.callsIncomplete") })}
          </div>
          <DetailText
            text={nested.calls.map((call) => nestedCallLine(t, call)).join("\n")}
            lines={OUTPUT_LINES}
            chars={OUTPUT_CHARS}
            from="head"
            output
            persistKey={persist("toolCalls")}
          />
        </>
      )}
      {output ? (
        <>
          <div {...stylex.props(styles.detailTitle, styles.detailTitleBar, styles.detailRule)}>
            <span {...stylex.props(styles.detailTitleText)}>
              <Facts of={[t("chat.step.output"), ...meta]} />
            </span>
            <CopyButton value={output} label={t("chat.step.copyOutput")} />
          </div>
          {/* A command's result and an error are at the end of what it printed; anything else reads from the start. */}
          <DetailText
            text={output}
            lines={OUTPUT_LINES}
            chars={OUTPUT_CHARS}
            from={command || step.status === "error" ? "tail" : "head"}
            output
            persistKey={persist("toolOutput")}
          />
        </>
      ) : meta.length > 0 ? (
        <div {...stylex.props(styles.detailTitle, styles.detailRule, styles.detailLast)}>
          <Facts of={meta} />
        </div>
      ) : null}
    </div>
  );
});

/**
 * A long input or output at a fixed size, opened whole in place: no box that scrolls inside the timeline's own. The
 * control sits on the side that was left out (after the first lines, before the last), and opening grows the text from
 * where it was clicked, so what is above it stays put.
 */
function DetailText({
  text,
  lines,
  chars,
  from,
  output,
  persistKey,
}: {
  text: string;
  lines: number;
  chars: number;
  from: "head" | "tail";
  output?: boolean;
  persistKey?: string;
}) {
  const t = useT();
  const [whole, setWhole] = usePersistedOpen(persistKey);
  const preview = previewText(text, lines, chars, from);
  const more =
    !whole && preview.cut ? (
      // aria-expanded: the conversation stops following its end for a click on a disclosure, so the text opens in place.
      <button
        type="button"
        {...stylex.props(styles.detailMore, from === "tail" && styles.detailMoreBefore)}
        aria-expanded={false}
        onClick={() => setWhole(true)}
      >
        {preview.hiddenLines === 0
          ? t("chat.step.showAll")
          : from === "tail"
            ? t("chat.step.earlierLines", { count: preview.hiddenLines })
            : t("chat.step.moreLines", { count: preview.hiddenLines })}
      </button>
    ) : null;
  return (
    <>
      {from === "tail" && more}
      <pre {...stylex.props(styles.detailCode, output && styles.detailOutput, more !== null && from === "head" && styles.detailCodeCut)}>
        {whole || !preview.cut ? text.trimEnd() : preview.text}
      </pre>
      {from === "head" && more}
    </>
  );
}

/** A thought as it was written, its Markdown drawn, quieter than what the agent says. */
export function ThoughtText({ text, client, xstyle }: { text: string; client?: GookoClient; xstyle?: XStyle }) {
  return (
    <div {...mergeStylexClass("gooko-panel-prose gooko-thought", stylex.props(styles.thought, xstyle))}>
      {client ? <Markdown client={client}>{text}</Markdown> : text}
    </div>
  );
}

/** The thought that led to a call: first in its details, as it came first. Of a long one the first lines, so the command
 * stays in sight. */
function DetailThought({ thought, client, persistKey }: { thought: { text: string; duration?: number }; client?: GookoClient; persistKey?: string }) {
  const t = useT();
  const [whole, setWhole] = usePersistedOpen(persistKey);
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  // Measured, not counted: how many lines it takes depends on its Markdown and on the width of the window.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || whole) return;
    const measure = () => setLong(el.offsetHeight > THOUGHT_LONG_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [whole]);
  const cut = long && !whole;
  return (
    <>
      <div {...stylex.props(styles.detailTitle)}>{thoughtLabel(t, thought.duration)}</div>
      <div {...stylex.props(styles.detailThought, cut && styles.detailThoughtCut)}>
        <div ref={body}>
          <ThoughtText text={thought.text} client={client} />
        </div>
      </div>
      {cut && (
        <button type="button" {...stylex.props(styles.detailMore)} aria-expanded={false} onClick={() => setWhole(true)}>
          {t("chat.step.showAll")}
        </button>
      )}
    </>
  );
}

export function thoughtLabel(t: T, duration: number | undefined): string {
  return duration !== undefined && duration >= 1000
    ? t("chat.step.thoughtFor", { duration: formatTurnDuration(duration, language()) })
    : t("chat.step.thought");
}

const NESTED_MARK: Record<NestedCall["status"], string> = { ok: "✓", error: "✗", unfinished: "…" };

/** One call a tool made, as Pi's HTML export lists it: status, name, arguments, time, and the error under it. */
function nestedCallLine(t: T, call: NestedCall): string {
  const args = call.summary ? call.summary : call.argumentsBytes !== undefined ? t("chat.step.argsOmitted", { size: call.argumentsBytes }) : "";
  const took = call.durationMs !== undefined ? formatStepDuration(call.durationMs, language()) : undefined;
  const head = [NESTED_MARK[call.status] ?? "?", call.name, args, took].filter(Boolean).join(" ");
  return call.error ? `${head}\n    ${call.error.split("\n").join("\n    ")}` : head;
}
