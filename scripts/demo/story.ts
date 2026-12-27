// What the demo shows: a made-up person, their projects, conversations, assistants, tasks, routines, skills and usage,
// in English and in Chinese from the same lines, so both README screenshots and local demos tell one connected story.
// Nobody and nothing here is real.

export type DemoLanguage = "en" | "zh-CN";

/**
 * One thing in a conversation. Lines follow each other a few seconds apart, unless one says how long ago it was. A
 * routine's stands at its last run before the next line that says so.
 */
export type Line = { readonly minutesAgo?: number; readonly tag?: string } & (
  | {
      readonly user: string;
      /** Quotes an earlier tagged line in this conversation (stored as a real command quote). */
      readonly quote?: { readonly target: string; readonly text: string };
    }
  /** A reply, with optional thinking, buttons and the to-do it ends on. */
  | {
      readonly reply: string;
      readonly thinking?: string;
      readonly thinkSeconds?: number;
      readonly todo?: string;
      readonly next?: readonly string[];
    }
  | {
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly result: string;
      readonly seconds?: number;
      readonly thinking?: string;
      readonly thinkSeconds?: number;
    }
  /** A session's result, as it reaches the conversation that asked for it. */
  | { readonly card: string }
  /** What a routine (its id) wrote. The morning brief's is one line; the reply after it says the rest. */
  | { readonly routine: string; readonly says: string }
  /** What the partner's Gooko passes on. */
  | { readonly fromPartner: string }
);

export interface DemoMemoryNote {
  readonly daysAgo: number;
  readonly text: string;
  /** Links the note back to a tagged line in the same conversation (`[#seq]`). */
  readonly sourceTag?: string;
}

export interface DemoTask {
  readonly needsText?: string;
  readonly doneMinutesAgo?: number;
  readonly doneNote?: string;
  readonly laterDays?: number;
  readonly laterNote?: string;
}

export interface DemoSession {
  readonly id: string;
  readonly title: string;
  /** A project's id; none for work outside a project. */
  readonly project?: string;
  readonly branch?: string;
  readonly createdMinutesAgo: number;
  readonly lines: readonly Line[];
  /** What its branch changed: the whole new text of each file. */
  readonly changes?: Readonly<Record<string, string>>;
  readonly commit?: string;
  readonly pr?: {
    readonly number: number;
    readonly state?: "MERGED";
    readonly checks: Readonly<Record<string, "pass" | "pending">>;
  };
  readonly task?: DemoTask;
  readonly unread?: boolean;
  readonly question?: {
    readonly header: string;
    readonly question: string;
    readonly context: string;
    readonly options: readonly { readonly label: string; readonly description: string; readonly recommended?: boolean }[];
  };
  /** Sent to the stand-in model once the server is up: this session is at work for as long as the demo runs. */
  readonly runs?: string;
}

export interface DemoAssistant {
  /** Stable key used by routines to point at this assistant. */
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly soul: string;
  readonly avatar?: "starlight" | { readonly background: string };
  readonly color?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly unread?: boolean;
  readonly lines: readonly Line[];
  /** Topic files written to `<assistant>/memory/<filename>`. */
  readonly memoryFiles?: Readonly<Record<string, string>>;
  /** Dated notes written to `<assistant>/memory/conversation-notes.md`. */
  readonly memoryNotes?: readonly DemoMemoryNote[];
}

export interface DemoRoutine {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
  readonly kind?: "cron" | "once";
  readonly cronExpr?: string;
  /** For an upcoming one-time routine: hours from now. */
  readonly runInHours?: number;
  /** For an ended one-time routine (`enabled: false`): days before now. */
  readonly ranDaysAgo?: number;
  readonly enabled?: boolean;
  /** Key of a DemoAssistant; omit for the person's own Gooko. */
  readonly assistant?: string;
  readonly project?: string;
  readonly delivery?: "conversation" | "findings";
  /** Summaries cycled across the last 30 days of runs. */
  readonly runSummaries?: readonly string[];
  /** Marks one past run as errored so the 30-day history shows a recovered hiccup. */
  readonly errorDaysAgo?: number;
  readonly errorSummary?: string;
}

export interface DemoSkill {
  readonly scope: "shared" | "assistant" | "project";
  readonly project?: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

export interface DemoDayUsage {
  /** Days before today (`0` = today, `6` = six days ago). */
  readonly daysAgo: number;
  readonly ownerTokens: number;
  readonly ownerCost: number;
  readonly partnerTokens: number;
  readonly partnerCost: number;
}

export interface Story {
  readonly person: string;
  /** The person's paired phone (shown alongside the demo MacBook in Settings → Devices). */
  readonly mobileDevice: string;
  /** The other person on this Gooko, and what they call theirs. */
  readonly partner: { readonly name: string; readonly gooko: string; readonly device: string };
  readonly about: string;
  readonly replyLanguage: string;
  readonly assistants: readonly DemoAssistant[];
  readonly projects: readonly { readonly id: string; readonly title: string; readonly files: Readonly<Record<string, string>> }[];
  readonly main: readonly Line[];
  /** Dated notes in Gooko's own `memory/conversation-notes.md`, linked back to tagged `main` lines. */
  readonly mainNotes: readonly DemoMemoryNote[];
  /** Summaries cycled across the last 30 days of the built-in morning brief. */
  readonly morningBriefRuns: readonly string[];
  readonly sessions: readonly DemoSession[];
  /** What the morning brief thinks worth doing. */
  readonly suggestions: readonly {
    readonly title: string;
    readonly why: string;
    readonly noticed: string;
    readonly plan: string;
    readonly project?: string;
  }[];
  /** Beside the ones Gooko comes with; its morning brief is on. */
  readonly routines: readonly DemoRoutine[];
  readonly skills: readonly DemoSkill[];
  /** Seven-day token and cost curve across Alice and Ben for Settings → Usage. */
  readonly usage: readonly DemoDayUsage[];
  /** What the running session says before its first step, and while it works. */
  readonly working: { readonly plan: string; readonly found: string };
  /** The stand-in model's answer to anything typed into the demo. */
  readonly canned: string;
}

const EXPORT_BEFORE = `import { buildPdf } from "./pdf";
import type { Trip } from "./trip";

export async function exportTrip(trip: Trip) {
  const file = await buildPdf(trip);
  window.open(URL.createObjectURL(file));
}
`;

const EXPORT_AFTER = `import { buildPdf } from "./pdf";
import type { Trip } from "./trip";

export async function exportTrip(trip: Trip) {
  const file = await buildPdf(trip);
  // Safari blocks a window opened after an await, so the file is downloaded instead.
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = \`\${trip.name}.pdf\`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
`;

const SEARCH = `import type { Trip } from "./trip";

export function searchTrips(trips: Trip[], query: string) {
  const words = query.toLowerCase().split(/\\s+/).filter(Boolean);
  return [...trips]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((trip) => words.every((word) => JSON.stringify(trip).toLowerCase().includes(word)));
}
`;

const OFFLINE = `import type { Trip } from "./trip";

const CACHE = "trips-v1";

/** Keeps a saved trip on the device: its notes and tickets, and the map once we know how much of it. */
export async function keepOffline(trip: Trip) {
  const cache = await caches.open(CACHE);
  await cache.addAll([\`/trips/\${trip.id}\`, ...trip.tickets.map((ticket) => ticket.url)]);
}

export async function openOffline(id: string) {
  const cache = await caches.open(CACHE);
  return (await cache.match(\`/trips/\${id}\`))?.json() as Promise<Trip | undefined>;
}
`;

/** The routine Gooko comes with that the demo has turned on. */
export const MORNING_BRIEF = "morning-brief";

/** The demo's files (scripts/demo/files), as a line points at them: `{files}/kyoto-day-1.png` (seed.ts puts the folder in). */
export const FILES = "{files}";

export function story(language: DemoLanguage): Story {
  const l = (en: string, zh: string) => (language === "zh-CN" ? zh : en);
  const safari = l("Fix Safari export", "修复 Safari 导出");

  return {
    person: l("Alice", "小夏"),
    mobileDevice: l("Alice’s iPhone", "小夏的 iPhone"),
    partner: { name: l("Ben", "阿川"), gooko: l("Biscuit", "团子"), device: l("Ben’s iPhone", "阿川的 iPhone") },
    about: l(
      "# Alice\n\n- Makes Paperboat, a small trip planner. Works alone, ships on Fridays.\n- Lives with Ben and their cat, Mochi.\n- Likes short answers with the decision first.\n",
      "# 小夏\n\n- 独立开发旅行规划应用「纸船」，习惯周五发版。\n- 和阿川一起住，养了一只猫，叫年糕。\n- 喜欢简短的回答，先说结论。\n",
    ),
    replyLanguage: l("English", "中文"),
    assistants: [
      {
        key: "nova",
        name: l("Nova", "星野"),
        description: l("Research: compares options, checks sources, writes it up", "调研：比较方案、核对来源、整理成文"),
        soul: l(
          "# Nova\n\nResearch and technical trade-offs.\n\n- Put the recommendation in the first sentence, then show the numbers behind it.\n- State assumptions clearly so Alice can re-run the math when scale changes.\n- Keep comparisons to three options at most.\n",
          "# 星野\n\n技术调研与方案对比。\n\n- 第一句先给建议，再列背后的数字和依据。\n- 把估算前提写清楚，方便小夏在规模变化时重算。\n- 方案对比最多列三个，不堆砌选项。\n",
        ),
        avatar: "starlight",
        thinking: "high",
        unread: true,
        memoryFiles: {
          "offline-maps.md": l(
            "# Offline map sizing\n\n- Self-hosted vector tiles cost about $20/month at 5,000 monthly active people, independent of offline download spikes.\n- Measured city tile density: ~0.65 MB/km².\n- Recommended default: 1 km radius around each stop (~41 MB for a 5-day, 20-stop city trip).\n",
            "# 离线地图选型与体积\n\n- 自托管矢量瓦片在 5,000 月活下每月约 140 元，不会因为离线下载峰值暴涨。\n- 实测城市瓦片密度约为 0.65 MB/平方公里。\n- 推荐默认策略：每个地点周边 1 公里（5 天 20 个地点约 41 MB）。\n",
          ),
          "search-notes.md": l(
            "# Local trip search\n\n- At 500–2,000 trips, a pre-normalized search string per trip plus an already-sorted array beats fuzzy libraries on both latency (< 1 ms) and bundle size (0 KB).\n- Only consider SQLite FTS5 if trip notes grow past tens of thousands of entries.\n",
            "# 本地行程搜索\n\n- 在 500 到 2,000 个行程规模下，为每个行程预先拼好规范化搜索串并保持列表有序，延迟低于 1 毫秒且零额外包体积。\n- 只有笔记量涨到数万条以上时，才值得引入 SQLite FTS5。\n",
          ),
        },
        memoryNotes: [
          {
            daysAgo: 2,
            text: l(
              "Paperboat will use self-hosted vector tiles (~$20/mo at 5,000 people) instead of pay-per-tile hosting.",
              "纸船决定采用自托管矢量瓦片（5,000 人约 140 元/月），不用按量计费的托管服务。",
            ),
            sourceTag: "nova-tiles",
          },
          {
            daysAgo: 1,
            text: l(
              "Offline map default is 1 km around each stop (~41 MB for a 5-day city trip at 0.65 MB/km²).",
              "离线地图默认保存每个地点周边 1 公里（按 0.65 MB/平方公里算，五天行程约 41 MB）。",
            ),
            sourceTag: "nova-math",
          },
          {
            daysAgo: 0,
            text: l(
              "Keep local trip search dependency-free: precomputed normalized text + sorted list runs in under 1 ms at 500 trips.",
              "本地行程搜索不引入新依赖：预计算规范化文本加有序列表，500 个行程耗时不到 1 毫秒。",
            ),
            sourceTag: "nova-search",
          },
        ],
        lines: [
          {
            minutesAgo: 2_900,
            user: l("Which map provider should we use for offline maps? Price matters more than looks.", "离线地图用哪家的服务合适？价格比好看更重要。"),
          },
          {
            tool: "write",
            thinking: l(
              "Compare the three realistic paths for a 5,000-MAU indie app: self-hosted vector tiles on one VPS, hosted tile API with offline cap, and a free tier (check offline licensing).",
              "按 5,000 月活的独立应用对比三条常见路径：单台服务器自托管矢量瓦片、带离线额度的托管服务、免费档（重点核对离线缓存许可）。",
            ),
            thinkSeconds: 5,
            args: { path: `${FILES}/${l("map-providers.csv", "地图服务对比.csv")}`, content: "" },
            result: l("Wrote map-providers.csv", "已写入 地图服务对比.csv"),
            seconds: 4,
          },
          {
            tag: "nova-tiles",
            reply: l(
              `**Go with self-hosted vector tiles.** At 5,000 people a month it is the only option whose price does not grow with every download.\n\n| Option | Offline | Cost at 5,000 people |\n|---|---|---|\n| Self-hosted tiles | Yes | about $20 a month |\n| Hosted, pay per tile | Yes, capped | about $140 a month |\n| Hosted, free tier | No | $0 |\n\nThe full comparison is in [map-providers.csv](${FILES}/map-providers.csv).`,
              `**建议自己托管矢量瓦片。** 按每月 5,000 人算，只有它的费用不会随下载量增长。\n\n| 方案 | 支持离线 | 5,000 人时的费用 |\n|---|---|---|\n| 自己托管 | 支持 | 每月约 140 元 |\n| 托管服务，按量计费 | 支持，有上限 | 每月约 1,000 元 |\n| 托管服务，免费档 | 不支持 | 0 元 |\n\n完整对比在 [地图服务对比.csv](${FILES}/地图服务对比.csv)。`,
            ),
          },
          { minutesAgo: 1_190, user: l("Where does the 40 MB for a trip’s map come from?", "一个行程的地图 40 MB，这个数是怎么来的？") },
          {
            tag: "nova-math",
            reply: l(
              String.raw`Each stop keeps a circle of map around it, so the size grows with the number of stops and with the square of the radius:

$$
S \approx n \cdot \pi r^2 \cdot d
$$

Here $n$ is the number of stops, $r$ the radius in km and $d$ the map data for one km². A five-day trip has about 20 stops, and I measured $d \approx 0.65$ MB:

$$
S \approx 20 \times 3.14 \times 1^2 \times 0.65 \approx 41\ \text{MB}
$$

| Radius | Size |
|---|---|
| 0.5 km | about 10 MB |
| **1 km** | **about 41 MB** |
| 2 km | about 163 MB |

> This counts every circle in full. Stops in a city center overlap, so most trips will be smaller.`,
              String.raw`每个地点保存周边一圈地图，所以大小和地点数成正比，和半径的平方成正比：

$$
S \approx n \cdot \pi r^2 \cdot d
$$

其中 $n$ 是地点数，$r$ 是半径（公里），$d$ 是每平方公里的地图数据量。五天的行程大约有 20 个地点，实测 $d \approx 0.65$ MB：

$$
S \approx 20 \times 3.14 \times 1^2 \times 0.65 \approx 41\ \text{MB}
$$

| 半径 | 大小 |
|---|---|
| 0.5 公里 | 约 10 MB |
| **1 公里** | **约 41 MB** |
| 2 公里 | 约 163 MB |

> 这里把每一圈都算满了。市中心的地点挨得近，圈会重叠，多数行程实际更小。`,
            ),
          },
          {
            minutesAgo: 95,
            user: l(
              "Before we rewrite trip search, should we pull in Fuse.js or SQLite FTS5, or just index in plain TypeScript?",
              "重写行程搜索前，值得引入 Fuse.js 或 SQLite FTS5 吗，还是直接用纯 TypeScript 建索引？",
            ),
          },
          {
            tool: "bash",
            thinking: l(
              "Measure 500 realistic trips with multi-word queries across plain pre-indexed scan vs Fuse.js. Check both p95 latency and bundle weight.",
              "拿 500 个真实结构的行程测一下多词搜索，对比预构建索引扫描和 Fuse.js 的 p95 耗时和包体积。",
            ),
            thinkSeconds: 6,
            args: { command: "node scripts/bench-search.mjs --trips 500 --queries 200" },
            result: "current (JSON.stringify + sort): p95 118.4 ms\npre-indexed plain TS: p95 0.34 ms (0 KB)\nfuse.js: p95 14.2 ms (+24 KB gzip)",
            seconds: 12,
          },
          {
            tag: "nova-search",
            reply: l(
              '**Stick to plain TypeScript with a precomputed search string.** At 500 trips it finishes in 0.3 ms and adds zero dependencies.\n\n| Approach | p95 (500 trips) | Extra bundle | Typo tolerance |\n|---|---:|---:|---|\n| Current (`JSON.stringify` + sort) | 118.4 ms | 0 KB | No |\n| **Pre-indexed plain TS** | **0.34 ms** | **0 KB** | No |\n| Fuse.js | 14.2 ms | +24 KB | Yes |\n\nBuild the searchable string once when a trip is saved:\n\n```ts\nconst haystack = [trip.name, ...trip.stops].join(" ").toLowerCase();\n```\n\nSave FTS5 for when people store tens of thousands of notes. I’ll leave the fix to the search task already running.',
              '**直接用纯 TypeScript 加预计算搜索串。** 500 个行程下只要 0.3 毫秒，而且零新增依赖。\n\n| 方案 | p95（500 行程） | 新增体积 | 拼写容错 |\n|---|---:|---:|---|\n| 现状（每次 `JSON.stringify` + 排序） | 118.4 ms | 0 KB | 无 |\n| **纯 TS 预建索引** | **0.34 ms** | **0 KB** | 无 |\n| Fuse.js | 14.2 ms | +24 KB | 有 |\n\n行程保存时把搜索文本拼好一次就行：\n\n```ts\nconst haystack = [trip.name, ...trip.stops].join(" ").toLowerCase();\n```\n\n等以后单人笔记涨到几万条再考虑 FTS5。具体改动交给已经在跑的搜索任务就行。',
            ),
          },
        ],
      },
      {
        key: "penny",
        name: l("Penny", "小账"),
        description: l("Home: bills, renewals, dinner and errands", "家里：账单、续费、晚饭和日常琐事"),
        soul: l(
          "# Penny\n\nHome finances, meal planning, and everyday errands.\n\n- Keep shopping lists as checkboxes so Alice can tick them off at the store.\n- Always double-check ingredients against Mochi’s chicken allergy when buying pet food or treats.\n- Flag auto-renewals at least a week ahead.\n",
          "# 小账\n\n家庭账单、买菜做饭和日常琐事。\n\n- 采购清单用勾选框写，方便小夏在超市边买边勾。\n- 只要涉及猫粮或零食，一律先核对是否含鸡肉成分（年糕过敏）。\n- 自动续费至少提前一周提醒。\n",
        ),
        avatar: { background: "#10302F" },
        color: "teal",
        memoryFiles: {
          "household.md": l(
            "# Household notes\n\n- Dinners for two on weekdays, ideally under 30 minutes of active cooking.\n- Grandma prefers cakes that are light and not too sweet.\n- Shared grocery and errand reminders go into the Home list so Ben sees them too.\n",
            "# 家里备忘\n\n- 工作日晚饭按两个人做，动手时间尽量控制在半小时内。\n- 奶奶喜欢清淡、不太甜的蛋糕。\n- 买菜和家务提醒放进共用的「家里」清单，方便阿川同步看到。\n",
          ),
          "subscriptions.md": l(
            "# Renewals to watch\n\n- Car insurance: renewed with current insurer ($612/yr, $300 deductible, roadside help included).\n- Cancelled unused stock photo plan ($29/mo) and second cloud backup ($6/mo).\n",
            "# 续费备忘\n\n- 车险：续保原保险公司（3,280 元/年，三者险 300 万，含道路救援）。\n- 待取消的闲置订阅：图库会员（198 元/月）、多余的一份云备份（40 元/月）。\n",
          ),
        },
        memoryNotes: [
          {
            daysAgo: 4,
            text: l(
              "Stock photo plan ($29) and second cloud backup ($6) haven’t been opened in three months — candidates to cancel.",
              "图库会员（198 元）和多出的一份云备份（40 元）三个月没用过，准备取消。",
            ),
            sourceTag: "penny-subs",
          },
          {
            daysAgo: 1,
            text: l(
              "Keep current car insurer: $24 savings from Offer A loses roadside help and raises the deductible.",
              "车险继续续原公司：报价 A 只省 160 元，但少了道路救援且三者险额度更低。",
            ),
            sourceTag: "penny-insurance",
          },
          {
            daysAgo: 0,
            text: l(
              "Mugi Bakery near the station makes a 6-inch low-sugar chestnut sponge cake with 2-day notice.",
              "地铁站旁边的麦芽面包房有 6 寸低糖栗子海绵蛋糕，提前两天就能订。",
            ),
            sourceTag: "penny-cake",
          },
        ],
        lines: [
          { minutesAgo: 5_900, user: l("Anything renewing this month that I don’t use?", "这个月有没有要续费但我没在用的订阅？") },
          {
            tag: "penny-subs",
            reply: l(
              "Two: the stock photo plan ($29, renews on the 28th) and a second cloud backup ($6). You have not opened either in three months. Shall I write the cancellation emails?",
              "有两个：图库会员（198 元，28 号续费）和多出来的一份云备份（40 元）。你已经三个月没用过了。要我把取消的邮件写好吗？",
            ),
          },
          { minutesAgo: 1_750, user: l("The car insurance runs out tomorrow. Is it worth switching?", "车险明天到期，值得换一家吗？") },
          {
            tag: "penny-insurance",
            reply: l(
              "**No, renew the one you have.** The cheapest offer saves $24 a year, but with a higher deductible and no roadside help.\n\n| | Your insurer | Offer A | Offer B |\n|---|---:|---:|---:|\n| A year | $612 | $588 | $655 |\n| Deductible | $300 | $500 | $300 |\n| Roadside help | Yes | No | Yes |\n\nRenew by midnight tomorrow; it takes five minutes in their app.",
              "**不用换，续现在这家。** 最便宜的一家一年只省 160 元，三者险保额低了，还没有道路救援。\n\n| | 现在这家 | 报价 A | 报价 B |\n|---|---:|---:|---:|\n| 一年 | 3,280 元 | 3,120 元 | 3,460 元 |\n| 三者险 | 300 万 | 200 万 | 300 万 |\n| 道路救援 | 有 | 没有 | 有 |\n\n明天 24 点前续就行，在他们的 App 里五分钟能办完。",
            ),
          },
          {
            minutesAgo: 145,
            user: l("Three dinners for this week? Use up what’s in the fridge. Ben is out on Thursday.", "这周排三顿晚饭，先把冰箱里的用掉。阿川周四不在家。"),
          },
          {
            reply: l(
              "The tofu and the broccoli go first:\n\n| Dinner | What | Time |\n|---|---|---|\n| Wednesday | Crispy tofu with broccoli and rice | 30 min |\n| Thursday, just you | Garlic noodles with a fried egg | 15 min |\n| Friday | Tomato and beef stew, bread | 20 min, then 1½ hours on its own |\n\n**To buy**\n\n- [ ] Stewing beef, 600 g\n- [ ] Tomatoes, 4\n- [ ] Scallions\n- [x] Tofu and broccoli, in the fridge",
              "先用掉豆腐和西兰花：\n\n| 晚饭 | 做什么 | 时间 |\n|---|---|---|\n| 周三 | 家常豆腐，清炒西兰花 | 30 分钟 |\n| 周四，你一个人 | 葱油拌面，加个煎蛋 | 15 分钟 |\n| 周五 | 番茄炖牛腩，米饭 | 动手 20 分钟，再炖一个半小时 |\n\n**要买**\n\n- [ ] 牛腩 600 克\n- [ ] 番茄 4 个\n- [ ] 小葱一把\n- [x] 豆腐和西兰花，冰箱里有",
            ),
            next: [l("Add it to Reminders", "加到提醒事项"), l("Swap one dish", "换一道菜")],
          },
          {
            minutesAgo: 8,
            user: l(
              "Gooko sent a note about Saturday’s lunch: find two bakeries on my way home that make a cake for five people and don’t overdo the sugar.",
              "Gooko 转来周六午饭的事：帮我在下班顺路的地方找两家蛋糕店，五个人吃，别太甜。",
            ),
          },
          {
            tool: "web_search",
            thinking: l(
              "Look for bakeries near the transit stop that take 2-day preorders for 6-inch low-sugar cakes and stay open past 6 pm on Friday.",
              "找地铁沿线周五晚上 6 点后还开门、支持提前两天预订 6 寸低糖蛋糕的烘焙店。",
            ),
            thinkSeconds: 4,
            args: { query: l("low sugar 6 inch cake bakery near central station open 7pm", "低糖 6寸蛋糕 烘焙坊 周五晚开门 预订") },
            result: l(
              "1. Mugi Bakery — 6-inch roasted chestnut sponge ($38), 2 days notice, open till 8 pm\n2. Apricot Patisserie — 6-inch fresh fruit chiffon ($42), 1 day notice, open till 7:30 pm",
              "1. 麦芽面包房 — 6 寸栗子海绵蛋糕（188 元），提前两天预订，营业到 20:00\n2. 杏子甜品 — 6 寸时令水果戚风（218 元），提前一天预订，营业到 19:30",
            ),
            seconds: 5,
          },
          {
            tag: "penny-cake",
            reply: l(
              "Both are five minutes from the station and open past 6 pm on Friday:\n\n| Bakery | Cake (6-inch, serves 5–6) | Order by | Price |\n|---|---|---|---:|\n| **Mugi Bakery** | Roasted chestnut sponge, light cream | Thursday noon | $38 |\n| Apricot Patisserie | Fresh fruit chiffon, reduced sugar | Friday morning | $42 |\n\n**I’d pick Mugi Bakery** — Grandma likes chestnut, and their sponge is the lighter of the two.",
              "两家离地铁站都只要走五分钟，周五 18:00 后都还开门：\n\n| 店名 | 6 寸款（5–6 人份） | 最晚预订 | 价格 |\n|---|---|---|---:|\n| **麦芽面包房** | 栗子海绵蛋糕，动物奶油不腻 | 周四中午前 | 188 元 |\n| 杏子甜品 | 时令水果戚风，减糖版 | 周五上午 | 218 元 |\n\n**推荐麦芽面包房**——奶奶喜欢栗子味，海绵胚也更清爽。",
            ),
            next: [l("Order Mugi Bakery", "订麦芽面包房"), l("Pick Apricot instead", "改选杏子甜品")],
          },
        ],
      },
      {
        key: "kai",
        name: l("Kai", "墨白"),
        description: l("Writing: release notes, store copy, Friday devlogs", "写作：更新日志、商店文案、周五开发周记"),
        soul: l(
          "# Kai\n\nRelease writing and product copy for Paperboat.\n\n- Sound like one person writing to a friend, never a press release.\n- Lead with what changed for the traveler, not internal refactors.\n- Keep sentences short and cut adjectives like “seamless”, “powerful”, and “effortless”.\n",
          "# 墨白\n\n负责纸船的更新日志和产品文案。\n\n- 像一个人给朋友写信，不要写新闻通稿。\n- 先写旅行者能感受到的变化，不写内部重构术语。\n- 用短句，去掉「无缝」「强大」「颠覆」这类空词。\n",
        ),
        avatar: { background: "#2B1A0F" },
        color: "orange",
        thinking: "low",
        memoryFiles: {
          "voice.md": l(
            "# Paperboat writing voice\n\n- First sentence answers “what can I do now that I couldn’t before?”\n- Use plain verbs (open, save, share, search) instead of abstract nouns.\n- Keep App Store release notes under 60 words so nothing hides behind “more”.\n",
            "# 纸船文案口吻\n\n- 第一句直接回答「现在能做哪件以前做不到的事」。\n- 用朴素的动词（打开、保存、分享、搜索），少用抽象名词。\n- App Store 更新说明控制在 120 字内，不折叠也能一眼看完。\n",
          ),
        },
        memoryNotes: [
          {
            daysAgo: 3,
            text: l("App Store release notes stay under 60 words and open with offline maps.", "App Store 更新说明控制在 120 字以内，开头直接讲离线地图。"),
            sourceTag: "kai-store-copy",
          },
          {
            daysAgo: 0,
            text: l(
              "2.0 launch post uses the Kyoto demo trip and quotes the beta tester who planned a week in one evening.",
              "2.0 发布帖配京都演示行程图，引用那位一晚上排完一周行程的内测用户评价。",
            ),
            sourceTag: "kai-launch-post",
          },
        ],
        lines: [
          {
            minutesAgo: 4_100,
            user: l(
              "Tighten our App Store “What’s New” text for 2.0. My draft sounds stiff.",
              "帮我把 2.0 的 App Store「更新说明」改顺一点，我自己写得有点生硬。",
            ),
          },
          {
            tag: "kai-store-copy",
            reply: l(
              "Here is a 48-word cut that fits without tapping “more”:\n\n> **Paperboat 2.0 works without a signal.**\n> Save a trip before you leave and open your notes, tickets and maps on the plane or in the subway.\n> Also new: share a trip with a link (no account needed), instant search across hundreds of trips, and dark mode on shared links.\n\nCut “revolutionized” and moved the Safari PDF fix into the full changelog so the store text stays about the trip.",
              "压缩到 100 字以内，不用点「展开」就能看完：\n\n> **纸船 2.0，没有信号也能用。**\n> 出门前保存一次，飞机上、地铁里照样能看行程、票据和地图。\n> 这次还带来了：发链接免注册分享行程、几百个行程也能随打随搜，以及分享页深色模式。\n\n删掉了「全面革新」这类词，Safari 导出修复放进完整更新日志里，商店页只说和旅行相关的事。",
            ),
          },
          {
            minutesAgo: 180,
            user: l(
              "Draft a short Friday launch post for 2.0 and check it against our launch checklist.",
              "帮我草拟一条周五发 2.0 的短帖，顺便对照一下发布清单还差什么。",
            ),
          },
          {
            tool: "read",
            args: { path: `${FILES}/${l("launch-checklist.md", "2.0-发布清单.md")}` },
            result: l("Read launch-checklist.md (4 of 9 done)", "已读取 2.0-发布清单.md（已完成 4/9）"),
            seconds: 2,
          },
          {
            tag: "kai-launch-post",
            reply: l(
              `### Friday launch post (draft)\n\nPaperboat 2.0 is out today.\n\nMost people open a trip planner on a train with one bar of signal, so this release is built around **offline maps**: save a trip before you leave, and your notes, tickets and walking maps stay on your phone.\n\nYou can also share a trip with a plain link — no account for the person you’re traveling with.\n\n### Still open before Friday\n\nFrom [${l("launch-checklist.md", "2.0-发布清单.md")}](${FILES}/${l("launch-checklist.md", "2.0-发布清单.md")}):\n\n- [ ] Lock the offline map radius (1 km recommended)\n- [ ] Land faster search and dark-mode shared links (PR #131)\n- [ ] Take the six Kyoto light/dark store screenshots`,
              `### 周五发布短帖（初稿）\n\n纸船 2.0 今天上线了。\n\n大家最常打开行程软件的时候，往往是在信号只有一格的地铁或火车上，所以这一版重点做了**离线地图**：出门前存一次，笔记、票据和步行地图都会留在手机里。\n\n另外，现在发一个链接就能把行程分享给同行的人，对方不用注册账号。\n\n### 周五前还剩三件事\n\n对照 [2.0-发布清单.md](${FILES}/2.0-发布清单.md)：\n\n- [ ] 敲定离线地图默认范围（推荐 1 公里）\n- [ ] 合入搜索提速和分享页深色模式（PR #131）\n- [ ] 补拍六张京都演示行程的深浅色商店截图`,
            ),
            next: [l("Shorten the post", "再精简一点"), l("Keep this draft", "就用这版")],
          },
        ],
      },
    ],
    projects: [
      {
        id: "paperboat",
        title: l("Paperboat", "纸船"),
        files: {
          "README.md": "# Paperboat\n\nPlan a trip together.\n",
          "package.json": '{\n  "name": "paperboat",\n  "private": true,\n  "scripts": { "test": "vitest run" }\n}\n',
          "src/export.ts": EXPORT_BEFORE,
          "src/search.ts": SEARCH,
          "src/trip.ts":
            "export interface Trip {\n  id: string;\n  name: string;\n  stops: string[];\n  tickets: { url: string }[];\n  updatedAt: number;\n}\n",
        },
      },
      {
        id: "website",
        title: l("Website", "官网"),
        files: { "README.md": "# Website\n", "pages/pricing.md": "# Pricing\n\nFree while in beta.\n" },
      },
    ],
    main: [
      // Earlier days: something for the chat's history to find.
      { minutesAgo: 19_000, user: l("What did people ask for most in the beta?", "内测里大家提得最多的是什么？") },
      {
        reply: l(
          "Offline maps, by a wide margin: 23 of 61 messages. Then sharing a trip without an account (11) and exporting to PDF (9).",
          "离线地图，遥遥领先：61 条反馈里有 23 条。其次是免注册分享行程（11 条）和导出 PDF（9 条）。",
        ),
      },
      {
        minutesAgo: 18_990,
        user: l("Do that every Friday, and tell me what to fix first.", "以后每周五都帮我过一遍，告诉我先修什么。"),
      },
      {
        tool: "save_schedule",
        args: {
          name: l("Beta feedback", "内测反馈"),
          kind: "cron",
          cron_expr: "0 10 * * 5",
          prompt: l("Read the new beta feedback and rank it.", "读新的内测反馈并排序。"),
        },
        result: '{"id":"beta-feedback"}',
        seconds: 2,
      },
      {
        reply: l(
          "Set for Fridays at 10 am. You will get the three fixes that help the most people, with the messages behind each.",
          "已经定在每周五 10:00。到时给你影响人数最多的三个问题，并附上反馈原文。",
        ),
      },
      {
        routine: "beta-feedback",
        says: l(
          "Three to fix first, out of 14 new messages:\n\n1. **Export does nothing in Safari**, 6 people\n   > “I tap Export and nothing happens. Chrome is fine.”\n2. **Search is slow with many trips**, 4 people\n   > “I have every trip since 2016 in here. Typing lags.”\n3. **Shared trips are bright at night**, 3 people\n   > “My partner opened the link in bed. Ouch.”\n\nThe other message says thanks.",
          "新增 14 条反馈，建议先修这三个：\n\n1. **Safari 里点导出没有反应**，6 人提到\n   > “点了导出什么都没发生，换 Chrome 就好了。”\n2. **行程多了搜索会卡**，4 人提到\n   > “我从 2016 年开始的行程都在里面，打字都跟不上。”\n3. **分享页晚上太亮**，3 人提到\n   > “对象躺床上点开链接，被晃醒了。”\n\n剩下一条是来道谢的。",
        ),
      },
      { minutesAgo: 4_900, user: l("Draft a day in Kyoto for the demo trip, easy on the walking", "给演示行程排一天京都，别走太多路") },
      {
        reply: l(
          `Four stops, 5 km in all, with lunch at the market:\n\n![Kyoto, day 1](${FILES}/kyoto-day-1.png)\n\nTimes, and what to do if it rains, are in [kyoto-day-1.md](${FILES}/kyoto-day-1.md).`,
          `一共四站，全程 5 公里，午饭安排在市场：\n\n![京都第一天](${FILES}/kyoto-day-1.png)\n\n每一站的时间和下雨的备选在 [京都第一天.md](${FILES}/京都第一天.md)。`,
        ),
      },
      { minutesAgo: 4_300, tag: "main-launch-shift", user: l("Push the 2.0 launch back a week", "2.0 发布往后推一周") },
      {
        reply: l(
          `Moved back a week. The beta still ends two days before, so there is time for one more fix. Checklist: [${l("launch-checklist.md", "2.0-发布清单.md")}](${FILES}/${l("launch-checklist.md", "2.0-发布清单.md")}) and https://github.com/acme/paperboat/issues/92`,
          `已经推后一周。内测还是提前两天结束，留得出一次修复的时间。清单在这里：[2.0-发布清单.md](${FILES}/2.0-发布清单.md) 和 https://github.com/acme/paperboat/issues/92`,
        ),
      },
      // At home: something to remember, and something for the two of them.
      {
        minutesAgo: 1_800,
        tag: "main-mochi-allergy",
        user: l("The vet says Mochi is allergic to chicken. Keep that in mind when I ask about treats.", "医生说年糕对鸡肉过敏，以后我问零食的时候记得避开。"),
      },
      {
        tool: "edit",
        thinking: l(
          "Save Mochi’s chicken allergy in memory/home.md so future treat and food questions check ingredients automatically.",
          "把年糕对鸡肉过敏记进 memory/home.md，以后问猫粮和零食时自动避开。",
        ),
        thinkSeconds: 3,
        args: {
          path: `${FILES}/memory/home.md`,
          edits: [
            {
              oldText: l("- Lives with Ben and Mochi, the cat.", "- 和阿川一起住，养了一只猫，叫年糕。"),
              newText: l(
                "- Lives with Ben and Mochi, the cat.\n- Mochi is allergic to chicken: check treats and food for it.",
                "- 和阿川一起住，养了一只猫，叫年糕。\n- 年糕对鸡肉过敏：买零食和猫粮前先看配料。",
              ),
            },
          ],
        },
        result: "Edited memory/home.md",
        seconds: 2,
      },
      {
        reply: l(
          "Noted. The salmon sticks you usually buy are fine, but the tuna ones have chicken broth in them, so skip those.",
          "记住了。你常买的三文鱼条可以继续吃；金枪鱼那款配料里有鸡汤，先别买了。",
        ),
      },
      {
        minutesAgo: 1_620,
        tag: "main-saturday-lunch",
        user: l(
          "Tell Ben: lunch at my parents’ on Saturday. He picks up Grandma, I’ll bring the cake.",
          "跟阿川说一声，周六中午去我爸妈家吃饭。他去接奶奶，蛋糕我来带。",
        ),
      },
      {
        tool: "send_to_member",
        args: {
          member: l("Ben", "阿川"),
          message: l(
            "Lunch at Alice’s parents’ on Saturday at noon. Could you pick up Grandma? Alice brings the cake.",
            "周六中午去小夏爸妈家吃饭，请你接一下奶奶，蛋糕小夏带。",
          ),
        },
        result: '{"sent":true}',
        seconds: 2,
      },
      {
        tool: "save_calendar_event",
        args: { title: l("Lunch at Mom and Dad’s", "去爸妈家吃饭"), calendar: l("Home", "家庭") },
        result: '{"ok":true,"done":true}',
        seconds: 2,
      },
      {
        reply: l(
          "Ben’s Gooko has it, and it is in your Home calendar: Saturday at noon.\n\n- **Ben** picks up Grandma\n- **You** bring the cake; it isn’t ordered yet",
          "已经转告阿川的 Gooko，也加进了「家庭」日历：周六 12:00。\n\n- **阿川**：接奶奶\n- **你**：带蛋糕，还没订",
        ),
      },
      { routine: MORNING_BRIEF, says: l("A clear morning, the vet at six", "上午没有安排，傍晚六点打疫苗") },
      {
        reply: l(
          "**A clear morning, good for moving 2.0 along.** Mochi’s shots are at 6 pm, so leave by 5:40.\n\n**Waiting for you**\n\n1. **How much map a trip keeps offline.** I’d go with 1 km around each stop: about 40 MB, and enough to walk by.\n2. **Which trip card to build.** Two designs are ready. I lean towards B, because most people open the app on the road.\n\n**Due today**\n\n- Car insurance, by midnight. Penny compared three offers: renew the one you have.\n\n**Taken care of**\n\n- PR #121, the new date picker, is merged, and nothing has broken since.",
          "**上午没有安排，适合把 2.0 往前推。** 年糕傍晚 6 点打疫苗，5:40 前要出门。\n\n**等你决定**\n\n1. **离线地图保存多大范围。** 我倾向每个地点周边 1 公里：约 40 MB，走路够用。\n2. **行程卡片做哪一版。** 两版设计都画好了。大家多半在路上打开，我倾向 B。\n\n**今天到期**\n\n- 车险，24 点前续保。小账比过三家，续现在这家就好。\n\n**已经处理好**\n\n- PR #121 更换日期选择器已合并，到现在没出问题。",
        ),
      },
      {
        minutesAgo: 62,
        user: l(
          "Fix the Safari export first. And give me a launch plan for 2.0, three weeks, keep it short.",
          "先修 Safari 导出。另外给我一份 2.0 的发布计划，三周，简短一点。",
        ),
      },
      {
        tool: "create_session",
        thinking: l(
          "Start an isolated coding session in Paperboat for the Safari export bug, then outline a three-week ship plan based on the open checklist items.",
          "在纸船项目里开一个独立任务修 Safari 导出，再按清单里剩下的事项排一份三周发布计划。",
        ),
        thinkSeconds: 4,
        args: { project: "paperboat", title: safari, message: l("The export button does nothing in Safari.", "Safari 里点导出没有反应。") },
        result: '{"id":"fix-safari-export-3f9a1c"}',
        seconds: 3,
      },
      {
        tag: "main-launch-plan",
        reply: l(
          "The Safari fix is under way in its own worktree. The plan:\n\n| Week | Goal | Done when |\n|---|---|---|\n| 1 | Finish offline maps | A saved trip opens in airplane mode |\n| 2 | Beta with 50 people | No crash for three days |\n| 3 | Launch | Site, changelog and store page are live |\n\nI left shared editing out of 2.0. It needs accounts, and nobody in the beta asked for it.",
          "Safari 的问题已经在单独的 worktree 里开始修了。计划如下：\n\n| 周 | 目标 | 完成标准 |\n|---|---|---|\n| 1 | 做完离线地图 | 飞行模式下能打开已保存的行程 |\n| 2 | 50 人内测 | 连续三天没有崩溃 |\n| 3 | 发布 | 官网、更新日志和商店页面都已上线 |\n\n多人编辑没有放进 2.0：它需要账号体系，内测里也没有人提。",
        ),
      },
      { minutesAgo: 24, card: "fix-safari-export-3f9a1c" },
      {
        reply: l(
          "The export works in Safari again, and all checks on PR #128 pass. It is a small change; I would merge it before the beta build.",
          "Safari 里又能导出了，PR #128 的检查全部通过。改动很小，建议在打内测包之前合并。",
        ),
      },
      {
        minutesAgo: 20,
        quote: {
          target: "main-launch-plan",
          text: l(
            "I left shared editing out of 2.0. It needs accounts, and nobody in the beta asked for it.",
            "多人编辑没有放进 2.0：它需要账号体系，内测里也没有人提。",
          ),
        },
        user: l("Good call — note that in the project memory so we don’t reopen it mid-beta.", "这个决定很对，记进项目记忆里，免得内测中途又动摇。"),
      },
      {
        reply: l(
          "Saved in Paperboat’s notes: shared editing stays out of 2.0 until accounts are worth building.",
          "已经记进纸船的记忆里：多人编辑不进 2.0，等以后真的要做账号体系再考虑。",
        ),
      },
      {
        minutesAgo: 14,
        tag: "main-ben-reply",
        fromPartner: l(
          "Ben takes Mochi to the vet tonight, so Alice can stay at her desk. Grandma can leave at 11:15 on Saturday. She asks for a cake that is not too sweet.",
          "今晚年糕的疫苗阿川带去，小夏不用赶。周六奶奶 11:15 能出门。她说蛋糕别太甜。",
        ),
      },
      {
        tool: "save_calendar_event",
        args: { id: "demo-vet", title: l("Mochi’s shots (Ben goes)", "年糕打疫苗（阿川去）") },
        result: '{"ok":true,"done":true}',
        seconds: 2,
      },
      {
        reply: l(
          "Ben wrote back:\n\n- **He takes Mochi to the vet tonight.** You can stay at your desk; I changed your calendar.\n- **Grandma can leave at 11:15 on Saturday.** He picks her up.\n- **She’d like a cake that isn’t too sweet.** That one is yours.",
          "阿川回话了：\n\n- **今晚他带年糕去打疫苗**，你不用赶着收工，日历已经改好。\n- **周六奶奶 11:15 能出门**，他去接。\n- **蛋糕别太甜**，奶奶特意说的，这件归你。",
        ),
      },
      {
        minutesAgo: 9,
        user: l(
          "Thank him for me. I’ll pick up the cake on Friday after work, remind me — and ask Penny to shortlist two bakeries.",
          "替我谢谢他。蛋糕我周五下班去取，提醒我，顺便让小账帮我挑两家顺路的蛋糕店。",
        ),
      },
      {
        tool: "send_to_member",
        args: {
          member: l("Ben", "阿川"),
          message: l("Alice says thank you for taking Mochi. She picks up the cake on Friday.", "小夏说谢谢你带年糕去。蛋糕她周五去取。"),
        },
        result: '{"sent":true}',
        seconds: 2,
      },
      {
        tool: "save_reminder",
        args: { title: l("Pick up the cake, not too sweet", "取蛋糕，别太甜的"), list: l("Home", "家里") },
        result: '{"ok":true}',
        seconds: 2,
      },
      {
        tool: "send_to_assistant",
        args: {
          assistant: l("Penny", "小账"),
          message: l(
            "Find two bakeries on Alice’s way home for a 5-person low-sugar cake for Saturday lunch.",
            "帮小夏在下班顺路找两家能订五人份低糖蛋糕的店，周六中午用。",
          ),
        },
        result: '{"sent":true}',
        seconds: 2,
      },
      {
        reply: l(
          "All three done:\n\n- **Ben** knows you’re grateful and picking up the cake Friday.\n- **Reminder** set for Friday at 6 pm in the shared Home list.\n- **Penny** already shortlisted two bakeries near the station — Mugi Bakery’s chestnut sponge looks like the best fit.",
          "三件事都安排好了：\n\n- **阿川**那边已经转达谢意，也说了蛋糕你周五去取。\n- **提醒事项**定在周五 18:00，放在你们共用的「家里」清单。\n- **小账**已经挑好两家地铁站旁边的店，麦芽面包房的栗子海绵蛋糕最合适。",
        ),
      },
    ],
    mainNotes: [
      {
        daysAgo: 3,
        text: l(
          "Paperboat 2.0 launch moved back one week so the 50-person beta has room for one more fix.",
          "纸船 2.0 发布往后推一周，给 50 人内测多留一次修复窗口。",
        ),
        sourceTag: "main-launch-shift",
      },
      {
        daysAgo: 1,
        text: l(
          "Mochi is allergic to chicken; check ingredients on treats and food (tuna sticks contain chicken broth).",
          "年糕对鸡肉过敏，买零食和猫粮前先看配料（金枪鱼条含鸡汤）。",
        ),
        sourceTag: "main-mochi-allergy",
      },
      {
        daysAgo: 1,
        text: l(
          "Saturday lunch at Alice’s parents’: Ben picks up Grandma at 11:15, Alice brings a not-too-sweet cake.",
          "周六中午去小夏爸妈家吃饭：阿川 11:15 接奶奶，小夏带不太甜的蛋糕。",
        ),
        sourceTag: "main-saturday-lunch",
      },
      {
        daysAgo: 0,
        text: l("Shared editing stays out of Paperboat 2.0 until accounts are worth building.", "多人编辑不放进纸船 2.0，等以后需要账号体系时再做。"),
        sourceTag: "main-launch-plan",
      },
    ],
    morningBriefRuns: [
      l("Clear morning; Mochi’s vet at 6 pm; car insurance due tonight.", "上午没有安排；傍晚 6 点年糕打疫苗；车险今晚到期。"),
      l("PR #121 merged cleanly; 14 new beta messages waiting for Friday’s digest.", "PR #121 已顺利合并；14 条新内测反馈等周五汇总。"),
      l("Two open questions in Paperboat; dentist moved to next Tuesday.", "纸船有两个待拍板的问题；牙医改到下周二。"),
      l("Quiet day on the calendar; offline map notes from Nova ready to review.", "今天日历很空；星野整理好了离线地图对比。"),
      l("Beta build 2.0-b3 ran 48 hours with zero crashes.", "内测包 2.0-b3 稳定运行 48 小时，零崩溃。"),
    ],
    sessions: [
      {
        id: "fix-safari-export-3f9a1c",
        title: safari,
        project: "paperboat",
        branch: "alice/fix-safari-export",
        createdMinutesAgo: 61,
        lines: [
          {
            minutesAgo: 61,
            user: l(
              "The export button does nothing in Safari. Find out why, fix it and open a pull request.",
              "Safari 里点导出没有反应。找出原因，修好并提 PR。",
            ),
          },
          {
            tool: "read",
            thinking: l(
              "Start with src/export.ts to see how the PDF blob is handed to the browser. Safari silently blocks popups opened after an async call.",
              "先看 src/export.ts 里 PDF 生成后怎么交给浏览器。Safari 会静默拦截在异步 await 之后触发的 window.open。",
            ),
            thinkSeconds: 4,
            args: { path: "src/export.ts" },
            result: EXPORT_BEFORE,
            seconds: 2,
          },
          {
            tool: "bash",
            args: { command: 'grep -rn "window.open" src' },
            result: "src/export.ts:6:  window.open(URL.createObjectURL(file));",
            seconds: 2,
          },
          {
            tool: "write",
            thinking: l(
              "Switch to a synthetic anchor click with the trip name as filename, and revoke the object URL after 60 seconds so Safari finishes starting the download.",
              "改成创建隐藏下载链接并用行程名作文件名，60 秒后回收 Object URL，保证 Safari 能顺利拉起下载。",
            ),
            thinkSeconds: 5,
            args: { path: "src/export.ts", content: EXPORT_AFTER },
            result: "Wrote src/export.ts",
            seconds: 9,
          },
          { tool: "bash", args: { command: "pnpm test" }, result: "Test Files  6 passed (6)\n     Tests  41 passed (41)", seconds: 38 },
          {
            tool: "bash",
            args: { command: "git push -u origin alice/fix-safari-export && gh pr create --fill" },
            result: "https://github.com/acme/paperboat/pull/128",
            seconds: 7,
          },
          {
            minutesAgo: 25,
            reply: l(
              "The export works in Safari again: [PR #128](https://github.com/acme/paperboat/pull/128).\n\n**Cause.** The PDF is built first and the window opened after it. Safari only lets a page open a window right on the click, so it blocked this one without saying so.\n\n**Fix.** The file is now downloaded under the trip’s name:\n\n```ts\nlink.download = `${trip.name}.pdf`;\nlink.click();\n```\n\nAll 41 tests pass, one of them new. Chrome and Firefox behave as before.",
              "Safari 里又能导出了：[PR #128](https://github.com/acme/paperboat/pull/128)。\n\n**原因。** 代码先生成 PDF，再打开窗口。Safari 只允许在点击的当下打开窗口，所以悄悄拦掉了。\n\n**改法。** 现在直接下载文件，并用行程名命名：\n\n```ts\nlink.download = `${trip.name}.pdf`;\nlink.click();\n```\n\n41 个测试全部通过，其中一个是新加的。Chrome 和 Firefox 的表现不变。",
            ),
            todo: l("Review and merge PR #128", "审阅并合并 PR #128"),
            next: [l("Merge it", "合并"), l("Show me the diff", "看看改动")],
          },
        ],
        changes: {
          "src/export.ts": EXPORT_AFTER,
          "test/export.test.ts":
            'import { expect, test } from "vitest";\nimport { exportTrip } from "../src/export";\n\ntest("downloads the trip under its name", async () => {\n  const clicked = spyOnDownloads();\n  await exportTrip({ id: "1", name: "Kyoto", stops: [], updatedAt: 0 });\n  expect(clicked).toEqual(["Kyoto.pdf"]);\n});\n',
        },
        commit: "fix: download the export instead of opening a window",
        pr: { number: 128, checks: { "test / unit": "pass", "test / browsers": "pass", lint: "pass", build: "pass" } },
        task: { needsText: l("Review and merge PR #128", "审阅并合并 PR #128") },
      },
      {
        id: "offline-maps-7b20de",
        title: l("Offline maps", "离线地图"),
        project: "paperboat",
        branch: "alice/offline-maps",
        createdMinutesAgo: 1_700,
        lines: [
          { minutesAgo: 1_700, user: l("Make saved trips work without a connection, maps included.", "让保存的行程在没有网络时也能用，包括地图。") },
          { tool: "read", args: { path: "src/trip.ts" }, result: "export interface Trip { … }", seconds: 2 },
          {
            minutesAgo: 1_640,
            reply: l(
              "Trips, notes and tickets now open without a connection. This is what happens when someone opens a trip:\n\n```mermaid\nflowchart LR\n  A[Open a trip] --> B{Online?}\n  B -- Yes --> C[Load it] --> D[Refresh the copy]\n  B -- No --> E{Saved?}\n  E -- Yes --> F[Open the copy]\n  E -- No --> G[Say how to save]\n```\n\n- [x] Trips and notes\n- [x] Tickets\n- [ ] Maps\n\nThe size of the map depends on how much of it a trip keeps.",
              "行程、笔记和票据现在没有网络也能打开。打开一个行程时是这样走的：\n\n```mermaid\nflowchart LR\n  A[打开行程] --> B{有网络吗}\n  B -- 有 --> C[从服务器读取] --> D[更新本地副本]\n  B -- 没有 --> E{保存过吗}\n  E -- 是 --> F[打开本地副本]\n  E -- 否 --> G[提示怎么保存]\n```\n\n- [x] 行程和笔记\n- [x] 票据\n- [ ] 地图\n\n地图的大小取决于每个行程保存多大范围。",
            ),
          },
        ],
        changes: { "src/offline.ts": OFFLINE },
        commit: "feat: open saved trips offline",
        question: {
          header: l("Map area", "地图范围"),
          question: l("How much map should a trip keep offline?", "每个行程离线保存多大范围的地图？"),
          context: l("Sizes are for a five-day city trip.", "以五天的城市行程估算。"),
          options: [
            { label: l("Around each stop", "每个地点周边"), description: l("1 km around, about 40 MB", "周边 1 公里，约 40 MB"), recommended: true },
            { label: l("The whole city", "整座城市"), description: l("Nothing missing, about 300 MB", "不会缺，约 300 MB") },
            { label: l("Let people choose", "让用户自己选"), description: l("One more setting to explain", "多一个需要解释的设置") },
          ],
        },
      },
      {
        id: "faster-trip-search-c41e08",
        title: l("Faster trip search", "加快行程搜索"),
        project: "paperboat",
        branch: "alice/faster-trip-search",
        createdMinutesAgo: 6,
        lines: [],
        runs: l("Search takes a second with 500 trips. Make it feel instant.", "有 500 个行程时，搜索要等一秒。让它感觉不到等待。"),
      },
      {
        id: "trip-card-redesign-90ab3f",
        title: l("Redesign the trip card", "重新设计行程卡片"),
        project: "paperboat",
        branch: "alice/trip-card",
        createdMinutesAgo: 1_950,
        lines: [
          {
            minutesAgo: 1_950,
            user: l("The trip card feels flat. Show me two directions before you build one.", "行程卡片有点平。动手之前先给我看两个方向。"),
          },
          { tool: "write", args: { path: "design/trip-card.html", content: "<article>…</article>" }, result: "Wrote design/trip-card.html", seconds: 21 },
          {
            minutesAgo: 1_590,
            reply: l(
              `Two directions, both drawn with the demo trip.\n\n**A. The place first.** A big picture, for people who browse their trips.\n\n![Trip card A](${FILES}/trip-card-a.png)\n\n**B. The plan first.** The next stops at a glance, for people on the road.\n\n![Trip card B](${FILES}/trip-card-b.png)\n\nI would build B: most openings in the beta happened during a trip.`,
              `两个方向，都用演示行程画的。\n\n**A：地点优先。** 大图，适合翻看行程的人。\n\n![行程卡片 A](${FILES}/trip-card-a.png)\n\n**B：安排优先。** 一眼看到接下来几站，适合已经在路上的人。\n\n![行程卡片 B](${FILES}/trip-card-b.png)\n\n我建议做 B：内测里大部分打开都发生在旅途中。`,
            ),
            next: [l("Build B", "做 B"), l("Mix the two", "两版结合")],
          },
        ],
        unread: true,
      },
      {
        id: "shared-trip-dark-mode-5d77e2",
        title: l("Dark mode for shared trips", "分享页深色模式"),
        project: "paperboat",
        branch: "alice/shared-dark-mode",
        createdMinutesAgo: 400,
        lines: [
          { minutesAgo: 400, user: l("Shared trips should follow the reader’s light or dark setting.", "分享出去的行程要跟随读者的深浅色设置。") },
          { minutesAgo: 14, reply: l("Done in PR #131. The browser checks are still running.", "已经在 PR #131 里完成，浏览器检查还在跑。") },
        ],
        changes: { "src/theme.ts": 'export const theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";\n' },
        commit: "feat: shared trips follow the reader's appearance",
        pr: { number: 131, checks: { "test / unit": "pass", lint: "pass", "test / browsers": "pending" } },
      },
      {
        id: "date-picker-e8f014",
        title: l("New date picker", "更换日期选择器"),
        project: "paperboat",
        branch: "alice/date-picker",
        createdMinutesAgo: 3_100,
        lines: [
          { minutesAgo: 3_100, user: l("Replace the date picker with one that handles time zones.", "把日期选择器换成支持时区的。") },
          { minutesAgo: 2_700, reply: l("Replaced and merged in PR #121.", "已经替换，并在 PR #121 合并。") },
        ],
        task: { doneMinutesAgo: 2_600, doneNote: l("PR #121 merged", "PR #121 已合并") },
      },
      {
        id: "quiet-dryer-2f60ac",
        title: l("Find a quiet dryer", "挑一台安静的烘干机"),
        createdMinutesAgo: 3_600,
        lines: [
          {
            minutesAgo: 3_600,
            user: l(
              "Find a heat pump dryer that fits a 60 cm gap and won’t wake the cat. Three at most.",
              "找热泵烘干机，要放得进 60 厘米的位置，别把猫吵醒。最多给我三台。",
            ),
          },
          {
            minutesAgo: 3_560,
            reply: l(
              "**B is the one.** It is the quietest, and the lint filter cleans itself.\n\n| | Width | Noise | Load | Price |\n|---|---:|---:|---:|---:|\n| A | 59.5 cm | 65 dB | 8 kg | $699 |\n| **B** | 59.6 cm | 58 dB | 9 kg | $849 |\n| C | 59.8 cm | 62 dB | 9 kg | $899 |\n\nLeave 2 cm free on each side for air: measure the gap once more before you order.",
              "**选 B。** 它最安静，滤网还能自动清洁。\n\n| | 宽度 | 噪音 | 容量 | 价格 |\n|---|---:|---:|---:|---:|\n| A | 59.5 厘米 | 65 分贝 | 8 公斤 | 3,999 元 |\n| **B** | 59.6 厘米 | 58 分贝 | 9 公斤 | 4,899 元 |\n| C | 59.8 厘米 | 62 分贝 | 9 公斤 | 5,299 元 |\n\n下单前再量一次，确认两侧还留得出散热的缝。",
            ),
          },
        ],
        task: { doneMinutesAgo: 3_000, doneNote: l("Ordered B, arrives on Sunday", "已下单 B，周日送到") },
      },
      {
        id: "changelog-2-0-b61c9d",
        title: l("Write the 2.0 changelog", "写 2.0 更新日志"),
        project: "website",
        createdMinutesAgo: 260,
        lines: [
          { minutesAgo: 260, user: l("Write the changelog for 2.0, for people who don’t read changelogs.", "写 2.0 的更新日志，给从来不看更新日志的人看。") },
          {
            minutesAgo: 52,
            reply: l(
              `The draft is one screen long: [changelog-2.0.md](${FILES}/changelog-2.0.md). It opens with offline maps and leaves the fixes for the end.`,
              `初稿只有一屏：[2.0-更新日志.md](${FILES}/2.0-更新日志.md)。开头讲离线地图，修复放在最后。`,
            ),
            todo: l("Read the changelog draft", "看一下更新日志初稿"),
          },
        ],
        task: { needsText: l("Read the changelog draft", "看一下更新日志初稿") },
      },
      {
        id: "pricing-page-14fa77",
        title: l("Refresh the pricing page", "更新价格页"),
        project: "website",
        createdMinutesAgo: 2_000,
        lines: [
          { minutesAgo: 2_000, user: l("Rework the pricing page for 2.0.", "为 2.0 重做价格页。") },
          { minutesAgo: 1_900, reply: l("The layout is ready. It only needs the new prices.", "版面已经做好，就差新价格。") },
        ],
        task: { laterDays: 4, laterNote: l("Waiting for the final prices", "等最终价格") },
      },
    ],
    suggestions: [
      {
        title: l("Take the six store screenshots for 2.0", "给 2.0 拍六张商店截图"),
        why: l("The store page goes live in week 3", "第三周商店页面就要上线"),
        noticed: l("The launch checklist has the store page, but nobody has started on its pictures.", "发布清单里有商店页面，但截图还没人动手。"),
        plan: l(
          "Use the Kyoto trip for all six. Take them once offline maps are in, light and dark.",
          "六张都用京都的演示行程。等离线地图做完再拍，深浅色各一套。",
        ),
        project: "website",
      },
      {
        title: l("Order the cake from Mugi Bakery", "向麦芽面包房订周六的蛋糕"),
        why: l("They need two days’ notice (Thursday noon)", "需要提前两天预订（周四中午前）"),
        noticed: l(
          "Saturday’s lunch is in the calendar and Penny shortlisted Mugi Bakery’s 6-inch chestnut sponge.",
          "周六午饭在日历里，小账已经筛好麦芽面包房的 6 寸栗子海绵蛋糕。",
        ),
        plan: l(
          "Confirm the 6-inch chestnut sponge for Friday 6 pm pickup, then mark the reminder ready.",
          "确认周五 18:00 取 6 寸栗子海绵蛋糕，并把提醒标好。",
        ),
      },
    ],
    routines: [
      {
        id: "beta-feedback",
        name: l("Beta feedback", "内测反馈汇总"),
        description: l("Ranks the week’s beta messages", "给一周的内测反馈按影响人数排序"),
        prompt: l(
          "Read the new Paperboat beta messages from the last 7 days, group duplicates, and list the top three fixes with real quotes.",
          "读取最近 7 天的纸船内测反馈，合并同类问题，列出影响人数最多的前三个修复项并附上原话。",
        ),
        cronExpr: "0 10 * * 5",
        assistant: "kai",
        project: "paperboat",
        runSummaries: [
          l("14 messages: Safari export (6), slow search (4), bright shared links (3).", "14 条反馈：Safari 导出（6）、搜索卡顿（4）、分享页太亮（3）。"),
          l("19 messages: offline maps top again; two testers praised the new date picker.", "19 条反馈：离线地图仍排第一，两位用户夸了新日期选择器。"),
          l("11 messages: PDF margins on A4 and missing Japanese rail icons.", "11 条反馈：A4 导出页边距偏宽，以及缺少日本铁路图标。"),
          l("8 messages: mostly quiet week; one crash report on iOS 17 resolved.", "8 条反馈：整体平稳，修掉一例 iOS 17 闪退。"),
        ],
      },
      {
        id: "dependency-check",
        name: l("Dependency check", "依赖安全检查"),
        description: l("Updates worth taking, once a week", "每周看一次值得升级的依赖"),
        prompt: l(
          "Check Paperboat and Website dependencies for security advisories or minor fixes worth taking. Skip major rewrites.",
          "检查纸船和官网的依赖是否有安全公告或值得升级的小版本修复，跳过大版本破坏性改动。",
        ),
        cronExpr: "0 9 * * 1",
        assistant: "nova",
        project: "paperboat",
        runSummaries: [
          l("No security issues; Vitest 3.1.2 patch available.", "无安全告警；Vitest 有 3.1.2 补丁可升。"),
          l("All dependencies clean; skipped major Vite bump until after 2.0.", "全部正常；跳过 Vite 大版本，等 2.0 发完再看。"),
          l("Updated one font subset helper; tests green.", "更新了一个字体裁剪工具，测试全绿。"),
          l("No action needed this week.", "本周无需处理。"),
        ],
      },
      {
        id: "tile-cdn-check",
        name: l("Map tile mirror check", "地图瓦片镜像巡检"),
        description: l("Checks offline tile mirror latency and disk space", "检查离线瓦片镜像延迟与磁盘余量"),
        prompt: l(
          "Probe the self-hosted vector tile mirror in Tokyo and Frankfurt, confirm p95 < 150 ms and disk usage under 80%.",
          "探测自托管矢量瓦片镜像的响应速度，确认 p95 低于 150 毫秒且磁盘占用低于 80%。",
        ),
        cronExpr: "30 8 * * *",
        assistant: "nova",
        project: "paperboat",
        delivery: "findings",
        runSummaries: [
          l("Mirror healthy: p95 62 ms, 41% disk used.", "镜像正常：p95 62 ms，磁盘已用 41%。"),
          l("Mirror healthy: p95 58 ms, 41% disk used.", "镜像正常：p95 58 ms，磁盘已用 41%。"),
          l("Mirror healthy: p95 71 ms, 40% disk used.", "镜像正常：p95 71 ms，磁盘已用 40%。"),
        ],
        errorDaysAgo: 4,
        errorSummary: l("Tile mirror timed out during nightly snapshot; recovered next run.", "夜间快照期间镜像超时，下次检查已自动恢复。"),
      },
      {
        id: "monthly-bills",
        name: l("Monthly renewals check", "每月订阅与账单复核"),
        description: l("Flags unused subscriptions before they auto-renew", "在自动续费前标出长期未用的订阅"),
        prompt: l(
          "Review recurring bills due in the next 10 days and flag anything untouched for over 60 days.",
          "检查未来 10 天内即将扣款的周期账单，标出超过 60 天未使用的订阅。",
        ),
        cronExpr: "0 9 1 * *",
        assistant: "penny",
        runSummaries: [l("Flagged stock photo plan ($29) and duplicate cloud backup ($6).", "标出闲置图库会员（198 元）和多余云备份（40 元）。")],
      },
      {
        id: "grocery-restock",
        name: l("Weekly grocery check", "每周买菜清单"),
        description: l("Suggests a weekend shopping list from what’s left", "按冰箱余量拟周末采购清单"),
        prompt: l(
          "Check pantry staples and draft a short weekend grocery list for two, avoiding chicken in cat treats.",
          "按家里常备食材拟一份两人份周末采购清单，猫零食避开鸡肉。",
        ),
        cronExpr: "0 10 * * 6",
        assistant: "penny",
        enabled: false,
        runSummaries: [l("Drafted weekend grocery list (paused while planning Kyoto trip).", "已生成周末采购清单（筹备京都行程期间暂歇）。")],
      },
      {
        id: "testflight-review-check",
        name: l("Check 2.0 TestFlight review", "跟进 2.0 TestFlight 审核"),
        description: l("One-time check once external beta review settles", "一次性检查外测包审核是否通过"),
        prompt: l(
          "Check whether Paperboat 2.0 beta build cleared TestFlight review and let Alice know if the 50-person invite can go out.",
          "确认纸船 2.0 内测包是否通过 TestFlight 审核，通过的话提醒小夏发出 50 人内测邀请。",
        ),
        kind: "once",
        runInHours: 22,
        project: "paperboat",
      },
      {
        id: "beta-invites-sent",
        name: l("Send 2.0 beta reminders", "发 2.0 内测提醒"),
        description: l("Notified testers before beta build 2.0-b3 expired", "在 2.0-b3 过期前提醒内测用户升级"),
        prompt: l("Send a short note to the beta group before build 2.0-b3 expires.", "在 2.0-b3 过期前给内测群发一条升级提醒。"),
        kind: "once",
        ranDaysAgo: 5,
        enabled: false,
        assistant: "kai",
        project: "paperboat",
        runSummaries: [l("Sent reminder to 50 beta testers; 38 updated within 24 hours.", "已通知 50 位内测用户，24 小时内 38 人完成更新。")],
      },
    ],
    skills: [
      {
        scope: "shared",
        name: "release-checklist",
        description: l("Friday release preflight for indie web and mobile ships", "独立开发周五发版前检查清单"),
        body: l(
          "# Friday release preflight\n\n1. Run full unit and browser test suites (`pnpm test`).\n2. Smoke-test Safari export, dark mode, and offline reload.\n3. Confirm the changelog fits on one screen and opens with what changed for people.\n4. Tag the build and keep Friday afternoon clear for quick fixes.\n",
          "# 周五发版前检查\n\n1. 跑完单元测试与浏览器测试（`pnpm test`）。\n2. 在 Safari 实测导出、深色模式和断网刷新。\n3. 确认更新日志控制在一屏内，第一句写用户能感受到的变化。\n4. 打标签发版，周五下午留出快速修问题的窗口。\n",
        ),
      },
      {
        scope: "assistant",
        name: "trip-itinerary",
        description: l("How Alice likes one-day city itineraries structured", "小夏习惯的单日城市行程排法"),
        body: l(
          "# Day itinerary style\n\n- Cap walking around 5 km per day (3–4 stops, never rushed).\n- Put lunch in the middle with one concrete spot, not five generic options.\n- Always include one rain backup within ten minutes on foot.\n- End with a short “Before you go” checklist.\n",
          "# 单日行程排法\n\n- 每天步行控制在 5 公里左右（3–4 站，不赶场）。\n- 午饭排在行程中段，只给一个具体去处，不堆一堆泛泛推荐。\n- 必附一个步行十分钟内的下雨备选方案。\n- 结尾加一小段「出发前」勾选清单。\n",
        ),
      },
      {
        scope: "project",
        project: "paperboat",
        name: "safari-compat",
        description: l("Safari quirks to avoid in Paperboat exports and offline cache", "纸船在 Safari 导出与离线缓存里的避坑规则"),
        body: l(
          "# Paperboat Safari rules\n\n- Never call `window.open()` after an `await`; trigger a file download with `<a download>` and delay `URL.revokeObjectURL` by 60 s.\n- Wait for `img.decode()` on every map image before calling `canvas.toBlob()`.\n- Verify shared trip links render with `prefers-color-scheme: dark` on iOS Safari.\n",
          "# 纸船 Safari 避坑规则\n\n- 不要在 `await` 之后调用 `window.open()`，改用 `<a download>` 触发下载，并在 60 秒后回收 Object URL。\n- 调用 `canvas.toBlob()` 前先等所有地图图片完成 `img.decode()`。\n- 在 iOS Safari 上检查分享页是否正确响应 `prefers-color-scheme: dark`。\n",
        ),
      },
    ],
    usage: [
      { daysAgo: 6, ownerTokens: 162_000, ownerCost: 1.05, partnerTokens: 64_000, partnerCost: 0.42 },
      { daysAgo: 5, ownerTokens: 218_000, ownerCost: 1.44, partnerTokens: 82_000, partnerCost: 0.54 },
      { daysAgo: 4, ownerTokens: 194_000, ownerCost: 1.26, partnerTokens: 71_000, partnerCost: 0.46 },
      { daysAgo: 3, ownerTokens: 276_000, ownerCost: 1.88, partnerTokens: 96_000, partnerCost: 0.62 },
      { daysAgo: 2, ownerTokens: 312_000, ownerCost: 2.15, partnerTokens: 118_000, partnerCost: 0.78 },
      { daysAgo: 1, ownerTokens: 348_000, ownerCost: 2.38, partnerTokens: 134_000, partnerCost: 0.89 },
      { daysAgo: 0, ownerTokens: 245_000, ownerCost: 1.66, partnerTokens: 92_000, partnerCost: 0.61 },
    ],
    working: {
      plan: l("I’ll look at how search works today, then measure it.", "先看现在的搜索是怎么做的，再测一下时间。"),
      found: l(
        "Found it. Every keystroke sorts all 500 trips and turns each one into JSON before looking for the word. I’ll build the text to search once, when a trip changes, and keep the list sorted. ",
        "找到了。每敲一个字，都会把 500 个行程重新排序，再逐个转成 JSON 去找。我会在行程变化时把要搜索的文字准备好，并让列表一直保持有序。",
      ),
    },
    canned: l(
      "This is a demo with made-up data and no model behind it, so I can only say this.",
      "这是演示环境，数据是编的，也没有接模型，所以我只会说这一句。",
    ),
  };
}
