// Repository rules that a tool can check (part of `pnpm check`). Each failure says what to do instead.
// Rules are good servants, but poor masters — question them boldly, change them with care.
//   node scripts/guard.mjs              # full repository
//   node scripts/guard.mjs --staged     # only staged files (fast pre-commit hook)
//   node scripts/guard.mjs --scope ios  # only apps/ios + cross-boundary iOS contracts
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";

import { isVersion } from "../src/shared/version.ts";

import { COLOR_FILES, colorProblems } from "./colors.mjs";
import { iconProblems, isIconFile } from "./ios-icons.mjs";

import { brokenRules, codeLines, lineProblems } from "./line-rules.mjs";

import { findPrivateWord, privateWords } from "./private-words.mjs";

const { values: cli } = parseArgs({
  options: {
    staged: { type: "boolean", default: false },
    scope: { type: "string" },
  },
});
const scope = cli.scope?.trim() || "";
if (scope && scope !== "ios") {
  console.error(`✗ guard: unknown --scope "${scope}" (supported: ios)`);
  process.exit(1);
}

const tracked = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\0")
  .filter((path) => path && existsSync(path));
const trackedSet = new Set(tracked);

let activeFiles = tracked;
if (cli.staged) {
  activeFiles = execFileSync("git", ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"], { encoding: "utf8" })
    .split("\0")
    .filter((path) => path && existsSync(path));
}
// A link to a folder (.claude/skills/) has no text of its own to check.
activeFiles = activeFiles.filter((path) => statSync(path).isFile());
if (scope === "ios") {
  activeFiles = activeFiles.filter((path) => path.startsWith("apps/ios/"));
}
const activeSet = new Set(activeFiles);
const isFullRepo = !cli.staged && !scope;
const touchesAny = (pred) => isFullRepo || activeFiles.some(pred);

const problems = [];
const fail = (message) => problems.push(message);

// Build output and dependencies never go into git (a committed node_modules symlink once replaced both machines' real ones).
for (const path of activeFiles) {
  if (/(^|\/)node_modules(\/|$)/.test(path)) fail(`${path}: node_modules is tracked; git rm --cached it`);
  if (/^apps\/desktop\/(dist|dist-electron|out)\//.test(path)) fail(`${path}: build output is tracked; it is made by \`pnpm --filter @gooko/desktop build\``);
}

// Module boundaries and TypeScript syntax rules are Biome's (biome.json: `noRestrictedImports` for Pi internals and for
// src/ importing extensions/; scripts/biome/*.grit for chained casts, StyleX and dialog rules, bare ipcMain calls).
// What stays here is what an import rule cannot see.
const sources = activeFiles.filter((path) => /^(src|extensions|apps\/desktop\/src|apps\/desktop\/electron|skills|templates)\//.test(path));
for (const path of sources) {
  const text = readFileSync(path, "utf8");
  // Only Pi's public entry points (decision: no internals by file path). Skills and templates name paths in prose and
  // scripts that Biome does not lint.
  if (/^(skills|templates)\//.test(path) && /@earendil-works\/pi-[a-z-]+\/(dist|src)\//.test(text))
    fail(`${path}: names Pi internals by path; use the package's public exports`);
  // Gooko's Pi is ~/.gooko/pi; the owner's own ~/.pi/agent (logins, sessions, settings) is never read. The one exception
  // is linking its auth.json when the owner chooses "use this Mac's Pi sign-ins" (plan §6.1), in that file alone.
  if (
    path !== "src/model-auth/pi-link.ts" &&
    /join\(\s*(?:h|home|homeDir|homedir\(\)|os\.homedir\(\))\s*,\s*["'`]\.pi["'`]|homedir\(\)[^\n]*\.pi\/agent|["'`]\.pi["'`]\s*,\s*["'`]agent["'`]|["'`]~\/\.pi\/agent/.test(
      text,
    )
  ) {
    fail(`${path}: reaches into the owner's ~/.pi; Gooko's own Pi lives in ~/.gooko/pi`);
  }
}

// Styles are StyleX: the only stylesheets in the desktop app are the entry and its three foundation files.
const STYLESHEETS = new Set([
  "apps/desktop/src/index.css",
  "apps/desktop/src/styles/base.css",
  "apps/desktop/src/styles/markdown.css",
  "apps/desktop/src/styles/tokens.css",
]);
for (const path of activeFiles) {
  if (path.startsWith("apps/desktop/src/") && path.endsWith(".css") && !STYLESHEETS.has(path)) {
    fail(`${path}: do not add stylesheets; use StyleX (stylex.create) instead`);
  }
}

// Cross-boundary contracts 1 and 2 are the compiler's. Every request of src/shared/methods.ts has a handler: the
// `area: "connection"` ones in the table of src/server.ts, the rest in src/gooko/requests.ts. The Electron IPC channels:
// the preload and every main-process handler are typed by apps/desktop/electron/ipc-contract.ts, and
// `requireEveryChannel` (ipc-main.ts) refuses a missing handler.

// Cross-boundary contract 3: every `customType` and `intent` emitted by server or extensions
// must be registered in `src/shared/timeline-events.ts` with an explicit surface policy (docs/design-system.md §10).
if (touchesAny((p) => /^(src|extensions)\/.*\.ts$/.test(p))) {
  const timelinePolicySource = readFileSync("src/shared/timeline-events.ts", "utf8");
  const extractRegistryKeys = (source, name) => {
    const block = source.match(new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\n\\} as const`))?.[1] ?? "";
    const keys = new Set();
    for (const m of block.matchAll(/^\s{2}(?:"([^"]+)"|([a-zA-Z0-9_-]+))\s*:\s*\{/gm)) keys.add(m[1] ?? m[2]);
    return keys;
  };
  const registeredCustomTypes = extractRegistryKeys(timelinePolicySource, "CUSTOM_MESSAGE_POLICIES");
  const registeredIntents = extractRegistryKeys(timelinePolicySource, "INTENT_POLICIES");
  if (registeredCustomTypes.size === 0 || registeredIntents.size === 0) {
    fail("timeline: could not read CUSTOM_MESSAGE_POLICIES / INTENT_POLICIES in src/shared/timeline-events.ts");
  }
  const hiddenOnlyCustomTypes = new Set(
    [...timelinePolicySource.matchAll(/^\s{2}(?:"([^"]+)"|([a-zA-Z0-9_-]+))\s*:\s*\{\s*inAssistant:\s*"hidden",\s*inSession:\s*"hidden"/gm)].map(
      (m) => m[1] ?? m[2],
    ),
  );
  const enclosingObjectLiteral = (source, pos) => {
    let depth = 0;
    let start = -1;
    for (let i = pos; i >= 0; i--) {
      const ch = source[i];
      if (ch === "}") depth += 1;
      else if (ch === "{") {
        if (depth === 0) {
          start = i;
          break;
        }
        depth -= 1;
      }
    }
    if (start < 0) return "";
    depth = 0;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
    return source.slice(start);
  };
  const timelineFiles = activeSet.has("src/shared/timeline-events.ts") ? tracked : activeFiles;
  for (const path of timelineFiles) {
    if (!/^(src|extensions)\/.*\.ts$/.test(path) || path === "src/shared/timeline-events.ts") continue;
    const text = readFileSync(path, "utf8");
    for (const m of text.matchAll(/\bcustomType\s*:\s*["']([a-zA-Z0-9_-]+)["']/g)) {
      const customType = m[1];
      if (!registeredCustomTypes.has(customType)) {
        fail(`${path}: customType "${customType}" is not registered in src/shared/timeline-events.ts (CUSTOM_MESSAGE_POLICIES)`);
      } else if (hiddenOnlyCustomTypes.has(customType)) {
        const objText = enclosingObjectLiteral(text, m.index);
        if (/\bdisplay\s*:\s*true\b/.test(objText)) {
          fail(`${path}: customType "${customType}" is policy-hidden in src/shared/timeline-events.ts; keep display: false`);
        }
      }
    }
    for (const m of text.matchAll(/\bintent\s*:\s*["']([a-zA-Z0-9_-]+)["']/g)) {
      const intent = m[1];
      if (!registeredIntents.has(intent)) {
        fail(`${path}: input intent "${intent}" is not registered in src/shared/timeline-events.ts (INTENT_POLICIES)`);
      }
    }
  }
}

// The apps' requests (docs/api.md): the form of their names, no second method in a param, and the names the iPhone app sends.
const METHODS_FILE = "src/shared/methods.ts";
const CONTRACTS_FILE = "src/shared/rpc-contracts.ts";
const IOS_METHODS_FILE = "apps/ios/Gooko/Network/RpcMethod.swift";
if (touchesAny((p) => p === METHODS_FILE || p === CONTRACTS_FILE || p === IOS_METHODS_FILE)) {
  const methods = new Set([...readFileSync(METHODS_FILE, "utf8").matchAll(/^ {2}(?:"([^"]+)"|(\w+)): \{/gm)].map((m) => m[1] ?? m[2]));
  if (!methods.size) fail(`requests: could not read METHODS in ${METHODS_FILE}`);
  for (const name of methods) {
    if (!/^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*){1,2}$/.test(name)) fail(`${METHODS_FILE}: "${name}" is not <domain>.<verb> or <domain>.<resource>.<verb>`);
  }
  if (/\b(?:op|action)\??:/.test(readFileSync(CONTRACTS_FILE, "utf8"))) fail(`${CONTRACTS_FILE}: a param called op or action; make each a method of its own`);
  const ios = [...readFileSync(IOS_METHODS_FILE, "utf8").matchAll(/^ +case \w+ = "([^"]+)"/gm)].map((m) => m[1]);
  if (!ios.length) fail(`requests: could not read RpcMethod in ${IOS_METHODS_FILE}`);
  for (const name of ios) if (!methods.has(name)) fail(`${IOS_METHODS_FILE}: "${name}" is not a request of ${METHODS_FILE}`);
}

// The iOS app names the same protocol version as the server (the desktop imports src/protocol.ts itself).
if (touchesAny((p) => p === "src/protocol.ts" || p === "apps/ios/Gooko/App/AppIdentity.swift")) {
  const protocolVersion = /export const PROTOCOL_VERSION = (\d+);/.exec(readFileSync("src/protocol.ts", "utf8"))?.[1];
  if (!protocolVersion) fail("protocol: could not read PROTOCOL_VERSION in src/protocol.ts");
  const iosProtocolVersion = /static let protocolVersion = (\d+)/.exec(readFileSync("apps/ios/Gooko/App/AppIdentity.swift", "utf8"))?.[1];
  if (iosProtocolVersion !== protocolVersion) {
    fail(`protocol: apps/ios/Gooko/App/AppIdentity.swift says ${iosProtocolVersion ?? "nothing"}, src/protocol.ts PROTOCOL_VERSION is ${protocolVersion}`);
  }
}

// The colors the two apps share are one definition, and readable.
if (touchesAny((p) => COLOR_FILES.includes(p) || p === "scripts/colors.mjs")) {
  for (const problem of colorProblems()) fail(`colors: ${problem}`);
}

// The iPhone's symbols are drawn from the desktop's icons and its own.
if (touchesAny(isIconFile)) for (const problem of iconProblems()) fail(`icons: ${problem}`);

// Handoff matches the two apps by the activity's type: the desktop's, the one the iOS app offers, and its Info.plist's.
if (touchesAny((p) => p === "apps/desktop/electron/identity.json" || p === "apps/ios/project.yml" || p.endsWith("/HandoffActivity.swift"))) {
  const { handoffActivity } = JSON.parse(readFileSync("apps/desktop/electron/identity.json", "utf8"));
  const offered = /static let type = "([^"]+)"/.exec(readFileSync("apps/ios/Gooko/App/System/HandoffActivity.swift", "utf8"))?.[1];
  const declared = readFileSync("apps/ios/project.yml", "utf8").includes(`- ${handoffActivity}\n`);
  if (offered !== handoffActivity || !declared) {
    fail(
      `handoff: apps/desktop/electron/identity.json says ${handoffActivity}; HandoffActivity.swift and NSUserActivityTypes in apps/ios/project.yml must too`,
    );
  }
}

// File-size ratchet: keep business modules <= 800 lines (single-read agent context window) while locking existing
// oversized files to their current ceiling (+30 line bugfix buffer) so debt only shrinks over time.
// The iOS budgets were raised once when apps/ios adopted swift-format (apps/ios/.swift-format), which wraps long lines.
const DEFAULT_MAX_LINES = 800;
const FILE_LINE_BUDGETS = {
  "apps/desktop/src/views/Conversation.tsx": 1620,
  "src/search.ts": 1610,
  "apps/ios/Gooko/Features/Home/HomeShellView.swift": 1010,
  "src/conversations.ts": 1410,
  "src/store.ts": 1320,
  "apps/ios/Gooko/Features/Chat/List/ChatHistoryController.swift": 1230,
  "apps/desktop/src/client.ts": 1150,
  "src/gooko.ts": 1150,
  "apps/desktop/src/components/CommandPalette.tsx": 1040,
  "apps/ios/Gooko/Features/Chat/List/ChatRowCell.swift": 1130,
  "src/gooko/requests.ts": 1050,
  "apps/ios/Gooko/Features/Chat/List/ChatRowLayout.swift": 1197,
  "apps/ios/Gooko/App/AppState.swift": 1044,
  "apps/ios/Gooko/Network/GookoConnection.swift": 1000,
  "apps/ios/Gooko/Features/Chat/ChatView.swift": 1083,
  "apps/desktop/src/views/RoutinesSettingsView.tsx": 950,
  "extensions/gooko-bridge.ts": 910,
  "apps/ios/Gooko/Store/HistoryCacheStore.swift": 860,
  "apps/desktop/src/views/Sidebar.tsx": 860,
  "apps/ios/Gooko/Store/MessageParser.swift": 965,
};
if (isFullRepo) {
  for (const path of Object.keys(FILE_LINE_BUDGETS)) {
    if (!trackedSet.has(path)) fail(`size ratchet: remove deleted/renamed path from FILE_LINE_BUDGETS in scripts/guard.mjs: ${path}`);
  }
}
for (const path of activeFiles) {
  if (
    !/^(src|extensions|apps\/desktop\/src|apps\/desktop\/electron|apps\/ios\/Gooko(?!Tests)\w*)\//.test(path) ||
    !/\.(ts|tsx|cjs|swift)$/.test(path) ||
    path.startsWith("apps/desktop/src/locales/") ||
    path.startsWith("apps/desktop/src/icons/") ||
    path.endsWith(".styles.ts") ||
    path === "src/protocol.ts"
  ) {
    continue;
  }
  const lines = readFileSync(path, "utf8").split("\n").length;
  const maxLines = FILE_LINE_BUDGETS[path] ?? DEFAULT_MAX_LINES;
  if (lines > maxLines) {
    fail(`${path}: ${lines} lines exceeds budget (${maxLines}); split by responsibility (state/view/pure logic) instead of mechanically chunking`);
  }
}

// Monorepo version parity: Server, Desktop, and iOS MARKETING_VERSION must stay in lockstep; iOS build is positive int.
if (touchesAny((p) => p === "package.json" || p === "apps/desktop/package.json" || p === "apps/ios/project.yml")) {
  const rootVersion = JSON.parse(readFileSync("package.json", "utf8")).version;
  const desktopVersion = JSON.parse(readFileSync("apps/desktop/package.json", "utf8")).version;
  const iosProjectYml = readFileSync("apps/ios/project.yml", "utf8");
  const iosMarketingVersion = iosProjectYml.match(/^\s*MARKETING_VERSION:\s*"?([^"\n]+)"?\s*$/m)?.[1]?.trim();
  const iosBuildVersion = iosProjectYml.match(/^\s*CURRENT_PROJECT_VERSION:\s*"?([^"\n]+)"?\s*$/m)?.[1]?.trim();
  if (!isVersion(rootVersion)) fail(`version: root package.json version "${rootVersion}" is not X.Y.Z`);
  if (rootVersion !== desktopVersion || rootVersion !== iosMarketingVersion) {
    fail(
      `version: mismatch across server (${rootVersion}), desktop (${desktopVersion}), and iOS MARKETING_VERSION (${iosMarketingVersion}); run \`pnpm version:bump <X.Y.Z>\` to align`,
    );
  }
  if (!/^[1-9]\d*$/.test(iosBuildVersion ?? "")) {
    fail(`version: apps/ios/project.yml CURRENT_PROJECT_VERSION "${iosBuildVersion}" must be a positive integer`);
  }
}

// Exact versions for every dependency (an npm alias pins one too); ranges let two installs differ.
for (const path of activeFiles.filter((p) => /(^|\/)package\.json$/.test(p))) {
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      if (!/^(?:npm:(?:@[\w.-]+\/)?[\w.-]+@)?\d+\.\d+\.\d+(?:-[\w.]+)?$|^workspace:/.test(spec)) {
        fail(`${path}: ${field}.${name} is "${spec}"; pin an exact version`);
      }
    }
  }
}

// Comments are English. Quoted examples of interface text ("已处理 5 分", `迁移.pdf`) are fine.
for (const path of activeFiles) {
  if (!/^(src|extensions|test|spikes|scripts|apps\/desktop\/(src|electron|scripts))\/.*\.(ts|tsx|cjs|mjs)$|^evals\/.*\.(ts|js)$/.test(path)) continue;
  if (path.startsWith("apps/desktop/src/locales/")) continue;
  readFileSync(path, "utf8")
    .split("\n")
    .forEach((line, idx) => {
      const comment = line.match(/^\s*(?:\/\/|\/\*\*?|\*)(.*)$/) ?? line.match(/\s\/\/\s(.*)$/);
      if (!comment) return;
      const prose = comment[1].replace(/"[^"]*"|`[^`]*`|「[^」]*」|“[^”]*”|'[^']*'|\([^)]*\)/g, "");
      const han = (prose.match(/\p{Script=Han}/gu) ?? []).length;
      if (han > 0 && han >= (prose.match(/[A-Za-z]/g) ?? []).length) fail(`${path}:${idx + 1}: write comments in English`);
    });
}

// Renderer colors come from the typed tokens in apps/desktop/src/theme/*.stylex.ts (both themes). Ratchet: the files
// below predate the rule (media overlays that stay dark in both themes, brand marks); their count may only shrink.
const COLOR_LITERAL_BUDGETS = {
  "apps/desktop/src/components/ImageLightbox.styles.ts": 23,
  "apps/desktop/src/notificationAvatars.ts": 12,
};
const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/g;
for (const path of activeFiles) {
  // icons/: generated glyph data; the black and white there are mask luminance, not colors on screen.
  if (!/^apps\/desktop\/src\/.*\.(ts|tsx)$/.test(path) || /^apps\/desktop\/src\/(theme|locales|icons)\//.test(path)) continue;
  const count = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .reduce((n, line) => n + (line.match(COLOR_LITERAL)?.length ?? 0), 0);
  const budget = COLOR_LITERAL_BUDGETS[path] ?? 0;
  if (count > budget) fail(`${path}: ${count} color literals (allowed ${budget}); use the tokens in apps/desktop/src/theme/tokens.stylex.ts`);
}
if (isFullRepo) {
  for (const path of Object.keys(COLOR_LITERAL_BUDGETS)) {
    if (!trackedSet.has(path)) fail(`color ratchet: remove deleted/renamed path from COLOR_LITERAL_BUDGETS in scripts/guard.mjs: ${path}`);
  }
}

// Type (docs/design-system.md §4): the sizes and weights of the scale, so a new one is a decision and not a typo.
const TYPE_SIZES = new Set(["0", "11", "12", "13", "14", "16", "20"]);
const TYPE_WEIGHTS = new Set(["400", "500", "600"]);
for (const path of activeFiles) {
  if (!/^apps\/desktop\/src\/.*\.(ts|tsx)$/.test(path)) continue;
  for (const [, name, value] of readFileSync(path, "utf8").matchAll(/\b(fontSize|fontWeight): (\d+(?:\.\d+)?)/g)) {
    if (!(name === "fontSize" ? TYPE_SIZES : TYPE_WEIGHTS).has(value)) fail(`${path}: ${name} ${value} is not in the type scale (docs/design-system.md §4)`);
  }
}
for (const path of activeFiles) {
  if (!/^apps\/desktop\/src\/.*\.css$/.test(path)) continue;
  for (const [, value] of readFileSync(path, "utf8").matchAll(/\bfont(?:-size)?:[^;\n]*?(\d+(?:\.\d+)?)px/g)) {
    if (!TYPE_SIZES.has(value)) fail(`${path}: font size ${value}px is not in the type scale (docs/design-system.md §4)`);
  }
}

// Spacing (docs/design-system.md §4): padding, margin and gap are steps of one scale. Ratchet: the counts below predate
// the scale and may only shrink; what stays says why in a comment beside it.
const SPACING_STEPS = new Set([0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32]);
const SPACING = /\b(?:(?:padding|margin)(?:Block|Inline|Top|Right|Bottom|Left)?(?:Start|End)?|gap|rowGap|columnGap): (\{[^{}]*\}|"[^"\n]*"|-?[\d.]+)/g;
const SPACING_BUDGETS = {
  "apps/desktop/src/components/CommandPalette.styles.ts": 1,
  "apps/desktop/src/components/ImageLightbox.styles.ts": 4,
  "apps/desktop/src/components/turnProcess.styles.ts": 1,
  "apps/desktop/src/components/ui/Badge.tsx": 1,
  "apps/desktop/src/components/ui/Checkbox.tsx": 1,
  "apps/desktop/src/components/ui/Dialog.tsx": 2,
  "apps/desktop/src/components/ui/EmptyState.tsx": 4,
  "apps/desktop/src/components/ui/Kbd.tsx": 1,
  "apps/desktop/src/components/ui/Resizable.tsx": 1,
  "apps/desktop/src/components/ui/SegmentedControl.tsx": 1,
  "apps/desktop/src/components/ui/TextArea.tsx": 1,
  "apps/desktop/src/components/ui/field.styles.ts": 1,
  "apps/desktop/src/views/AssistantLookPicker.tsx": 1,
  "apps/desktop/src/views/Composer.styles.ts": 1,
  "apps/desktop/src/views/assistant/assistantPanel.styles.ts": 2,
  "apps/desktop/src/views/conversation/conversation.styles.ts": 1,
  "apps/desktop/src/views/history/history.styles.ts": 3,
  "apps/desktop/src/views/onboarding/OnboardingShell.styles.ts": 1,
  "apps/desktop/src/views/onboarding/WelcomeScenes.styles.ts": 12,
  "apps/desktop/src/views/onboarding/WorkspacePreview.styles.ts": 9,
  "apps/desktop/src/views/routines/RoutineDetail.tsx": 1,
  "apps/desktop/src/views/routines/ScheduleRow.tsx": 2,
  "apps/desktop/src/views/session/session.styles.ts": 1,
  "apps/desktop/src/views/settings/MacAppsSection.tsx": 1,
  "apps/desktop/src/views/settings/MachineAccessRow.tsx": 1,
  "apps/desktop/src/views/settings/QuietHoursBar.tsx": 1,
  "apps/desktop/src/views/settings/SkillGrid.tsx": 1,
  "apps/desktop/src/views/settings/ThemePicker.tsx": 5,
  "apps/desktop/src/views/settings/settings.styles.ts": 3,
  "apps/desktop/src/views/setup/GettingStartedCard.tsx": 1,
  "apps/desktop/src/views/shell.styles.ts": 1,
  "apps/desktop/src/views/tasks/TasksPage.tsx": 1,
  "apps/desktop/src/views/tasks/taskRow.styles.ts": 1,
};
for (const path of activeFiles) {
  if (!/^apps\/desktop\/src\/.*\.(ts|tsx)$/.test(path) || /^apps\/desktop\/src\/(locales|icons|scrollLab)\//.test(path)) continue;
  let count = 0;
  const code = readFileSync(path, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  for (const [, value] of code.matchAll(SPACING)) {
    // In `{ default: 8, "@media …": 12 }` the numbers of a condition are no spacing.
    const steps = value.replace(/"[^"\n]*":|\[[^\]]*\]:/g, "");
    if (/calc|min\(|max\(|%|em\b/.test(steps)) continue;
    for (const [number] of steps.matchAll(/(?<![\w.])\d*\.?\d+(?=px|[^\w.]|$)/g)) if (!SPACING_STEPS.has(Number(number))) count += 1;
  }
  const budget = SPACING_BUDGETS[path] ?? 0;
  if (count > budget) fail(`${path}: ${count} spacings off the scale (allowed ${budget}); use 2 4 6 8 10 12 16 20 24 32 (docs/design-system.md §4)`);
}
if (isFullRepo) {
  for (const path of Object.keys(SPACING_BUDGETS)) {
    if (!trackedSet.has(path)) fail(`spacing ratchet: remove deleted/renamed path from SPACING_BUDGETS in scripts/guard.mjs: ${path}`);
  }
}

// Buttons on a screen are the shared ones (components/ui: Button, TextButton, IconButton, CardRow, FoldHead…), so they look
// and answer alike. Ratchet: the `<button>` elements below were drawn by hand for a reason (a row, tile or line that is a
// button as a whole) or before the rule; their count may only shrink. Imports of Base UI are held in biome.json.
const RAW_BUTTON_BUDGETS = {
  "apps/desktop/src/components/AvatarPicker.tsx": 2,
  "apps/desktop/src/components/ChatFileChip.tsx": 1,
  "apps/desktop/src/components/ChatImage.tsx": 1,
  "apps/desktop/src/components/ChatVideo.tsx": 1,
  "apps/desktop/src/components/CommandPalette.tsx": 1,
  "apps/desktop/src/components/DecisionCard.tsx": 3,
  "apps/desktop/src/components/HostDirDialog.tsx": 1,
  "apps/desktop/src/components/ImageLightbox.tsx": 1,
  "apps/desktop/src/components/ImageLightboxNav.tsx": 2,
  "apps/desktop/src/components/MarkdownTable.tsx": 1,
  "apps/desktop/src/components/TurnEndLine.tsx": 2,
  "apps/desktop/src/components/TurnProcess.tsx": 5,
  "apps/desktop/src/components/VideoViewer.tsx": 1,
  "apps/desktop/src/components/ViewerBar.tsx": 2,
  "apps/desktop/src/views/AssistantColorPicker.tsx": 1,
  "apps/desktop/src/views/Composer.tsx": 2,
  "apps/desktop/src/views/ComposerAttachments.tsx": 2,
  "apps/desktop/src/views/ConnectionBadge.tsx": 1,
  "apps/desktop/src/views/Conversation.tsx": 1,
  "apps/desktop/src/views/Onboarding.tsx": 1,
  "apps/desktop/src/views/ProjectDialog.tsx": 1,
  "apps/desktop/src/views/Sidebar.tsx": 5,
  "apps/desktop/src/views/SidebarTasks.tsx": 4,
  "apps/desktop/src/views/UpdateBanner.tsx": 1,
  "apps/desktop/src/views/conversation/CollapsibleUserBubble.tsx": 1,
  "apps/desktop/src/views/conversation/ConversationScrollChrome.tsx": 2,
  "apps/desktop/src/views/conversation/HeaderPrPill.tsx": 2,
  "apps/desktop/src/views/conversation/NotesLine.tsx": 1,
  "apps/desktop/src/views/conversation/QueueDock.tsx": 1,
  "apps/desktop/src/views/conversation/QuotedPassage.tsx": 1,
  "apps/desktop/src/views/conversation/ReceiptLine.tsx": 1,
  "apps/desktop/src/views/conversation/ReportPictures.tsx": 2,
  "apps/desktop/src/views/conversation/RoutineResultItem.tsx": 1,
  "apps/desktop/src/views/conversation/RunResultCards.tsx": 2,
  "apps/desktop/src/views/conversation/ToolImageStrip.tsx": 1,
  "apps/desktop/src/views/conversation/UserSenderEyebrow.tsx": 1,
  "apps/desktop/src/views/history/ConversationHistory.tsx": 1,
  "apps/desktop/src/views/history/HistoryRows.tsx": 3,
  "apps/desktop/src/views/onboarding/OnboardingShell.tsx": 1,
  "apps/desktop/src/views/project-settings/ProjectBasicGitSection.tsx": 1,
  "apps/desktop/src/views/routines/RunDaysCard.tsx": 1,
  "apps/desktop/src/views/routines/ScheduleRow.tsx": 1,
  "apps/desktop/src/views/session/CommitTrail.tsx": 1,
  "apps/desktop/src/views/session/SessionBranchTab.tsx": 1,
  "apps/desktop/src/views/settings/DrawerRow.tsx": 1,
  "apps/desktop/src/views/settings/ModelLoginSteps.tsx": 3,
  "apps/desktop/src/views/settings/SettingsFold.tsx": 1,
  "apps/desktop/src/views/settings/SettingsSidebarNav.tsx": 1,
  "apps/desktop/src/views/settings/SkillGrid.tsx": 2,
  "apps/desktop/src/views/setup/GettingStartedCard.tsx": 4,
  "apps/desktop/src/views/setup/ProjectFolderDialog.tsx": 1,
  "apps/desktop/src/views/setup/SignInChoices.tsx": 2,
  "apps/desktop/src/views/tasks/NewTaskPill.tsx": 1,
  "apps/desktop/src/views/tasks/SuggestionRow.tsx": 1,
  "apps/desktop/src/views/tasks/TaskRow.tsx": 1,
  "apps/desktop/src/views/tasks/TasksPage.tsx": 1,
};
for (const path of activeFiles) {
  if (!/^apps\/desktop\/src\/.*\.tsx$/.test(path) || /^apps\/desktop\/src\/(components\/ui|designSystem|scrollLab)\//.test(path)) continue;
  const code = readFileSync(path, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  const count = code.match(/<button\b/g)?.length ?? 0;
  const budget = RAW_BUTTON_BUDGETS[path] ?? 0;
  if (count > budget) {
    fail(
      `${path}: ${count} <button> elements (allowed ${budget}); use a button of apps/desktop/src/components/ui, or raise RAW_BUTTON_BUDGETS in scripts/guard.mjs for a surface none of them can draw`,
    );
  }
}
if (isFullRepo) {
  for (const path of Object.keys(RAW_BUTTON_BUDGETS)) {
    if (!trackedSet.has(path)) fail(`button ratchet: remove deleted/renamed path from RAW_BUTTON_BUDGETS in scripts/guard.mjs: ${path}`);
  }
}

// Motion and stacking (docs/design-system.md): no `transition: all` (it animates layout and shadows too) nor on
// box-shadow, width or height, and a layer above 20 is a named step in `zIndex` (tokens).
for (const path of activeFiles) {
  if (!/^apps\/desktop\/src\/.*\.(ts|tsx|css)$/.test(path) || /^apps\/desktop\/src\/(theme|icons)\//.test(path)) continue;
  readFileSync(path, "utf8")
    .split("\n")
    .forEach((line, idx) => {
      if (/\btransition(?:-property|Property)?\s*:[^;\n]*["'`\s,]all\b/.test(line))
        fail(`${path}:${idx + 1}: name the properties a transition animates, not all`);
      const transition = line.match(/\btransition(?:-property|Property)?\s*:([^;\n]*)/)?.[1] ?? "";
      // The segmented control's pill is placed absolutely: its width follows the glide and moves nothing else.
      const pill = path === "apps/desktop/src/components/ui/SegmentedControl.tsx";
      for (const [, heavy] of transition.matchAll(/(?:^|["'`\s,])(box-shadow|width|height)\b/g)) {
        if (!(heavy === "width" && pill)) fail(`${path}:${idx + 1}: a transition on ${heavy} repaints or moves layout; animate transform, opacity or colors`);
      }
      const layer = line.match(/\b(?:zIndex|z-index)\s*:\s*["']?(\d+)/);
      if (layer && Number(layer[1]) > 20) fail(`${path}:${idx + 1}: zIndex ${layer[1]}; use a step of zIndex in apps/desktop/src/theme/tokens.stylex.ts`);
    });
}

// Base UI dialogs use `data-modal` (not `aria-modal`); the four existing custom overlays are ratcheted below. The other
// desktop UI rules of .agents/skills/gooko-ui/SKILL.md are scripts/biome/desktop-ui-rules.grit.
const ARIA_MODAL_BUDGETS = {
  "apps/desktop/src/components/CommandPalette.tsx": 1,
  "apps/desktop/src/components/ImageLightbox.tsx": 1,
  "apps/desktop/src/components/VideoViewer.tsx": 1,
  "apps/desktop/src/views/ConversationPage.tsx": 1,
};
if (isFullRepo) {
  for (const path of Object.keys(ARIA_MODAL_BUDGETS)) {
    if (!trackedSet.has(path)) fail(`aria-modal ratchet: remove deleted/renamed path from ARIA_MODAL_BUDGETS in scripts/guard.mjs: ${path}`);
  }
}
for (const path of activeFiles) {
  if (!/^apps\/desktop\/src\/.*\.(ts|tsx)$/.test(path)) continue;
  const lines = readFileSync(path, "utf8").split("\n");
  let ariaModalCount = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    if (/(?<!\[)\baria-modal\s*=/.test(line)) ariaModalCount += 1;
  }
  const allowedAriaModal = ARIA_MODAL_BUDGETS[path] ?? 0;
  if (ariaModalCount > allowedAriaModal) {
    fail(`${path}: ${ariaModalCount} aria-modal attributes (allowed ${allowedAriaModal}); mark Dialogs with data-modal instead`);
  }
}

// iOS UI guardrails (.agents/skills/gooko-ios-ui/SKILL.md):
// - Keep typography on Dynamic Type (`GookoFont` in SwiftUI, `ChatTypography` / `UIFontMetrics` in UIKit).
// - Never put readable `Text(...)` in `.foregroundStyle(.tertiary)` (fails dark-mode OLED contrast; reserve for icons).
const IOS_FIXED_ICON_FONT_BUDGETS = {
  "apps/ios/Gooko/Features/Chat/ChatComposerBar.swift": 6,
};
// Corners are named (`Radius`, docs/design-system-ios.md §5). What predates that is counted per file, and only goes down.
const IOS_RADIUS_BUDGETS = {
  "apps/ios/Gooko/Features/Chat/Attach/RecentPhotos.swift": 1,
  "apps/ios/Gooko/Features/Chat/ChatComposerBar.swift": 4,
  "apps/ios/Gooko/Features/Chat/ChatLoadingSkeletonView.swift": 7,
  "apps/ios/Gooko/Features/Chat/ChatQueueDockView.swift": 3,
  "apps/ios/Gooko/Features/Chat/ChatQuoteBar.swift": 1,
  "apps/ios/Gooko/Features/Chat/ChatSecretRequestCard.swift": 3,
  "apps/ios/Gooko/Features/Chat/ChatVideoPlayer.swift": 2,
  "apps/ios/Gooko/Features/Chat/List/ChatHistoryController+TextActions.swift": 1,
  "apps/ios/Gooko/Features/Chat/List/ChatImageBadge.swift": 1,
  "apps/ios/Gooko/Features/Chat/List/ChatRowCell.swift": 4,
  "apps/ios/Gooko/Features/Chat/List/ChatRowLayout+Decision.swift": 2,
  "apps/ios/Gooko/Features/Chat/List/ChatTextLayout.swift": 4,
  "apps/ios/Gooko/Features/Home/HomeConversationContextMenu.swift": 2,
  "apps/ios/Gooko/Features/Pairing/PairingCodeField.swift": 1,
  "apps/ios/Gooko/Features/Pairing/PairingView.swift": 3,
  "apps/ios/Gooko/Features/Sessions/SessionDetailSheet.swift": 1,
  "apps/ios/Gooko/Features/Settings/DevicesSettingsView.swift": 1,
};
const IOS_CAPTION2_BUDGETS = {
  "apps/ios/Gooko/Features/Chat/ChatHeaderTitlePill.swift": 3,
  "apps/ios/Gooko/Features/Chat/List/ChatImageBadge.swift": 1,
};
/** Where the system's gray stays: what these draw it for is on glass, which gives it its light. */
const IOS_GLASS_GRAY_ALLOWLIST = new Set([
  "apps/ios/Gooko/App/Interaction.swift",
  "apps/ios/Gooko/App/Palette.swift",
  "apps/ios/Gooko/Features/Chat/ChatComposerBar.swift",
  "apps/ios/Gooko/Features/Chat/ChatHeaderTitlePill.swift",
  "apps/ios/Gooko/Features/Chat/ChatJobs.swift",
  "apps/ios/Gooko/Features/Chat/ChatQueueDockView.swift",
  "apps/ios/Gooko/Features/Chat/ChatQuoteBar.swift",
  "apps/ios/Gooko/Features/Chat/ChatSecretRequestCard.swift",
  "apps/ios/Gooko/Features/Chat/ChatVideoPlayer.swift",
  "apps/ios/Gooko/Features/Chat/ChatView.swift",
  "apps/ios/Gooko/Features/Chat/Dictation/DictationNotice.swift",
  "apps/ios/Gooko/Features/Decisions/DecisionCardView.swift",
  "apps/ios/Gooko/Features/Home/HomeBarLens.swift",
]);
/** A corner of 4 pt or more given as a number. Under that it is the end of a line or a dot. */
const IOS_RAW_RADIUS = /(?:\b\w*[Rr]adius(?:: CGFloat)?(?::| =) |\.cornerRadius\()(?:[4-9]|\d{2,})(?:\.\d+)?\b/;
const IOS_RAW_UIFONT_ALLOWLIST = new Set([
  "apps/ios/Gooko/Features/Chat/List/ChatTypography.swift",
  "apps/ios/Gooko/Features/Chat/List/ChatMarkdown.swift",
  "apps/ios/Gooko/Features/Chat/List/ChatMentions.swift",
]);
if (isFullRepo) {
  for (const path of Object.keys(IOS_FIXED_ICON_FONT_BUDGETS)) {
    if (!trackedSet.has(path)) fail(`ios font ratchet: remove deleted/renamed path from IOS_FIXED_ICON_FONT_BUDGETS in scripts/guard.mjs: ${path}`);
  }
  for (const path of Object.keys({ ...IOS_RADIUS_BUDGETS, ...IOS_CAPTION2_BUDGETS })) {
    if (!trackedSet.has(path)) fail(`ios design ratchet: remove deleted/renamed path from the iOS budgets in scripts/guard.mjs: ${path}`);
  }
}
for (const path of activeFiles) {
  if (!/^apps\/ios\/Gooko\/.*\.swift$/.test(path)) continue;
  const lines = readFileSync(path, "utf8").split("\n");
  let fixedFontCount = 0;
  let rawRadiusCount = 0;
  let caption2Count = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    if (/\.font\(\.system\(size:/.test(line) && !/guard:\s*fixed-icon/.test(line)) {
      fixedFontCount += 1;
    }
    if (IOS_RAW_RADIUS.test(line) && !/\.(?:shadow|blur)\(|enum Radius|nonisolated static let (?:small|card|large)\b/.test(line)) rawRadiusCount += 1;
    if (/\.caption2\b/.test(line)) caption2Count += 1;
    // A modifier broken over lines has its gray on the one after its paren.
    const styled = `${/\(\s*$/.test(lines[idx - 1] ?? "") ? lines[idx - 1].trim() : ""}${line.replace(/\s\/\/.*$/, "")}`;
    if (
      !IOS_GLASS_GRAY_ALLOWLIST.has(path) &&
      /\.secondaryLabel\b|\bColor\.secondary\b|(?:foregroundStyle|foregroundColor|tint)\((?:[^()]|\([^()]*\))*(?<![\w\\])\.secondary\b/.test(styled)
    ) {
      fail(`${path}:${idx + 1}: the system's gray is too faint on white (3.4:1); use .muted, or Palette.muted in UIKit (docs/design-system-ios.md §3)`);
    }
    if (!IOS_RAW_UIFONT_ALLOWLIST.has(path) && /\.systemFont\(ofSize:/.test(line)) {
      const windowText = `${lines[Math.max(0, idx - 1)]}\n${line}`;
      if (!/scaledFont\s*\(\s*for:|scaled\s*\(/.test(windowText)) {
        fail(`${path}:${idx + 1}: unscaled UIFont.systemFont(ofSize:); use ChatTypography or UIFontMetrics.scaledFont(for:maximumPointSize:)`);
      }
    }
    if (/\.foregroundStyle\(\.tertiary\)/.test(line)) {
      for (let back = idx - 1; back >= Math.max(0, idx - 4); back--) {
        const prev = lines[back].trim();
        if (/^(?:Image|Divider|Label)\s*\(/.test(prev)) break;
        if (/^Text\s*\(/.test(prev)) {
          fail(`${path}:${idx + 1}: readable Text fails dark-mode contrast in .tertiary; use .muted (reserve .tertiary for decorative icons/chevrons)`);
          break;
        }
      }
    }
    if (/\.(?:ultraThin|thin|regular|thick|ultraThick)Material\b|\bMaterial\.bar\b/.test(line)) {
      fail(`${path}:${idx + 1}: legacy SwiftUI Material blurs diverge from iOS 26 Liquid Glass; use .glassEffect(.regular, in: ...) or .buttonStyle(.glass)`);
    }
    if (!path.startsWith("apps/ios/Gooko/App/")) {
      if (/\.glassProminent\b/.test(line)) {
        fail(`${path}:${idx + 1}: a filled button drawn by hand; use WideButton (App/Controls.swift) or, in a toolbar, ConfirmButton (App/Interaction.swift)`);
      }
      if (/"common\.loading"/.test(line)) fail(`${path}:${idx + 1}: a loading row drawn by hand; use LoadingRow (App/ScreenLoading.swift)`);
    }
    if (/\.presentationBackground\b/.test(line) && !/guard:\s*solid-sheet/.test(line)) {
      fail(`${path}:${idx + 1}: .presentationBackground overrides iOS 26 native Liquid Glass sheets; omit it or mark \`// guard: solid-sheet\``);
    }
    if (/\.scaledToFill\(\)/.test(line) && !/guard:\s*hit-test-fill/.test(line)) {
      const next = lines.slice(idx, Math.min(lines.length, idx + 4)).join("\n");
      if (!/\.allowsHitTesting\(false\)/.test(next)) {
        fail(
          `${path}:${idx + 1}: .scaledToFill() overflows .clipShape() for SwiftUI hit-testing; add .allowsHitTesting(false) (and .contentShape(...) on the clipped tile) or mark \`// guard: hit-test-fill\``,
        );
      }
    }
  }
  // Exact, not a ceiling: a number taken away here cannot come back later.
  for (const [count, budgets, name, use] of [
    [
      rawRadiusCount,
      IOS_RADIUS_BUDGETS,
      "IOS_RADIUS_BUDGETS",
      "corners given as a number; use Radius (App/Interaction.swift), or half the height for a capsule",
    ],
    [caption2Count, IOS_CAPTION2_BUDGETS, "IOS_CAPTION2_BUDGETS", "uses of caption2 (11 pt); use GookoFont.badge (12)"],
  ]) {
    const allowed = budgets[path] ?? 0;
    if (count > allowed) fail(`${path}: ${count} ${use} (allowed ${allowed}, docs/design-system-ios.md)`);
    else if (count < allowed) fail(`${path}: ${count} left; lower ${name} in scripts/guard.mjs from ${allowed}`);
  }
  const allowedFixedFonts = IOS_FIXED_ICON_FONT_BUDGETS[path] ?? 0;
  if (fixedFontCount > allowedFixedFonts) {
    fail(
      `${path}: ${fixedFontCount} fixed .font(.system(size:)) calls (allowed ${allowedFixedFonts}); use GookoFont (AppTypography.swift) or mark circular icon glyphs \`// guard: fixed-icon\``,
    );
  }
}

// One-line rules (scripts/line-rules.mjs), and that each still refuses the line it was written for.
for (const rule of brokenRules()) fail(`scripts/line-rules.mjs: a rule no longer tells its own two examples apart: ${rule}`);
for (const path of activeFiles) if (/\.(?:swift|tsx?)$/.test(path)) for (const problem of lineProblems(path, readFileSync(path, "utf8"))) fail(problem);

// The page's Content-Security-Policy keeps what `default-src` does not cover, and never lets code in from elsewhere.
const PAGE = "apps/desktop/index.html";
if (touchesAny((p) => p === PAGE)) {
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(readFileSync(PAGE, "utf8"))?.[1] ?? "";
  const said = policy.split(";").map((part) => part.trim().replace(/\s+/g, " "));
  for (const kept of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'"])
    if (!said.includes(kept)) fail(`${PAGE}: its Content-Security-Policy no longer says ${kept}`);
}

// "Settings → X" names a page of Settings as its menu does (a page renamed once left the doctor, the prompt and the docs
// sending people to one that was gone). Not comments, records, or macOS's own System Settings.
const LOCALES = ["apps/desktop/src/locales/en.json", "apps/desktop/src/locales/zh-CN.json"];
const SETTINGS_MENU = "apps/desktop/src/views/settings/settingsPages.ts";
const NAMES_PAGES = /^(?:src|extensions|skills|templates|apps\/desktop\/(?:src|electron)|docs)\/.*\.(?:tsx?|md|json)$|^README[\w.-]*\.md$|\.strings$/;
if (touchesAny((p) => p === SETTINGS_MENU || NAMES_PAGES.test(p))) {
  const keys = [...readFileSync(SETTINGS_MENU, "utf8").matchAll(/labelKey: "(settings\.(?!group)\w+)"/g)].map((m) => m[1]);
  const pages = LOCALES.flatMap((file) => {
    const words = JSON.parse(readFileSync(file, "utf8"));
    return keys.map((key) => words[key]);
  }).sort((a, b) => b.length - a.length);
  const known = (named) => pages.some((page) => page.startsWith(named) || (named.startsWith(page) && !/^[a-z]/i.test(named.slice(page.length))));
  for (const path of [SETTINGS_MENU, ...LOCALES].some((p) => activeSet.has(p)) ? tracked : activeFiles) {
    if (!NAMES_PAGES.test(path) || /^docs\/(?:history|plans|releases)\//.test(path)) continue;
    const text = readFileSync(path, "utf8");
    if (!/(?:Settings|设置) [→›]/.test(text)) continue;
    for (const [n, line] of codeLines(text)) {
      if (/\.tsx?$/.test(path) && /^[^"'`]*\/\/ /.test(line)) continue;
      for (const [, named] of line.matchAll(/(?<!System |系统)(?:Settings|设置) [→›] (?!\$\{)([^\n]+)/g))
        if (!known(named)) fail(`${path}:${n}: Settings has no page "${named.slice(0, 30)}"; its pages are in ${SETTINGS_MENU}`);
    }
  }
}

// A tool a model is told of in `backticks` exists: skills, templates and the prompt once named tools that were renamed.
const TOLD_TO_MODELS = /^(?:skills|templates)\/.*\.md$|^src\/prompt\.ts$/;
if (touchesAny((p) => TOLD_TO_MODELS.test(p) || /^(?:src|extensions)\/.*\.ts$/.test(p))) {
  const names = new Map();
  for (const path of tracked.filter((p) => TOLD_TO_MODELS.test(p)))
    for (const [, name] of readFileSync(path, "utf8").matchAll(/\\?`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\\?`/g)) if (!names.has(name)) names.set(name, path);
  for (const path of tracked) {
    if (names.size === 0) break;
    // A migration names what is gone.
    if (!/^(?:src(?!\/migrations)|extensions)\/.*\.ts$/.test(path) || TOLD_TO_MODELS.test(path)) continue;
    const code = codeLines(readFileSync(path, "utf8"))
      .map(([, line]) => line)
      .join("\n");
    for (const name of names.keys()) if (new RegExp(`(?<![a-z0-9_])${name}(?![a-z0-9_])`).test(code)) names.delete(name);
  }
  for (const [name, path] of names) fail(`${path}: names \`${name}\`, which no code has; a tool or field was renamed or removed`);
}

// CI asks some scripts a question before anything is installed: they and what they import use Node's own modules only.
const workflows = tracked.filter((p) => /^\.github\/(?:workflows\/[^/]+|actions\/[^/]+\/action)\.yml$/.test(p));
if (touchesAny((p) => p.startsWith("scripts/") || p.startsWith("src/shared/") || workflows.includes(p))) {
  const packagesOf = (path, seen = new Set()) => {
    if (seen.has(path) || !existsSync(path)) return [];
    seen.add(path);
    return [...readFileSync(path, "utf8").matchAll(/^import ["']([^"']+)["']|^(?:import|export)\b[^"'`;=]*\bfrom ["']([^"']+)["']/gm)].flatMap(([, a, b]) => {
      const from = a ?? b;
      if (from.startsWith(".")) return packagesOf(new URL(from, `file:///${path}`).pathname.slice(1), seen);
      return from.startsWith("node:") ? [] : [from];
    });
  };
  for (const file of workflows) {
    // Each job, or the whole of an action, up to the step that installs.
    for (const job of readFileSync(file, "utf8").split(/^ {2}[\w-]+:\n/m)) {
      const before = job.split(/uses: \.\/\.github\/actions\/setup\b|pnpm install/)[0];
      for (const [, script] of before.matchAll(/\bnode (scripts\/[\w-]+\.mjs)/g)) {
        const packages = packagesOf(script);
        if (packages.length) fail(`${file}: runs ${script} before anything is installed, and it needs ${[...new Set(packages)].join(", ")}`);
      }
    }
  }
}

// Docs: docs/<topic>.md is the live description; a feature plan is one docs/plans/YYYY-MM-DD-<slug>.md, moved to
// docs/history/ when shipped; each desktop release's notes are docs/releases/<version>.md. No loose
// plan/design/review files and no parallel folders.
for (const path of activeFiles) {
  if (!path.startsWith("docs/")) continue;
  const rest = path.slice("docs/".length);
  const top = rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : null;
  if (top && !["plans", "history", "reference", "guardrails", "releases"].includes(top))
    fail(
      `${path}: docs/${top}/ is not a docs folder; plans go in docs/plans/, shipped ones in docs/history/, module invariants in docs/guardrails/, release notes in docs/releases/`,
    );
  if (top !== "history" && /-(plan|design|review|checklist|handoff)\.md$/.test(rest)) fail(`${path}: one plan per feature in docs/plans/YYYY-MM-DD-<slug>.md`);
  if (top === "plans" && rest !== "plans/README.md" && !/^plans\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/.test(rest))
    fail(`${path}: name plans docs/plans/YYYY-MM-DD-<slug>.md`);
}

// Guardrails (docs/guardrails/): one short page of invariants per module. AGENTS.md says which files call for which page,
// the index links every page, every link between them resolves, and a page stays short enough to read whole before a change.
const GUARDRAIL_MAX_LINES = 180;
if (touchesAny((p) => p.startsWith("docs/guardrails/") || p === "AGENTS.md")) {
  const pages = tracked.filter((p) => /^docs\/guardrails\/[^/]+\.md$/.test(p));
  const index = "docs/guardrails/README.md";
  const indexText = trackedSet.has(index) ? readFileSync(index, "utf8") : "";
  const agentsText = readFileSync("AGENTS.md", "utf8");
  if (pages.length && !indexText) fail(`${index}: missing; it lists every guardrail`);
  for (const page of pages) {
    const text = readFileSync(page, "utf8");
    const name = page.slice("docs/guardrails/".length);
    if (page !== index) {
      const lines = text.split("\n").length;
      if (lines > GUARDRAIL_MAX_LINES) fail(`${page}: ${lines} lines (allowed ${GUARDRAIL_MAX_LINES}); keep only invariants a compiler cannot check`);
      if (!indexText.includes(`](./${name})`)) fail(`${index}: does not link to ./${name}; add it`);
      if (!agentsText.includes(`\`${page}\``)) fail(`AGENTS.md: the Guardrails table does not name ${page}; add its row`);
    }
    for (const [, target] of text.matchAll(/\]\((\.{1,2}\/[^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
      const resolved = new URL(target, `file:///${page}`).pathname.slice(1);
      if (!trackedSet.has(resolved)) fail(`${page}: links to ${target}, which does not exist`);
    }
  }
}

// Claude Code reads a repository's skills from .claude/skills/ only, other agents from .agents/skills/: a skill without
// its link there is one Claude Code never hears of.
for (const path of activeFiles) {
  const name = path.match(/^\.agents\/skills\/([^/]+)\/SKILL\.md$/)?.[1];
  if (name && !trackedSet.has(`.claude/skills/${name}`))
    fail(`${path}: has no link for Claude Code; ln -s ../../.agents/skills/${name} .claude/skills/${name}`);
}

// A plan whose status line says it is finished belongs in docs/history/. Only a status that is finished as a whole
// counts: "P1 implemented", "implemented, not yet deployed" or "v2 已实现" still describe work in flight.
const FINISHED_PLAN = /^(?:implemented|shipped|done|已实现|已完成|superseded\b.*)$/i;
for (const path of activeFiles) {
  if (!/^docs\/plans\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/.test(path)) continue;
  const statusLine = readFileSync(path, "utf8")
    .split("\n")
    .find((line) => (line.startsWith("> ") && line.includes("Status:")) || line.startsWith("状态："));
  if (!statusLine) continue;
  const status = statusLine
    .replace(/^.*?(?:Status:|状态：)/, "")
    .split(/[(（;；。]| · /)[0]
    .trim();
  if (FINISHED_PLAN.test(status)) fail(`${path}: status is "${status}"; move a finished plan to docs/history/`);
}

// Paths that live docs and agent instructions name must exist in the repository (from the root or the doc's folder);
// generated, gitignored paths (build output, docs/local/) count as existing.
const trackedDirs = new Set(
  tracked.flatMap((p) =>
    p
      .split("/")
      .slice(0, -1)
      .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
  ),
);
const inRepo = (ref) => trackedSet.has(ref.replace(/\/$/, "")) || trackedDirs.has(ref.replace(/\/$/, ""));
const unresolved = [];
for (const path of activeFiles) {
  // History and release notes are records of their time: names in them stay as they were. The releases' README is live.
  const record = path.startsWith("docs/history/") || (path.startsWith("docs/releases/") && path !== "docs/releases/README.md");
  // A benchmark probe's prompt and README name files of its own small repository, not of this one.
  if (!path.endsWith(".md") || record || path.startsWith("evals/probes/")) continue;
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  for (const match of readFileSync(path, "utf8").matchAll(/`([^`\s]+)`/g)) {
    const ref = match[1].replace(/[),.:;]+$/, "").replace(/:\d+$/, "");
    if (!/^(src|apps|docs|scripts|test|extensions|skills|templates|spikes|evals)\/[\w./@-]*$/.test(ref)) continue;
    // docs/local is the owner's private docs (a symlink on their machine, which `git check-ignore` refuses to look through).
    if (/^docs\/local(\/|$)/.test(ref)) continue;
    if (!inRepo(ref) && !inRepo(dir + ref)) unresolved.push({ path, ref });
  }
}
if (unresolved.length) {
  let ignored = "";
  try {
    ignored = execFileSync("git", ["check-ignore", "--no-index", "--stdin"], {
      input: unresolved.flatMap((u) => [u.ref, `${u.ref.replace(/\/$/, "")}/`]).join("\n"),
      encoding: "utf8",
    });
  } catch (error) {
    // Exit 1 only means none of them is ignored; anything else would turn every ref below into a false failure.
    if (error.status !== 1) fail(`guard: git check-ignore failed (${String(error.stderr ?? "").trim() || error.message})`);
  }
  const generated = new Set(ignored.split("\n"));
  for (const { path, ref } of unresolved) {
    if (!generated.has(ref) && !generated.has(`${ref.replace(/\/$/, "")}/`))
      fail(`${path}: names \`${ref}\`, which is not in the repository; fix or drop the reference`);
  }
}

// No credentials in tracked files (tokens live in the keychain). Test fixtures are fake by construction.
// A fallback: the rules of record are .gitleaks.toml (CI, and the pre-commit hook where gitleaks is installed). This one
// runs for everyone, so a commit is never unguarded on a machine without gitleaks.
const SECRET =
  /(?:gh[pousr]_[A-Za-z0-9]{36}|ghs_\d+_eyJ[A-Za-z0-9._-]{20,}|github_pat_[A-Za-z0-9_]{40,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9]{32,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
for (const path of activeFiles) {
  if (path.startsWith("test/") || path === "pnpm-lock.yaml" || /\.(png|jpe?g|gif|webp|ico|icns|car|ttf|woff2?)$/.test(path)) continue;
  const hit = readFileSync(path, "utf8").match(SECRET);
  if (hit) fail(`${path}: looks like a credential (${hit[0].slice(0, 8)}…); keep it in the Keychain`);
}

// Gooko is generic: no one's machines, home network, mailbox or home folder in tracked files. Examples use the
// conventions in AGENTS.md (alice, /Users/me, host.local, 192.168.1.x, 192.0.2.x, 100.64.0.x, @example.com).
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|car|ttf|otf|woff2?|mp4|mov|pdf|zip|sqlite)$/i;
const textFiles = activeFiles.filter((p) => !BINARY.test(p) && p !== "pnpm-lock.yaml");
const PERSONAL = [
  {
    what: "a private network address outside the examples (192.168.1.x, 100.64.0.x, 10.0.0.x, or a range like 10.0.0.0/8)",
    re: /\b(?:192\.168\.(?!1\.|0\.0\b)\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?!0\.)\d{1,3}\.\d{1,3}|10\.(?!0\.0\.)\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.(?!0\.0\b)\d{1,3}\.\d{1,3})\b/,
  },
  { what: "a real home folder (use /Users/me)", re: /\/Users\/(?!(?:me|Shared|alice|bob|runner|test|example|user|you|[a-z])\b)[A-Za-z][\w.-]*/ },
  {
    what: "a mailbox outside example.com",
    re: /(?<![\w.+-])(?!git@)[\w.+-]+@(?!(?:[\w-]+\.)*example\.(?:com|org|net)\b|users\.noreply\.github\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/,
  },
  { what: "a machine's .lan name", re: /\b[A-Za-z0-9-]+\.lan\b/ },
  { what: "a machine's .local name (use host.local)", re: /(?<![.\w-])(?!(?:host|route)\.local\b)[A-Za-z0-9][A-Za-z0-9-]*\.local\b(?![.\w-])/ },
];
const words = privateWords();
for (const path of textFiles) {
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    // A line marked `guard: example` holds a made-up value a test or block list needs (range edges, metadata hosts).
    for (const { what, re } of /guard: example/.test(lines[i]) ? [] : PERSONAL) {
      const hit = lines[i].match(re);
      if (hit) fail(`${path}:${i + 1}: ${what}: "${hit[0]}"`);
    }
    const word = findPrivateWord(words, lines[i]);
    if (word) fail(`${path}:${i + 1}: "${word}" is on the maintainer's private word list; write it generically`);
  }
}

// Assistant prompt hygiene: keep always-on templates lean and avoid duplicating rules already injected by launch/preamble.
const PROMPT_TEMPLATE_BUDGETS = {
  "templates/assistant/AGENTS.md": 2000,
  "templates/assistant/SOUL.md": 2000,
  "templates/assistant/SOUL.zh-CN.md": 2000,
};
for (const [path, maxBytes] of Object.entries(PROMPT_TEMPLATE_BUDGETS)) {
  if (!isFullRepo && !activeSet.has(path)) continue;
  if (!existsSync(path)) continue;
  const text = readFileSync(path, "utf8");
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maxBytes) {
    fail(`${path}: ${bytes} B exceeds ${maxBytes} B budget; move multi-step workflows to skills/ and drop tool-schema restatements`);
  }
  if (path === "templates/assistant/AGENTS.md" && /\$GOOKO_SHARED_DATA_DIR/.test(text)) {
    fail(`${path}: duplicates $GOOKO_SHARED_DATA_DIR already injected by src/gooko/launch.ts`);
  }
}
if (touchesAny((p) => p === "src/prompt.ts") && /export const SHOW_MEDIA_RULE\b/.test(readFileSync("src/prompt.ts", "utf8"))) {
  fail("src/prompt.ts: SHOW_MEDIA_RULE duplicates the unified file/media rule in extensions/preamble.ts");
}

if (problems.length) {
  console.error(problems.map((p) => `✗ ${p}`).join("\n"));
  process.exit(1);
}
console.log("guard: ok");
