// The one place that moves a conversation's list. Everything else says what it wants: the bottom, a row, a correction of
// so many pixels. The list is always where it belongs at once; a glide is only how its picture gets there (glide.ts).
import { type Glide, glideAt, glideFrames, glideOn, keepsClock } from "./glide.ts";
import { type ReaderEvent, type ReaderPlace, readerAfter } from "./readerPlace.ts";
import { ROW_ID_ATTR } from "./scrollMemory.ts";

/** Room a jump leaves above a row for the conversation's header (the same 56px the turns keep as `scrollMarginTop`). */
export const JUMP_HEADER_ROOM = 56;

/** Where a jump puts a row's top in the view: centered when it fits below the header, else just under the header. */
export function jumpRowOffset(rowHeight: number, viewHeight: number, headerRoom = JUMP_HEADER_ROOM): number {
  return rowHeight <= viewHeight - 2 * headerRoom ? (viewHeight - rowHeight) / 2 : headerRoom;
}

/** What arrives this long after a glide began still glides in with it; then it is a reply streaming, followed as ever. */
const JOINS_MS = 900;

/** With less than this left of a glide, a click is one on what shows, not a hand on the list. */
const COMING_TO_REST = 80;

interface Flight {
  readonly glide: Glide;
  readonly animation: Animation;
  /** When the first of the glides that led to this one began. */
  readonly began: number;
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
  place: ReaderPlace;
  #box: HTMLElement | null = null;
  #flight: Flight | undefined;
  /** Runs once the picture is where the list is, or the reader took over (`interrupted`). */
  #ended: ((interrupted: boolean) => void) | undefined;
  /** The row a jump glides to: it is held there against what still changes above it. */
  #aim: HTMLElement | undefined;
  /** What the picture goes on from, while it glides. */
  #mark: Mark | undefined;
  /** Where the list was last seen, to notice what moved it besides this. */
  #seen = 0;

  constructor(place: ReaderPlace) {
    this.place = place;
  }

  get following(): boolean {
    return this.place === "following";
  }

  /** The scroll container, while it is in the document. Its only child clips the messages, which are that one's. */
  attach(box: HTMLElement | null): void {
    this.arrive();
    for (const type of ["wheel", "pointerdown", "touchstart"]) {
      this.#box?.removeEventListener(type, this.#takeOver);
      box?.addEventListener(type, this.#takeOver, { passive: true });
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

  tell(event: ReaderEvent): void {
    this.place = readerAfter(this.place, event);
  }

  /** The list scrolled, by whatever. */
  scrolled(byReader: boolean): void {
    const box = this.#box;
    if (!box) return;
    const moved = box.scrollTop - this.#seen;
    this.#seen = box.scrollTop;
    this.tell({ type: "scrolled", byReader, moved, dist: this.dist });
  }

  /** Something in the list or the list itself has another height: a reader at the bottom stays there. */
  follow(): void {
    if (this.following) this.#moveTo(this.#end(), this.#joins());
    else if (this.#aim) this.#moveTo(this.#placeFor(this.#aim), true);
  }

  /** To the bottom, gliding. */
  toBottom(): void {
    this.tell({ type: "toBottom" });
    this.#ended = undefined;
    this.#aim = undefined;
    this.#moveTo(this.#end(), true);
  }

  /** The latest messages took the place of an older part of the conversation: at their end, fading in. */
  showLatest(): void {
    this.tell({ type: "toBottom" });
    this.arrive();
    this.#moveTo(this.#end(), false);
    this.#fly({ off: 0, speed: 0, shows: 0 });
  }

  /** Another conversation is shown, its reader at `place`. */
  open(place: ReaderPlace): void {
    this.arrive();
    this.place = place;
  }

  /** Opened at the bottom. */
  openAtBottom(): void {
    this.tell({ type: "toBottom" });
    this.#moveTo(this.#end(), false);
  }

  /** Puts a row in the middle of the view (`jumpRowOffset`). `ended` runs once its picture is there. */
  toRow(row: HTMLElement, instant: boolean, ended: (interrupted: boolean) => void): void {
    this.tell({ type: "staysHere" });
    this.#ended = undefined;
    this.#moveTo(this.#placeFor(row), !instant);
    if (this.#flight) {
      this.#aim = row;
      this.#ended = ended;
    } else ended(false);
  }

  /** Moves the list by what a change above the reader moved it: nothing on screen moves. */
  correct(by: number): void {
    if (this.#box) this.#moveTo(this.#box.scrollTop + by, false);
  }

  /** The picture is where the list is, at once. */
  arrive(): void {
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

  /** The reader takes the list in hand: it is where they see it. */
  readonly #takeOver = (event: Event): void => {
    const flight = this.#flight;
    if (!this.#box || !flight) return;
    const { off } = glideAt(flight.glide, elapsed(flight.animation));
    if (event.type === "pointerdown" && Math.abs(off) < COMING_TO_REST) return;
    const ended = this.#ended;
    this.arrive();
    this.#moveTo(this.#box.scrollTop - off, false);
    this.tell({ type: "tookOver", dist: this.dist });
    ended?.(true);
  };

  #end(): number {
    const box = this.#box;
    return box ? box.scrollHeight - box.clientHeight : 0;
  }

  #placeFor(row: HTMLElement): number {
    const box = this.#box!;
    const rect = row.getBoundingClientRect();
    const top = box.scrollTop + rect.top - this.#shownOff() - box.getBoundingClientRect().top;
    return Math.min(this.#end(), Math.max(0, top - jumpRowOffset(rect.height, box.clientHeight)));
  }

  #joins(): boolean {
    return this.#flight !== undefined && performance.now() - this.#flight.began < JOINS_MS;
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

  /** How far off the messages are in what the page measures now. */
  #shownOff(): number {
    const flight = this.#flight;
    return flight ? glideAt(flight.glide, Number(flight.animation.currentTime ?? 0)).off : 0;
  }

  /** The list goes to `to`. `glides`: its picture goes on from what is on screen. */
  #moveTo(to: number, glides: boolean): void {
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
    if (glides) this.#glide(box.scrollTop - before - (mark ? at - mark.at : 0));
  }

  /** The list went `by` px on from what is on screen. */
  #glide(by: number): void {
    const flight = this.#flight;
    if (Math.abs(by) < 0.5) return;
    const ms = flight ? elapsed(flight.animation) : 0;
    this.#fly(glideOn(flight?.glide, ms, by, this.#box!.clientHeight), flight && { from: flight, ms });
  }

  #fly(glide: Glide, on?: { readonly from: Flight; readonly ms: number }): void {
    const messages = this.#messages;
    if (!messages || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { keyframes, duration } = glideFrames(glide);
    // Fills backwards: until its first moment it is drawn as at it.
    const animation = messages.animate(keyframes, { duration, fill: "backwards" });
    // A new one starts when it is first painted, however long the page takes for that. One that goes on keeps time with
    // what is on screen already.
    if (on) animation.startTime = keepsClock(on.from.glide, on.ms) ? on.from.animation.startTime : performance.now();
    this.#drop();
    this.#flight = { glide, animation, began: on?.from.began ?? performance.now() };
    this.#mark = this.#markFrom(glideAt(glide, 0).off);
    animation.onfinish = () => {
      const ended = this.#ended;
      this.arrive();
      ended?.(false);
    };
  }
}

/** How far into an animation the screen is: the page's own clock stands still while a task runs. */
function elapsed(animation: Animation): number {
  return animation.startTime === null ? 0 : performance.now() - Number(animation.startTime);
}
