import type { ReactNode } from "react";

/** Whether a slot of a component was given something to show: `cond && "words"` and an empty string are nothing. */
export const hasContent = (node: ReactNode): boolean => node != null && node !== false && node !== "";
