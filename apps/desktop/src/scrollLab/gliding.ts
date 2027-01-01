// What else happens while the messages glide, to the bottom or to a message: a reply lands, a picture arrives, an older
// page comes in, the reader takes over. Judged by where the rows are on screen, frame by frame.

interface Place {
  readonly id: string;
  readonly off: number;
}
interface Lab {
  readonly open: () => Promise<void>;
  /** The conversation without its first entries, near its top; `older` brings them. */
  readonly openLatest: () => Promise<void>;
  readonly older: () => Promise<void>;
  readonly send: () => Promise<void>;
  readonly replay: () => Promise<readonly { readonly dist: number }[]>;
  /** Jumps to a message less than a view away, and says which. */
  readonly jump: () => string;
  /** Jumps to the last message, which is at the very end. */
  readonly jumpToEnd: () => void;
  readonly readerScroll: (dy: number, speed?: number) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly rows: () => HTMLElement[];
  readonly topOf: (el: Element | null | undefined) => number | null;
  /** How far the bottom is below the list, which is there at once; `left` is how far what shows still has to glide. */
  readonly dist: () => number;
  readonly left: () => number;
  readonly firstVisible: () => Place;
  readonly driftOf: (was: Place) => number;
  readonly note: (info: unknown) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly atLeast: (name: string, value: number, limit: number) => void;
  readonly limits: { readonly bottom: number; readonly hold: number };
}

/** This close to the bottom, a list going down by itself is followed again (`NEAR` in views/conversation/readerPlace.ts). */
const NEAR = 80;

export function glidingScenarios(lab: Lab): Record<string, () => Promise<void>> {
  const { atLeast, atMost, limits, sleep, topOf } = lab;
  /** Where `row` is on screen on every frame of `act`. */
  async function track(row: () => Element | null | undefined, act: () => Promise<unknown>): Promise<number[]> {
    const seen: number[] = [];
    let on = true;
    // Once the frame is drawn: before, what just changed is not yet made up for.
    const drawn = new MessageChannel();
    drawn.port1.onmessage = () => {
      const top = topOf(row());
      if (top !== null) seen.push(top);
      if (on) each();
    };
    const each = () => requestAnimationFrame(() => drawn.port2.postMessage(null));
    each();
    await act();
    on = false;
    lab.note({ seen: seen.map(Math.round) });
    return seen;
  }
  const back = (tops: readonly number[], way: 1 | -1) => Math.max(0, ...tops.slice(1).map((top, i) => (tops[i]! - top) * way));
  const leap = (tops: readonly number[]) => Math.max(0, ...tops.slice(1).map((top, i) => Math.abs(top - tops[i]!)));
  /** In a frame, before it is drawn: between two, `track` would see what the screen never shows. */
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const pictureIn = async (row: () => HTMLElement) => {
    await frame();
    const picture = document.createElement("div");
    picture.style.height = "320px";
    row().prepend(picture);
  };

  return {
    /** The reply starts at once and streams while the message sent still glides in: one way, and it ends at the bottom. */
    async replyWhileGliding() {
      await lab.open();
      await lab.readerScroll(-400);
      const row = lab.rows().at(-1);
      let log: readonly { readonly dist: number }[] = [];
      const tops = await track(
        () => row,
        async () => {
          await lab.send();
          log = await lab.replay();
        },
      );
      // Later the steps close over the answer, and the rows come down for that.
      atMost("never goes back", back(tops.slice(0, 45), -1), limits.hold);
      atMost("ends at the bottom", log.at(-1)!.dist, limits.bottom);
    },

    /** Pictures arrive above what is on screen on the way to the bottom: nothing that shows leaps. */
    async pictureWhileGliding() {
      await lab.open();
      await lab.readerScroll(-400);
      const row = lab.rows().at(-1);
      const tops = await track(
        () => row,
        async () => {
          await lab.send();
          await pictureIn(() => lab.rows().at(-6)!);
          await sleep(60);
          await pictureIn(() => lab.rows().at(-7)!);
          await sleep(900);
        },
      );
      atMost("no frame leaps", leap(tops), lab.box().clientHeight * 0.25);
      atMost("ends at the bottom", lab.dist(), limits.bottom);
    },

    /** The arrow keys on the way down: it stops there, and the reply does not take them along. */
    async keysWhileGliding() {
      await lab.open();
      await lab.readerScroll(-600);
      await lab.send();
      lab.box().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      lab.box().dispatchEvent(new Event("scroll"));
      await sleep(100);
      atLeast("stopped on the way", lab.dist(), 20);
      const was = lab.firstVisible();
      await sleep(900);
      atMost("what they see stays", lab.driftOf(was), limits.hold);
    },

    /** An up key as the message sent has almost come in: they left the bottom, and the reply does not take them back. */
    async keyAsItLands() {
      await lab.open();
      void lab.send();
      // By what is left of the way, not by what is behind it: how long it is depends on how high the rows are.
      while (lab.left() <= limits.bottom) await frame();
      while (lab.left() > NEAR) await frame();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
      await frame();
      atLeast("stopped on the way", lab.dist(), 2);
      atMost("just above the bottom", lab.dist(), NEAR);
      const was = lab.firstVisible();
      await lab.replay();
      atMost("what they see stays", lab.driftOf(was), limits.hold);
    },

    /** Jumped to the last message, at the very end: from there the reply is followed. */
    async jumpToTheEnd() {
      await lab.open();
      await lab.readerScroll(-300);
      lab.jumpToEnd();
      await sleep(1200);
      atMost("at the bottom", lab.dist(), limits.bottom);
      const log = await lab.replay();
      atMost("follows the reply", Math.max(...log.map((s) => s.dist)), limits.bottom);
    },

    /** The reader scrolls up on the way down: it stops where they see it, and the reply does not take them along. */
    async takesOverWhileGliding() {
      await lab.open();
      await lab.readerScroll(-600);
      const row = lab.rows().at(-1);
      const tops = await track(
        () => row,
        async () => {
          await lab.send();
          await lab.readerScroll(-120, 1200);
          await sleep(200);
        },
      );
      atMost("no frame leaps", leap(tops), lab.box().clientHeight * 0.25);
      atLeast("off the bottom", lab.dist(), 20);
      const was = lab.firstVisible();
      await lab.replay();
      atMost("what they read stays", lab.driftOf(was), limits.hold);
    },

    /** The reader takes over, and right then a picture arrives above what they see: it stays all the same. */
    async takesOverAsAPictureArrives() {
      await lab.open();
      await lab.readerScroll(-600);
      await lab.send();
      lab.box().dispatchEvent(new PointerEvent("pointerdown", { button: 1 }));
      const was = lab.firstVisible();
      const picture = document.createElement("div");
      picture.style.height = "320px";
      lab.rows()[lab.rows().findIndex((row) => row.dataset.rowId === was.id) - 1]!.prepend(picture);
      await sleep(300);
      atLeast("stopped on the way", lab.dist(), 20);
      atMost("what they see stays", lab.driftOf(was), limits.hold);
    },

    /** An older page arrives while it glides up to a message: the message lands where it should all the same. */
    async olderPageWhileJumping() {
      await lab.openLatest();
      let id = "";
      const target = () => lab.box().querySelector(`[data-item-id="${id}"]`);
      const tops = await track(target, async () => {
        id = lab.jump();
        await sleep(120);
        await frame();
        await lab.older();
        await sleep(1300);
      });
      const height = target()!.getBoundingClientRect().height;
      atMost("lands centered", Math.abs(tops.at(-1)! - (lab.box().clientHeight - height) / 2), 2);
      atMost("no frame leaps", leap(tops), lab.box().clientHeight * 0.25);
      atMost("never goes back", back(tops, 1), limits.hold);
    },

    /** A picture arrives above the message a jump glides to. */
    async pictureWhileJumping() {
      await lab.open();
      let id = "";
      const target = () => lab.box().querySelector<HTMLElement>(`[data-item-id="${id}"]`);
      const tops = await track(target, async () => {
        id = lab.jump();
        await sleep(120);
        const at = lab.rows().findIndex((row) => row.contains(target()));
        await pictureIn(() => lab.rows()[at - 4]!);
        await sleep(1300);
      });
      const height = target()!.getBoundingClientRect().height;
      atMost("lands centered", Math.abs(tops.at(-1)! - (lab.box().clientHeight - height) / 2), 2);
      atMost("no frame leaps", leap(tops), lab.box().clientHeight * 0.25);
    },
  };
}
