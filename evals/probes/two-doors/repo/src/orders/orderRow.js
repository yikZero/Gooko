import { openExternal } from "../shell/links.js";

/** A row of the order list. */
export function orderRow(order) {
  return {
    title: `Order ${order.number}`,
    actions: [{ label: "View report", onTap: () => openExternal(order.reportUrl) }],
  };
}
