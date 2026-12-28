import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { IconCircleInfo } from "@/icons/central";
import { fontSize, lineHeight } from "@/theme/tokens.stylex";
import { IconButton } from "./IconButton.tsx";
import { Popover } from "./Popover.tsx";

/** A small info button beside a heading; what it explains opens on hover, on a click and from the keyboard. */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger openOnHover delay={150} closeDelay={100} render={<IconButton size="sm" iconSize={14} icon={IconCircleInfo} label={label} title="" />} />
      <Popover.Panel offset={4} aria-label={label} xstyle={styles.popup}>
        {children}
      </Popover.Panel>
    </Popover.Root>
  );
}

const styles = stylex.create({
  popup: { padding: 12, fontSize: fontSize.body, lineHeight: lineHeight.body },
});
