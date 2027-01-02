// Tear model: whose a task is once its session stopped (src/tasks/hand-backs.ts), over a Map instead of SQLite.
//
// Two tasks of one assistant, whose turns end well, break off or are stopped, or never come; checks that run, finish,
// start again on a new commit or never end; a restart at any moment; the session or its person going on meanwhile.
// 1. A stopped task nobody works on is on its person's list: never left with an assistant that has read its result, is
//    not at work and has nothing more to hear of it, for longer than the limit.
// 2. Once everything is quiet no task is still with the assistant, and its person has a line on each to go by.
// 3. One result of the checks wakes the assistant once, and a result held back for them wakes it not before.
import { assert, type Choice, choice, host, test } from "@anomaly/tear/mbt";
import { type HandBack, HandBacks, HOLD_MS, LATE_MS, LIMIT_MS, type Looked } from "../../src/tasks/hand-backs.ts";

const BUG = "a-broken-turn-keeps-the-task";
const ASSISTANT = "main";
const TASKS = ["t1", "t2"] as const;
type Task = (typeof TASKS)[number];
const MIN = 60_000;
const STEPS = 40;

type Act =
  | { op: "session_works"; task: Task }
  | { op: "session_stops"; task: Task; holds: boolean; todo: boolean }
  | { op: "checks"; task: Task; to: "run" | "over" }
  | { op: "assistant_wakes" }
  | { op: "assistant_writes"; task: Task; what: "needs" | "waits" }
  | { op: "assistant_ends"; how: "done" | "failed" | "stopped"; job: boolean }
  | { op: "github_answers" }
  | { op: "assistant_goes_on" }
  | { op: "person_asks" }
  | { op: "minutes"; n: number }
  | { op: "restart" }
  | { op: "all_quiet" };

interface TaskState {
  running: boolean;
  /** Its checks: none, running since, or a result with its number. */
  checks: { kind: "none" } | { kind: "run"; since: number } | { kind: "over"; result: number };
  told: number;
  note: boolean;
  /** What its person reads on it. */
  line: string | undefined;
}

interface Snap {
  readonly running: readonly Task[];
  readonly held: readonly Task[];
  readonly assistantWorks: boolean;
  readonly canWake: boolean;
  readonly goesOn: boolean;
  readonly ends: number;
  readonly broken: string | undefined;
}

class World {
  readonly rows = new Map<string, HandBack>();
  readonly tasks: Record<Task, TaskState> = {
    t1: { running: true, checks: { kind: "none" }, told: 0, note: false, line: undefined },
    t2: { running: true, checks: { kind: "none" }, told: 0, note: false, line: undefined },
  };
  now = 1_000_000;
  works = false;
  results = 0;
  /** Ends of its turns that wait for GitHub: what a restart forgets. */
  ends: { readonly looked: Looked; readonly read: ReadonlyMap<Task, number> }[] = [];
  /** What the turn that goes on has read, by how often each task had changed hands by then. */
  read = new Map<Task, number>();
  readonly moves = { t1: 0, t2: 0 };
  /** A command of its own starts its next turn. */
  job = false;
  readonly handed = new Map<string, number>();
  broken: string | undefined;
  handBacks: HandBacks;
  readonly #bug: string | undefined;

  constructor(bug: string | undefined) {
    this.#bug = bug;
    this.handBacks = this.#open();
  }

  #open(): HandBacks {
    const of = (task: string) => this.tasks[task as Task];
    return new HandBacks({
      rows: {
        get: (id) => this.rows.get(id),
        set: (row) => this.rows.set(row.task, row),
        delete: (id) => this.rows.delete(id),
        all: () => [...this.rows.values()],
      },
      now: () => this.now,
      unread: (_assistant, task) => of(task).note,
      working: () => this.works,
      there: () => true,
      awaitsJob: () => this.job,
      checks: (task) => this.checksOf(task as Task),
      wake: (_assistant, task) => {
        if (!of(task).note) this.broken ??= `woken for ${task} without a result to read`;
        if (this.checksOf(task as Task) === "waits" && this.now - (this.handed.get(task) ?? 0) < HOLD_MS)
          this.broken ??= `woken for ${task} while its checks run`;
      },
      tell: (_assistant, task) => {
        const { checks, told } = of(task);
        if (checks.kind === "over" && told === checks.result) this.broken ??= `told of one result of ${task} twice`;
        of(task).note = true;
      },
      checksCame: ({ task, todo }) => {
        if (of(task).line === "waits") of(task).line = todo ?? undefined;
      },
      returned: ({ task }) => {
        of(task).line ??= "not looked at";
      },
      changed: () => undefined,
    });
  }

  checksOf(task: Task): "waits" | "untold" | "quiet" {
    const { checks, told } = this.tasks[task];
    if (checks.kind === "none") return "quiet";
    if (checks.kind === "run") return this.now - checks.since < LATE_MS ? "waits" : told === -1 ? "quiet" : "untold";
    return told === checks.result ? "quiet" : "untold";
  }

  /** The assistant's turn begins with what is there for it, as `takeNotes` hands it over. */
  wake(): void {
    const waiting = this.handBacks.waiting(ASSISTANT);
    const given = TASKS.filter((task) => this.tasks[task].note && !waiting.includes(task));
    if (!given.length) return;
    this.works = true;
    for (const id of given) {
      const task = this.tasks[id];
      task.note = false;
      this.moves[id] += 1;
      this.read.set(id, this.moves[id]);
      const row = this.rows.get(id);
      if (row && !row.over) this.rows.set(id, { ...row, at: this.now, until: null });
      if (task.checks.kind === "over") task.told = task.checks.result;
      else if (task.checks.kind === "run" && this.checksOf(id) !== "waits") task.told = -1;
    }
  }

  step(act: Act): void {
    // No two things a turn apart share a millisecond.
    this.now += 1;
    if ("task" in act) this.moves[act.task] += 1;
    switch (act.op) {
      case "session_works":
        Object.assign(this.tasks[act.task], { running: true, line: undefined });
        this.handBacks.clear(act.task);
        return;
      case "session_stops": {
        const todo = act.todo ? "todo" : null;
        Object.assign(this.tasks[act.task], { running: false, note: true, line: todo ?? undefined });
        this.handed.set(act.task, this.now);
        this.handBacks.hand(act.task, ASSISTANT, todo, act.holds);
        if (act.holds) this.handBacks.checksRead(act.task);
        return;
      }
      case "checks":
        this.tasks[act.task].checks = act.to === "run" ? { kind: "run", since: this.now } : { kind: "over", result: ++this.results };
        if (act.to === "run" && this.tasks[act.task].told === -1) this.tasks[act.task].told = 0;
        this.handBacks.checksRead(act.task);
        return;
      case "assistant_wakes":
        this.wake();
        return;
      case "assistant_writes": {
        const task = this.tasks[act.task];
        if (task.running) return;
        task.line = act.what;
        this.handBacks.wrote(act.task, act.what === "waits");
        if (act.what === "needs" && this.handBacks.held(act.task)) this.broken ??= `${act.task} is its person's and still held`;
        return;
      }
      case "assistant_ends":
        this.works = false;
        if (act.how === "failed" && this.#bug === BUG) return;
        this.job = act.job;
        this.ends.push({ looked: this.handBacks.looked(ASSISTANT, act.how), read: act.job ? new Map() : this.read });
        // What it has read goes on into the turn its command starts.
        if (!act.job) this.read = new Map();
        return;
      case "github_answers": {
        const end = this.ends.shift();
        if (!end) return;
        const still = [...end.read].filter(([task, move]) => this.moves[task] === move && this.handBacks.held(task));
        this.handBacks.turnEnded(end.looked);
        // What a turn read goes by how that turn ended, whichever others ran meanwhile.
        for (const [task] of still) {
          if (this.rows.has(task) === (end.looked.how === "done")) continue;
          this.broken ??= `${task} was read by a turn that was ${end.looked.how}, and went on as if not`;
        }
        return;
      }
      case "person_asks":
        this.works = true;
        return;
      case "assistant_goes_on":
        this.job = false;
        this.works = true;
        return;
      case "minutes":
        for (let i = 0; i < act.n; i += 1) {
          this.now += MIN;
          // GitHub is not waited for longer than that.
          while (this.ends.length) this.step({ op: "github_answers" });
          for (const task of TASKS) this.handBacks.checksRead(task);
          // Planted: nothing looks after one whose assistant broke off.
          if (this.#bug !== BUG) this.handBacks.tick();
        }
        return;
      case "restart":
        // The turn it was in is lost without an end, as on a crash.
        this.works = false;
        this.job = false;
        this.ends = [];
        this.read = new Map();
        this.handBacks = this.#open();
        // The first look of the server that starts.
        if (this.#bug !== BUG) this.handBacks.tick();
        return;
      case "all_quiet":
        // The assistant never comes back: no more wakes, no more ends.
        this.works = false;
        this.job = false;
        while (this.ends.length) this.step({ op: "github_answers" });
        for (const task of TASKS) this.tasks[task].running = false;
        this.step({ op: "minutes", n: (HOLD_MS + LATE_MS * 2 + LIMIT_MS * 2) / MIN });
        for (const id of TASKS) {
          if (this.handBacks.held(id)) this.broken ??= `${id} is still with an assistant that is gone`;
          else if (this.rows.has(id) === false && this.stoppedOnce.has(id) && !this.tasks[id].line) this.broken ??= `${id} came back without a word`;
        }
        return;
    }
  }

  readonly stoppedOnce = new Set<Task>();

  snapshot(): Snap {
    for (const id of TASKS) {
      const row = this.handBacks.held(id);
      if (this.tasks[id].running) {
        this.stoppedOnce.delete(id);
        if (row) this.broken ??= `${id} is at work and held`;
        continue;
      }
      if (row) this.stoppedOnce.add(id);
      if (!row) continue;
      if (row.until !== null && this.now >= row.until) this.broken ??= `${id} waits for its checks beyond its time`;
      if (row.until === null && this.now - row.at > LIMIT_MS && !((this.works || this.job) && !this.tasks[id].note))
        this.broken ??= `${id} lies with the assistant beyond the limit`;
    }
    const waiting = this.handBacks.waiting(ASSISTANT);
    return {
      running: TASKS.filter((task) => this.tasks[task].running),
      held: TASKS.filter((task) => this.handBacks.held(task)),
      assistantWorks: this.works,
      goesOn: this.job && !this.works,
      ends: this.ends.length,
      canWake: !this.works && TASKS.some((task) => this.tasks[task].note && !waiting.includes(task)),
      broken: this.broken,
    };
  }
}

const world = host<World, Act, void, Snap>({
  open: (ctx) => new World(ctx.bug),
  act: async (app, act) => app.step(act),
  observe: (app) => app.snapshot(),
  close: () => undefined,
});

export default test<Act, { step: number }, { world: typeof world }>({
  id: "hand-backs",
  description: "A stopped task nobody works on is on its person's list, whatever the assistant, the checks and the server do",
  maxSteps: STEPS,
  bug: BUG,
  hosts: { world },
  state: () => ({ step: 0 }),

  choices(w): Choice<Act>[] {
    if (w.state.step === STEPS - 1) return [choice<Act>({ op: "all_quiet" }, 1)];
    const snap = w.snapshots.world;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "minutes", n: 1 }, 3),
      choice<Act>({ op: "minutes", n: 11 }, 2),
      choice<Act>({ op: "minutes", n: 31 }, 1),
      choice<Act>({ op: "restart" }, 1),
    ];
    if (snap.ends) out.push(choice<Act>({ op: "github_answers" }, 5));
    if (!snap.assistantWorks && !snap.goesOn) out.push(choice<Act>({ op: "person_asks" }, 2));
    if (snap.goesOn) out.push(choice<Act>({ op: "assistant_goes_on" }, 3));
    if (snap.canWake) out.push(choice<Act>({ op: "assistant_wakes" }, 6));
    if (snap.assistantWorks) {
      out.push(choice<Act>({ op: "assistant_ends", how: "done", job: false }, 4), choice<Act>({ op: "assistant_ends", how: "done", job: true }, 1));
      out.push(choice<Act>({ op: "assistant_ends", how: "failed", job: false }, 2));
      out.push(choice<Act>({ op: "assistant_ends", how: "stopped", job: false }, 1));
    }
    for (const task of TASKS) {
      if (snap.running.includes(task)) {
        for (const holds of [true, false]) for (const todo of [true, false]) out.push(choice<Act>({ op: "session_stops", task, holds, todo }, 2));
        continue;
      }
      out.push(choice<Act>({ op: "session_works", task }, 1));
      out.push(choice<Act>({ op: "checks", task, to: "run" }, 2), choice<Act>({ op: "checks", task, to: "over" }, 2));
      if (snap.assistantWorks)
        out.push(choice<Act>({ op: "assistant_writes", task, what: "needs" }, 1), choice<Act>({ op: "assistant_writes", task, what: "waits" }, 1));
    }
    return out;
  },

  async act(w, act) {
    w.state.step += 1;
    await w.hosts.world.send(act);
  },

  check(w) {
    const { broken } = w.snapshots.world;
    assert(broken === undefined, "a-stopped-task-is-seen", broken ?? "");
  },
});
