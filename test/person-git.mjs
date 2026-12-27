// Loaded before every test run (`node --import`, package.json): git runs with a person's settings, not with none. The
// Changes view stayed empty for people whose git colours its output or shows diffs with another tool, and no test here
// could see it.
import { fileURLToPath } from "node:url";

process.env.GIT_CONFIG_GLOBAL = fileURLToPath(new URL("./fixtures/person.gitconfig", import.meta.url));
