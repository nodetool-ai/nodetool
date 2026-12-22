import { describe, expect, it } from "vitest";

import {
  describeTakeNote,
  plainTakeDirection,
  takeNotesOf,
  withTakeDirection,
  type TakeNote
} from "../src/clip-takes.js";
import { storyboardShot } from "../src/api-schemas/storyboards.js";

const note = (patch: Partial<TakeNote> = {}): TakeNote => ({
  id: "n1",
  take_asset_id: "take-1",
  seconds: 2,
  text: "the clock must squash flat",
  marks: [],
  created_by: "user",
  ...patch
});
const windows = [
  { shot_id: "a", start_seconds: 0, end_seconds: 4 },
  { shot_id: "b", start_seconds: 4, end_seconds: 9 }
];

describe("takeNotesOf", () => {
  it("returns the notes of one take in playing order", () => {
    const take_notes = [
      note({ id: "late", seconds: 7 }),
      note({ id: "other", take_asset_id: "take-2", seconds: 0 }),
      note({ id: "early", seconds: 1 })
    ];
    expect(takeNotesOf({ take_notes }, "take-1").map((n) => n.id)).toEqual([
      "early",
      "late"
    ]);
    expect(takeNotesOf({}, "take-1")).toEqual([]);
  });
});

describe("describeTakeNote", () => {
  it("names the time, the shot and the marked place", () => {
    expect(
      describeTakeNote(
        note({
          seconds: 5.25,
          marks: [{ kind: "stroke", points: [[0.9, 0.1], [0.95, 0.2]] }]
        }),
        windows
      )
    ).toBe(
      "At 5.3s (shot 2): the clock must squash flat (a marked area in the upper right part of the frame)"
    );
  });

  it("leaves the shot out when the clip holds one shot", () => {
    expect(describeTakeNote(note(), [windows[0]])).toBe(
      "At 2.0s: the clock must squash flat"
    );
  });
});

describe("plainTakeDirection", () => {
  it("keeps the earlier direction and skips empty notes", () => {
    expect(
      plainTakeDirection([note(), note({ id: "x", text: " " })], "Warm light.")
    ).toBe("Warm light.\nAt 2.0s: the clock must squash flat");
  });
});

describe("withTakeDirection", () => {
  it("adds the direction after the prompt, and nothing for no words", () => {
    expect(withTakeDirection("SHOTS", "  ")).toBe("SHOTS");
    expect(withTakeDirection("SHOTS", "Warm light.")).toMatch(
      /^SHOTS\n\n.*\nWarm light\.$/
    );
  });
});

describe("the storyboard schema", () => {
  const shot = {
    type: "shot",
    id: "a",
    index: 0,
    action: "",
    status: "rendered",
    clip_versions: [
      {
        type: "video",
        asset_id: "take-2",
        take: {
          id: "t2",
          from_asset_id: "take-1",
          note_ids: ["n1"],
          direction: "Warm light."
        },
        covers: windows
      }
    ],
    take_notes: [note()]
  };

  it("keeps notes and the origin of a take", () => {
    expect(storyboardShot.parse(shot)).toEqual(shot);
  });

  it("rejects a note without a time", () => {
    const { seconds: _seconds, ...broken } = note();
    expect(
      storyboardShot.safeParse({ ...shot, take_notes: [broken] }).success
    ).toBe(false);
  });
});
