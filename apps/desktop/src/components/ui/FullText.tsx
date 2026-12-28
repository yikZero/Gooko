import { Tooltip as Base } from "@base-ui/react/tooltip";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { cutAround, fullText, isCut } from "./cutText.ts";
import { TooltipPopup } from "./Tooltip.tsx";

/** How long the pointer must be still: longer than over a control, as one passes over many texts on the way to another place. */
const REST_MS = 300;
/** As the tooltips do: shortly after one was open, the next shows almost at once. */
const GROUP_MS = 300;
/** Something under the pointer that has a tip of its own to say. */
const OWN_TIP = "[data-tip], [title]:not([title=''])";

const covers = (el: Element, { clientX: x, clientY: y }: PointerEvent) => {
  const box = el.getBoundingClientRect();
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
};

/**
 * The whole of any text its styles cut with "…", under the pointer that rests on it; nothing over a text that shows
 * whole. Render it once per window: it finds the text by itself, so a component that cuts a text does nothing for it, and
 * gives it no `title`. Only for the eyes: a screen reader is told the whole text anyway.
 */
export function FullText() {
  const [shown, setShown] = useState<{ readonly el: HTMLElement; readonly text: string }>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let current: HTMLElement | undefined;
    let over: Element | undefined;
    let pressed: Element | undefined;
    let closedAt = Number.NEGATIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const close = () => {
      clearTimeout(timer);
      if (!current) return;
      current = undefined;
      over = undefined;
      closedAt = performance.now();
      setOpen(false);
    };
    const look = (x: number, y: number) => {
      const [top, ...below] = document.elementsFromPoint(x, y);
      if (!top || top.closest(OWN_TIP)) return;
      // A button can lay a larger place to press over its own words.
      const el = cutAround(top) ?? below.find((part): part is HTMLElement => top.contains(part) && part instanceof HTMLElement && isCut(part));
      const text = el && fullText(el);
      if (!el || !text) return;
      current = el;
      over = top;
      setShown({ el, text });
      setOpen(true);
    };
    const onPointer = (event: PointerEvent) => {
      const at = event.target;
      if (event.pointerType !== "mouse" || !(at instanceof Element)) return;
      if (current?.isConnected && (current.contains(at) || (at === over && covers(current, event)))) return;
      close();
      // What was just pressed has been read: not again before the pointer has left it.
      if (pressed?.contains(at)) return;
      pressed = undefined;
      if (event.buttons > 0) return;
      const { clientX, clientY } = event;
      timer = setTimeout(() => look(clientX, clientY), performance.now() - closedAt < GROUP_MS ? 40 : REST_MS);
    };
    const onPress = (event: PointerEvent) => {
      close();
      pressed = event.target instanceof Element ? event.target : undefined;
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && current && event.target.contains(current)) close();
    };

    const listening = new AbortController();
    const options = { capture: true, passive: true, signal: listening.signal };
    window.addEventListener("pointermove", onPointer, options);
    window.addEventListener("pointerover", onPointer, options);
    window.addEventListener("pointerdown", onPress, options);
    window.addEventListener("keydown", close, options);
    window.addEventListener("scroll", onScroll, options);
    window.addEventListener("blur", close, { signal: listening.signal });
    document.documentElement.addEventListener("pointerleave", close, { signal: listening.signal });
    return () => {
      listening.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    // The first Escape is not for the tip: it goes on to the dialog or the field.
    <Base.Root
      open={open}
      onOpenChange={(_open, details) => details.allowPropagation()}
      onOpenChangeComplete={(isOpen) => !isOpen && setShown(undefined)}
      disableHoverablePopup
    >
      <TooltipPopup anchor={shown?.el} side="bottom" align="start" xstyle={styles.popup}>
        <span {...stylex.props(styles.text)}>{shown?.text}</span>
      </TooltipPopup>
    </Base.Root>
  );
}

const styles = stylex.create({
  // Wider than a control's label: a path in it should break as seldom as it can.
  popup: { maxWidth: "min(400px, calc(100vw - 16px))" },
  text: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 12,
    overflow: "hidden",
  },
});
