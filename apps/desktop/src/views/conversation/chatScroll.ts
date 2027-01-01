// The one place that moves a conversation's list. Everything else says what it wants: the bottom, a row, a correction of
// so many pixels. The list is always where it belongs at once; a glide is only how its picture gets there (glide.ts).
import { type Glide, glideAt, glideFrames, glideOn } from "./glide.ts";
import { type ReaderEvent, type ReaderPlace, readerAfter } from "./readerPlace.ts";
import { ROW_ID_ATTR } from "./scrollMemory.ts";

/** Room a jump leaves above a row for the conversation's header (the same 56px the turns keep as `scrollMarginTop`). */
export const JUMP_HEADER_ROOM = 56;

/** Where a jump puts a row's top in the view: centered when it fits below the header, else just under the header. */
export function jumpRowOffset(rowHeight: number, viewHeight: number, headerRoom = JUMP_HEADER_ROOM): number {
  return rowHeight <= viewHeight - 2 * headerRoom ? (viewHeight - rowHeight) / 2 : headerRoom;
}

/** What arrives this long after the bottom was asked for glides in, the message sent first of all; then it is a reply
 * streaming, followed as ever. */
const JOINS_MS = 900;

/** With less than this left of a glide, a click is one on what shows, not a hand on the list. */
const COMING_TO_REST = 80;

interface Flight {
  readonly glide: Glide;
  readonly animation: Animation;
}

/** A row that shows, and how far down the messages it was. */
interface Mark {
  readonly row: HTMLElement;
  readonly at: number;
}

const byElement = new WeakMap<Element, ChatScroll>();

/** The scroll of the conversation `el` is in. */
export function chatScrollOf(el: Element): ChatScroll | undefined {
  const box = el.closest("[data-chat-scroll]");
  return box ? byElement.get(box) : undefined;
}

export class ChatScroll {
  #place: ReaderPlace;
  readonly #listeners = new Set<() => void>();
  #box: HTMLElement | null = null;
  #flight: Flight | undefined;
  /** When the bottom was asked for; undefined once the reader or the page went on to something else. */
  #asked: number | undefined;
  /** Runs once the picture is where the list is, or the reader took over (`interrupted`). */
  #ended: ((interrupted: boolean) => void) | undefined;
  /** The row a jump glides to: it is held there against what still changes above it. */
  #aim: HTMLElement | undefined;
  /** What the picture goes on from, while it glides. */
  #mark: Mark | undefined;
  /** Where the list was last seen, to notice what moved it besides this. */
  #seen = 0;

  constructor(place: ReaderPlace) {
    this.#place = place;
  }

  get place(): ReaderPlace {
    return this.#place;
  }

  set place(place: ReaderPlace) {
    if (place === this.#place) return;
    this.#place = place;
    for (const listener of [...this.#listeners]) listener();
  }

  /** Told when the reader is at another place. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get following(): boolean {
    return this.place === "following";
  }

  /** The scroll container, while it is in the document. Its only child clips the messages, which are that one's. */
  attach(box: HTMLElement | null): void {
    this.arrive();
    for (const type of ["wheel", "pointerdown", "touchstart"]) {
      this.#box?.removeEventListener(type, this.#touched);
      box?.addEventListener(type, this.#touched, { passive: true });
    }
    if (box) byElement.set(box, this);
    this.#box = box;
    this.#seen = box?.scrollTop ?? 0;
  }

  /** How far the bottom is below the view. */
  get dist(): number {
    const box = this.#box;
    return box ? box.scrollHeight - box.scrollTop - box.clientHeight : 0;
  }

  /** Whether some of it is in view. */
  shows(el: HTMLElement): boolean {
    const box = this.#box?.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    return box !== undefined && bottom > box.top && top < box.bottom;
  }

  /**
   * Whether the browser may hold a row as what is above it grows. Not while something opens: the row it holds may be one
   * from before, below what was clicked (the answer, once its turn folded), and the click would move from the pointer.
   */
  set anchored(may: boolean) {
    if (this.#box) this.#box.style.overflowAnchor = may ? "" : "none";
  }

  tell(event: ReaderEvent): void {
    this.place = readerAfter(this.place, event);
  }

  /** The list scrolled, by whatever. */
  scrolled(byReader: boolean): void {
    const box = this.#box;
    if (!box) return;
    const moved = box.scrollTop - this.#seen;
    if (this.#flight) {
      // Else it was this, or the browser holding a row as something above it grew: `#moveTo` makes up for that.
      if (byReader && moved < 0) this.takeOver();
      return;
    }
    this.#seen = box.scrollTop;
    this.tell({ type: "scrolled", byReader, moved, dist: this.dist });
  }

  /** Something in the list or the list itself has another height: a reader at the bottom stays there. */
  follow(): void {
    // A row that was replaced on the way (a line folded into its turn) leaves the list where it was put.
    if (!this.#aim?.isConnected) this.#aim = undefined;
    if (this.following) this.#moveTo(this.#end(), this.#joins() && "along");
    else if (this.#aim) this.#moveTo(this.#placeFor(this.#aim), "along");
  }

  /** To the bottom: gliding, or there at once from far up (`glideOn`). */
  toBottom(): void {
    this.tell({ type: "toBottom" });
    this.#ended = undefined;
    this.#aim = undefined;
    this.#asked = performance.now();
    this.#moveTo(this.#end(), "there");
  }

  /** A message to show is asked for: until it is here, the list stays where they see it. */
  jumpAsked(): void {
    this.#stay();
    this.#asked = undefined;
    this.tell({ type: "jumpAsked" });
  }

  /** Another conversation is shown, its reader at `place`. */
  open(place: ReaderPlace): void {
    this.arrive();
    this.place = place;
  }

  /** Opened at the bottom, or the latest messages took the place of an older part of the conversation. */
  openAtBottom(): void {
    this.arrive();
    this.tell({ type: "toBottom" });
    this.#moveTo(this.#end(), false);
  }

  /** Puts a row in the middle of the view (`jumpRowOffset`). `ended` runs once its picture is there. */
  toRow(row: HTMLElement, instant: boolean, ended: (interrupted: boolean) => void): void {
    this.tell({ type: "staysHere" });
    this.#ended = undefined;
    this.#asked = undefined;
    if (instant) this.arrive();
    this.#moveTo(this.#placeFor(row), !instant && "there");
    if (this.#flight) {
      this.#aim = row;
      this.#ended = ended;
    } else ended(false);
  }

  /** Moves the list by what a change above the reader moved it: nothing on screen moves. */
  correct(by: number): void {
    if (this.#box) this.#moveTo(this.#box.scrollTop + by, false);
  }

  /**
   * Keeps something still through a commit: `shift` is how far it has moved. Looked at twice, before anything is drawn:
   * a row that measures itself as it is laid out (a long message, which then folds) has its height only once React has
   * gone over it again, which it does right after this commit.
   */
  hold(shift: () => number): void {
    this.correct(shift());
    queueMicrotask(() => this.correct(shift()));
  }

  /** The picture is where the list is, at once, and what comes next is there at once too. */
  arrive(): void {
    this.#asked = undefined;
    this.#land();
  }

  #land(): void {
    this.#ended = undefined;
    this.#aim = undefined;
    this.#mark = undefined;
    this.#drop();
  }

  #drop(): void {
    const animation = this.#flight?.animation;
    this.#flight = undefined;
    if (!animation) return;
    animation.onfinish = null;
    animation.cancel();
  }

  /** The reader takes the list in hand on its way: it is where they see it. */
  readonly takeOver = (): void => {
    if (!this.#flight) return;
    this.#stay();
    this.tell({ type: "tookOver", dist: this.dist });
  };

  readonly #touched = (event: Event): void => {
    const flight = this.#flight;
    if (!this.#box || !flight) {
      if (event.type !== "pointerdown") this.#asked = undefined;
      return;
    }
    if (event.type === "pointerdown" && Math.abs(glideAt(flight.glide, elapsed(flight.animation)).off) < COMING_TO_REST) return;
    this.takeOver();
  };

  /** A glide ends where it shows. */
  #stay(): void {
    const flight = this.#flight;
    if (!this.#box || !flight) return;
    const { off } = glideAt(flight.glide, elapsed(flight.animation));
    const ended = this.#ended;
    this.arrive();
    this.#moveTo(this.#box.scrollTop - off, false);
    ended?.(true);
  }

  #end(): number {
    const box = this.#box;
    return box ? box.scrollHeight - box.clientHeight : 0;
  }

  #placeFor(row: HTMLElement): number {
    const box = this.#box!;
    // By what holds the messages, which no glide moves.
    const top = box.scrollTop + box.firstElementChild!.getBoundingClientRect().top - box.getBoundingClientRect().top + this.#down(row);
    return Math.min(this.#end(), Math.max(0, top - jumpRowOffset(row.offsetHeight, box.clientHeight)));
  }

  #joins(): boolean {
    return this.#asked !== undefined && performance.now() - this.#asked < JOINS_MS;
  }

  /** How far down the messages an element is. */
  #down(el: HTMLElement): number {
    return el.getBoundingClientRect().top - this.#messages!.getBoundingClientRect().top;
  }

  get #messages(): HTMLElement | null {
    return (this.#box?.firstElementChild?.firstElementChild as HTMLElement | null | undefined) ?? null;
  }

  /** The first row that shows with the picture `off` its place. */
  #markFrom(off: number): Mark | undefined {
    const top = this.#box!.scrollTop - off;
    const rows = this.#messages?.querySelectorAll<HTMLElement>(`[${ROW_ID_ATTR}]`) ?? [];
    let mark: Mark | undefined;
    for (let i = rows.length - 1; i >= 0; i--) {
      mark = { row: rows[i]!, at: this.#down(rows[i]!) };
      if (mark.at <= top) break;
    }
    return mark;
  }

  /** The list goes to `to`. Its picture goes on from what is on screen: `there` when it is sent somewhere, `along` when
   * where it was going moved. */
  #moveTo(to: number, glides: "there" | "along" | false): void {
    const box = this.#box;
    if (!box) return;
    const from = box.scrollTop;
    // Moved since it was last looked at: by the browser, holding a row as something above it grew.
    const before = this.#flight ? this.#seen : from;
    if (Math.abs(to - from) >= 0.5) box.scrollTop = to;
    this.#seen = box.scrollTop;
    // What grew above the rows on screen moved them down the messages: that much of the way is none on screen.
    const mark = this.#mark?.row.isConnected ? this.#mark : undefined;
    const at = mark ? this.#down(mark.row) : 0;
    if (mark) this.#mark = { row: mark.row, at };
    if (glides) this.#glide(box.scrollTop - before - (mark ? at - mark.at : 0), glides === "there");
  }

  /** The list went `by` px on from what is on screen. */
  #glide(by: number, turns: boolean): void {
    const flight = this.#flight;
    if (Math.abs(by) < 0.5) return;
    const ms = flight ? elapsed(flight.animation) : 0;
    this.#fly(glideOn(flight?.glide, ms, by, this.#box!.clientHeight, turns), flight?.animation);
  }

  /** `on`: what it goes on from. */
  #fly(glide: Glide, on?: Animation): void {
    const messages = this.#messages;
    if (!messages || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { keyframes, duration } = glideFrames(glide);
    // Fills backwards: until its first moment it is drawn as at it.
    const animation = messages.animate(keyframes, { duration, fill: "backwards" });
    if (on && on.startTime !== null) {
      // It keeps time with what is on screen already.
      animation.startTime = performance.now();
    } else {
      // A new one starts with the next frame, however long the page takes to get there and whatever joins it before.
      // Left to start by itself, it would be on its way on screen a while before the page is told since when.
      animation.pause();
      requestAnimationFrame(() => {
        if (this.#flight?.animation === animation) animation.startTime = performance.now();
      });
    }
    this.#drop();
    this.#flight = { glide, animation };
    this.#mark = this.#markFrom(glideAt(glide, 0).off);
    animation.onfinish = () => {
      const ended = this.#ended;
      this.#land();
      // Nothing scrolls anymore to say so: a message at the very end was gone to, and it is followed from there.
      this.scrolled(false);
      ended?.(false);
    };
  }
}

/** How far into an animation the screen is: the page's own clock stands still while a task runs. */
function elapsed(animation: Animation): number {
  return animation.startTime === null ? 0 : performance.now() - Number(animation.startTime);
}
