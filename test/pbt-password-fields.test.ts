// Whatever windows show and in whatever order they are read, nothing an agent may act on is a password field
// (src/computer-snapshots.ts). A small stand-in for cua-driver: rows with tokens `<snapshot>:<row>`, reads that are
// whole, narrowed or a diff, and reads the tracker never hears of (a run_script's).
import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { SnapshotTracker } from "../src/computer-snapshots.ts";

interface Row {
  readonly id: number;
  readonly secure: boolean;
}

/** How much smaller than the window the picture of a read is, in turn: the driver's cap on it, or a window made larger. */
const SCALES = [1, 0.5, 2];

const element = (snapshot: string, row: number, { id, secure }: Row, scale: number) => ({
  element_token: `${snapshot}:${row}`,
  role: "AXTextField",
  ...(secure ? { subrole: "AXSecureTextField" } : {}),
  label: `Field ${id}`,
  frame: { x: 700, y: 900 + id * 20, w: 100, h: 10 },
  screenshot_frame: { x: 0, y: id * 20 * scale, w: 100 * scale, h: 10 * scale },
});

const step = gen.record({
  kind: gen.constantFrom("full", "narrowed", "diff", "unheard", "act", "toggle", "insert"),
  row: gen.int(0, 7),
  /** How many reads back a diff's base is: 0, the newest. */
  back: gen.int(0, 2),
});

propTest(
  "no token or point an agent may act on is a password field, whatever was read before",
  property(gen.array(gen.bool(), { minLength: 1, maxLength: 4 }), gen.array(step, { minLength: 1, maxLength: 14 }), (secure, steps) => {
    const tracker = new SnapshotTracker();
    let ids = 0;
    let screen: Row[] = secure.map((is) => ({ id: ids++, secure: is }));
    const snapshots: { readonly name: string; readonly rows: readonly Row[] }[] = [];
    /** Password fields the tracker was shown in the last whole read, and since. */
    let shown = new Set<Row>();
    const snap = () => {
      const taken = { name: `s${snapshots.length + 1}`, rows: screen };
      snapshots.push(taken);
      return taken;
    };
    /** Of the last read the tracker was shown: a point counts in its pixels. */
    let scale = 1;
    const record = (name: string, rows: readonly (readonly [number, Row])[], more: object, scope?: { max_elements: number }) => {
      for (const [, row] of rows) if (row.secure) shown.add(row);
      scale = SCALES[snapshots.length % SCALES.length]!;
      const elements = rows.map(([at, row]) => element(name, at, row, scale));
      const picture = { screenshot_width: 200 * scale, screenshot_height: 600 * scale };
      tracker.recordObservation("c1", 1, 2, { snapshot_id: name, elements, ...picture, ...more }, scope ?? {});
    };

    for (const { kind, row: picked, back } of steps) {
      const at = picked % screen.length;
      if (kind === "toggle") screen = screen.map((row, i) => (i === at ? { id: ids++, secure: !row.secure } : row));
      else if (kind === "insert") screen = [{ id: ids++, secure: picked % 2 === 0 }, ...screen].slice(0, 8);
      else if (kind === "act") tracker.invalidate("c1", 1, 2);
      else if (kind === "unheard") snap();
      else if (kind === "diff" && snapshots.length > back) {
        const base = snapshots.at(-1 - back)!;
        const { name, rows } = snap();
        const renumbered = rows.length !== base.rows.length;
        const changed = rows.flatMap((row, i) => (row !== base.rows[i] ? [[i, row] as const] : []));
        const lines = [...(renumbered ? ["reindexed: 0-1 -> 1-2"] : []), ...changed.map(([i]) => `~ [${i}]`)];
        // The focused row is named without a word on what it is.
        const focused = { element_token: `${name}:${at}`, label: `Field ${rows[at]!.id}` };
        record(name, changed, { since: base.name, tree_diff: lines.join("\n"), diff_counts: { changed: changed.length }, focused_element: focused });
      } else if (kind !== "diff") {
        const { name, rows } = snap();
        const listed = rows.map((row, i) => [i, row] as const);
        if (kind === "full") {
          shown = new Set();
          record(name, listed, {});
        } else record(name, listed.slice(at, at + 1), { truncated: true }, { max_elements: 1 });
      }

      const target = { pid: 1, window_id: 2 };
      for (const { name, rows } of snapshots)
        rows.forEach((row, i) => {
          if (row.secure)
            assert.equal(tracker.validateMutation("c1", { ...target, element_token: `${name}:${i}` }).ok, false, `row ${i} of ${name} is a password field`);
        });
      for (const row of shown) {
        assert.equal(
          tracker.validateMutation("c1", { ...target, x: 50 * scale, y: (row.id * 20 + 5) * scale }).ok,
          false,
          `a point in password field ${row.id}`,
        );
      }
    }
  }),
);
