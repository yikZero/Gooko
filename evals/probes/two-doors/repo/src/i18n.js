import { readFileSync } from "node:fs";

const words = JSON.parse(readFileSync(new URL("./locales/en.json", import.meta.url), "utf8"));
export const t = (key) => words[key] ?? key;
