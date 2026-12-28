// What the agent has read of each window, per conversation: the element tokens it may act on, and the password fields
// it may not type into (by token or by point). Kept from cua-driver's structured reads (src/computer-control.ts).

import { record } from "./computer-errors.ts";

type Read = Readonly<Record<string, unknown>>;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ReadScope {
  readonly query?: string;
  readonly max_elements?: number;
  readonly max_depth?: number;
}

/** Each is a few numbers; a call names one of the last few. */
const MAX_CAPTURES = 200;

interface Size {
  readonly width: number;
  readonly height: number;
}

/** Where a password field is. */
interface SecureField {
  /** In points. */
  readonly screen: Rect | undefined;
  /**
   * Its place in the window's picture, as parts of the picture's size: a point on a window counts in the pixels of its
   * last picture, which has another size from read to read, or of the one the caller names: an earlier one
   * (`capture_id`), or a copy of another size (`coordinate_space`). Without a place (it was read without a picture) no
   * point on the window is taken until a read says where it is.
   */
  readonly picture: Rect | undefined;
}

interface WindowSnapshotState {
  conversationId: string;
  pidKey: string;
  windowKey: string;
  /** The read's `snapshot_id`, until an action makes it old: cua-driver's tokens are `<snapshot_id>:<row>`. */
  snapshotId: string | undefined;
  secureFields: readonly SecureField[];
  /** The size of the last picture of the window. */
  picture: Size | undefined;
  /**
   * What each row of the current snapshot was seen to be: true, a password field. A read's `elements` say it, and a diff
   * adds to what the read before it said. A row seen to be something else takes a token.
   */
  rows: ReadonlyMap<string, boolean>;
  /** Whether a row not in `rows` takes a token too: a read of text alone, which says of no row what it is (the server asks for `elements` too, `withElements`), or a window known to have no password field. */
  unlisted: boolean;
  /** Whether the reads cover the whole window, so a password field in it was seen. */
  whole: boolean;
  /**
   * A diff whose rows cannot be matched to what is known (renumbered rows of a window with a password field or not
   * seen whole, or a base that is not the read recorded here): no token is taken until a full read.
   */
  needsFullRead: boolean;
  /** The `snapshot_id` of the last read recorded, kept when an action stales the tokens: the base a diff must have. */
  lastSnapshotId: string | undefined;
  scope: ReadScope;
}

/** A `since` read: only the rows that changed, under a new snapshot id. */
const isDiffRead = (read: Read): boolean => typeof read.tree_diff === "string" || record(read.diff_counts) !== undefined;

/** A read narrowed by its scope or cut at its limit: what it does not list may still be on screen. */
const narrowed = (read: Read, scope: ReadScope) =>
  scope.query !== undefined || scope.max_elements !== undefined || scope.max_depth !== undefined || read.truncated === true;

const reindexed = (read: Read) => /^\s*reindexed:/m.test(String(read.tree_diff ?? ""));

/**
 * cua-driver reads a window as Markdown alone unless asked, and Markdown does not say which field is a password
 * field: the structured elements are asked for too. The agent still gets the text.
 */
export function withElements(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return args.tree_format === "elements" || args.tree_format === "both" ? { ...args } : { ...args, tree_format: "both" };
}

function sizeOf(raw: unknown, width: string, height: string): Size | undefined {
  const { [width]: w, [height]: h } = record(raw) ?? {};
  return typeof w === "number" && typeof h === "number" && w > 0 && h > 0 ? { width: w, height: h } : undefined;
}

const partOf = (r: Rect | undefined, size: Size | undefined): Rect | undefined =>
  r && size && { x: r.x / size.width, y: r.y / size.height, width: r.width / size.width, height: r.height / size.height };

function pointInRect(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}

const sameRect = (a: Rect | undefined, b: Rect | undefined) => a?.x === b?.x && a?.y === b?.y && a?.width === b?.width && a?.height === b?.height;

/** A rectangle as the driver writes it. */
function rectOf(raw: unknown): Rect | undefined {
  const { x, y, w, h } = record(raw) ?? {};
  return typeof x === "number" && typeof y === "number" && typeof w === "number" && typeof h === "number" && w > 0 && h > 0
    ? { x, y, width: w, height: h }
    : undefined;
}

/** macOS says it by the subrole, Linux by the role (`password text`), Windows by a flag. */
const isPassword = (element: Read): boolean =>
  element.is_password === true || [element.role, element.subrole].some((role) => typeof role === "string" && /securetextfield|password/i.test(role));

const listOf = (value: unknown): Read[] => (Array.isArray(value) ? value.map((entry) => record(entry) ?? {}) : []);

/** The row a token names in the read `snapshotId`. */
function rowIn(snapshotId: string | undefined, token: unknown): string | undefined {
  if (snapshotId === undefined || typeof token !== "string" || !token.startsWith(`${snapshotId}:`)) return undefined;
  const row = token.slice(snapshotId.length + 1);
  return /^(?:0|[1-9]\d*)$/.test(row) ? row : undefined;
}

/** Tracks observed element tokens, secure/password fields, and last read scope per (conversation, window). */
export class SnapshotTracker {
  readonly #windows = new Map<string, WindowSnapshotState>();
  /** Of each conversation, the last picture of the whole screen, which a point on the screen counts in, and the screen in points. */
  readonly #desktops = new Map<string, { readonly picture: Size; readonly screen: Size }>();
  /** The sizes of the last pictures by their `capture_id`, the newest last. */
  readonly #captures = new Map<string, Size>();

  #key(conversationId: string, pid: unknown, windowId: unknown): string {
    return `${conversationId}:${String(pid ?? "_")}:${String(windowId ?? "_")}`;
  }

  recordObservation(conversationId: string, pid: unknown, windowId: unknown, payload: unknown, scope?: ReadScope): void {
    const key = this.#key(conversationId, pid, windowId);
    const prev = this.#windows.get(key);
    const read = record(payload) ?? {};
    const id = typeof read.snapshot_id === "string" && read.snapshot_id ? read.snapshot_id : undefined;
    const elements = listOf(read.elements);
    let rows = new Map<string, boolean>();
    const secureFields: SecureField[] = [];
    const picture = this.#pictureOf(read);
    // `observations` are what the window only shows: they have no token, but a place.
    for (const element of [...elements, ...listOf(read.observations)]) {
      const row = rowIn(id, element.element_token);
      if (row !== undefined) rows.set(row, isPassword(element));
      if (!isPassword(element)) continue;
      const field = { screen: rectOf(element.frame), picture: partOf(rectOf(element.screenshot_frame), picture) };
      if (field.screen || element.screenshot_frame !== undefined) secureFields.push(field);
    }
    let unlisted = !Array.isArray(read.elements);
    let needsFullRead = false;
    const diff = isDiffRead(read);
    const partial = narrowed(read, scope ?? prev?.scope ?? {});
    const whole = !partial && (diff ? prev?.whole === true : Array.isArray(read.elements));
    // What a read does not cover may still be on screen: the password fields seen before stay blocked by point.
    if (prev && (diff || partial)) {
      const again = (old: SecureField) => secureFields.some((f) => sameRect(f.screen, old.screen) && (!old.picture || sameRect(f.picture, old.picture)));
      secureFields.push(...prev.secureFields.filter((old) => !again(old)));
    }
    // A diff read lists only what changed: every other row is what it was. When its base is not the read recorded here,
    // or it renumbered rows that may hold a password field, nothing is taken until a full read.
    if (diff) {
      const renumbered = reindexed(read);
      const noPassword = prev?.whole === true && ![...prev.rows.values()].includes(true);
      if (!prev || prev.needsFullRead || read.since !== prev.lastSnapshotId || (renumbered && !noPassword)) needsFullRead = true;
      else {
        if (!renumbered) rows = new Map([...prev.rows, ...rows]);
        unlisted = renumbered || prev.unlisted;
      }
    }
    this.#windows.set(key, {
      conversationId,
      pidKey: String(pid ?? "_"),
      windowKey: String(windowId ?? "_"),
      snapshotId: needsFullRead ? undefined : id,
      secureFields,
      picture: picture ?? prev?.picture,
      rows,
      unlisted,
      whole,
      needsFullRead,
      lastSnapshotId: id,
      scope: scope ? { ...scope } : (prev?.scope ?? {}),
    });
  }

  /** The size of the picture in an answer, remembered by its id. */
  #pictureOf(payload: unknown): Size | undefined {
    const size = sizeOf(payload, "screenshot_width", "screenshot_height");
    const id = record(payload)?.capture_id;
    if (size && typeof id === "string") {
      this.#captures.set(id, size);
      if (this.#captures.size > MAX_CAPTURES) this.#captures.delete(this.#captures.keys().next().value!);
    }
    return size;
  }

  /**
   * A picture of a window read without its tree, or (undefined) one whose size is not known: points on the window count in
   * its pixels from now on, and its password fields are where they were.
   */
  recordPicture(conversationId: string, pid: unknown, windowId: unknown, payload: unknown): void {
    const picture = this.#pictureOf(payload);
    const state = this.#windows.get(this.#key(conversationId, pid, windowId));
    if (state) state.picture = picture;
  }

  /** A picture of the whole screen, or (undefined) one whose size is not known: points on the screen count in its pixels. */
  recordDesktop(conversationId: string, payload: unknown): void {
    const picture = this.#pictureOf(payload);
    const screen = sizeOf(payload, "screen_width", "screen_height");
    if (picture && screen) this.#desktops.set(conversationId, { picture, screen });
    else this.#desktops.delete(conversationId);
  }

  /**
   * The `since` to send for a read of the window: the agent's, with `latest` pinned to the read recorded here, or none
   * (a full read) when nothing is recorded or a full read is due.
   */
  sinceFor(conversationId: string, pid: unknown, windowId: unknown, since: unknown): unknown {
    const state = this.#windows.get(this.#key(conversationId, pid, windowId));
    if (since === undefined || !state?.lastSnapshotId || state.needsFullRead) return undefined;
    return since === "latest" ? state.lastSnapshotId : since;
  }

  /**
   * The window a call with an old token means: the one it names, else the one the token was read in. `since` is the read
   * the token is from, when that is the last one of the window: the agent has it, so what changed after it is enough.
   */
  staleWindow(
    conversationId: string,
    args: Readonly<Record<string, unknown>>,
  ): { readonly pid: number; readonly window_id: number; readonly since?: string } | undefined {
    const states = this.#matchingStates(conversationId, args.pid, args.window_id);
    const read = states.find((state) => rowIn(state.lastSnapshotId, args.element_token) !== undefined);
    const pid = Number(args.pid ?? read?.pidKey);
    const window_id = Number(args.window_id ?? read?.windowKey);
    if (!Number.isInteger(pid) || !Number.isInteger(window_id)) return undefined;
    return { pid, window_id, ...(read?.lastSnapshotId && !read.needsFullRead ? { since: read.lastSnapshotId } : {}) };
  }

  getScope(conversationId: string, pid: unknown, windowId: unknown): ReadScope {
    return this.#windows.get(this.#key(conversationId, pid, windowId))?.scope ?? {};
  }

  #matchingStates(conversationId: string, pid: unknown, windowId: unknown): WindowSnapshotState[] {
    const pidKey = pid === undefined ? undefined : String(pid);
    const windowKey = windowId === undefined ? undefined : String(windowId);
    const out: WindowSnapshotState[] = [];
    for (const state of this.#windows.values()) {
      if (state.conversationId !== conversationId) continue;
      if (pidKey !== undefined && state.pidKey !== "_" && state.pidKey !== pidKey) continue;
      if (windowKey !== undefined && state.windowKey !== "_" && state.windowKey !== windowKey) continue;
      out.push(state);
    }
    return out;
  }

  /** Invalidates element tokens after a mutating action while retaining read scope for follow-up `observe`. */
  invalidate(conversationId: string, pid: unknown, windowId: unknown): void {
    for (const state of this.#matchingStates(conversationId, pid, windowId)) {
      state.snapshotId = undefined;
    }
  }

  clearConversation(conversationId: string): void {
    this.#desktops.delete(conversationId);
    for (const [key, state] of this.#windows) {
      if (state.conversationId === conversationId) this.#windows.delete(key);
    }
  }

  validateMutation(
    conversationId: string,
    args: Readonly<Record<string, unknown>>,
  ): { ok: true } | { ok: false; code: "STALE_ELEMENT_TOKEN" | "SECURE_FIELD_BLOCKED"; error: string } {
    const matching = this.#matchingStates(conversationId, args.pid, args.window_id);
    const token = args.element_token;
    if (typeof token === "string" && token) {
      // Also when an action has made the read old: the field is still one.
      if (matching.some((s) => s.rows.get(rowIn(s.lastSnapshotId, token) ?? "") === true)) {
        return {
          ok: false,
          code: "SECURE_FIELD_BLOCKED",
          error: "Refused: target element is a secure/password field. Ask your person to enter credentials directly.",
        };
      }
      const known = matching.some((s) => {
        const row = rowIn(s.snapshotId, token);
        return row !== undefined && (s.unlisted || s.rows.has(row));
      });
      if (!known) {
        return {
          ok: false,
          code: "STALE_ELEMENT_TOKEN",
          error: "Element token is stale or unobserved for this window. Call get_window_state first (or pass observe: {} on the previous action).",
        };
      }
    }
    const x = typeof args.x === "number" ? args.x : undefined;
    const y = typeof args.y === "number" ? args.y : undefined;
    if (x !== undefined && y !== undefined) {
      // `withTarget` has said a typed desktop target as the scope.
      const onScreen = args.scope === "desktop";
      const desktop = onScreen ? this.#desktops.get(conversationId) : undefined;
      const capture = typeof args.capture_id === "string" ? args.capture_id : undefined;
      const copy = sizeOf(args.coordinate_space, "width", "height");
      const fields = matching.flatMap((s) =>
        s.secureFields.map((field) => ({
          place: onScreen ? partOf(field.screen, desktop?.screen) : field.picture,
          // Undefined for a picture not seen here: where a point of it lies is not known.
          size: copy ?? (capture === undefined ? (onScreen ? desktop?.picture : s.picture) : this.#captures.get(capture)),
        })),
      );
      if (fields.some(({ place, size }) => place && size && pointInRect(x / size.width, y / size.height, place))) {
        return {
          ok: false,
          code: "SECURE_FIELD_BLOCKED",
          error: "Refused: coordinates fall inside a secure/password field. Ask your person to enter credentials directly.",
        };
      }
      if (fields.some(({ place, size }) => !place || !size)) {
        return {
          ok: false,
          code: "SECURE_FIELD_BLOCKED",
          error: onScreen
            ? "Refused: a window read before has a password field, and no picture of the screen says where that is. Call get_desktop_state first, or act on the window itself."
            : "Refused: the window has a password field, and no picture read here says where. Act by element_token, or read the whole window with its screenshot first.",
        };
      }
    }
    return { ok: true };
  }
}
