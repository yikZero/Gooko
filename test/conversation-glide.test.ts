import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { glideAt, glideFrames, glideOn } from "../apps/desktop/src/views/conversation/glide.ts";
import { type ReaderEvent, type ReaderPlace, readerAfter } from "../apps/desktop/src/views/conversation/readerPlace.ts";

const VIEW = 800;

describe("the messages glide to where the list is", () => {
  it("goes one way and never past the end, whatever joins it on the way", () => {
    let glide = glideOn(undefined, 0, 400, VIEW, true);
    let began = 0;
    let shown = -glideAt(glide, 0).off;
    let end = 0;
    for (let ms = 0; ms < 1500; ms += 8) {
      if (ms % 80 === 0 && ms < 500) {
        glide = glideOn(glide, ms - began, 24, VIEW, false);
        began = ms;
        end += 24;
      }
      const at = end - glideAt(glide, ms - began).off;
      assert.ok(at >= shown - 1e-6, `back by ${shown - at} at ${ms} ms`);
      assert.ok(at <= end + 1e-6, `past the end at ${ms} ms`);
      shown = at;
    }
    assert.ok(end - shown < 0.01);
  });

  it("an end that comes closer on the way is not gone past", () => {
    for (const by of [-40, -90, -99, -130, -300]) {
      const glide = glideOn(undefined, 0, 400, VIEW, true);
      const on = glideOn(glide, 150, by, VIEW, false);
      for (let ms = 0; ms < 1500; ms += 8) assert.ok(glideAt(on, ms).off >= -1e-6, `${by}: past the end by ${-glideAt(on, ms).off} at ${ms} ms`);
    }
  });

  it("sent back up on the way, it turns there from where it shows", () => {
    const on = glideOn(glideOn(undefined, 0, 400, VIEW, true), 100, -600, VIEW, true);
    let shown = glideAt(on, 0).off;
    assert.ok(shown < -200);
    for (let ms = 8; ms < 1500; ms += 8) {
      const { off } = glideAt(on, ms);
      assert.ok(off >= shown - 1e-6 && off <= 1e-6, `${shown} -> ${off} at ${ms} ms`);
      shown = off;
    }
  });

  it("from more than a view away it is there at once, also when that much comes on the way", () => {
    const gliding = glideOn(undefined, 0, 400, VIEW, true);
    for (const there of [glideOn(undefined, 0, VIEW + 1, VIEW, true), glideOn(undefined, 0, -5000, VIEW, true), glideOn(gliding, 50, 5000, VIEW, false)]) {
      assert.ok(glideFrames(there).keyframes.every((k) => k.transform === "translateY(0.00px)"));
    }
  });
});

describe("only the reader changes where they are", () => {
  const place = (from: ReaderPlace, ...events: ReaderEvent[]) => events.reduce(readerAfter, from);

  it("rows growing never take a follower off the bottom, one pixel up does", () => {
    assert.equal(place("following", { type: "scrolled", byReader: false, moved: 0, dist: 600 }), "following");
    assert.equal(place("following", { type: "scrolled", byReader: true, moved: -1, dist: 1.5 }), "reading");
  });

  it("follows again near the bottom only on the way down", () => {
    assert.equal(place("reading", { type: "scrolled", byReader: false, moved: 20, dist: 79 }), "following");
    assert.equal(place("reading", { type: "scrolled", byReader: false, moved: -20, dist: 79 }), "reading");
    assert.equal(place("reading", { type: "scrolled", byReader: false, moved: 0, dist: 79 }), "reading");
  });

  it("a message being fetched is waited for, unless they ask for the bottom", () => {
    assert.equal(place("jumping", { type: "scrolled", byReader: false, moved: 5, dist: 0 }), "jumping");
    assert.equal(place("jumping", { type: "toBottom" }), "following");
  });

  it("taking over a jump on its way reads there, a glide down too unless it had arrived", () => {
    assert.equal(place("following", { type: "tookOver", dist: 200 }), "reading");
    assert.equal(place("following", { type: "tookOver", dist: 0 }), "following");
  });
});
