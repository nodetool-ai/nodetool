import { describe, expect, it } from "vitest";

import {
  clipEditRangeIssue,
  clipEditSegments,
  clipEditsOf,
  clipShotWindowAt,
  clipShotWindows,
  type ClipEdit
} from "../src/clip-edits.js";
import { storyboardShot } from "../src/api-schemas/storyboards.js";

const edit = (
  id: string,
  start: number,
  end: number,
  patch: Partial<ClipEdit> = {}
): ClipEdit => ({
  id,
  base_asset_id: "base",
  start_seconds: start,
  end_seconds: end,
  frame_seconds: start,
  comment: "remove this",
  marks: [],
  status: "kept",
  result_asset_id: `${id}-result`,
  created_by: "user",
  ...patch
});

const pieces = (edits: ClipEdit[]) =>
  clipEditSegments("base", 10, edits).map((segment) => [
    segment.asset_id,
    segment.in_seconds,
    segment.duration_seconds
  ]);

describe("clipEditSegments", () => {
  it("returns the whole base when nothing is kept", () => {
    expect(pieces([edit("a", 2, 4, { status: "ready" })])).toEqual([
      ["base", 0, 10]
    ]);
  });

  it("puts a kept range back between the untouched parts", () => {
    expect(pieces([edit("a", 2, 4)])).toEqual([
      ["base", 0, 2],
      ["a-result", 0, 2],
      ["base", 4, 6]
    ]);
  });

  it("leaves no empty piece at the clip's start and end", () => {
    expect(pieces([edit("a", 0, 3), edit("b", 7, 10)])).toEqual([
      ["a-result", 0, 3],
      ["base", 3, 4],
      ["b-result", 0, 3]
    ]);
  });

  it("lays the later edit on top where two overlap", () => {
    expect(pieces([edit("a", 2, 6), edit("b", 3, 4)])).toEqual([
      ["base", 0, 2],
      ["a-result", 0, 1],
      ["b-result", 0, 1],
      ["a-result", 2, 2],
      ["base", 6, 4]
    ]);
  });

  it("ignores edits of another clip", () => {
    expect(pieces([edit("a", 2, 4, { base_asset_id: "older" })])).toEqual([
      ["base", 0, 10]
    ]);
  });
});

describe("clipEditRangeIssue", () => {
  it("accepts a range inside the clip and names what is wrong otherwise", () => {
    expect(clipEditRangeIssue({ start_seconds: 0, end_seconds: 10 }, 10)).toBeNull();
    expect(clipEditRangeIssue({ start_seconds: 4, end_seconds: 4 }, 10)).toMatch(/empty/);
    expect(clipEditRangeIssue({ start_seconds: 4, end_seconds: 11 }, 10)).toMatch(/after/);
    expect(clipEditRangeIssue({ start_seconds: Number.NaN, end_seconds: 4 }, 10)).toMatch(/needs/);
  });
});

describe("clipEditsOf", () => {
  it("finds the edits through a composed version and drops them on a new render", () => {
    const clip_edits = [edit("a", 2, 4)];
    const composed = {
      type: "video" as const,
      uri: "asset://composed",
      asset_id: "composed",
      composed_from: { base_asset_id: "base", edit_ids: ["a"] }
    };
    const rerender = { type: "video" as const, uri: "asset://new", asset_id: "new" };
    expect(clipEditsOf({ clip: composed, clip_edits })).toHaveLength(1);
    expect(clipEditsOf({ clip: rerender, clip_edits })).toEqual([]);
  });
});

describe("clipShotWindows", () => {
  const shots = [
    { id: "one" },
    { id: "two", covered_by: { shot_id: "one", start_seconds: 3, end_seconds: 6 } },
    { id: "three", covered_by: { shot_id: "one", start_seconds: 6 } },
    { id: "other" }
  ];

  it("lists the owner first and ends an open window at the clip's end", () => {
    expect(clipShotWindows(shots, "one", 10)).toEqual([
      { shot_id: "one", start_seconds: 0, end_seconds: 3 },
      { shot_id: "two", start_seconds: 3, end_seconds: 6 },
      { shot_id: "three", start_seconds: 6, end_seconds: 10 }
    ]);
    expect(clipShotWindows(shots, "other", 5)).toEqual([
      { shot_id: "other", start_seconds: 0, end_seconds: 5 }
    ]);
  });

  it("finds the shot that plays at a time", () => {
    const windows = clipShotWindows(shots, "one", 10);
    expect(clipShotWindowAt(windows, 3)?.shot_id).toBe("two");
    expect(clipShotWindowAt(windows, 10)?.shot_id).toBe("three");
  });
});

describe("storyboardShot", () => {
  it("keeps clip edits and rejects a mark without a place", () => {
    const shot = { type: "shot", id: "one", index: 0, action: "", status: "rendered" };
    const marked = edit("a", 2, 4, {
      marks: [{ kind: "note", x: 0.5, y: 0.5, text: "this" }]
    });
    expect(storyboardShot.parse({ ...shot, clip_edits: [marked] }).clip_edits).toEqual([marked]);
    expect(
      storyboardShot.safeParse({
        ...shot,
        clip_edits: [{ ...marked, marks: [{ kind: "note", text: "this" }] }]
      }).success
    ).toBe(false);
  });
});
