// States that take some doing to get to by hand, each by its name: `pnpm demo --scene prs`, several with `--scene prs,ask`.
// One adds its sessions and lines to the story (story.ts), which stays as it is.
//
// A new one is a few lines here. For one occasion, the same as the default export of a file anywhere, given by its path
// (`--scene ./my.ts`):
//   export default (l) => ({
//     about: "a turn that ends on a table",
//     sessions: [{ id: "scene-table", title: "Compare maps", project: "scenes", createdMinutesAgo: 2,
//       runs: "Which map service?", answers: [{ blocks: [{ text: "| A | B |\n|---|---|\n| 1 | 2 |" }] }] }],
//   });
// The project "scenes" has the files of Paperboat. `lines` is what was said before the demo starts, `runs` a message sent
// once it has, and `answers` what the model says to that and to whatever is typed afterwards (`Answer` in story.ts: one can
// wait for `pnpm demo next`, be refused first, or fill up the conversation). The commands it calls are really run.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type Block, type DemoLanguage, type DemoSession, FILES, type Line, type Story } from "./story.ts";

export interface Scene {
  /** What there is to see, for whoever asks which scenes there are. */
  readonly about: string;
  /** Their ids are `scene-<name>`, so that they are easy to find in the page and to open by a link. */
  readonly sessions?: readonly DemoSession[];
  /** Added to the end of the conversation with Gooko. */
  readonly main?: readonly Line[];
}
export type MakeScene = (l: (en: string, zh: string) => string) => Scene;

const step = (description: string, command = "true"): Block => ({ tool: "bash", input: { description, command } });

const untilFile = (name: string) => `until [ -e ${name} ]; do sleep 0.1; done`;

export const SCENES: Readonly<Record<string, MakeScene>> = {
  handback: (l) => ({
    about: "tasks report back to Gooko: one with pictures, then two together, one of them failed",
    sessions: [
      {
        id: "scene-handback",
        title: l("Draw two trip cards", "画两版行程卡片"),
        createdMinutesAgo: 30,
        lines: [
          { minutesAgo: 30, user: l("Draw two versions of the trip card.", "画两版行程卡片。") },
          {
            minutesAgo: 10,
            reply: l(
              `Both are drawn. I would take B.\n\n![Trip card A](${FILES}/trip-card-a.png)\n\n![Trip card B](${FILES}/trip-card-b.png)`,
              `两版都画好了，我建议选 B。\n\n![行程卡片 A](${FILES}/trip-card-a.png)\n\n![行程卡片 B](${FILES}/trip-card-b.png)`,
            ),
          },
        ],
      },
      {
        id: "scene-handback-together",
        title: l("Check the links", "检查链接"),
        createdMinutesAgo: 28,
        lines: [
          { minutesAgo: 28, user: l("Check every link on the website.", "检查网站上的所有链接。") },
          { minutesAgo: 5, reply: l("All 214 links work.", "214 个链接都能打开。") },
        ],
      },
      {
        id: "scene-handback-failed",
        title: l("Translate the help pages", "翻译帮助页"),
        createdMinutesAgo: 26,
        lines: [
          { minutesAgo: 26, user: l("Translate the help pages into Japanese.", "把帮助页翻译成日文。") },
          { minutesAgo: 5, reply: l("Seven of twelve pages are done. Next is", "12 页里翻完了 7 页，接下来是"), error: "529 Overloaded" },
        ],
      },
    ],
    main: [
      { minutesAgo: 9, card: "scene-handback" },
      { reply: l("The two cards are ready. B shows the next stops at a glance.", "两版卡片画好了。B 能一眼看到接下来几站。") },
      { minutesAgo: 4, card: ["scene-handback-together", "scene-handback-failed"] },
      { reply: l("The links are fine. The translation stopped after seven pages.", "链接都没问题。翻译停在第 7 页。") },
    ],
  }),

  rounds: (l) => ({
    about: "a turn that says something several times, with steps in between; `next` ends it",
    sessions: [
      {
        id: "scene-rounds",
        title: l("Speed up the start", "加快启动"),
        project: "scenes",
        createdMinutesAgo: 3,
        runs: l("The app takes three seconds to start. Find out why.", "应用启动要三秒。查一下原因。"),
        answers: [
          {
            blocks: [
              { thinking: l("Measure before guessing.", "先量再猜。") },
              { text: l("I’ll measure the start first.", "先量一下启动时间。") },
              step(l("Time a cold start", "量冷启动时间"), "sleep 1; echo 3.1 s"),
              step(l("List what loads at the start", "列出启动时加载的内容"), "ls src"),
              { tool: "read", input: { path: "src/search.ts" } },
            ],
          },
          {
            blocks: [
              {
                text: l(
                  "Every saved trip is read before the first page shows. I’ll load them after it.",
                  "首页出来之前，会先读完所有保存的行程。改成首页出来后再读。",
                ),
              },
              step(l("Find who reads the trips", "找出哪里在读行程"), 'grep -rn "trips" src'),
              step(l("Run the unit tests", "跑单元测试"), "sleep 2; echo 41 passed"),
            ],
          },
          {
            blocks: [
              { text: l("The tests pass. Now the same measurement again.", "测试通过了。再量一次。") },
              step(l("Time a cold start again", "再量一次冷启动时间"), "sleep 1; echo 0.6 s"),
              step(l("Look at the changes", "查看改动"), "git status --short"),
            ],
          },
          { held: true, blocks: [{ text: l("The app now starts in 0.6 seconds instead of 3.1.", "启动时间从 3.1 秒降到了 0.6 秒。") }] },
        ],
      },
    ],
  }),

  "long-steps": (l) => ({
    about: "steps whose names take more than one line; `next` runs another for 50 seconds",
    sessions: [
      {
        id: "scene-long-steps",
        title: l("Check the export on every browser", "在各个浏览器里检查导出"),
        project: "scenes",
        createdMinutesAgo: 3,
        runs: l("Does the export work everywhere?", "导出在所有浏览器里都正常吗？"),
        answers: [
          {
            blocks: [
              { text: l("I’ll try each browser.", "逐个浏览器试一遍。") },
              step(
                l(
                  "Run the new export test without the fix, where it should fail, then once more with it",
                  "先不带修复跑一遍新的导出测试，这时应当失败，再带上修复重新跑一遍",
                ),
                "sleep 2",
              ),
              step(l("Run the tests", "跑测试"), "sleep 1"),
              step(
                l(
                  "Compare the files that Safari, Chrome and Firefox saved with the ones from the last release, page by page, and list every difference in the fonts, the pictures and the page breaks",
                  "把 Safari、Chrome 和 Firefox 导出的文件跟上一个版本的逐页对比，列出字体、图片和分页上的每一处不同，再确认长行程的地图没有被切成两半，页码也都对得上",
                ),
              ),
            ],
          },
          {
            held: true,
            blocks: [
              step(
                l(
                  "Export the longest trip in every browser and keep a picture of each, before and after the change",
                  "在每个浏览器里导出最长的行程，并把改动前后的截图都保存下来",
                ),
                "sleep 50",
              ),
            ],
          },
          { blocks: [{ text: l("The export works in all three.", "三个浏览器里都能正常导出。") }] },
        ],
      },
    ],
  }),

  "mid-turn": (l) => ({
    about: "one turn, a `next` for each: the conversation is tidied up, the model is overloaded twice, a question is asked",
    sessions: [
      {
        id: "scene-mid-turn",
        title: l("Sort out the flaky test", "解决偶发失败的测试"),
        project: "scenes",
        createdMinutesAgo: 4,
        runs: l("The browser test fails now and then. Get to the bottom of it.", "浏览器测试偶尔会失败，查到底。"),
        answers: [
          { blocks: [{ text: l("I’ll run it a few times.", "先多跑几遍。") }, step(l("Run the browser test ten times", "把浏览器测试跑十遍"), "sleep 1")] },
          {
            held: true,
            tokens: 990_000,
            blocks: [
              { text: l("It failed twice in ten. I’ll look at those two.", "十遍里失败了两遍，看看这两遍。") },
              step(l("Read the log of the failed runs", "看失败那两遍的日志")),
            ],
          },
          { blocks: [{ text: l("Both times the page was still loading.", "两次都是页面还没加载完。") }, step(l("Find the missing wait", "找出漏掉的等待"))] },
          {
            held: true,
            refused: 2,
            blocks: [{ text: l("The test does not wait for the map.", "测试没有等地图加载完。") }, step(l("Add the wait", "补上等待"))],
          },
          {
            held: true,
            blocks: [
              { text: l("One thing is yours to decide.", "有一件事要你定。") },
              {
                tool: "ask_user",
                input: {
                  questions: [
                    {
                      header: l("Slow maps", "地图加载慢"),
                      question: l("How long should the test wait for the map?", "测试最多等地图多久？"),
                      options: [
                        { label: l("10 seconds", "10 秒"), description: l("Fails sooner when the map is broken", "地图坏了能早点发现"), recommended: true },
                        { label: l("30 seconds", "30 秒"), description: l("Safe on a slow connection", "网络慢也不会误报") },
                      ],
                    },
                  ],
                },
              },
            ],
          },
          { blocks: [{ text: l("The test waits for the map now, and passed twenty times in a row.", "测试现在会等地图加载完，连跑二十遍都通过了。") }] },
        ],
      },
    ],
  }),

  prs: (l) => ({
    about: "a task with four pull requests: one merged, two ready, one with a failed check. Merging the open ones finishes it",
    sessions: [
      {
        id: "scene-prs",
        title: l("Export trips as calendar files", "把行程导出为日历文件"),
        project: "scenes",
        branch: "alice/calendar-export",
        createdMinutesAgo: 300,
        lines: [
          { minutesAgo: 300, user: l("Let people export a trip to their calendar. Small pull requests, please.", "让用户把行程导出到日历。PR 拆小一点。") },
          {
            minutesAgo: 12,
            reply: l(
              "It is split into four pull requests. #141 is merged, #142 and #143 are ready, and #144 has a failed check.",
              "拆成了四个 PR：#141 已合并，#142 和 #143 可以合并，#144 有一项检查没过。",
            ),
          },
        ],
        changes: { "src/calendar.ts": 'export const calendarFile = (name: string) => ["BEGIN:VCALENDAR", name, "END:VCALENDAR"].join("\\n");\n' },
        commit: "feat: write a trip as a calendar file",
        prs: [
          { number: 141, state: "MERGED", checks: { "test / unit": "pass", lint: "pass" } },
          { number: 142, branch: "alice/calendar-button", title: "feat: a button for the calendar file", checks: { "test / unit": "pass", lint: "pass" } },
          { number: 143, branch: "alice/calendar-zones", title: "fix: stops keep their time zone", checks: { "test / unit": "pass", lint: "pass" } },
          {
            number: 144,
            branch: "alice/calendar-reminders",
            title: "feat: a reminder before each stop, set for the whole trip or for one stop alone",
            checks: { "test / unit": "fail", lint: "pass" },
          },
        ],
      },
    ],
  }),

  merge: (l) => ({
    about: "a task with a pull request for each thing that can hold up a merge",
    sessions: [
      {
        id: "scene-merge",
        title: l("Share a trip by link", "用链接分享行程"),
        project: "scenes",
        branch: "alice/share-link",
        createdMinutesAgo: 200,
        lines: [
          { minutesAgo: 200, user: l("Let people share a trip by link.", "让用户用链接分享行程。") },
          { minutesAgo: 9, reply: l("It is done in seven pull requests, each waiting for something else.", "拆成了七个 PR，各自还差一步。") },
        ],
        changes: { "src/share.ts": 'export const shareLink = (trip: string) => ["https://example.com/t", trip].join("/");\n' },
        commit: "feat: a link for each trip",
        prs: [
          { number: 151, checks: { "test / unit": "pass", lint: "pass" } },
          ...(
            [
              [152, "share-button", "feat: a button that copies the link", { "test / unit": "fail", lint: "pass" }, { mergeStateStatus: "UNSTABLE" }],
              [153, "share-expiry", "feat: links expire after a month", { "test / unit": "fail", lint: "pass" }, { mergeStateStatus: "BLOCKED" }],
              [154, "share-preview", "feat: a preview picture for the link", { "test / unit": "pending", lint: "pass" }, { mergeStateStatus: "UNSTABLE" }],
              [155, "share-pages", "feat: the page a link opens", { "test / unit": "pending", lint: "pass" }, { mergeStateStatus: "BLOCKED" }],
              [156, "share-review", "feat: who opened a link", { "test / unit": "pass" }, { mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" }],
              [157, "share-upstream", "fix: links in the map library", { "test / unit": "pass" }, { viewerPermission: "READ" }],
            ] as const
          ).map(([number, branch, title, checks, says]) => ({ number, branch: `alice/${branch}`, title, checks, says })),
        ],
      },
    ],
  }),

  ask: (l) => ({
    about: "a task that stopped on a card with one question. For a card of your own, copy this scene into a file",
    sessions: [
      {
        id: "scene-ask",
        title: l("Move the website", "迁移网站"),
        project: "scenes",
        createdMinutesAgo: 40,
        lines: [{ minutesAgo: 40, user: l("Move the website to the new server.", "把网站迁到新服务器。") }],
        questions: [
          {
            header: l("Time of the move", "迁移时间"),
            question: l("When should the website move?", "什么时候迁移网站？"),
            context: l("It is offline for about five minutes.", "期间网站大约五分钟打不开。"),
            facts: [
              { label: l("Visitors now", "当前访客"), value: "132" },
              { label: l("Quietest hour", "访客最少"), value: "04:00" },
            ],
            options: [
              { label: l("Tonight at four", "今晚四点"), description: l("Hardly anyone notices", "几乎没人会受影响"), recommended: true },
              { label: l("Right now", "现在就迁"), description: l("Done today, seen by some", "今天就能完成，但会影响部分访客") },
              { label: l("On Sunday", "周日"), description: l("Time to announce it first", "可以提前发公告") },
            ],
          },
        ],
      },
    ],
  }),

  jobs: (l) => ({
    about: "commands in the background that come and go: `next` starts one, then another, and a file `.first` or `.second` in the task's folder ends it",
    sessions: [
      {
        id: "scene-jobs",
        title: l("Test the search", "测试搜索"),
        project: "scenes",
        branch: "alice/search-tests",
        createdMinutesAgo: 2,
        runs: l("Run the search tests in the background.", "在后台跑一下搜索的测试。"),
        answers: [
          { held: true, blocks: [{ tool: "start_job", input: { command: untilFile(".first"), description: l("Run the unit tests", "跑单元测试") } }] },
          { held: true, blocks: [{ tool: "start_job", input: { command: untilFile(".second"), description: l("Build the app", "构建应用") } }] },
          { held: true, blocks: [{ text: l("Both are done.", "两项都跑完了。") }] },
        ],
      },
    ],
  }),

  job: (l) => ({
    about: "a turn that has ended, with one command still running in the background",
    sessions: [
      {
        id: "scene-job",
        title: l("Run the long test", "跑长时间测试"),
        project: "scenes",
        createdMinutesAgo: 2,
        runs: l("Run the long test and tell me how it went.", "跑一下长时间测试，结果告诉我。"),
        answers: [
          {
            blocks: [
              {
                tool: "start_job",
                input: { command: "sleep 86400", description: l("Run the long test three times", "长时间测试连跑三遍"), timeout_minutes: 480 },
              },
            ],
          },
          { blocks: [{ text: l("It runs in the background. I’ll tell you when it is done.", "已经在后台跑了，跑完告诉你。") }] },
        ],
      },
    ],
  }),

  secrets: (l) => ({
    about: "a task that asks for two secrets, one card after the other",
    sessions: [
      {
        id: "scene-secrets",
        title: l("Publish the website", "发布网站"),
        project: "scenes",
        createdMinutesAgo: 2,
        runs: l("Publish the website.", "发布网站。"),
        answers: [
          {
            blocks: [
              {
                tool: "request_secret",
                input: { name: "HOSTING_TOKEN", label: l("Hosting token", "托管平台令牌"), reason: l("To upload the site.", "用来上传网站。") },
              },
              {
                tool: "request_secret",
                input: { name: "DNS_TOKEN", label: l("DNS token", "DNS 令牌"), reason: l("To point the domain at it.", "用来把域名指过去。") },
              },
            ],
          },
          { blocks: [{ text: l("I’ll go on once I have both.", "拿到这两个密钥后我就继续。") }] },
        ],
      },
    ],
  }),
};

/** The names of the scenes, with what each shows. */
export const sceneList = (): string =>
  Object.entries(SCENES)
    .map(([name, make]) => `  ${name.padEnd(12)}${make((en) => en).about}`)
    .join("\n");

/** A scene by its name, or from a file by its path from `cwd`. */
async function sceneOf(name: string, cwd: string): Promise<MakeScene> {
  if (Object.hasOwn(SCENES, name)) return SCENES[name]!;
  if (!/[/.]/.test(name)) throw new Error(`there is no scene “${name}”. There are:\n${sceneList()}`);
  const { default: make } = (await import(pathToFileURL(resolve(cwd, name)).href)) as { default?: unknown };
  if (typeof make !== "function") throw new Error(`${name} has no scene as its default export (scripts/demo/scenes.ts)`);
  return make as MakeScene;
}

/** `story` with the scenes named, in the order they are named. */
export async function withScenes(story: Story, language: DemoLanguage, names: readonly string[], cwd = process.cwd()): Promise<Story> {
  const l = (en: string, zh: string) => (language === "zh-CN" ? zh : en);
  const scenes = (await Promise.all([...new Set(names)].map((name) => sceneOf(name, cwd)))).map((make) => make(l));
  return {
    ...story,
    // A project of their own: among the story's tasks the sidebar would fold them away.
    projects: [...story.projects, ...(scenes.length ? [{ id: "scenes", title: l("Scenes", "场景"), files: story.projects[0]!.files }] : [])],
    sessions: [...story.sessions, ...scenes.flatMap((scene) => scene.sessions ?? [])],
    main: [...story.main, ...scenes.flatMap((scene) => scene.main ?? [])],
  };
}
