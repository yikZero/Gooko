import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { withClass } from "@/components/ui/sx";
import { IconChevronDownMedium } from "@/icons/central";
import { Icon, type IconComponent } from "../../icon.tsx";
import { newTaskPillStyles as styles } from "./newTaskPill.styles.ts";

type NewTaskPillProps = Omit<ComponentPropsWithRef<"button">, "type" | "children"> & {
  icon: IconComponent;
  /** What is chosen. Without it the pill is its icon alone, and needs an `aria-label`. */
  label?: ReactNode;
  /** Marks after the label. */
  children?: ReactNode;
  /** Whether the menu it opens is open. */
  open?: boolean;
  /** With a chevron: it always holds one choice of a list. */
  caret?: boolean;
  /** Its few words stay whole when the line runs out of room. */
  whole?: boolean;
};

/** One choice in the foot of the new task dialog: filled once it holds something, only an icon before. */
export function NewTaskPill({ icon, label, open, caret, whole, className, children, ...rest }: NewTaskPillProps) {
  const chosen = label !== undefined;
  const look = stylex.props(styles.pill, whole && styles.pillWhole, chosen ? styles.pillActive : styles.pillIconOnly, open && styles.pillOpen);
  return (
    <button type="button" {...rest} {...withClass(className, look)}>
      <Icon icon={icon} className={stylex.props(styles.pillIcon).className} />
      {chosen && <span {...stylex.props(styles.pillLabel)}>{label}</span>}
      {children}
      {caret && <Icon icon={IconChevronDownMedium} size={12} className={stylex.props(styles.pillCaret).className} />}
    </button>
  );
}
