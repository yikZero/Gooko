import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, type ReactElement, useRef, useState } from "react";
import { Calendar, type CalendarProps, calendarFocus } from "./Calendar.tsx";
import { Popover } from "./Popover.tsx";
import { Tooltip } from "./Tooltip.tsx";

export type DatePickerProps = Pick<CalendarProps, "value" | "min" | "max" | "onChange"> & {
  /** Draws the trigger: spread `triggerProps` (they carry the ref and the handlers) on a button. */
  trigger: (props: { open: boolean; triggerProps: ComponentPropsWithRef<"button"> }) => ReactElement;
  align?: "start" | "center" | "end";
  /** The trigger's tooltip (an icon alone). */
  tooltip?: string;
  "aria-label": string;
};

/** A calendar that opens from a button and closes on the day picked. */
export function DatePicker({ trigger, align = "start", tooltip, onChange, "aria-label": label, ...calendar }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  return (
    // Modal as a select's list is: a press beside it closes the calendar, not also the dialog it was opened from.
    <Popover.Root modal open={open} onOpenChange={(next) => setOpen(next)}>
      <Tooltip content={tooltip} side="bottom" disabled={open}>
        <Popover.Trigger render={(props, state) => trigger({ open: state.open, triggerProps: props as ComponentPropsWithRef<"button"> })} />
      </Tooltip>
      <Popover.Panel
        align={align}
        offset={6}
        ref={popup}
        data-menu=""
        aria-label={label}
        initialFocus={() => calendarFocus(popup.current)}
        xstyle={styles.popup}
      >
        <Calendar
          {...calendar}
          onChange={(day) => {
            onChange(day);
            setOpen(false);
          }}
        />
      </Popover.Panel>
    </Popover.Root>
  );
}

const styles = stylex.create({ popup: { padding: 8, overflowY: "auto" } });
