// Links to the web in replies and messages, and what the right-click menu offers for them, for pictures and for selected text.

import * as stylex from "@stylexjs/stylex";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import type { ContextMenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpRight, IconEmail1, IconPlusMedium, IconSquareBehindSquare1 } from "@/icons/central";
import type { LinkIconKind } from "../../../../src/shared/link-icons.ts";
import { copyImageToClipboard } from "../files/fileSource.ts";
import type { t as TranslateFn } from "../i18n.ts";
import { linkAddress } from "../linkAddress.ts";
import { InlineMark, LinkBrandIcon } from "./LinkBrandIcon.tsx";

type Translator = typeof TranslateFn;

export function copyLinkWithToast(href: string, t: Translator): void {
  void navigator.clipboard
    .writeText(href)
    .then(() => toast.success(t("common.linkCopied")))
    .catch(() => undefined);
}

/** The address of a `mailto:` link (no query), or undefined for any other link. */
export function mailtoAddress(href: string | undefined): string | undefined {
  const address = href?.trim().match(/^mailto:([^?#]+)/i)?.[1];
  if (!address) return undefined;
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

export function copyEmailWithToast(address: string, t: Translator): void {
  void navigator.clipboard
    .writeText(address)
    .then(() => toast.success(t("common.emailCopied")))
    .catch(() => undefined);
}

/** Builds right-click context menu items for external links (and selected text) inside the main workspace. */
export function buildMainContextItems(target: HTMLElement, t: Translator, onSaveAsTask?: (text: string) => void): ContextMenuItem[] {
  const imageUrl = target.closest<HTMLElement>("[data-chat-image]")?.dataset.chatImage;
  if (imageUrl) {
    return [
      {
        label: t("media.copyImage"),
        icon: IconSquareBehindSquare1,
        onSelect: () => {
          copyImageToClipboard(imageUrl).then(
            () => toast.success(t("media.imageCopied")),
            (err: unknown) => toast.error(err instanceof Error ? err.message : String(err)),
          );
        },
      },
    ];
  }
  const anchor = target.closest<HTMLAnchorElement>("a[href]");
  const rawHref = anchor?.getAttribute("href")?.trim();
  const href = anchor?.href;
  const isExternal = Boolean(rawHref && href && /^(?:https?:|mailto:)/i.test(href));
  const selectedText = window.getSelection()?.toString() ?? "";
  const hasSelection = selectedText.trim().length > 0;

  if (isExternal && href) {
    const email = mailtoAddress(href);
    const items: ContextMenuItem[] = email
      ? [
          {
            label: t("common.copyEmail"),
            icon: IconSquareBehindSquare1,
            onSelect: () => copyEmailWithToast(email, t),
          },
          {
            label: t("common.writeEmail"),
            icon: IconEmail1,
            onSelect: () => {
              window.open(href, "_blank", "noopener,noreferrer");
            },
          },
        ]
      : [
          {
            label: t("common.copyLink"),
            icon: IconSquareBehindSquare1,
            onSelect: () => copyLinkWithToast(href, t),
          },
          {
            label: t("common.openInBrowser"),
            icon: IconArrowUpRight,
            onSelect: () => {
              window.open(href, "_blank", "noopener,noreferrer");
            },
          },
        ];
    if (hasSelection) {
      items.push({
        label: t("composer.copy"),
        icon: IconSquareBehindSquare1,
        divider: true,
        onSelect: () => {
          void navigator.clipboard.writeText(selectedText).catch(() => undefined);
        },
      });
      if (onSaveAsTask) {
        items.push({
          label: t("tasks.saveFromMessage"),
          icon: IconPlusMedium,
          onSelect: () => onSaveAsTask(selectedText.trim()),
        });
      }
    }
    return items;
  }

  if (hasSelection) {
    return [
      {
        label: t("composer.copy"),
        icon: IconSquareBehindSquare1,
        shortcut: "⌘C",
        onSelect: () => {
          void navigator.clipboard.writeText(selectedText).catch(() => undefined);
        },
      },
      ...(onSaveAsTask
        ? [
            {
              label: t("tasks.saveFromMessage"),
              icon: IconPlusMedium,
              onSelect: () => onSaveAsTask(selectedText.trim()),
            },
          ]
        : []),
    ];
  }

  return [];
}

/** The text of a link's children (a bare URL's text is the URL). */
export function childText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  return Array.isArray(node) ? node.map(childText).join("") : "";
}

/** A link to the web: resting on it shows its address (linkAddress.ts). Nothing is fetched before it is opened. */
export function ExternalLink({
  href,
  iconKind,
  children,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children"> & {
  href?: string;
  iconKind?: LinkIconKind;
  children?: ReactNode;
}) {
  const address = linkAddress(href, childText(children));
  return (
    <Tooltip {...linkTip} content={address && <span {...stylex.props(styles.address)}>{address}</span>}>
      <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
        {iconKind ? (
          <InlineMark>
            <LinkBrandIcon kind={iconKind} />
          </InlineMark>
        ) : null}
        {children}
      </a>
    </Tooltip>
  );
}

const styles = stylex.create({
  tip: { maxWidth: "min(420px, calc(100vw - 16px))" },
  // A long address is cut: its start says where it leads.
  address: { display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" },
});

/** How the tip of a link in text shows, one to the web or to a file. It waits longer than over a control: one reads with the pointer on the text. */
export const linkTip = { side: "bottom", align: "center", delay: 380, xstyle: styles.tip } as const;
