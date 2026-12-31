// Rules of scripts/guard.mjs that one line of code shows, each from a bug that shipped or a set that must stay whole:
// nothing here lints Swift by our own rules (TypeScript's are in scripts/biome, but for one that both apps share). Every
// rule carries a line it must refuse and one it must let through: guard checks both on every run, so an edit cannot leave
// a rule that never fires.
export const LINE_RULES = [
  {
    // Ten places moved the list, each stepping around the others: one that forgot made it jump (I14 of
    // docs/guardrails/scroll-and-chat-list.md).
    files: /^apps\/desktop\/src\/views\/(?:Conversation\.tsx|conversation\/(?!chatScroll\.ts$).*\.tsx?)$/,
    line: /\.scrollTop\s*[-+]?=(?!=)|\.scroll(?:To|By|IntoView)\(/,
    say: "moves a list by itself; say what you want of ChatScroll (conversation/chatScroll.ts), which alone moves the conversation's",
    refuses: "el.scrollTop = el.scrollHeight;",
    allows: "if (el.scrollTop === 0) scroll.toBottom();",
  },
  {
    files: /^apps\/ios\/Gooko\/Features\/Chat\/List\/Chat(?:HistoryController.*|TextSelection|Reader|ListLayout)\.swift$/,
    line: /\bcollection(?:View)?\.(?:setContentOffset\(|scroll(?:ToItem|RectToVisible)\(|(?:contentOffset|bounds\.origin)(?:\.y)?\s*[-+]?=(?!=))/,
    say: "moves the chat list by itself; say what you want of ChatScroll (ChatScroll.swift), which alone moves it",
    refuses: "collectionView.contentOffset.y = maxY",
    allows: "if collectionView.contentOffset.y == scroll.maxY { return }",
  },
  {
    // An optional call evaluates no argument when it is nil: the request itself was never sent.
    files: /^apps\/ios\/.*\.swift$/,
    line: /\b\w+\?\(\s*(?:try[?!]?\s+)?await\b/,
    say: "an optional call skips its argument when it is nil, so what is awaited in it is not sent; await on a line of its own first",
    refuses: "then?(try await appState.request(method: method))",
    allows: "then?(answer)",
  },
  {
    // 14:05 read 02:05 on a phone with a 12-hour clock.
    files: /^apps\/ios\/(?!.*\/ClockTime\.swift$).*\.swift$/,
    line: /amPM:\s*\.omitted|"%0?2?d:%02d",\s*(?:h|hour|comps\.hour)/,
    say: "an hour without AM or PM; use Date.clockTime (ClockTime.swift)",
    refuses: ".formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))",
    allows: ".formatted(.dateTime.hour().minute())",
  },
  {
    // Leaving a screen showed "cancelled" as an error on it. An attachment's error also says that it failed: it keeps one.
    files: /^apps\/ios\/Gooko\/.*\.swift$/,
    line: /(?<!let )(?<!\$0\.)\b\w+ = (?:\w+ \? nil : )?error\.localizedDescription\b/,
    say: "a load that was stopped is not a failure to show; use error.textUnlessCancelled (LoadFailure.swift)",
    refuses: "errorMessage = error.localizedDescription",
    allows: "errorMessage = error.textUnlessCancelled",
  },
  {
    // Lines without a level or a part, and an id wherever the sentence had it: no search found all of one thing. What a
    // command prints for who typed it, and what an agent's own process says, is no line of the server's log.
    files: /^src\/(?!(?:.*\/)?cli\.ts$|standalone\/|agent\/(?:worker|start-model)\.ts$|vault\/get\.ts$|github-app\/helper\.ts$|server-log\.ts$).*\.ts$/,
    line: /\bconsole\.(?:log|info|warn|error|debug)\b/,
    say: 'prints past the log\'s form; use log.info, log.warn or log.error("part", "what happened", { conversation, error }) of src/log.ts (docs/log.md)',
    refuses: "console.error(`capture failed:`, error);",
    allows: 'log.error("memory", "capture failed", { conversation: id, error });',
  },
  {
    // The system leaves a pulled list where it is when the app is left, its spinner over the first row.
    files: /^apps\/ios\/(?!.*\/PullToRefresh\.swift$).*\.swift$/,
    line: /\.refreshable\b/,
    say: "a list the system can leave pulled down, its spinner over the first row; use .pullToRefresh (PullToRefresh.swift)",
    refuses: ".refreshable { await load() }",
    allows: ".pullToRefresh { await load() }",
  },
  {
    // Two icon sets side by side. The system's own back arrow is the one exception, marked where it stands.
    files: /^apps\/ios\/.*\.swift$/,
    line: /\bsystem(?:Name|Image):(?!.*guard: system-icon)/,
    say: "an SF Symbol among Central Icons; use Image(icon:), Label(_, icon:) or UIImage(icon:) with an AppIcon (AppIcon.swift)",
    refuses: 'Image(systemName: "plus")',
    allows: "Image(icon: .plusLarge)",
  },
  {
    // A check started from a conversation gave the app that person's GOOKO_HOME: it read their server's credential and
    // dialed it. dev.mjs is the developer's own app, and the demo sets a GOOKO_HOME for all it starts.
    files: /^(?:apps\/desktop\/)?scripts\/(?!demo\/|(?:dev|start-electron|line-rules)\.mjs$).*\.(?:mjs|ts)$/,
    line: /\(["']electron["']\)|["']\.bin["'], ["']electron["']|\.bin\/electron\b|\b(?:spawn|exec|fork)\w*\(.*(?:["']electron["']|src\/main\.ts)/,
    say: "starts Gooko with this shell's environment, which in a conversation names the person's own ~/.gooko; use startElectron (apps/desktop/scripts/start-electron.mjs), or bootServer (boot-server.mjs) for a server",
    refuses: 'const child = spawn(createRequire(import.meta.url)("electron"), [root], { env: { ...process.env, HOME: home } });',
    allows: "const child = startElectron([root], { home });",
  },
];

/** The lines of a file that are code, with their numbers. */
export const codeLines = (text) => text.split("\n").flatMap((line, i) => (/^\s*(?:\/\/|\*|\/\*)/.test(line) ? [] : [[i + 1, line]]));

/** What is wrong with `text` at `path`, by these rules. */
export function lineProblems(path, text) {
  const rules = LINE_RULES.filter((rule) => rule.files.test(path));
  return rules.length ? codeLines(text).flatMap(([n, line]) => rules.filter((r) => r.line.test(line)).map((r) => `${path}:${n}: ${r.say}`)) : [];
}

/** The rules that no longer do what they are for. */
export const brokenRules = () => LINE_RULES.filter((rule) => !rule.line.test(rule.refuses) || rule.line.test(rule.allows)).map((rule) => rule.say);
