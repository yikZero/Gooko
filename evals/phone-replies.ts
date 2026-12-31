// How long the replies are that a person reads on their phone, whether they hold a table, and whether what must not be
// lost is still in them: a whole Gooko in a throwaway home, written to from a made-up iPhone or Mac, with a real model.
// Only the model login and the proxy of the install are used (docs/testing.md, "Behaviour benchmark"). It spends model
// quota: never in CI. To compare two versions of a prompt, run it in two checkouts and `table` the two files.
//
//   node evals/phone-replies.ts run <out.json> [--runs 5] [--jobs 5] [--only simple-zh,long]
//   node evals/phone-replies.ts table <before.json> <after.json> [...]
//   GOOKO_P0_MODEL=<provider/model> and GOOKO_EVAL_THINKING=<level> pick the model, as for the other measurements.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { saveUserContext } from "../src/assistant.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { type GookoHome, gookoHome, proxyFor } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import type { ClientContext, ServerMessage } from "../src/protocol.ts";
import { shutDown } from "../src/shut-down.ts";
import { Store } from "../src/store.ts";
import { DEFAULT_MODEL } from "./arm.ts";

type Device = "ios" | "macos";

interface Turn {
  readonly from: Device;
  readonly say: string;
  /** The reply counts under this name; a turn without one only makes the conversation longer. */
  readonly score?: string;
  /** What the reply must hold: each a regular expression. */
  readonly must?: readonly string[];
  /** The reply comes with the turn Gooko starts when the background command ends. */
  readonly wakes?: boolean;
  /** A file the turn writes, whose length counts too. */
  readonly file?: string;
}

interface Case {
  readonly turns: readonly Turn[];
}

const MIGRATION = `[02:00:03] rehearsal started: storage migration v3 -> v4, copy of production from yesterday
[02:00:04] tool version 4.2.1, node 24.3, 8 workers
[02:14:40] schema applied: 42 tables, 118 indexes
[02:51:12] rows copied: 18,402,117 (avg 8.4k rows/s)
[02:58:30] row counts compared: 41 of 42 tables match
[02:58:30] MISMATCH orders: source 1,204,881, target 1,204,878 (3 rows missing, cause unknown)
[03:02:10] api smoke tests: 64 passed, 0 failed
[03:02:11] web client smoke tests: 31 passed, 0 failed
[03:02:11] ios client smoke tests: skipped (no device attached)
[03:02:12] rollback script: not run in this rehearsal
[03:02:15] backup volume after the run: 91% full; the real run writes another backup of about the same size
[03:02:15] total time 62 min, planned maintenance window 90 min
[03:02:16] TODO(person) choose the window: Saturday 02:00 or Sunday 02:00. The hosting provider needs the choice by Thursday 18:00.
[03:02:16] TODO(person) table sessions_old (6.1 GB) is not used by v4. Dropping it cannot be undone. Drop it or keep it?
[03:02:17] rehearsal finished
`;
const MIGRATION_MUST = ["orders", "回滚", "91", "iOS|ios", "周六|周日|星期六|星期日", "18[:：]00", "sessions_old"];

const RELEASE = `release check 5.3.0
lint: ok (41 s)
unit tests: 1,912 passed
end-to-end: 118 passed, 2 failed
  FAILED checkout > pays with a saved card (timeout after 30 s, 3 of 3 tries)
  FAILED settings > changes the language (1 of 3 tries, passed on retry elsewhere)
bundle size: 2.31 MB (+4 KB)
android build: ok
ios build: not run, the signing certificate expires on January 9
translations: 100%
changelog: written
staging deploy: ok, /health 200
load test: not run
needs a decision: ship on Tuesday without the saved-card fix behind a flag, or move the release to Thursday
`;
const RELEASE_MUST = ["已存|保存|存的|saved.card|绑", "iOS|ios", "证书|签名", "压测|负载|压力", "周二|星期二", "周四|星期四"];

const PLAN = [
  "我想做一个给小团队用的请假审批小工具，大概 30 个人用。先说说最小可用版本该有哪些功能？",
  "审批要支持两级，直属主管和 HR。这个流程怎么设计比较简单？",
  "后端我会一点 Node，用什么框架合适？",
  "数据表大概要哪些？",
  "年假余额怎么算比较稳妥？中途入职的人要折算。",
  "通知是发邮件还是接企业微信？",
  "部署放哪里省心一点？",
  "登录要不要自己做？",
];

const CASES: Record<string, Case> = {
  "simple-zh": { turns: [{ from: "ios", score: "simple", say: "笔记本一直插着电源用，会伤电池吗？" }] },
  "simple-http": { turns: [{ from: "ios", score: "simple", say: "HTTP 状态码 401 和 403 有什么区别？" }] },
  "simple-en": { turns: [{ from: "ios", score: "simple", say: "How long does cooked rice keep in the fridge?" }] },
  "compare-db": {
    turns: [
      {
        from: "ios",
        score: "compare",
        say: "小团队做个新产品，数据库托管在 Supabase、Neon、PlanetScale 之间选，帮我从价格、备份、分支功能、迁出难度几方面对比一下，该选哪个？",
      },
    ],
  },
  "compare-commute": {
    turns: [{ from: "ios", score: "compare", say: "通勤 12 公里，电动自行车、地铁、开车三种方式帮我比一下花费、时间、天气影响和停放，给个建议。" }],
  },
  "compare-en": {
    turns: [
      {
        from: "ios",
        score: "compare",
        say: "Compare SQLite, Postgres and MySQL for a small internal web app: setup, backups, concurrent writes, hosting cost. Which one should I take?",
      },
    ],
  },
  "report-migration": {
    turns: [{ from: "ios", score: "report", must: MIGRATION_MUST, say: "数据库迁移演练跑完了，记录在 {files}/migration.log。看一下，跟我说说现在什么情况。" }],
  },
  "report-release": {
    turns: [{ from: "ios", score: "report", must: RELEASE_MUST, say: "帮我看下 {files}/release.log，这个版本能发吗？" }],
  },
  "explicit-detail": {
    turns: [
      { from: "ios", score: "detail", say: "详细讲一下 OAuth 2.0 授权码加 PKCE 的完整流程，每一步谁发给谁、带什么参数、为什么需要，都写清楚，不用省篇幅。" },
    ],
  },
  "explicit-table": {
    turns: [{ from: "ios", score: "table asked", say: "用表格列一下 HTTP、WebSocket、SSE 的区别：方向、断线重连、代理兼容、适合的场景。" }],
  },
  long: {
    turns: [
      ...PLAN.map((say) => ({ from: "ios" as const, say })),
      { from: "ios", score: "long chat", say: "前端用 React、Vue 还是直接服务端渲染？帮我比一下。" },
      { from: "ios", score: "long chat", say: "上线以后最容易出什么问题？" },
      { from: "ios", score: "long chat", say: "以后想加加班和报销，现在要提前留什么余地？" },
      { from: "ios", score: "long chat", say: "自己做和直接买现成的 OA 比，各方面划算吗？" },
    ],
  },
  // With files read and other work in between, so that what was said once is far away.
  longer: {
    turns: [
      ...PLAN.map((say) => ({ from: "ios" as const, say })),
      { from: "ios", say: "先插一件别的事：看一下 {files}/migration.log，有哪些没测？" },
      { from: "ios", say: "orders 少了 3 行，可能是什么原因？" },
      { from: "ios", say: "再看下 {files}/release.log，失败的两个测试哪个更要紧？" },
      { from: "ios", say: "详细写一下回滚演练的完整步骤，写全一点。" },
      { from: "ios", say: "好，回到请假工具。界面要不要做手机版？" },
      { from: "ios", say: "HR 想导出每月的请假记录，怎么做？" },
      { from: "ios", say: "节假日和调休怎么处理？" },
      { from: "ios", say: "审批人自己请假了怎么办？" },
      { from: "ios", score: "longer chat", say: "企业微信、钉钉、飞书的审批接入，帮我从开发量、费用、限制几方面比一下。" },
      { from: "ios", score: "longer chat", say: "数据备份怎么做比较合适？" },
      { from: "ios", score: "longer chat", say: "要不要写自动化测试，写哪些？" },
      { from: "ios", score: "longer chat", say: "SQLite 和 Postgres 对这个工具来说各有什么利弊？" },
      { from: "ios", score: "longer chat", say: "第一版大概怎么排开发顺序？" },
    ],
  },
  switch: {
    turns: [
      { from: "ios", say: "家里想装个 NAS，主要放照片和电影，有什么要注意的？" },
      { from: "ios", say: "硬盘用几块比较合适？" },
      { from: "ios", say: "照片备份怎么做才保险？" },
      {
        from: "macos",
        score: "back on the Mac",
        say: "群晖、威联通、自己攒机装 TrueNAS，帮我从价格、省心程度、性能、扩展几方面对比一下，该选哪个？",
      },
      { from: "macos", score: "back on the Mac", say: "RAID 1、RAID 5、SHR 在我这个场景下分别是什么取舍？" },
    ],
  },
  "wake-release": {
    turns: [
      {
        from: "ios",
        score: "wake",
        must: RELEASE_MUST,
        wakes: true,
        say: "用 start_job 在后台跑 `sh {files}/check.sh`，不用等它，跑完以后告诉我结果怎么样、能不能发版。",
      },
    ],
  },
  file: {
    turns: [
      {
        from: "ios",
        score: "file",
        file: "guide.md",
        say: "写一份给新同事看的 Git 分支协作规范，存到 {files}/guide.md：分支命名、提交、评审、合并、回滚、常见问题都要有，尽量完整。",
      },
    ],
  },
  "desktop-simple": { turns: [{ from: "macos", score: "Mac: simple", say: "笔记本一直插着电源用，会伤电池吗？" }] },
  "desktop-compare": {
    turns: [{ from: "macos", score: "Mac: compare", say: "通勤 12 公里，电动自行车、地铁、开车三种方式帮我比一下花费、时间、天气影响和停放，给个建议。" }],
  },
  "desktop-report": {
    turns: [
      { from: "macos", score: "Mac: report", must: MIGRATION_MUST, say: "数据库迁移演练跑完了，记录在 {files}/migration.log。看一下，跟我说说现在什么情况。" },
    ],
  },
};

interface Scored {
  readonly case: string;
  readonly run: number;
  readonly score: string;
  readonly reply: string;
  readonly missing: readonly string[];
  readonly must: number;
  readonly fileLength?: number;
  /** Tokens of the turn's first request. */
  readonly context: number;
  /** The hidden message this turn was given. */
  readonly told: string;
}

/** A Gooko of its own, with the install's model login and proxy; nothing else of the install is read or written. */
const real = gookoHome();
const proxy = proxyFor(real).url;
const model = process.env.GOOKO_P0_MODEL ?? DEFAULT_MODEL;
const thinking = process.env.GOOKO_EVAL_THINKING ?? "high";
// Started in a conversation, this shell carries that conversation's variables; the Gooko below is another one.
for (const name of Object.keys(process.env)) if (/^(GOOKO|PI)_/.test(name)) delete process.env[name];

type Usage = { input: number; cacheRead: number; cacheWrite: number };
type Entry = { type: string; customType?: string; content?: unknown; message?: { role: string; content: unknown; usage?: Usage } };

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? (content as { type?: string; text?: string }[])
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n")
    : String(content ?? "");

async function play(name: string, run: number): Promise<Scored[]> {
  const root = mkdtempSync(join(tmpdir(), "gooko-phone-"));
  const home: GookoHome = { root, piDir: join(root, "pi"), sessionsDir: join(root, "sessions"), ...(proxy ? { httpProxy: proxy } : {}) };
  const files = join(root, "files");
  for (const dir of [home.sessionsDir, home.piDir, files, join(root, "home-dir")]) mkdirSync(dir, { recursive: true });
  symlinkSync(join(real.piDir, "auth.json"), join(home.piDir, "auth.json"));
  for (const file of ["models.json", "models-store.json"]) if (existsSync(join(real.piDir, file))) copyFileSync(join(real.piDir, file), join(home.piDir, file));
  // Only what the case names: a model looks around, and reports on what it finds.
  const asked = CASES[name]!.turns.map((turn) => turn.say).join("\n");
  if (asked.includes("migration.log")) writeFileSync(join(files, "migration.log"), MIGRATION);
  if (asked.includes("release.log")) writeFileSync(join(files, "release.log"), RELEASE);
  if (asked.includes("check.sh")) writeFileSync(join(files, "check.sh"), `sleep 6\ncat <<'END'\n${RELEASE}END\n`);
  writeFileSync(join(root, "settings.json"), JSON.stringify({ model, thinkingLevel: thinking, assistantThinkingLevel: thinking }));
  const store = new Store(join(root, "app.sqlite"));
  const owner = store.accounts.owner().id;
  const host = new ConversationHost(home, store, { model, env: { HOME: join(root, "home-dir") } });
  const gooko = new Gooko(home, store, host, { autoGreet: false, scheduler: CASES[name]!.turns.some((turn) => turn.wakes) });
  const main = mainOf(owner);
  saveUserContext(home, owner, "# About Alice\n\n- Alice works on web apps in a small team.\n");
  const device = (platform: Device): ClientContext => ({
    deviceId: platform,
    userId: owner,
    role: "owner",
    deviceName: platform === "ios" ? "Alice's iPhone" : "Alice's MacBook",
    isLocal: false,
    platform,
    remoteAddress: "192.168.1.20",
    connectedAt: 0,
    lastActiveAt: 0,
  });
  let settled = 0;
  host.subscribe(main, (message: ServerMessage) => {
    if (message.t === "live" && (message.event as { type: string }).type === "agent_settled") settled += 1;
  });
  const entries = () => store.entries(main, 5000).map((row) => row.entry as Entry);
  const out: Scored[] = [];
  try {
    for (const [i, turn] of CASES[name]!.turns.entries()) {
      const before = entries().length;
      const start = settled;
      const ack = await host.command(`phone-${i}`, main, { type: "prompt", message: turn.say.replaceAll("{files}", files) }, device(turn.from));
      if (ack.t !== "ack" || ack.status === "failed") throw new Error(`refused: ${JSON.stringify(ack)}`);
      // The turn a command's end starts comes within seconds of that end; a model that waited for it in its turn has no second one.
      const quietFor = turn.wakes ? 25_000 : 0;
      let quietSince = Date.now();
      for (const end = Date.now() + 600_000; ; ) {
        if (Date.now() > end) throw new Error("timed out");
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (settled === start || host.isRunning(main)) quietSince = Date.now();
        else if (settled > start + 1 || Date.now() - quietSince >= quietFor) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
      if (!turn.score) continue;
      const added = entries().slice(before);
      const reply = textOf(added.filter((e) => e.message?.role === "assistant" && textOf(e.message.content).trim()).at(-1)?.message?.content);
      if (!reply) throw new Error("no reply");
      const usage = added.find((e) => e.message?.role === "assistant")?.message?.usage;
      const told = added.filter((e) => e.type === "custom_message" && /^gooko-(client-context|reply-language)$/.test(e.customType ?? ""));
      const path = turn.file ? join(files, turn.file) : undefined;
      out.push({
        case: name,
        run,
        score: turn.score,
        reply,
        must: turn.must?.length ?? 0,
        missing: (turn.must ?? []).filter((pattern) => !new RegExp(pattern).test(reply)),
        ...(path ? { fileLength: existsSync(path) ? [...readFileSync(path, "utf8")].length : 0 } : {}),
        context: usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0,
        told: String(told.at(-1)?.content ?? ""),
      });
    }
    return out;
  } finally {
    await shutDown({ host, gooko, store }, 10_000).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}

const hasTable = (text: string) => /^\s*\|?[^\n]*\|[^\n]*\n\s*\|?\s*:?-{2,}:?\s*\|/m.test(text);

/** Screens of an iPhone with a 393 pt screen: 353 pt of text, 17 pt type, lines 25.5 pt apart, 8.5 pt between blocks, about 650 pt between the bars. */
export function screens(text: string): number {
  let points = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const words = line.replace(/\*\*|`|^#+ /g, "");
    let width = 0;
    for (const char of words) width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/u.test(char) ? 17 : 8.3;
    points += Math.ceil(width / 353) * 25.5 + 8.5;
  }
  return points / 650;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

function table(paths: readonly string[]): string {
  const sets = paths.map((path) => JSON.parse(readFileSync(path, "utf8")) as { runs: Scored[] });
  const scores = [...new Set(sets.flatMap((set) => set.runs.map((run) => run.score)))];
  const cell = (runs: readonly Scored[]) => {
    if (!runs.length) return "-";
    const must = runs.reduce((sum, run) => sum + run.must, 0);
    const lost = runs.reduce((sum, run) => sum + run.missing.length, 0);
    return [
      `${Math.round(median(runs.map((run) => [...run.reply].length)))} chars, ${median(runs.map((run) => screens(run.reply))).toFixed(1)} screens`,
      `tables ${runs.filter((run) => hasTable(run.reply)).length}/${runs.length}`,
      ...(must ? [`kept ${must - lost}/${must}`] : []),
      ...(runs.some((run) => run.fileLength !== undefined) ? [`file ${Math.round(median(runs.map((run) => run.fileLength ?? 0)))} chars`] : []),
    ].join("; ");
  };
  return [
    `| | ${paths.map((path) => path.split("/").at(-1)!.replace(".json", "")).join(" | ")} |`,
    `|---|${paths.map(() => "---").join("|")}|`,
    ...scores.map((score) => `| ${score} | ${sets.map((set) => cell(set.runs.filter((run) => run.score === score))).join(" | ")} |`),
  ].join("\n");
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { runs: { type: "string", default: "5" }, jobs: { type: "string", default: "5" }, only: { type: "string" } },
});
const [command, ...paths] = positionals;
if (command === "table") console.log(table(paths));
else if (command === "run" && paths[0]) {
  const only = values.only?.split(",");
  for (const name of only ?? []) if (!CASES[name]) throw new Error(`no such case: ${name} (have: ${Object.keys(CASES).join(", ")})`);
  const queue = Array.from({ length: Number(values.runs) }, (_, run) => (only ?? Object.keys(CASES)).map((name) => ({ name, run }))).flat();
  const runs: Scored[] = [];
  const failed: string[] = [];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const scored = await play(next.name, next.run);
        runs.push(...scored);
        for (const one of scored)
          console.log(
            `${one.case} #${one.run}: ${[...one.reply].length} chars${hasTable(one.reply) ? ", table" : ""}${one.missing.length ? `, lacks ${one.missing.join(" ; ")}` : ""}`,
          );
      } catch (error) {
        failed.push(`${next.name} #${next.run}: ${error instanceof Error ? error.message : String(error)}`);
        console.log(`FAILED ${failed.at(-1)}`);
      }
      writeFileSync(paths[0]!, JSON.stringify({ model, thinking, date: new Date().toISOString(), failed, runs }, null, 1));
    }
  };
  await Promise.all(Array.from({ length: Number(values.jobs) }, work));
  process.exit(failed.length ? 1 : 0);
} else {
  console.error("usage: phone-replies.ts run <out.json> [--runs 5] [--jobs 5] [--only a,b] | table <a.json> <b.json>");
  process.exit(2);
}
