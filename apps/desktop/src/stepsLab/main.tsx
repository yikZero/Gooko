// PROTOTYPE (branch desktop-steps-hierarchy): the same made-up turn in the real Conversation, as it is today and in the
// variants A, B and C, side by side. `steps-lab.html` has the controls and a frame for each; `?v=a` is one of them.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "streamdown/styles.css";
import "../index.css";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { colors, fontSize, layout, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import type { ProjectedEntry } from "../../../../src/protocol.ts";
import { GookoClient } from "../client.ts";
import type { ConversationView } from "../clientTypes.ts";
import { type StepsVariant, StepsVariantContext } from "../components/TurnWork.tsx";
import { type Language, language, setLanguage } from "../i18n.ts";
import { setThemeMode, themeMode } from "../theme.ts";
import { Conversation } from "../views/Conversation.tsx";
import { ASK_CALL, type Ending, Film } from "./film.ts";
import { type Say, scenes } from "./scenes.ts";

type Version = "now" | StepsVariant;
type Order = { readonly scene: string; readonly ending: Ending; readonly lang: Language; readonly theme: "light" | "dark" };
interface Lab {
  load(order: Order, at: "middle" | "start" | "end", plays: boolean): void;
  play(plays: boolean): void;
  toggle(open: boolean): void;
  /** For checks: the time it shows, and a moment of it. */
  seek(at: "middle" | "start" | "end" | number): void;
  readonly film: () => { at: number; middleAt: number; endAt: number };
}
declare global {
  interface Window {
    LAB?: Lab;
  }
}

const say =
  (lang: Language): Say =>
  (en, zh) =>
    lang === "zh-CN" ? zh : en;
const params = new URLSearchParams(location.search);

/** What was said before: the turn is looked at under it. */
function before(l: Say): ConversationView {
  const talk: readonly (readonly [ask: string, answer: string])[] = [
    [
      l("What is left before the release?", "发版前还差什么？"),
      l("Two things: the notes, and a last look at the export on an older Mac.", "两件事：更新说明，还有在旧款 Mac 上再看一遍导出。"),
    ],
    [
      l("Write the notes, I’ll look at the Mac.", "说明你来写，Mac 我看。"),
      l(
        "Done. They say what is new in three lines:\n\n- Trips can be exported as a PDF.\n- The map opens twice as fast.\n- Shared trips show who changed what.",
        "写好了，三行说清新内容：\n\n- 行程可以导出成 PDF。\n- 地图打开快了一倍。\n- 共享的行程会显示谁改了什么。",
      ),
    ],
    [l("Good. Send it out.", "可以，发吧。"), l("It is on its way; it reaches everyone within the hour.", "已经发出去了，一小时内所有人都能收到。")],
    [
      l("Is the new release out?", "新版本发了吗？"),
      l(
        "It went out this morning. Three people wrote that some pages of the PDF are blank; everything else is quiet.",
        "今天早上发的。有三个人反馈 PDF 有几页是空白的，其他都正常。",
      ),
    ],
  ];
  const entries = talk.flatMap(([ask, text], i): ProjectedEntry[] => [
    { seq: i * 2 + 1, id: `old-${i}-ask`, kind: "user", text: ask },
    { seq: i * 2 + 2, id: `old-${i}`, kind: "assistant", parts: [{ type: "text", text }] },
  ]);
  return { loaded: true, entries, total: entries.length, state: { running: false, streaming: false }, draft: { parts: [] }, unsent: [], loadingHistory: false };
}

const client = new GookoClient();

/** One version, which the controls around it (or a check) drive through `window.LAB`. */
function Stage({ version }: { version: Version }) {
  const [view, setView] = useState<ConversationView>(() => before(say(language())));
  const [round, setRound] = useState(0);
  const shown = useRef(view);
  shown.current = view;
  useEffect(() => {
    let film: Film | undefined;
    let start = before(say(language()));
    let at = 0;
    let base = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    const momentOf = (where: "middle" | "start" | "end" | number) =>
      typeof where === "number" ? where : where === "middle" ? film!.middleAt : where === "end" ? film!.endAt : 0;
    const lab: Lab = {
      load(order, where, plays) {
        setThemeMode(order.theme);
        setLanguage(order.lang);
        const l = say(order.lang);
        const scene = scenes(l).find(({ id }) => id === order.scene)!;
        film = new Film(scene, order.ending, l);
        start = before(l);
        setRound((n) => n + 1);
        lab.seek(where);
        lab.play(plays);
      },
      seek(where) {
        at = momentOf(where);
        base = Date.now() - at;
        setView(film!.viewAt(start, at, base));
      },
      play(plays) {
        clearInterval(timer);
        if (!plays || !film) return;
        base = Date.now() - at;
        setView(film.viewAt(start, at, base));
        timer = setInterval(() => {
          const to = Date.now() - base;
          const from = at;
          at = to;
          setView((v) => film!.between(v, from, to, base));
          if (to > film!.endAt) clearInterval(timer);
        }, 30);
      },
      toggle(open) {
        const turn = [...document.querySelectorAll("article[data-item-id], article")].findLast((el) => el.querySelector("button[aria-expanded]"));
        const head = turn?.querySelector<HTMLElement>("button[aria-expanded]");
        if (head && (head.getAttribute("aria-expanded") === "true") !== open) head.click();
      },
      film: () => ({ at, middleAt: film!.middleAt, endAt: film!.endAt }),
    };
    window.LAB = lab;
    lab.load(
      {
        scene: params.get("scene") ?? "usual",
        ending: (params.get("ending") as Ending | null) ?? "done",
        lang: (params.get("lang") as Language | null) ?? "zh-CN",
        theme: params.get("theme") === "dark" ? "dark" : "light",
      },
      (params.get("at") as "middle" | "start" | "end" | null) ?? "middle",
      params.has("play"),
    );
    return () => clearInterval(timer);
  }, []);
  const asks = view.draft.parts.some((part) => part.type === "tool_call" && part.callId === ASK_CALL);
  return (
    <StepsVariantContext value={version === "now" ? undefined : version}>
      <div {...stylex.props(styles.stage)}>
        <Conversation
          key={round}
          id={`lab-${round}`}
          kind="session"
          view={view}
          client={client}
          pendingAskCallId={asks ? ASK_CALL : undefined}
          onRevealDecision={() => {}}
        />
        <div {...stylex.props(styles.foot)}>
          <div {...stylex.props(styles.composer)} />
        </div>
      </div>
    </StepsVariantContext>
  );
}

const VERSIONS: readonly { value: Version; label: string; about: string }[] = [
  { value: "now", label: "现在", about: "正式版的样子" },
  { value: "a", label: "A", about: "收起只留一句话和当前这步，点开是全部步骤" },
  { value: "b", label: "B", about: "收起多留最近三步，点开和 A 一样" },
  { value: "c", label: "C", about: "收起和 A 一样，点开先看每句话下面做了几件事" },
];
/** The page is for the person who picks a version: its own words are in their language only. */
const WORDS = {
  content: "内容",
  ending: "结尾",
  which: "看哪一版",
  width: "宽度",
  language: "语言",
  look: "外观",
  play: "从头播放",
  middle: "运行到一半",
  end: "直接到结尾",
  openAll: "全部展开",
  closeAll: "全部收起",
} as const;
const ENDINGS: readonly { value: Ending; label: string }[] = [
  { value: "done", label: "做完" },
  { value: "stopped", label: "停下" },
  { value: "error", label: "出错" },
  { value: "ask", label: "等你回答" },
];

function Compare() {
  const [scene, setScene] = useState("usual");
  const [ending, setEnding] = useState<Ending>("done");
  const [lang, setLang] = useState<Language>("zh-CN");
  const [theme, setTheme] = useState<"light" | "dark">(() => (themeMode() === "dark" ? "dark" : "light"));
  const [only, setOnly] = useState<Version | "all">("all");
  const [width, setWidth] = useState<"wide" | "narrow">("wide");
  const [plays, setPlays] = useState(false);
  const frames = useRef(new Map<Version, HTMLIFrameElement>());
  const list = useMemo(() => scenes(say("zh-CN")), []);
  const all = (act: (lab: Lab) => void) => {
    for (const frame of frames.current.values()) if (frame.contentWindow?.LAB) act(frame.contentWindow.LAB);
  };
  const order = { scene, ending, lang, theme };
  const load = (change: Partial<Order>, at: "middle" | "start" | "end" = "middle", play = false) => {
    setPlays(play);
    all((lab) => lab.load({ ...order, ...change }, at, play));
  };
  const shown = VERSIONS.filter(({ value }) => only === "all" || value === only);
  return (
    <div {...stylex.props(styles.page)}>
      <header {...stylex.props(styles.bar)}>
        <Select
          size="sm"
          aria-label={WORDS.content}
          options={list.map(({ id, name }) => ({ value: id, label: name }))}
          value={scene}
          onChange={(next) => {
            setScene(next);
            load({ scene: next });
          }}
        />
        <SegmentedControl
          size="sm"
          aria-label={WORDS.ending}
          options={[...ENDINGS]}
          value={ending}
          onChange={(next) => {
            setEnding(next);
            load({ ending: next }, next === "done" ? "middle" : "end");
          }}
        />
        <Button size="sm" onClick={() => load({}, "start", true)}>
          {WORDS.play}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setPlays(!plays);
            all((lab) => lab.play(!plays));
          }}
        >
          {plays ? "暂停" : "继续播放"}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => load({}, "middle")}>
          {WORDS.middle}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => load({}, "end")}>
          {WORDS.end}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => all((lab) => lab.toggle(true))}>
          {WORDS.openAll}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => all((lab) => lab.toggle(false))}>
          {WORDS.closeAll}
        </Button>
        <SegmentedControl
          size="sm"
          aria-label={WORDS.which}
          options={[{ value: "all" as const, label: "并排" }, ...VERSIONS.map(({ value, label }) => ({ value, label }))]}
          value={only}
          onChange={setOnly}
        />
        <SegmentedControl
          size="sm"
          aria-label={WORDS.width}
          options={[
            { value: "wide" as const, label: "正常宽" },
            { value: "narrow" as const, label: "窄窗口" },
          ]}
          value={width}
          onChange={setWidth}
        />
        <SegmentedControl
          size="sm"
          aria-label={WORDS.language}
          options={[
            { value: "zh-CN" as const, label: "中文" },
            { value: "en" as const, label: "English" },
          ]}
          value={lang}
          onChange={(next) => {
            setLang(next);
            load({ lang: next });
          }}
        />
        <SegmentedControl
          size="sm"
          aria-label={WORDS.look}
          options={[
            { value: "light" as const, label: "浅色" },
            { value: "dark" as const, label: "深色" },
          ]}
          value={theme}
          onChange={(next) => {
            setTheme(next);
            setThemeMode(next);
            load({ theme: next });
          }}
        />
      </header>
      <main {...stylex.props(styles.grid, only !== "all" && styles.gridOne)}>
        {shown.map(({ value, label, about }) => (
          <section key={value} {...stylex.props(styles.cell)}>
            <h2 {...stylex.props(styles.name)}>
              {label}
              <span {...stylex.props(styles.about)}>{about}</span>
            </h2>
            <Frame
              title={label}
              src={`?v=${value}&scene=${scene}&ending=${ending}&lang=${lang}&theme=${theme}${ending === "done" ? "" : "&at=end"}`}
              narrow={width === "narrow"}
              frameRef={(el) => {
                if (el) frames.current.set(value, el);
                else frames.current.delete(value);
              }}
            />
          </section>
        ))}
      </main>
    </div>
  );
}

/** Its address is only what it opens on: the controls load the rest into the page that is there. */
function Frame({ title, src, narrow, frameRef }: { title: string; src: string; narrow: boolean; frameRef: (el: HTMLIFrameElement | null) => void }) {
  const [opensOn] = useState(src);
  return <iframe title={title} src={opensOn} ref={frameRef} {...stylex.props(styles.frame, narrow && styles.frameNarrow)} />;
}

const styles = stylex.create({
  stage: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, backgroundColor: colors.panel },
  foot: { paddingInline: layout.columnInset, paddingBlock: 12 },
  composer: { height: 44, borderRadius: radii.lg, boxShadow: shadows.hairlineStrong },
  page: { display: "flex", flexDirection: "column", height: "100%", backgroundColor: colors.page },
  bar: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, paddingBlock: 10, paddingInline: 16 },
  grid: { flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gridAutoRows: "1fr", gap: 12, paddingInline: 16, paddingBottom: 16 },
  gridOne: { gridTemplateColumns: "1fr" },
  cell: { display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, gap: 4 },
  name: { margin: 0, fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: 500, color: colors.strong },
  about: { marginInlineStart: 12, fontWeight: 400, color: colors.muted },
  frame: { flex: 1, minHeight: 0, width: "100%", borderWidth: 0, borderRadius: radii.md, boxShadow: shadows.hairlineStrong },
  frameNarrow: { width: 380 },
});

const version = params.get("v") as Version | null;
createRoot(document.getElementById("root")!).render(<TooltipProvider>{version ? <Stage version={version} /> : <Compare />}</TooltipProvider>);
