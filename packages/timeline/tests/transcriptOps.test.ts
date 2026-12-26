import { describe, expect, it } from "vitest";
import { makeClip } from "../src/defaults.js";
import {
  cutWordRange,
  pasteClipsAt,
  rippleDeleteRange
} from "../src/transcriptOps.js";
import type { CaptionWord, TimelineClip } from "../src/types.js";

function beat(
  id: string,
  overrides: Partial<TimelineClip> & { words?: CaptionWord[] } = {}
): TimelineClip {
  const { words, ...rest } = overrides;
  return makeClip({
    id,
    trackId: "audio",
    name: id,
    startMs: 0,
    durationMs: 1000,
    mediaType: "audio",
    sourceType: "generated",
    bindingKind: "text-to-audio",
    status: "generated",
    currentAssetId: `${id}-asset`,
    caption: words ? { words } : undefined,
    ...rest
  });
}

describe("transcriptOps regressions", () => {
  it("stretches a straddling group clip in pasteClipsAt instead of crashing", () => {
    const group = makeClip({
      id: "g",
      trackId: "top",
      mediaType: "group",
      startMs: 0,
      durationMs: 1000
    });
    const child = {
      ...beat("c", {
        startMs: 0,
        durationMs: 1000,
        words: [
          { word: "hello", startMs: 0, endMs: 400 },
          { word: "world", startMs: 400, endMs: 1000 }
        ]
      }),
      parentId: "g"
    };
    const block = [
      beat("x", {
        startMs: 0,
        durationMs: 300,
        words: [{ word: "there", startMs: 0, endMs: 300 }]
      })
    ];

    const out = pasteClipsAt([group, child], 400, block);
    expect(out.clips.find((c) => c.id === "g")).toMatchObject({
      startMs: 0,
      durationMs: 1300
    });
    expect(out.clips.filter((c) => c.parentId === "g")).toHaveLength(2);
    expect(out.durationMs).toBe(1300);
  });

  it("unrolls looped clips before cutting in rippleDeleteRange, cutWordRange, and pasteClipsAt", () => {
    const looped = makeClip({
      id: "loop",
      trackId: "music",
      name: "Loop",
      startMs: 0,
      durationMs: 2500,
      inPointMs: 200,
      outPointMs: 1200,
      loopLengthMs: 1000,
      mediaType: "audio",
      sourceType: "imported",
      status: "generated",
      currentAssetId: "loop-asset"
    });

    const deleted = rippleDeleteRange([looped], 800, 2200);
    const sortedDeleted = [...deleted.clips].sort((a, b) => a.startMs - b.startMs);
    expect(sortedDeleted).toHaveLength(2);
    expect(sortedDeleted[0]).toMatchObject({
      startMs: 0,
      durationMs: 800,
      inPointMs: 200,
      outPointMs: 1000
    });
    expect(sortedDeleted[1]).toMatchObject({
      startMs: 800,
      durationMs: 300,
      inPointMs: 400,
      outPointMs: 700
    });
    for (const c of sortedDeleted) {
      expect(c.loopLengthMs).toBeUndefined();
      expect(c.inPointMs!).toBeLessThan(c.outPointMs!);
    }

    const cut = cutWordRange([looped], 800, 2200);
    expect(cut.extracted).toHaveLength(3);
    expect(
      cut.extracted.map((c) => [c.startMs, c.durationMs, c.inPointMs, c.outPointMs])
    ).toEqual([
      [0, 200, 1000, 1200],
      [200, 1000, 200, 1200],
      [1200, 200, 200, 400]
    ]);
    for (const c of cut.extracted) {
      expect(c.loopLengthMs).toBeUndefined();
    }

    const pasted = pasteClipsAt(
      [looped],
      1500,
      [beat("ins", { startMs: 0, durationMs: 300 })]
    );
    const musicPieces = pasted.clips
      .filter((c) => c.trackId === "music")
      .sort((a, b) => a.startMs - b.startMs);
    expect(
      musicPieces.map((c) => [c.startMs, c.durationMs, c.inPointMs, c.outPointMs])
    ).toEqual([
      [0, 1000, 200, 1200],
      [1000, 500, 200, 700],
      [1800, 500, 700, 1200],
      [2300, 500, 200, 700]
    ]);
    for (const c of musicPieces) {
      expect(c.loopLengthMs).toBeUndefined();
    }
  });

  it("does not extract or duplicate held-track clips or group clips in cutWordRange", () => {
    const voice = beat("voice", {
      startMs: 0,
      durationMs: 900,
      words: [
        { word: "a", startMs: 0, endMs: 300 },
        { word: "b", startMs: 300, endMs: 600 },
        { word: "c", startMs: 600, endMs: 900 }
      ]
    });
    const musicBeforeLock = makeClip({
      id: "music-1",
      trackId: "music",
      mediaType: "audio",
      startMs: 0,
      durationMs: 900
    });
    const lockedAfter = makeClip({
      id: "music-lock",
      trackId: "music",
      mediaType: "audio",
      startMs: 1200,
      durationMs: 300
    });
    const remapped = makeClip({
      id: "vid-remap",
      trackId: "video",
      mediaType: "video",
      startMs: 200,
      durationMs: 500,
      timeRemap: { keyframes: [{ t: 0, sourceMs: 0 }, { t: 1, sourceMs: 1000 }] }
    });
    const videoSibling = makeClip({
      id: "vid-other",
      trackId: "video",
      mediaType: "video",
      startMs: 0,
      durationMs: 900
    });
    const group = makeClip({
      id: "grp",
      trackId: "top",
      mediaType: "group",
      startMs: 0,
      durationMs: 900
    });

    const locks = { lockedClipIds: new Set(["music-lock"]) };
    const cut = cutWordRange(
      [voice, musicBeforeLock, lockedAfter, remapped, videoSibling, group],
      300,
      600,
      locks
    );

    // Only the unlocked voice track was cut; held tracks and groups were not extracted.
    expect(cut.extracted.map((c) => c.trackId)).toEqual(["audio"]);
    // Held tracks remained untouched on the timeline.
    expect(cut.clips.find((c) => c.id === "music-1")).toEqual(musicBeforeLock);
    expect(cut.clips.find((c) => c.id === "vid-other")).toEqual(videoSibling);

    // Pasting the extracted block back does not duplicate held-track clips.
    const pasted = pasteClipsAt(cut.clips, 0, cut.extracted, locks);
    expect(pasted.clips.filter((c) => c.trackId === "music")).toEqual([
      musicBeforeLock,
      lockedAfter
    ]);
  });

  it("leaves held tracks untouched and refuses pasting onto a held track in pasteClipsAt", () => {
    const a = beat("a", { startMs: 0, durationMs: 600 });
    const locked = beat("l", { startMs: 1000, durationMs: 400 });
    const blockOnHeldTrack = [beat("x", { startMs: 0, durationMs: 300 })];

    const refused = pasteClipsAt([a, locked], 300, blockOnHeldTrack, {
      lockedClipIds: new Set(["l"])
    });
    expect(refused.clips).toEqual([a, locked]);
  });
});
