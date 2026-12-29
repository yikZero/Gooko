// What the reader sees on every frame between sending and being at the bottom: one movement, one way, nothing that leaps.
import type { ConversationView } from "../clientTypes.ts";
import type { Frame } from "./film.ts";

interface Seen {
  readonly at: number;
  /** The pixel of the messages at the top of the view, on screen. */
  readonly top: number;
  /** How far the end of the messages is below the view, on screen. */
  readonly left: number;
  /** How much of the messages shows (1: all of it). */
  readonly shows: number;
}

interface Lab {
  readonly open: () => Promise<void>;
  readonly send: () => Promise<void>;
  /** Hides the conversation as opening Settings does, or shows it again. */
  readonly hide: (hidden: boolean) => void;
  /** The turn sent, to its end. The bottom distance after every step. */
  readonly replay: () => Promise<readonly { readonly dist: number }[]>;
  readonly apply: (f: (v: ConversationView) => ConversationView) => Promise<void>;
  readonly readerScroll: (dy: number) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly box: () => HTMLElement;
  readonly content: () => HTMLElement;
  readonly film: (act: () => Promise<unknown>) => Promise<readonly Frame[]>;
  /** Details for a failure's report. */
  readonly note: (info: unknown) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly atLeast: (name: string, value: number, limit: number) => void;
  readonly limits: { readonly bottom: number; readonly hold: number };
}

/** The most one frame may move what shows, as a share of the view. */
const LEAP = 0.25;

export function sendingScenarios(lab: Lab): Record<string, () => Promise<void>> {
  const { box, content, sleep, atMost, atLeast, limits } = lab;
  const look = (): Seen => {
    const view = box().getBoundingClientRect();
    const rows = content().getBoundingClientRect();
    const shows = [box(), content()].reduce((all, el) => all * Number(getComputedStyle(el).opacity), 1);
    return { at: performance.now(), top: view.top - rows.top, left: rows.bottom - view.bottom, shows };
  };
  /** Every frame of `act` and the `ms` after it. `late` holds the page up that long in the middle of the way. */
  async function watch(act: () => Promise<void>, ms: number, late = 0): Promise<Seen[]> {
    const seen = [look()];
    let on = true;
    const each = () => {
      seen.push(look());
      if (on) requestAnimationFrame(each);
    };
    requestAnimationFrame(each);
    await act();
    if (late) for (const end = performance.now() + late; performance.now() < end; );
    await sleep(ms);
    on = false;
    return seen;
  }
  /** `far`: from further than a view away, where one frame takes it to the bottom. */
  function judge(seen: readonly Seen[], far = false) {
    // The page sees none of what the screen showed while it was held up (`sendWhileHeldUp` does): a step it saw late is
    // that many frames'.
    const frames = (ms: number) => Math.max(1, ms / 17);
    const steps = seen
      .slice(1)
      .map((now, i) => (now.top - seen[i]!.top) / frames(now.at - seen[i]!.at))
      .sort((a, b) => a - b);
    if (far) steps.pop();
    atMost("never goes back up", -steps[0]!, limits.hold);
    atMost("no frame leaps", steps.at(-1)!, box().clientHeight * LEAP);
    atMost("ends at the bottom", seen.at(-1)!.left, limits.bottom);
    atLeast("shows all the while", Math.min(...seen.map((s) => s.shows)), 1);
  }

  return {
    /** Reading earlier messages, then sends: it goes to the bottom and follows the reply. */
    async sendWhileReading() {
      await lab.open();
      await lab.readerScroll(-2200);
      const seen = await watch(lab.send, 1100);
      atLeast("was reading up", seen[0]!.left, 1500);
      judge(seen, true);
      const log = await lab.replay();
      atMost("follows the reply", Math.max(...log.map((s) => s.dist)), limits.bottom);
    },

    /** Sent at the bottom, as most are: the message glides in, it does not pop up. */
    async sendAtBottom() {
      await lab.open();
      const seen = await watch(lab.send, 900);
      judge(seen);
      const came = seen.filter((now, i) => i > 0 && now.top - seen[i - 1]!.top > 0.5).length;
      atLeast("frames it comes in over", came, 6);
      const log = await lab.replay();
      atMost("follows the reply", Math.max(...log.map((s) => s.dist)), limits.bottom);
    },

    /** Sent a little above the bottom, and the page is held up on the way (a long commit): it goes on, it does not leap. */
    async sendGlidesOneWay() {
      await lab.open();
      await lab.readerScroll(-400);
      const seen = await watch(lab.send, 1100, 150);
      atLeast("was up", seen[0]!.left, 300);
      judge(seen);
    },

    /** The same, filmed from outside the page: the picture goes on while the page itself is held up. */
    async sendWhileHeldUp() {
      await lab.open();
      await lab.readerScroll(-400);
      let sent = 0;
      let held = 0;
      const film = await lab.film(async () => {
        await sleep(200);
        sent = Date.now();
        await lab.send();
        held = Date.now();
        for (const end = performance.now() + 150; performance.now() < end; );
        await sleep(900);
      });
      const moving = film.filter((f) => f.at >= sent);
      const steps = moving.slice(1).map((now, i) => ({ by: now.y - moving[i]!.y }));
      const way = moving.at(-1)!.y - moving[0]!.y;
      lab.note({ film: moving.map((f) => `${Math.round(f.at - held)}:${f.y}`).join(" ") });
      atLeast("it moved", way, 300);
      atMost("never goes back up", Math.max(...steps.map((s) => -s.by)), limits.hold);
      atMost("no frame leaps", Math.max(...steps.map((s) => Math.abs(s.by))), box().clientHeight * LEAP);
      // Until the last pixels, where a frame may well move by none.
      let still = 0;
      let since = moving.find((f) => f.y !== moving[0]!.y)!;
      for (const now of moving.filter((f) => f.at > since.at && f.y < moving.at(-1)!.y - 10)) {
        still = Math.max(still, now.at - since.at);
        if (now.y !== since.y) since = now;
      }
      // Half as long as the page is held up: a busy machine's film misses a frame or two.
      atMost("the picture does not stop with the page", still, 75);
    },

    /** Sent from far up: the bottom is there in the next frame. Nothing in between races past, and nothing fades. */
    async sendFromFarUp() {
      await lab.open();
      await lab.readerScroll(-4000);
      const seen = await watch(lab.send, 1100);
      atLeast("was far up", seen[0]!.left, box().clientHeight * 2);
      judge(seen, true);
    },

    /** Settings opened while it goes to the bottom, and back: it follows the reply again. */
    async sendThenSettings() {
      await lab.open();
      await lab.readerScroll(-400);
      await lab.send();
      lab.hide(true);
      await sleep(300);
      lab.hide(false);
      await sleep(600);
      const log = await lab.replay();
      atMost("follows the reply", Math.max(...log.map((s) => s.dist)), limits.bottom);
    },

    /** Sent from an older part of the conversation: that part stays as it is until the latest messages are here. */
    async sendFromOlderPart() {
      await lab.open();
      await lab.readerScroll(-400);
      await lab.apply((v) => ({ ...v, anchorHasNewer: true }));
      const waits = await watch(lab.send, 200);
      atMost("stays while the latest are on their way", Math.max(...waits.map((s) => Math.abs(s.top - waits[0]!.top))), limits.hold);
      judge(await watch(() => lab.apply((v) => ({ ...v, anchorHasNewer: false })), 600), true);
    },
  };
}
