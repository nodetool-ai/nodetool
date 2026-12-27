import { describe, expect, it } from "vitest";

import {
  clipComposeRequest,
  clipEditAwaitsFit,
  endedClipEditRun,
  clipEditPrompt,
  clipEditSlice,
  clipHoldsKeptEdits,
  keepInList,
  minClipSeconds,
  newClipEdit,
  overlapsKeptEdit
} from "../src/clip-edit-actions.js";
import type { ClipEdit } from "../src/clip-edits.js";

const edit = (
  id: string,
  start: number,
  end: number,
  patch: Partial<ClipEdit> = {}
): ClipEdit => ({
  ...newClipEdit({
    id,
    baseAssetId: "base",
    startSeconds: start,
    endSeconds: end,
    frameSeconds: start,
    createdBy: "user"
  }),
  ...patch
});

describe("clipEditSlice", () => {
  it("is the range when no minimum is stated or the range is long enough", () => {
    const range = { start_seconds: 2, end_seconds: 3 };
    expect(clipEditSlice(range, 10)).toEqual({
      startSeconds: 2,
      endSeconds: 3,
      offsetSeconds: 0
    });
    expect(clipEditSlice(range, 10, 1).endSeconds).toBe(3);
  });

  it("grows around the range to the minimum and stays inside the clip", () => {
    expect(
      clipEditSlice({ start_seconds: 4, end_seconds: 5 }, 10, 5)
    ).toEqual({ startSeconds: 2, endSeconds: 7, offsetSeconds: 2 });
    expect(
      clipEditSlice({ start_seconds: 9, end_seconds: 10 }, 10, 5)
    ).toEqual({ startSeconds: 5, endSeconds: 10, offsetSeconds: 4 });
    expect(
      clipEditSlice({ start_seconds: 0.5, end_seconds: 1 }, 3, 5)
    ).toEqual({ startSeconds: 0, endSeconds: 3, offsetSeconds: 0.5 });
  });

  it("takes a minimum only from a stated duration list", () => {
    expect(minClipSeconds([10, 5])).toBe(5);
    expect(minClipSeconds(undefined)).toBeNull();
    expect(minClipSeconds([])).toBeNull();
  });
});

describe("keeping", () => {
  it("puts the kept edit on top and reports what the clip holds", () => {
    const edits = [
      edit("a", 1, 2, { status: "ready", result_asset_id: "ra" }),
      edit("b", 1.5, 3, { status: "kept", result_asset_id: "rb" })
    ];
    const next = keepInList(edits, "a");
    expect(next.map((e) => e.id)).toEqual(["b", "a"]);
    const request = clipComposeRequest(next, "base", 4);
    expect(request.segments.map((s) => s.edit_id)).toEqual([
      null,
      "a",
      "b",
      null
    ]);
    expect(request.results).toEqual([
      { asset_id: "rb", range_seconds: 1.5 },
      { asset_id: "ra", range_seconds: 1 }
    ]);
    expect(
      clipHoldsKeptEdits(
        {
          asset_id: "composed",
          composed_from: { base_asset_id: "base", edit_ids: ["b", "a"] }
        },
        next
      )
    ).toBe(true);
    expect(clipHoldsKeptEdits({ asset_id: "base" }, next)).toBe(false);
  });

  it("sees an overlap with a kept edit, not with itself", () => {
    const edits = [edit("a", 1, 2, { status: "kept", result_asset_id: "r" })];
    const range = { start_seconds: 1.5, end_seconds: 3 };
    expect(overlapsKeptEdit(edits, "base", range, "b")).toBe(true);
    expect(overlapsKeptEdit(edits, "base", range, "a")).toBe(false);
    expect(
      overlapsKeptEdit(edits, "base", { start_seconds: 2, end_seconds: 3 }, "b")
    ).toBe(false);
  });
});

describe("clipEditPrompt", () => {
  it("adds where the marks are to the creator's words", () => {
    const prompt = clipEditPrompt({
      comment: "remove this",
      marks: [
        {
          kind: "stroke",
          points: [
            [0.05, 0.05],
            [0.2, 0.2]
          ]
        }
      ]
    });
    expect(prompt).toContain("remove this");
    expect(prompt).toContain("upper left");
  });

  it("uses the written instruction when there is one", () => {
    expect(
      clipEditPrompt({ comment: "x", marks: [], instruction: " Remove the cup. " })
    ).toBe("Remove the cup.");
  });
});

describe("a run that ends without a result", () => {
  const run = {
    request_id: "r",
    started_at: "2026-01-01T00:00:00.000Z",
    source_edit_ids: [],
    slice_seconds: 2,
    offset_seconds: 0,
    range_seconds: 2
  };

  it("keeps an earlier result and a paid answer", () => {
    expect(
      endedClipEditRun({ result_asset_id: "earlier", run }, "no")
    ).toEqual({ status: "ready", failure_reason: "no", run: undefined });
    const unfitted = { ...run, raw_asset_id: "raw" };
    expect(endedClipEditRun({ run: unfitted }, "no")).toEqual({
      status: "failed",
      failure_reason: "no",
      run: unfitted
    });
    expect(clipEditAwaitsFit({ status: "failed", run: unfitted })).toBe(true);
    expect(clipEditAwaitsFit({ status: "rendering", run: unfitted })).toBe(
      false
    );
  });
});
