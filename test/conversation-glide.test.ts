import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Glide, glideAt, glideFrames, glideOn } from "../apps/desktop/src/views/conversation/glide.ts";
import { type ReaderEvent, type ReaderPlace, readerAfter } from "../apps/desktop/src/views/conversation/readerPlace.ts";

const VIEW = 800;

describe("the messages glide to where the list is", () => {
  it("goes one way and never past the end, whatever joins it on the way", () => {
    let glide = glideOn(undefined, 0, 400, VIEW);
    let began = 0;
    let shown = -glideAt(glide, 0).off;
    let end = 0;
    for (let ms = 0; ms < 1500; ms += 8) {
      if (ms % 80 === 0 && ms < 500) {
        glide = glideOn(glide, ms - began, 24, VIEW);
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

  it("fades from more than a view away: nothing that shows moves far", () => {
    const { keyframes } = glideFrames(glideOn(undefined, 0, 5000, VIEW));
    const off = (k: Keyframe) => Number.parseFloat(String(k.transform).slice("translateY(".length));
    for (let i = 1; i < keyframes.length; i++) {
      const by = Math.abs(off(keyframes[i]!) - off(keyframes[i - 1]!));
      assert.ok(by < 30 || (keyframes[i]!.opacity === 0 && keyframes[i - 1]!.opacity === 0), `${by} px while it shows`);
    }
    assert.deepEqual([off(keyframes.at(-1)!), keyframes.at(-1)!.opacity], [0, 1]);
  });

  it("what arrives while the old place fades out leaves it where it is on screen", () => {
    const fading = glideOn(undefined, 0, 5000, VIEW);
    const on: Glide = glideOn(fading, 40, 60, VIEW);
    assert.equal(glideAt(on, 40).off, 5060);
    assert.equal(glideAt(on, 40).shows, glideAt(fading, 40).shows);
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
