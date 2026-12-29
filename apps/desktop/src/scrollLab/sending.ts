// What the reader sees on every frame between sending and being at the bottom: one movement, one way, nothing that leaps.
import type { ConversationView } from "../clientTypes.ts";

interface Seen {
  readonly top: number;
  readonly left: number;
  /** How much of the messages shows: 0 while they are faded out. */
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
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly atLeast: (name: string, value: number, limit: number) => void;
  readonly limits: { readonly bottom: number; readonly hold: number };
}

/** The most one frame may move what shows, as a share of the view. */
const LEAP = 0.25;

export function sendingScenarios(lab: Lab): Record<string, () => Promise<void>> {
  const { box, sleep, atMost, atLeast, limits } = lab;
  const look = (): Seen => {
    const el = box();
    return { top: el.scrollTop, left: el.scrollHeight - el.clientHeight - el.scrollTop, shows: Number(getComputedStyle(el).opacity) };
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
  function judge(seen: readonly Seen[]) {
    const steps = seen.slice(1).map((now, i) => ({ by: now.top - seen[i]!.top, shows: Math.min(now.shows, seen[i]!.shows) }));
    atMost("never goes back up", Math.max(...steps.map((s) => -s.by)), limits.hold);
    atMost("no frame leaps while it shows", Math.max(...steps.filter((s) => s.shows > 0.1).map((s) => Math.abs(s.by))), box().clientHeight * LEAP);
    atMost("ends at the bottom", seen.at(-1)!.left, limits.bottom);
    atLeast("ends in full view", seen.at(-1)!.shows, 1);
  }

  return {
    /** Reading earlier messages, then sends: it goes to the bottom and follows the reply. */
    async sendWhileReading() {
      await lab.open();
      await lab.readerScroll(-2200);
      const seen = await watch(lab.send, 1100);
      atLeast("was reading up", seen[0]!.left, 1500);
      judge(seen);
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

    /** Sent from far up: what is on screen fades out, and the bottom fades in. Nothing in between races past. */
    async sendFromFarUpFades() {
      await lab.open();
      await lab.readerScroll(-4000);
      const seen = await watch(lab.send, 1100);
      atLeast("was far up", seen[0]!.left, box().clientHeight * 2);
      judge(seen);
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
      judge(await watch(() => lab.apply((v) => ({ ...v, anchorHasNewer: false })), 600));
    },
  };
}
