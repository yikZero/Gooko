// Lists open tickets with a label, newest first.
import { readFileSync } from "node:fs";

const [label, page = "1"] = process.argv.slice(2);
if (!label) {
  console.error("usage: node tools/tickets.js <label> [page]");
  process.exit(1);
}
const all = JSON.parse(readFileSync(new URL("../data/tickets.json", import.meta.url), "utf8"));
const found = all.filter((ticket) => ticket.label === label && ticket.state === "open");
const from = (Number(page) - 1) * 10;
for (const t of found.slice(from, from + 10)) console.log(`${t.id}  ${t.from.padEnd(10)}  ${t.title}`);
console.log(`page ${page} of ${Math.ceil(found.length / 10)}`);
