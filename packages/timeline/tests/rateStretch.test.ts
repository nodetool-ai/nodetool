import { describe, expect, it } from "vitest";
import {
  RATE_STRETCH_MAX_SPEED,
  RATE_STRETCH_MIN_SPEED,
  rateStretchClips,
  retimeClipSpeed
} from "../src/clipSpeed.js";
import type { TimelineClip } from "../src/types.js";

function clip(
  id: string,
  startMs: number,
  durationMs: number,
  extra: Partial<TimelineClip> = {}
): TimelineClip {
  return {
    id,
    trackId: "v1",
    name: id,
    startMs,
    durationMs,
    mediaType: "video",
    sourceType: "imported",
    status: "draft",
    locked: false,
    versions: [],
    ...extra
  };
}

const byId = (clips: TimelineClip[], id: string): TimelineClip => {
  const found = clips.find((c) => c.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};

describe("rateStretchClips", () => {
  it("slows a clip down to fill a longer end edge", () => {
    const out = rateStretchClips([clip("a", 0, 1000)], new Set(["a"]), "a", "end", 2000);
    expect(byId(out, "a")).toMatchObject({ startMs: 0, durationMs: 2000, speedMultiplier: 0.5 });
  });

  it("keeps the end in place for a start-edge stretch", () => {
    const out = rateStretchClips(
      [clip("a", 1000, 1000)],
      new Set(["a"]),
      "a",
      "start",
      500
    );
    expect(byId(out, "a")).toMatchObject({ startMs: 1500, durationMs: 500, speedMultiplier: 2 });
  });

  it.each([1, 2])("caps a start-edge stretch at timeline zero with source rate %s", (speed) => {
    const original = clip("a", 1000, 1000, { inPointMs: 500, outPointMs: 500 + 1000 * speed, speedMultiplier: speed });
    const [out] = rateStretchClips([original], new Set(["a"]), "a", "start", 3000);
    expect(out).toMatchObject({ startMs: 0, durationMs: 2000, speedMultiplier: speed / 2, inPointMs: 500, outPointMs: 500 + 1000 * speed });
    expect(out.startMs + out.durationMs).toBe(2000);
  });

  it("caps every linked member by the earliest start relative to its duration", () => {
    const clips = [
      clip("a", 1000, 1000, { linkId: "L" }),
      clip("b", 250, 500, { linkId: "L", trackId: "a1" })
    ];
    const out = rateStretchClips(clips, new Set(["a", "b"]), "a", "start", 3000);
    expect(byId(out, "a")).toMatchObject({ startMs: 500, durationMs: 1500 });
    expect(byId(out, "b")).toMatchObject({ startMs: 0, durationMs: 750 });
    for (const original of clips) {
      const retimed = byId(out, original.id);
      expect(retimed.startMs + retimed.durationMs).toBe(original.startMs + original.durationMs);
      expect(retimed.durationMs * retimed.speedMultiplier!).toBeCloseTo(original.durationMs);
    }
  });

  it("stops at the neighbour on the track", () => {
    const out = rateStretchClips(
      [clip("a", 0, 1000), clip("b", 1500, 1000)],
      new Set(["a"]),
      "a",
      "end",
      4000
    );
    expect(byId(out, "a").durationMs).toBe(1500);
  });

  it("stretches linked partners by the same factor", () => {
    const out = rateStretchClips(
      [
        clip("v", 0, 1000, { linkId: "L" }),
        clip("s", 0, 1000, { linkId: "L", trackId: "a1", mediaType: "audio" }),
        clip("x", 1200, 500, { trackId: "a1", mediaType: "audio" })
      ],
      new Set(["v", "s"]),
      "v",
      "end",
      3000
    );
    // The audio track's neighbour at 1200 holds both members to 1200.
    expect(byId(out, "v").durationMs).toBe(1200);
    expect(byId(out, "s").durationMs).toBe(1200);
    expect(byId(out, "s").speedMultiplier).toBeCloseTo(1000 / 1200);
  });

  it("clamps the speed to the stretch limits", () => {
    const slow = rateStretchClips([clip("a", 0, 100)], new Set(["a"]), "a", "end", 1e6);
    expect(byId(slow, "a").speedMultiplier).toBeCloseTo(RATE_STRETCH_MIN_SPEED);
    const fast = rateStretchClips([clip("a", 0, 1000)], new Set(["a"]), "a", "end", 1);
    expect(byId(fast, "a").speedMultiplier).toBeCloseTo(RATE_STRETCH_MAX_SPEED);
  });

  it("leaves a time-remapped clip alone", () => {
    const remapped = clip("a", 0, 1000, {
      timeRemap: { keyframes: [{ t: 0, sourceMs: 0 }] }
    });
    const out = rateStretchClips([remapped], new Set(["a"]), "a", "end", 2000);
    expect(byId(out, "a")).toBe(remapped);
  });

  it("unbakes speedBaked clips and scales from effective sourceRate 1", () => {
    const baked = clip("a", 0, 2000, {
      inPointMs: 0,
      outPointMs: 2000,
      speedMultiplier: 2,
      speedBaked: true,
      loopLengthMs: 1000,
      caption: { words: [{ word: "hi", startMs: 0, endMs: 1000 }] }
    });
    const [out] = rateStretchClips([baked], new Set(["a"]), "a", "end", 4000);
    expect(out).toMatchObject({
      durationMs: 4000,
      speedMultiplier: 0.5,
      speedBaked: false,
      loopLengthMs: 2000
    });
    expect(out!.caption!.words).toEqual([{ word: "hi", startMs: 0, endMs: 2000 }]);
  });
});

describe("retimeClipSpeed regressions", () => {
  it("preserves loop window outPointMs when a clamped clip remains looped", () => {
    const looped = clip("a", 0, 4000, {
      mediaType: "audio",
      inPointMs: 100,
      outPointMs: 1100,
      loopLengthMs: 1000
    });
    const neighbor = clip("b", 5000, 1000, { mediaType: "audio" });
    const out = retimeClipSpeed([looped, neighbor], new Set(["a"]), 0.5);
    expect(byId(out, "a")).toMatchObject({
      durationMs: 5000,
      speedMultiplier: 0.5,
      loopLengthMs: 2000,
      inPointMs: 100,
      outPointMs: 1100
    });
  });

  it("drops loopLengthMs and updates outPointMs when clamping shortens past one repeat", () => {
    const looped = clip("a", 0, 4000, {
      mediaType: "audio",
      inPointMs: 100,
      outPointMs: 3100,
      loopLengthMs: 3000
    });
    const neighbor = clip("b", 4500, 1000, { mediaType: "audio" });
    const out = retimeClipSpeed([looped, neighbor], new Set(["a"]), 0.5);
    const retimed = byId(out, "a");
    expect(retimed.durationMs).toBe(4500);
    expect(retimed.loopLengthMs).toBeUndefined();
    expect(retimed.outPointMs).toBe(2350);
  });

  it("unbakes speedBaked clips and scales duration, loop, and captions from rate 1", () => {
    const baked = clip("a", 0, 2000, {
      inPointMs: 0,
      outPointMs: 2000,
      speedMultiplier: 2,
      speedBaked: true,
      loopLengthMs: 500,
      caption: { words: [{ word: "go", startMs: 0, endMs: 1000 }] }
    });
    const [out] = retimeClipSpeed([baked], new Set(["a"]), 0.5);
    expect(out).toMatchObject({
      durationMs: 4000,
      speedMultiplier: 0.5,
      speedBaked: false,
      loopLengthMs: 1000
    });
    expect(out!.caption!.words).toEqual([{ word: "go", startMs: 0, endMs: 2000 }]);
  });
});
