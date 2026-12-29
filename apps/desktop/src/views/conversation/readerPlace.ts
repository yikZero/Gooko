// Where the reader is in a conversation, and so what a change to it must keep still. Only what a person does changes it:
// rows growing, a reply streaming in or an older page arriving never do. (iOS: `ChatReader`.)

/**
 * - `following`: at the bottom; what arrives keeps the bottom in view.
 * - `reading`: scrolled away; what they read stays where it is.
 * - `jumping`: a message is being fetched to show them; nothing else moves the list until it is here.
 */
export type ReaderPlace = "following" | "reading" | "jumping";

export type ReaderEvent =
  /** The bottom button, a message sent, a notification of the latest. */
  | { readonly type: "toBottom" }
  /** The list moved. `byReader`: they scrolled up, or drag it. `dist`: how far the bottom is now. */
  | { readonly type: "scrolled"; readonly byReader: boolean; readonly moved: number; readonly dist: number }
  /** They took the list in hand while it was still on its way: it stopped `dist` above the bottom. */
  | { readonly type: "tookOver"; readonly dist: number }
  /** Something in the conversation was opened or closed: they go on from where they clicked. */
  | { readonly type: "toggled" }
  /** It has its new height. */
  | { readonly type: "toggleSettled"; readonly dist: number }
  | { readonly type: "jumpAsked" }
  /** They read here: at a jump's row, at the row they left the conversation on, or where a jump that found nothing began. */
  | { readonly type: "staysHere" };

/** Within this of the bottom, going down follows it again. */
const NEAR = 80;

export function readerAfter(place: ReaderPlace, event: ReaderEvent): ReaderPlace {
  switch (event.type) {
    case "toBottom":
      return "following";
    case "jumpAsked":
      return "jumping";
    case "staysHere":
      return "reading";
    case "tookOver":
      return place === "following" && event.dist > 1 ? "reading" : place;
    case "toggled":
      return place === "following" ? "reading" : place;
    case "toggleSettled":
      return place === "reading" && event.dist < NEAR ? "following" : place;
    case "scrolled":
      if (place === "jumping") return place;
      // They leave with the first pixel up: while steps fold the bottom is followed on every frame, and would undo a
      // scroll that has to get some way first.
      if (event.byReader && (event.moved < 0 || event.dist >= NEAR)) return event.dist <= 1 ? "following" : "reading";
      return event.dist <= 1 || (event.moved > 0 && event.dist < NEAR) ? "following" : place;
  }
}
