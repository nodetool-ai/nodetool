/**
 * Characterization tests for set_pattern_text, pinning the merge and replace
 * paths of applyPatternTextToPattern and the get_pattern octave values.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIDI_INSTRUMENT,
  DEFAULT_TEMPO,
  findInstrumentPreset,
  makeClip,
  makeTrack,
  patternFromText,
  type StepPattern,
  type TimelineClip,
  type TimelineTrack
} from "../src/index.js";
import {
  applyTimelineOp,
  timelineOpFromToolArgs,
  type TimelineOpState
} from "../src/ops/index.js";
import { directContext } from "../src/testing/ops.js";

function track(drums: boolean): TimelineTrack {
  return makeTrack({
    id: "t1",
    name: drums ? "Drums" : "Synth",
    type: "midi",
    index: 0,
    instrument: drums
      ? findInstrumentPreset("dr1-tr-void")!.instrument
      : DEFAULT_MIDI_INSTRUMENT
  });
}

function stateWith(pattern: StepPattern, drums = true): TimelineOpState {
  const clip: TimelineClip = makeClip({
    id: "c1",
    trackId: "t1",
    name: "Beat",
    startMs: 0,
    durationMs: 2000,
    mediaType: "midi",
    pattern
  } as Partial<TimelineClip>);
  return {
    fps: 30,
    width: 1920,
    height: 1080,
    tempo: { ...DEFAULT_TEMPO },
    tracks: [track(drums)],
    clips: [clip],
    markers: [],
    mediaTracks: [],
    playheadMs: 0,
    selectedClipIds: []
  };
}

async function run(state: TimelineOpState, tool: string, args: object) {
  return applyTimelineOp(
    state,
    timelineOpFromToolArgs(tool as never, { clipId: "c1", ...args }),
    directContext(state)
  );
}

const onSteps = (row: { steps: { on?: boolean }[] }) =>
  row.steps.flatMap((s, i) => (s.on ? [i] : []));

describe("set_pattern_text", () => {
  it("rejects text with no rows", async () => {
    const state = stateWith(patternFromText("Kick: x... x... x... x...", { seed: 1 }));
    const r = await run(state, "set_pattern_text", { text: "  \n ", mode: "merge" });
    expect(r.error).toMatch(/contained no rows/);
  });

  it("merge updates a matching row, clamps its loop and keeps the others", async () => {
    const pat = patternFromText("Kick: x... x... x... x...\nSnare: .... x... .... x...", {
      seed: 1
    });
    const state = stateWith(pat);
    const r = await run(state, "set_pattern_text", {
      text: "kick: x.x.",
      mode: "merge"
    });
    expect(r.error).toBeUndefined();
    const p = r.state.clips[0]!.pattern!;
    expect(p.rows).toHaveLength(2);
    expect(p.rows[0]!.lengthSteps).toBe(4);
    expect(p.rows[0]!.loopStart).toBe(0);
    expect(p.rows[0]!.loopEnd).toBe(4);
    expect(onSteps(p.rows[0]!)).toEqual([0, 2]);
    expect(onSteps(p.rows[1]!)).toEqual([4, 12]);
  });

  it("merge adds a new row and grows the pattern for a longer line", async () => {
    const state = stateWith(patternFromText("Kick: x... x...", { seed: 1 }));
    const before = state.clips[0]!.pattern!;
    const r = await run(state, "set_pattern_text", {
      text: "Clap: .... x... .... x... .... x... .... x... .... x...",
      mode: "merge"
    });
    expect(r.error).toBeUndefined();
    const p = r.state.clips[0]!.pattern!;
    expect(p.rows).toHaveLength(before.rows.length + 1);
    expect(p.lengthSteps).toBeGreaterThan(before.lengthSteps);
    const clap = p.rows[p.rows.length - 1]!;
    expect(clap.lengthSteps).toBe(40);
    expect(clap.loopStart).toBe(0);
    expect(clap.loopEnd).toBe(40);
    expect(onSteps(clap)).toEqual([4, 12, 20, 28, 36]);
  });

  it("merge keeps a mono pattern monophonic across note rows", async () => {
    const pat: StepPattern = {
      ...patternFromText("C3: x... .... .... ....", { seed: 1 }),
      mono: true
    };
    const state = stateWith(pat, false);
    const r = await run(state, "set_pattern_text", {
      text: "C3: x... x...\nE3: .... x... ",
      mode: "merge"
    });
    expect(r.error).toBeUndefined();
    const p = r.state.clips[0]!.pattern!;
    const rows = p.rows.filter((row) => row.assignment.type !== "automation");
    const at4 = rows.filter((row) => row.steps[4]?.on);
    expect(at4).toHaveLength(1);
    expect(at4[0]!.name).toBe("E3");
  });

  it("replace swaps all rows and keeps the pattern name and seed", async () => {
    const pat = patternFromText("Kick: x... x...", { seed: 7, name: "Groove" });
    const state = stateWith(pat);
    const r = await run(state, "set_pattern_text", {
      text: "Hat: x.x.",
      mode: "replace"
    });
    expect(r.error).toBeUndefined();
    const p = r.state.clips[0]!.pattern!;
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]!.assignment).toEqual({ type: "kit", pad: 6 });
    expect(onSteps(p.rows[0]!)).toEqual([0, 2]);
    expect(p.name).toBe("Groove");
    expect(p.seed).toBe(7);
  });
});

describe("get_pattern octave values", () => {
  it("derives the octave from the row assignment when a step sets none", async () => {
    const pat = patternFromText("C3: x...\nE5: x...", { seed: 1 });
    pat.rows.push(
      { ...structuredClone(pat.rows[0]!), id: "deg", assignment: { type: "degree", degree: 1, octave: 5 } } as never,
      { ...structuredClone(pat.rows[0]!), id: "auto", assignment: { type: "automation", target: { kind: "pitchBend" } } } as never,
      { ...structuredClone(pat.rows[0]!), id: "note", assignment: { type: "note", pitch: 36 } } as never,
      { ...structuredClone(pat.rows[0]!), id: "kit", assignment: { type: "kit", pad: 0 } } as never
    );
    pat.rows[1]!.steps[1] = { on: true, octave: 7 };
    const state = stateWith(pat, false);
    const r = await run(state, "get_pattern", { modes: ["octave"] });
    expect(r.error).toBeUndefined();
    const rows = r.result.rows as Array<{ id: string; values: { octave: number[] } }>;
    expect(rows.map((x) => x.values.octave.slice(0, 2))).toEqual([[3, 3], [5, 7], [5, 5], [3, 3], [1, 1], [1, 1]]);
  });
});
