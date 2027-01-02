// What a person wrote in a form of Settings and has not saved, and the question before it is lost. A form says what it holds
// (`useUnsaved`); what would take a form away goes through `leave`, and the window's own end through UnsavedDialog.
import { useEffect, useId, useState, useSyncExternalStore } from "react";

/** By form: what the page calls it. */
const unsaved = new Map<string, string>();

interface Question {
  readonly open: boolean;
  /** What would be lost. Kept after the answer, as the dialog still shows it on its way out. */
  readonly names: readonly string[];
  readonly go: () => void;
}
let question: Question = { open: false, names: [], go: () => {} };
const listeners = new Set<() => void>();
const ask = (next: Question) => {
  question = next;
  for (const listener of listeners) listener();
};

/** `name` while the form holds something that is neither saved nor being saved. */
export function useUnsaved(name: string | undefined): void {
  const id = useId();
  useEffect(() => {
    if (name === undefined) return;
    unsaved.set(id, name);
    return () => {
      unsaved.delete(id);
      // The form went by itself (its project was removed elsewhere): nothing is left to ask about.
      if (question.open && !hasUnsaved()) stay();
    };
  }, [id, name]);
}

/** Whether the values of a form are others than it opened with. */
export function useChanged(values: unknown): boolean {
  const now = JSON.stringify(values);
  const [before] = useState(now);
  return now !== before;
}

export const hasUnsaved = (): boolean => unsaved.size > 0;

/** Nothing of it is missed: what it was written for is gone. */
export const forgetUnsaved = (): void => unsaved.clear();

/** A field that saves when the cursor leaves it: taken off the page with the cursor in it, it is never told. */
export function leaveField(): void {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
}

/** `go` takes forms off the page: at once when nothing is lost by it, else when the person says so. */
export function leave(go: () => void): void {
  if (hasUnsaved()) {
    ask({ open: true, names: [...new Set(unsaved.values())], go });
  } else {
    leaveField();
    go();
  }
}

export const stay = (): void => ask({ ...question, open: false });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useLeaveQuestion = (): Question => useSyncExternalStore(subscribe, () => question);
