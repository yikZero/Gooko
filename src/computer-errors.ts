// What a cua-driver failure means for the agent: a code, a reason and the next step, from the driver's answer.

export interface ClassifiedDriverError {
  readonly code: "CUA_UNAVAILABLE" | "REFUSED" | "STALE_ELEMENT_TOKEN" | "DRIVER_ERROR";
  readonly reason?: "app_control_not_allowed" | "screen_locked" | "display_asleep" | "window_gone" | "security_prompt" | "policy" | "driver_error";
  readonly nextStep?: "check_permissions" | "unlock_screen" | "retry" | "rediscover_windows" | "ask_person";
  readonly message: string;
}

export interface DriverOutcome {
  readonly failed: boolean;
  /** The driver's own code (`stale_element_token`, `tool_invocation_failed`, …). */
  readonly code?: string;
  /** Its `Next:` hint: what to do about it. */
  readonly hint?: string;
}

export const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/**
 * Whether a driver call failed, and what the driver says about it: in its structured content (`refusal.code`,
 * `error.code` or a `code` of its own), the next step also as a last line of its text. A refusal without `isError` is a
 * failure as well: nothing was done.
 */
export function readDriverOutcome(resp: { readonly isError?: boolean; readonly structuredContent?: unknown }, message: string): DriverOutcome {
  const sc = record(resp.structuredContent);
  const error = record(sc?.error);
  if (resp.isError !== true && sc?.status !== "refused" && sc?.effect !== "refused") return { failed: false };
  const code = text(record(sc?.refusal)?.code) ?? text(error?.code) ?? text(sc?.code);
  const hint = text(sc?.hint) ?? text(error?.hint) ?? /(?:^|\n)Next: ([^\n]+)/.exec(message)?.[1];
  return { failed: true, ...(code ? { code } : {}), ...(hint ? { hint } : {}) };
}

/** Driver codes that say what happened, ahead of what its message reads like. */
const BY_CODE: Readonly<Record<string, Omit<ClassifiedDriverError, "message">>> = {
  permission_required: { code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", nextStep: "check_permissions" },
  os_permission_prompt_requires_trusted_host: { code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", nextStep: "check_permissions" },
  screen_locked: { code: "CUA_UNAVAILABLE", reason: "screen_locked", nextStep: "unlock_screen" },
  display_asleep: { code: "CUA_UNAVAILABLE", reason: "display_asleep", nextStep: "retry" },
  stale_target: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  window_not_found: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  window_id_not_found: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  window_target_not_found: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  target_changed: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  // As Gooko's own check of it says (src/computer-snapshots.ts).
  stale_element_token: { code: "STALE_ELEMENT_TOKEN" },
  security_prompt_protected: { code: "REFUSED", reason: "security_prompt", nextStep: "ask_person" },
};

/**
 * By the driver's code where it gives one it is known by, else by the few messages that come without: macOS refusing an
 * app (-25211), the lock screen, a window that closed, and what the driver's policy refuses (src/cua-daemon.ts).
 */
export function classifyDriverError(message: string, driverCode?: string): ClassifiedDriverError {
  const known = driverCode ? BY_CODE[driverCode] : undefined;
  if (known) return { ...known, message };
  const lower = message.toLowerCase();
  if (lower.includes("-25211") || lower.includes("kaxerrorapidisabled")) return { ...BY_CODE.permission_required!, message };
  if (lower.includes("screen is locked")) return { ...BY_CODE.screen_locked!, message };
  if (lower.includes("no such window") || (lower.includes("window") && lower.includes("no longer running"))) return { ...BY_CODE.window_not_found!, message };
  if (/\b(user|managed) policy\b/.test(lower)) return { code: "REFUSED", reason: "policy", message };
  return { code: "DRIVER_ERROR", reason: "driver_error", message };
}
