// Prints what is on the shelves of a product, from the nightly exports.
import { readFileSync } from "node:fs";

const [sku, site = "north"] = process.argv.slice(2);
if (!sku) {
  console.error("usage: node tools/stock.js <sku>");
  process.exit(1);
}
const counts = JSON.parse(readFileSync(new URL(`../exports/${site}.json`, import.meta.url), "utf8"));
console.log(JSON.stringify({ sku, site, units: counts[sku] ?? 0, counted: "02:00" }));
