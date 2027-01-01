// PROTOTYPE (branch desktop-steps-hierarchy): made-up turns for the steps lab, in both languages.
export type Say = (en: string, zh: string) => string;

export interface Call {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** How long it runs. */
  readonly ms: number;
  readonly out?: string;
  readonly failed?: boolean;
}
/** One message of the model: a thought, words, and calls that run at once. */
export interface Message {
  readonly think?: string;
  readonly say?: string;
  readonly calls?: readonly Call[];
}
export interface Scene {
  readonly id: string;
  readonly name: string;
  readonly ask: string;
  readonly messages: readonly Message[];
  /** The turn had been at work for this long before what is played. */
  readonly leadMs?: number;
  /** Where "the middle" is: while this message's calls run, and this long after they began. */
  readonly middle: { readonly message: number; readonly afterMs?: number };
}

const run = (description: string, ms = 900, out = "ok", command = "pnpm test"): Call => ({ name: "bash", args: { command, description }, ms, out });
const read = (path: string, ms = 350): Call => ({ name: "read", args: { path }, ms, out: "export const a = 1;\n".repeat(12) });
const edit = (path: string): Call => ({ name: "edit", args: { path, oldText: "a", newText: "b" }, ms: 400, out: "Edited" });
const grep = (pattern: string): Call => ({ name: "grep", args: { pattern, path: "src" }, ms: 400, out: "src/trips.ts:12\nsrc/map.ts:80" });
const exa = (query: string): Call => ({ name: "mcp__exa__web_search_exa", args: { query }, ms: 1400, out: "5 results" });

const THOUGHT =
  "The export draws every page before the map tiles are there, so the pictures come out blank. I should check whether " +
  "`renderTrip` waits for them, and what Safari does differently.\n\n- It may be the order of the calls.\n- Or the size of the canvas.";

function usual(l: Say): Message[] {
  return [
    {
      think: THOUGHT,
      say: l("First the notes, the export and the tests around it.", "先看项目笔记、导出模块和相关测试。"),
      calls: [run(l("Read the project notes and the test script", "读项目笔记和测试脚本"), 700)],
    },
    { calls: [run(l("Look at the four failing tests", "看四条失败的测试源码"), 800), read("src/export/pdf.ts"), read("src/export/tiles.ts")] },
    { think: "The log should say which page is blank.", calls: [run(l("Download the logs of both failed runs", "下载两次失败运行的日志"), 1300)] },
    { calls: [grep("waitForTiles")] },
    { calls: [run(l("Compare the two runs page by page", "逐页对比两次导出的结果"), 1100)] },
    { calls: [run(l("Write a small script that exports one trip", "写一个只导出一趟行程的小脚本"), 800)] },
    {
      think: "The build takes a while. Meanwhile the app code can be read.",
      calls: [
        {
          name: "start_job",
          args: { command: "pnpm build", description: l("Build and export the longest trip", "构建并导出最长的行程") },
          ms: 300,
          out: "job-1",
        },
      ],
    },
    {
      say: l(
        "While that builds I’ll read how the map is drawn, and look up how others wait for tiles before printing.",
        "构建的同时，先看地图是怎么画的，再查别人打印前怎样等图块加载完。",
      ),
      calls: [read("src/map/render.ts"), read("src/map/tiles.ts"), read("src/map/legend.ts")],
    },
    { calls: [exa("wait for map tiles to load before exporting a page to PDF in Safari")] },
    { think: THOUGHT, calls: [run(l("See how far the build is", "看构建进度"), 700)] },
    { calls: [run(l("Read TripSheet, MapSheet and how the draft is bound", "读 TripSheet、MapSheet 和草稿绑定的代码"), 1100)] },
    { calls: [run(l("Check whether other tests rely on the map being cached", "查其他测试有没有依赖地图缓存的写法"), 1500)] },
    { think: THOUGHT, calls: [{ name: "list_jobs", args: { wait_seconds: 240 }, ms: 2600, out: "job-1 done" }] },
    {
      say: l(
        "Safari draws the page before the tiles arrive. I’ll wait for them, for ten seconds at most.",
        "Safari 在图块到齐前就画了页面。改成等图块加载完，最多等 10 秒。",
      ),
      calls: [edit("src/export/pdf.ts")],
    },
    { calls: [edit("src/export/tiles.ts")] },
    { calls: [edit("src/export/pdf.ts")] },
    {
      say: l("Now the same four tests, then all of them.", "改好了，先跑那四条，再跑全部测试。"),
      calls: [run(l("Run the four tests", "跑那四条测试"), 1600), run(l("Check the types", "检查类型"), 2200), run(l("Check the style", "检查代码风格"), 1100)],
    },
    { think: "All four pass.", calls: [run(l("Run all tests", "跑全部测试"), 3200)] },
    { calls: [run(l("Clear away the small script", "清掉刚才写的小脚本"), 500, "ok", "rm scripts/export-one.ts")] },
  ];
}

const WORDS = [
  ["Start with what changed last week", "先看上周改了什么"],
  ["Look at the page that fails", "看出错的那一页"],
  ["List the fonts each browser takes", "列出各浏览器用到的字体"],
  ["Time the export of a long trip", "量一趟长行程的导出时间"],
  ["Compare the pictures", "对比导出的图片"],
  ["Run the unit tests", "跑单元测试"],
  ["Read the error of the last run", "看上一次运行的报错"],
] as const;

/** `count` steps, with something said before every `every`th of them (0: never). */
function many(l: Say, count: number, every: number): Message[] {
  const files = ["src/trips.ts", "src/map.ts", "src/export/pdf.ts", "src/export/page.ts", "src/share.ts"];
  return Array.from({ length: count }, (_, i) => {
    const [en, zh] = WORDS[i % WORDS.length]!;
    const calls = i % 7 === 3 ? [read(files[i % 5]!, 120)] : i % 7 === 5 ? [edit(files[i % 5]!)] : i % 11 === 6 ? [grep(`trip${i}`)] : [run(l(en, zh), 260)];
    const said = every > 0 && i % every === 0;
    return {
      ...(i % 5 === 2 ? { think: THOUGHT } : {}),
      ...(said ? { say: l(`Part ${i / every + 1}: ${en.toLowerCase()}, then fix what it shows.`, `第 ${i / every + 1} 部分：${zh}，再处理发现的问题。`) } : {}),
      calls,
    };
  });
}

export const scenes = (l: Say): readonly Scene[] => [
  {
    id: "usual",
    name: "约 20 步，说了 4 句",
    ask: l("The PDF export is blank on some pages. Find out why and fix it.", "PDF 导出有几页是空白的，查清原因并修好。"),
    messages: usual(l),
    leadMs: 96_000,
    middle: { message: 11, afterMs: 700 },
  },
  {
    id: "short",
    name: "3 步",
    ask: l("Is the export on in the settings?", "设置里打开导出了吗？"),
    messages: [
      { think: "Look at the settings first.", say: l("I’ll look at the settings.", "看一下设置。"), calls: [read("src/settings.ts")] },
      { calls: [grep("exportEnabled")] },
      { calls: [run(l("Read the saved settings", "读取已保存的设置"), 1600)] },
    ],
    middle: { message: 2, afterMs: 500 },
  },
  {
    id: "many",
    name: "150 步，说了 12 句",
    ask: l("Go through every export and fix what is wrong.", "把所有导出过一遍，有问题就修。"),
    messages: many(l, 150, 13),
    leadMs: 1_860_000,
    middle: { message: 148, afterMs: 100 },
  },
  {
    id: "silent",
    name: "40 步，没有说话",
    ask: l("Clean up the old export code.", "清理旧的导出代码。"),
    messages: many(l, 40, 0),
    leadMs: 240_000,
    middle: { message: 38, afterMs: 100 },
  },
  {
    id: "wordy",
    name: "说的话很长",
    ask: l("Which way should we go?", "你觉得该怎么改？"),
    messages: [
      { say: l("Two ways come to mind; I’ll measure both.", "想到两种改法，都量一下。"), calls: [run(l("Time the first way", "量第一种改法"), 900)] },
      { calls: [run(l("Time the second way", "量第二种改法"), 900)] },
      {
        say: l(
          "Both work, but they differ in what happens on a slow connection.\n\n- **Waiting for all tiles** is right every time, and a page with many maps takes up to ten seconds.\n- **Drawing with what is there** is quick, and leaves gray squares that people will take for a mistake.\n\nI’ll take the first and show how far it is, so that nobody thinks it hangs. The limit of ten seconds stays, since a map server that is down would otherwise hold the export for good.",
          "两种都能用，差别在网络慢的时候。\n\n- **等图块全部加载完**：结果总是对的，但地图多的页面要等，最长 10 秒。\n- **有多少画多少**：很快，但会留下灰色方块，看的人会以为出错了。\n\n我选第一种，同时显示进度，免得让人以为卡住了。10 秒的上限保留：地图服务器要是挂了，没有上限导出就永远结束不了。",
        ),
        calls: [edit("src/export/pdf.ts")],
      },
      { calls: [edit("src/export/progress.ts")] },
      { calls: [run(l("Export the longest trip and look at every page", "导出最长的行程，逐页检查"), 2400)] },
    ],
    leadMs: 40_000,
    middle: { message: 4, afterMs: 900 },
  },
  {
    id: "parallel",
    name: "几步同时进行",
    ask: l("Does the export work everywhere?", "导出在所有浏览器里都正常吗？"),
    messages: [
      { say: l("I’ll try the three browsers at once.", "三个浏览器同时试。"), calls: [read("src/export/pdf.ts")] },
      {
        calls: [
          run(l("Export in Safari and compare with the last release", "在 Safari 里导出，和上个版本对比"), 2600),
          run(l("Export in Chrome and compare with the last release", "在 Chrome 里导出，和上个版本对比"), 1700),
          run(l("Export in Firefox and compare with the last release", "在 Firefox 里导出，和上个版本对比"), 3600),
        ],
      },
      { calls: [run(l("List the differences", "列出不同之处"), 1500)] },
    ],
    leadMs: 20_000,
    middle: { message: 1, afterMs: 600 },
  },
  {
    id: "waiting",
    name: "在等后台工作",
    ask: l("Run the long test three times.", "把长时间测试连跑三遍。"),
    messages: [
      {
        say: l("It runs in the background; I’ll wait for it.", "已经在后台跑，等它结束。"),
        calls: [
          {
            name: "start_job",
            args: { command: "pnpm test:long", description: l("Run the long test three times", "长时间测试连跑三遍") },
            ms: 300,
            out: "job-2",
          },
        ],
      },
      { calls: [{ name: "list_jobs", args: { wait_seconds: 270 }, ms: 600_000, out: "job-2 done" }] },
    ],
    leadMs: 8_000,
    middle: { message: 1, afterMs: 74_000 },
  },
];

export const answer = (l: Say): string =>
  l(
    "The export no longer leaves pages blank. Safari drew them before the map tiles were there; it now waits for the tiles, for ten seconds at most.\n\nAll 214 tests pass, and I looked at every page of the longest trip.",
    "导出不会再有空白页了。原因是 Safari 在地图图块到齐前就画了页面，现在会等图块加载完，最多等 10 秒。\n\n214 条测试全部通过，最长的那趟行程也逐页看过。",
  );
