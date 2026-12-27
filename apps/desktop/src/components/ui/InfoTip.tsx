import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { IconCircleInfo } from "@/icons/central";
import { fontSize, lineHeight } from "@/theme/tokens.stylex";
import { away, floatingStyles } from "./floating.tsx";
import { IconButton } from "./IconButton.tsx";
import { sx } from "./sx.ts";

/** A small info button beside a heading; what it explains opens on hover, on a click and from the keyboard. */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger openOnHover delay={150} closeDelay={100} render={<IconButton size="sm" iconSize={14} icon={IconCircleInfo} label={label} title="" />} />
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={4} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Popover.Popup aria-label={label} className={(s) => sx(floatingStyles.surface, styles.popup, away(s) && floatingStyles.away)}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const styles = stylex.create({
  popup: { padding: 12, fontSize: fontSize.body, lineHeight: lineHeight.body },
});
