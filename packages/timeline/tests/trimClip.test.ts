import { describe, expect, it } from "vitest";
import { applyAudioCrossfades } from "../src/audioCrossfade.js";
import { trimClip } from "../src/trimClip.js";
import type { TimelineClip } from "../src/types.js";

function makeBaseClip(): TimelineClip {
  return {
    id: "clip-1",
    trackId: "track-1",
    name: "Base clip",
    startMs: 1000,
    durationMs: 400,
    inPointMs: 200,
    outPointMs: 600,
    mediaType: "video",
    sourceType: "generated",
    dependencyHash: "dep-hash",
    lastGeneratedHash: "last-hash",
    currentAssetId: "asset-1",
    status: "generated",
    locked: false,
    versions: []
  };
}

describe("trimClip", () => {
  it("lets a hold extend through the audio crossfade source clamp", () => {
    const clip = makeBaseClip();
    clip.mediaType = "audio";
    clip.timeRemap = { keyframes: [{ t: 0, sourceMs: 333 }, { t: 1, sourceMs: 333 }] };
    const next = { ...clip, id: "next", startMs: 1400 };
    const result = applyAudioCrossfades([clip, next], new Set([clip.id, next.id]), 100,
      { sourceDurationMs: () => 600 });
    expect(result[0]?.durationMs).toBe(500);
    expect(result[0]?.outPointMs).toBe(600);
  });
  it("extends a hold past both source bounds without changing its source window", () => {
    const clip = makeBaseClip();
    clip.timeRemap = { keyframes: [{ t: 0, sourceMs: 333 }, { t: 1, sourceMs: 333 }] };
    const head = trimClip(clip, "start", 1000, 600);
    const tail = trimClip(clip, "end", 5000, 600);
    expect(head.startMs).toBe(0);
    expect(head.durationMs).toBe(1400);
    expect(tail.durationMs).toBe(5400);
    for (const piece of [head, tail]) {
      expect(piece.inPointMs).toBe(200);
      expect(piece.outPointMs).toBe(600);
      expect(piece.timeRemap).toEqual(clip.timeRemap);
    }
    expect(() => trimClip(clip, "start", 1001)).toThrow(/before zero/);
    expect(() => trimClip(clip, "end", -400)).toThrow(/non-positive/);
  });

  it("shrinks and grows from the start edge", () => {
    const clip = makeBaseClip();

    const shrunk = trimClip(clip, "start", -100, 1000);
    expect(shrunk.startMs).toBe(1100);
    expect(shrunk.durationMs).toBe(300);
    expect(shrunk.inPointMs).toBe(300);
    expect(shrunk.outPointMs).toBe(600);

    const grown = trimClip(clip, "start", 100, 1000);
    expect(grown.startMs).toBe(900);
    expect(grown.durationMs).toBe(500);
    expect(grown.inPointMs).toBe(100);
    expect(grown.outPointMs).toBe(600);
  });

  it("shrinks and grows from the end edge", () => {
    const clip = makeBaseClip();

    const shrunk = trimClip(clip, "end", -100, 1000);
    expect(shrunk.startMs).toBe(1000);
    expect(shrunk.durationMs).toBe(300);
    expect(shrunk.inPointMs).toBe(200);
    expect(shrunk.outPointMs).toBe(500);

    const grown = trimClip(clip, "end", 100, 1000);
    expect(grown.startMs).toBe(1000);
    expect(grown.durationMs).toBe(500);
    expect(grown.inPointMs).toBe(200);
    expect(grown.outPointMs).toBe(700);
  });

  it("throws when trim would result in zero or negative duration", () => {
    const clip = makeBaseClip();
    expect(() => trimClip(clip, "end", -400, 1000)).toThrow(
      /non-positive duration/
    );
    expect(() => trimClip(clip, "start", -500, 1000)).toThrow(
      /non-positive duration/
    );
  });

  it("throws when extending beyond source bounds", () => {
    const clip = makeBaseClip();

    expect(() => trimClip(clip, "start", 250, 1000)).toThrow(
      /before source start/
    );
    expect(() => trimClip(clip, "end", 500, 900)).toThrow(
      /beyond source out-point/
    );
  });

  it("throws when the start edge would move before zero on the timeline", () => {
    const clip: TimelineClip = {
      ...makeBaseClip(),
      startMs: 50,
      inPointMs: 200
    };
    expect(() => trimClip(clip, "start", 100, 1000)).toThrow(
      /before zero on the timeline/
    );
  });

  it("preserves generation hash fields", () => {
    const clip = makeBaseClip();
    const trimmed = trimClip(clip, "end", -50, 1000);

    expect(trimmed.dependencyHash).toBe(clip.dependencyHash);
    expect(trimmed.lastGeneratedHash).toBe(clip.lastGeneratedHash);
  });

  it("scales the source in/out points by playback rate for unbaked speed", () => {
    // 2x speed, not baked: each timeline-ms of trim hides/reveals 2ms of source.
    const clip: TimelineClip = { ...makeBaseClip(), speedMultiplier: 2 };

    const grownEnd = trimClip(clip, "end", 100, 2000);
    expect(grownEnd.durationMs).toBe(500); // timeline duration uses the raw delta
    expect(grownEnd.outPointMs).toBe(800); // 600 + 100 * 2 source-ms

    const grownStart = trimClip(clip, "start", 50, 2000);
    expect(grownStart.startMs).toBe(950); // timeline start uses the raw delta
    expect(grownStart.inPointMs).toBe(100); // 200 - 50 * 2 source-ms
  });

  it("checks the source bound after converting a timeline delta by playback rate", () => {
    const clip: TimelineClip = { ...makeBaseClip(), speedMultiplier: 2 };

    expect(() => trimClip(clip, "end", 201, 1000)).toThrow(
      /beyond source out-point/
    );
    expect(trimClip(clip, "end", 200, 1000).outPointMs).toBe(1000);
  });

  it("normalizes a fractional-rate trim that lands on the source bound", () => {
    const clip: TimelineClip = { ...makeBaseClip(), speedMultiplier: 1.3 };
    const deltaMs = (1000 - 600) / 1.3;

    const trimmed = trimClip(clip, "end", deltaMs, 1000);

    expect(trimmed.outPointMs).toBe(1000);
  });

  it("ignores the multiplier once speed is baked into the asset", () => {
    const clip: TimelineClip = {
      ...makeBaseClip(),
      speedMultiplier: 2,
      speedBaked: true
    };
    const grownEnd = trimClip(clip, "end", 100, 2000);
    expect(grownEnd.outPointMs).toBe(700); // baked → 1:1, 600 + 100
  });
});

describe("trimClip on a midi clip", () => {
  it("moves the window and keeps every note", () => {
    const clip: TimelineClip = {
      ...makeBaseClip(),
      mediaType: "midi",
      startMs: 0,
      durationMs: 1000,
      inPointMs: 0,
      outPointMs: 1000,
      notes: [
        { id: "n1", pitch: 60, velocity: 100, startTick: 0, durationTick: 960 },
        { id: "n2", pitch: 67, velocity: 90, startTick: 960, durationTick: 960 }
      ]
    };

    // A head trim hides the first note without deleting it.
    const trimmed = trimClip(clip, "start", -500);
    expect(trimmed.inPointMs).toBe(500);
    expect(trimmed.durationMs).toBe(500);
    expect(trimmed.notes).toEqual(clip.notes);
  });
});

describe("trimClip on clips with no source clock", () => {
  it.each(["image", "text", "shape", "adjustment", "group"] as const)(
    "extends a %s clip's head earlier",
    (mediaType) => {
      const clip: TimelineClip = {
        ...makeBaseClip(),
        mediaType,
        startMs: 2000,
        durationMs: 3000,
        inPointMs: undefined,
        outPointMs: undefined
      };

      const extended = trimClip(clip, "start", 1000);

      expect(extended.startMs).toBe(1000);
      expect(extended.durationMs).toBe(4000);
      expect(extended.inPointMs).toBe(0);
      expect(extended.outPointMs).toBe(4000);
    }
  );

  it("still refuses to extend a video before its source start", () => {
    expect(() => trimClip(makeBaseClip(), "start", 300)).toThrow(
      "cannot extend before source start"
    );
  });

  it("refuses non-finite deltaMs instead of producing NaN timings", () => {
    expect(() => trimClip(makeBaseClip(), "end", Number.NaN)).toThrow();
    expect(() => trimClip(makeBaseClip(), "start", Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe("trimClip caption words", () => {
  it("a head trim keeps each word at its timeline instant", () => {
    const clip: TimelineClip = {
      ...makeBaseClip(),
      startMs: 0,
      durationMs: 2000,
      inPointMs: 0,
      outPointMs: 2000,
      caption: {
        words: [
          { word: "hello", startMs: 0, endMs: 1000 },
          { word: "world", startMs: 1000, endMs: 2000 }
        ]
      }
    };
    const trimmed = trimClip(clip, "start", -1000);
    expect(trimmed.caption!.words[1]).toMatchObject({ startMs: 0, endMs: 1000 });
    const restored = trimClip(trimmed, "start", 1000);
    expect(restored.caption!.words).toEqual(clip.caption!.words);
  });
});

describe("trimClip ending an active loop", () => {
  it("recomputes outPointMs even when the looped clip had outPointMs undefined", () => {
    const looped: TimelineClip = {
      ...makeBaseClip(),
      startMs: 0,
      durationMs: 4000,
      inPointMs: 200,
      outPointMs: undefined,
      loopLengthMs: 1000,
      speedMultiplier: 2
    };

    const trimmed = trimClip(looped, "end", -3500);
    expect(trimmed.durationMs).toBe(500);
    expect(trimmed.loopLengthMs).toBeUndefined();
    expect(trimmed.inPointMs).toBe(200);
    expect(trimmed.outPointMs).toBe(1200);
  });

  it("reslices source-anchored animations onto the shortened window when end-trim ends a loop", () => {
    const looped: TimelineClip = {
      ...makeBaseClip(),
      startMs: 0,
      durationMs: 4000,
      inPointMs: 0,
      outPointMs: 1000,
      loopLengthMs: 1000,
      animations: [
        {
          id: "anim-source",
          role: "emphasis",
          preset: "custom",
          durationMs: 4000,
          delayMs: 0,
          custom: {
            timeBase: "source",
            curves: [
              {
                property: "offsetY",
                keyframes: [
                  { t: 0, sourceMs: 0, value: 0 },
                  { t: 0.5, sourceMs: 500, value: 50 },
                  { t: 1, sourceMs: 1000, value: 100 }
                ]
              }
            ]
          }
        }
      ]
    };

    const trimmed = trimClip(looped, "end", -3500);
    expect(trimmed.durationMs).toBe(500);
    expect(trimmed.loopLengthMs).toBeUndefined();
    expect(trimmed.outPointMs).toBe(500);
    const keyframes = trimmed.animations?.[0]?.custom?.curves[0]?.keyframes ?? [];
    expect(keyframes[0]).toMatchObject({ t: 0, sourceMs: 0, value: 0 });
    expect(keyframes[keyframes.length - 1]).toMatchObject({
      t: 1,
      sourceMs: 500,
      value: 50
    });
  });
});
