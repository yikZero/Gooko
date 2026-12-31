// A jump (⌘F, ⌘K) to a tool call: its steps are folded away, so they open, as a long user message opens when jumped
// to (CollapsibleUserBubble). Only on the jump: closing them stays.
import { useEffect, useRef } from "react";
import type { AssistantPart } from "../../../../../src/protocol.ts";

interface RevealEntry {
  readonly seq?: number;
  readonly parts?: readonly AssistantPart[];
}

interface RevealSegment {
  readonly kind: string;
  readonly steps?: readonly { readonly key: string }[];
}

/** Whether the message at `seq` is among the turn's steps: it made one of their calls. */
export function isInSteps(entries: readonly RevealEntry[], segments: readonly RevealSegment[], seq: number): boolean {
  const parts = entries.find((entry) => entry.seq === seq)?.parts ?? [];
  const calls = new Set(parts.flatMap((part) => (part.type === "tool_call" ? [part.callId] : [])));
  return segments.some((seg) => seg.kind === "process" && seg.steps?.some((step) => calls.has(step.key)));
}

export function useRevealSteps(
  seq: number | undefined,
  entries: readonly RevealEntry[],
  segments: readonly RevealSegment[],
  setOpen: (key: string) => (open: boolean) => void,
): void {
  const latest = useRef({ entries, segments, setOpen });
  latest.current = { entries, segments, setOpen };
  useEffect(() => {
    if (seq === undefined) return;
    const { entries, segments, setOpen } = latest.current;
    if (isInSteps(entries, segments, seq)) setOpen("__turn")(true);
  }, [seq]);
}
