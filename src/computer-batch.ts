// What a computer call asks for, read the same way for a single action and for every step of a `run_steps` batch, and
// the checks each has to pass before the driver gets it (src/computer-control.ts).
import { record } from "./computer-errors.ts";
import { isBlockedHotkey } from "./computer-hotkeys.ts";

type Args = Readonly<Record<string, unknown>>;

export interface NormalizedStep {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

export interface Refused {
  readonly ok: false;
  readonly code: string;
  readonly error: string;
}

/** Actions: they act on what was read before, and make it out of date. */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "click",
  "drag",
  "parallel_mouse_drag",
  "type_text",
  "set_value",
  "press_key",
  "scroll",
  "invoke_menu",
]);

/** `args` with the window of a typed `target` where the plain fields say it: what the checks read. */
export function withTarget(args: Args): Record<string, unknown> {
  const target = record(args.target);
  if (!target) return { ...args };
  return { ...args, ...(target.kind === "desktop" ? { scope: "desktop" } : { pid: target.pid, window_id: target.window_id }) };
}

/** Whether the call takes the screen, the pointer or the keyboard from who sits there: only when it asks for that. */
export const takesForeground = (args: Args): boolean =>
  (typeof args.delivery_mode === "string" && args.delivery_mode.toLowerCase() === "foreground") ||
  args.foreground_fallback === true ||
  args.scope === "desktop";

/**
 * The steps of a `run_steps` call as `{ tool, args }`, in each form the driver takes (`{ tool, args }`,
 * `{ tool, ...args }`, `{ <tool>: args }`). A step that names no window gets the one before it, or the batch's, as the
 * driver has it. Undefined when one of them is no step. These are what is checked and what is sent.
 */
export function readSteps(rawArgs: Args): NormalizedStep[] | undefined {
  if (!Array.isArray(rawArgs.steps)) return undefined;
  const steps: NormalizedStep[] = [];
  let { pid, window_id } = rawArgs;
  for (const raw of rawArgs.steps) {
    const step = record(raw);
    if (!step) return undefined;
    const { tool, args, ...rest } = step;
    const [short, ...more] = Object.entries(rest);
    const named = typeof tool === "string";
    const name = named ? tool : short?.[0];
    const own = named
      ? args === undefined
        ? rest
        : short === undefined
          ? record(args)
          : undefined
      : args === undefined && more.length === 0
        ? record(short?.[1])
        : undefined;
    if (!name || !own) return undefined;
    const target = withTarget(own);
    if (target.pid !== undefined) ({ pid, window_id } = target);
    const window = own.target !== undefined ? {} : { ...(pid !== undefined ? { pid } : {}), ...(window_id !== undefined ? { window_id } : {}) };
    steps.push({ tool: name, args: { ...(rawArgs.delivery_mode !== undefined ? { delivery_mode: rawArgs.delivery_mode } : {}), ...window, ...own } });
  }
  return steps;
}

export interface GuardDeps {
  readonly foreignPids: ReadonlySet<number>;
  /** Tools an agent is not given, with what to do instead. */
  readonly withheld: (tool: string) => Refused | undefined;
  readonly validateMutation: (args: Args) => { ok: true } | Refused;
}

/** Why a call (or a step) may not go to the driver, if it may not. */
export function checkCall(tool: string, rawArgs: Args, deps: GuardDeps): Refused | undefined {
  const withheld = deps.withheld(tool);
  if (withheld) return withheld;
  const args = withTarget(rawArgs);
  if (tool === "press_key") {
    const keys = [args.modifiers, args.key].flat().filter((key) => typeof key === "string");
    if (isBlockedHotkey(keys)) {
      return {
        ok: false,
        code: "HOTKEY_BLOCKED",
        error: `Blocked session-level hotkey (${keys.join("+")}). Lock-screen, logout, sleep, and shutdown chords are never dispatched.`,
      };
    }
  }
  // Lock Screen, Log Out and Shut Down. The driver's policy refuses it too, but not every daemon runs with Gooko's.
  if (tool === "invoke_menu" && Array.isArray(args.path) && /^(apple|\uf8ff)?$/i.test(String(args.path[0] ?? "").trim())) {
    return { ok: false, code: "MENU_BLOCKED", error: "The Apple menu is never used: it locks, logs out and shuts down this computer." };
  }
  if (typeof args.pid === "number" && deps.foreignPids.has(args.pid)) {
    return { ok: false, code: "FOREIGN_WINDOW", error: "That window belongs to someone else using this computer. Leave it alone." };
  }
  if (!MUTATING_TOOLS.has(tool)) return undefined;
  const check = deps.validateMutation(args);
  return check.ok ? undefined : check;
}

/** The window a `run_steps` answer read at its end (`observation: { ok, state }`), with its tree or only a picture. */
export function batchState(answer: unknown): Record<string, unknown> | undefined {
  const observation = record(record(answer)?.observation);
  return observation?.ok === true ? record(observation.state) : undefined;
}

/**
 * That window, and nothing for a failed read or one without a tree: recorded, those would wipe the password fields known
 * of the window (`SnapshotTracker.recordObservation`).
 */
export function batchObservation(answer: unknown): Record<string, unknown> | undefined {
  const state = batchState(answer);
  return state && (Array.isArray(state.elements) || typeof state.tree_markdown === "string" || typeof state.tree_diff === "string") ? state : undefined;
}
