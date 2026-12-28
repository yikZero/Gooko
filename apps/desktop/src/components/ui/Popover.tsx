import { Popover as Base } from "@base-ui/react/popover";
import type { ComponentProps, ComponentPropsWithRef } from "react";
import { away, floatingStyles } from "./floating.tsx";
import { sx, type XStyle } from "./sx.ts";

type PositionerProps = ComponentProps<typeof Base.Positioner>;

export type PopoverPanelProps = Omit<ComponentPropsWithRef<typeof Base.Popup>, "className" | "style"> & {
  side?: PositionerProps["side"];
  align?: PositionerProps["align"];
  /** How far it stands from what opened it. */
  offset?: number;
  /** What it stands beside, when that is not its trigger. */
  anchor?: PositionerProps["anchor"];
  /** Stays in the page while closed: what it holds is still needed. */
  keepMounted?: boolean;
  xstyle?: XStyle;
};

/** The surface that opens, where it stands and how it comes and goes. */
function Panel({ side = "bottom", align = "start", offset = 8, anchor, keepMounted, xstyle, ...rest }: PopoverPanelProps) {
  return (
    <Base.Portal keepMounted={keepMounted} className={sx(floatingStyles.layer)}>
      <Base.Positioner anchor={anchor} side={side} align={align} sideOffset={offset} collisionPadding={8} className={sx(floatingStyles.positioner)}>
        <Base.Popup {...rest} className={(s) => sx(floatingStyles.surface, xstyle, away(s) && floatingStyles.away)} />
      </Base.Positioner>
    </Base.Portal>
  );
}

/** Something of its own beside a button: a picker, a list. For rows to choose from there is `Menu`, for an explanation `InfoTip`. */
export const Popover = { Root: Base.Root, Trigger: Base.Trigger, Panel };
