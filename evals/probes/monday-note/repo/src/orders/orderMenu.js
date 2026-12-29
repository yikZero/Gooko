import { t } from "../i18n.js";
import { present } from "../shell/sheet.js";

/** What the button at the top right of an order's page offers. */
export function orderMenu(order) {
  return [
    { label: t("order.duplicate"), onTap: () => present("duplicate", { id: order.id }) },
    { label: t("order.report"), onTap: () => present("web", { url: order.reportUrl }) },
    { label: t("order.archive"), onTap: () => present("archive", { id: order.id }) },
  ];
}
