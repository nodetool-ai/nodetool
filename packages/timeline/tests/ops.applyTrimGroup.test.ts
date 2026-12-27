/**
 * Characterization of the group branch of `applyTrim` (trim_clip on a group):
 * children are pulled inside the new window, linked partners follow, and a
 * linked trim that would remove a clip is refused.
 */

import { describe, expect, it } from "vitest";
import { makeClip, makeTrack } from "../src/defaults.js";
import { applyTimelineOp } from "../src/ops/apply.js";
import type { TimelineOpState } from "../src/ops/types.js";
import type { TimelineClip } from "../src/types.js";

function state(clips: TimelineClip[]): TimelineOpState {
  return {
    fps: 30,
    width: 1920,
    height: 1080,
    tracks: [
      makeTrack({ id: "track_v", type: "video", name: "Video", index: 0 }),
      makeTrack({ id: "track_a", type: "audio", name: "Audio", index: 1 })
    ],
    clips,
    markers: [],
    playheadMs: 0,
    selectedClipIds: []
  };
}

function clip(overrides: Partial<TimelineClip>): TimelineClip {
  return makeClip({
    id: "x",
    trackId: "track_v",
    name: "Clip",
    startMs: 0,
    durationMs: 2000,
    inPointMs: 0,
    outPointMs: 2000,
    mediaType: "video",
    sourceType: "imported",
    status: "generated",
    currentAssetId: "asset",
    ...overrides
  });
}

const group = (overrides: Partial<TimelineClip> = {}) =>
  clip({
    id: "group",
    name: "G",
    mediaType: "group",
    inPointMs: undefined,
    outPointMs: undefined,
    currentAssetId: undefined,
    ...overrides
  });

const ctx = () => {
  let n = 0;
  return { newId: (kind: string) => `${kind}_${++n}` };
};

const run = (s: TimelineOpState, op: Record<string, unknown>, c = ctx()) =>
  applyTimelineOp(s, op as never, c as never);

const get = (s: TimelineOpState, id: string) =>
  s.clips.find((c) => c.id === id)!;

describe("trim_clip durationMs on a group", () => {
  it("shortens the group and pulls children inside the window", async () => {
    const out = await run(
      state([
        group(),
        clip({ id: "kid", parentId: "group", startMs: 1000, durationMs: 1000 })
      ]),
      { op: "trim_clip", target: "group", durationMs: 1500 }
    );
    expect(out.error).toBeUndefined();
    expect(get(out.state, "group")).toMatchObject({
      startMs: 0,
      durationMs: 1500
    });
    expect(get(out.state, "kid")).toMatchObject({
      startMs: 1000,
      durationMs: 500
    });
  });

  it("carries a trimmed child's linked media with it", async () => {
    const out = await run(
      state([
        group(),
        clip({
          id: "kid",
          parentId: "group",
          startMs: 0,
          durationMs: 2000,
          linkId: "L"
        }),
        clip({
          id: "snd",
          trackId: "track_a",
          mediaType: "audio",
          linkId: "L",
          startMs: 0,
          durationMs: 2000
        })
      ]),
      { op: "trim_clip", target: "group", durationMs: 1000 }
    );
    expect(out.error).toBeUndefined();
    expect(get(out.state, "kid").durationMs).toBe(1000);
    expect(get(out.state, "snd")).toMatchObject({
      startMs: 0,
      durationMs: 1000,
      outPointMs: 1000
    });
  });

  it("trims a linked media clip by the same delta as the group", async () => {
    const out = await run(
      state([
        group({ linkId: "L" }),
        clip({
          id: "snd",
          trackId: "track_a",
          mediaType: "audio",
          linkId: "L",
          startMs: 0,
          durationMs: 2000
        })
      ]),
      { op: "trim_clip", target: "group", durationMs: 1200 }
    );
    expect(out.error).toBeUndefined();
    expect(get(out.state, "group").durationMs).toBe(1200);
    expect(get(out.state, "snd").durationMs).toBe(1200);
  });

  it("refuses when a linked clip would be trimmed to nothing", async () => {
    const out = await run(
      state([
        group({ linkId: "L" }),
        clip({
          id: "snd",
          trackId: "track_a",
          mediaType: "audio",
          linkId: "L",
          startMs: 0,
          durationMs: 500
        })
      ]),
      { op: "trim_clip", target: "group", durationMs: 1000 }
    );
    expect(out.error).toMatch(/Linked trim would remove a clip/);
    expect(get(out.state, "group").durationMs).toBe(2000);
  });

  it("refuses a source edit on a group", async () => {
    const out = await run(state([group()]), {
      op: "trim_clip",
      target: "group",
      inPointMs: 100
    });
    expect(out.error).toMatch(/Groups carry no source media/);
  });
});
