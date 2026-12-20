/**
 * Characterization of `join_clips` branches that other suites do not pin:
 * validation errors, the pattern-region join rules, parameter baking and the
 * returned selection and result fields.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIDI_INSTRUMENT,
  DEFAULT_TEMPO,
  makeClip,
  makeTrack,
  patternFromText,
  type StepPattern,
  type TimelineClip
} from "../src/index.js";
import { applyTimelineOp, type TimelineOpState } from "../src/ops/index.js";
import { directContext } from "../src/testing/ops.js";

const BAR_MS = 2000;

function state(
  clips: TimelineClip[],
  selectedClipIds: string[] = []
): TimelineOpState {
  return {
    tempo: DEFAULT_TEMPO,
    fps: 30,
    width: 1920,
    height: 1080,
    tracks: [
      makeTrack({
        id: "t_midi",
        type: "midi",
        name: "Drums",
        index: 0,
        instrument: DEFAULT_MIDI_INSTRUMENT
      }),
      makeTrack({ id: "t_other", type: "midi", name: "Other", index: 1 }),
      makeTrack({ id: "t_vid", type: "video", name: "Vid", index: 2 })
    ],
    clips,
    markers: [],
    playheadMs: 0,
    selectedClipIds
  } as TimelineOpState;
}

function pat(
  id: string,
  pattern: StepPattern,
  over: Partial<TimelineClip> = {}
): TimelineClip {
  return makeClip({
    id,
    trackId: "t_midi",
    name: id,
    startMs: 0,
    durationMs: BAR_MS,
    mediaType: "midi",
    sourceType: "imported",
    status: "generated",
    pattern,
    ...over
  });
}

function note(
  id: string,
  startMs: number,
  over: Partial<TimelineClip> = {}
): TimelineClip {
  return makeClip({
    id,
    trackId: "t_midi",
    name: id,
    startMs,
    durationMs: BAR_MS,
    mediaType: "midi",
    sourceType: "imported",
    status: "generated",
    notes: [
      { id: `${id}_n`, pitch: 60, velocity: 100, startTick: 0, durationTick: 480 }
    ],
    ...over
  });
}

async function join(s: TimelineOpState, clips?: string[]) {
  return applyTimelineOp(
    s,
    { op: "join_clips", ...(clips ? { clips } : {}) } as never,
    directContext(s)
  );
}

const KICK = "Kick: x... x... x... x...";

describe("join_clips characterization", () => {
  it("refuses a clip that is neither midi nor audio", async () => {
    const v = makeClip({
      id: "v",
      trackId: "t_vid",
      name: "Vid",
      startMs: 0,
      durationMs: 1000,
      mediaType: "video"
    });
    const w = { ...v, id: "w", name: "Wid", startMs: 1000 };
    const out = await join(state([v, w]), ["v", "w"]);
    expect(out.error).toBe(
      'Clip "Vid" is a video clip. Only midi or audio clips join.'
    );
  });

  it("refuses to join midi with audio", async () => {
    const a = note("a", 0);
    const b = makeClip({
      id: "b",
      trackId: "t_midi",
      name: "b",
      startMs: BAR_MS,
      durationMs: 1000,
      mediaType: "audio"
    });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.error).toBe(
      'Cannot join "a" (midi) with "b" (audio). Join clips of one kind.'
    );
  });

  it("refuses clips on different tracks and a repeated id counts once", async () => {
    const a = note("a", 0);
    const b = note("b", BAR_MS, { trackId: "t_other" });
    expect((await join(state([a, b]), ["a", "b"])).error).toBe(
      'Cannot join "a" and "b": they sit on different tracks. Join clips of one track.'
    );
    expect((await join(state([a, b]), ["a", "a"])).error).toBe(
      "join_clips needs at least two clips. Send `clips`, or select two or more."
    );
  });

  it("reports removed ids and moves the head to the front of the selection", async () => {
    const a = note("a", 0);
    const b = note("b", BAR_MS);
    const c = note("c", 2 * BAR_MS);
    const s = state([a, b, c], ["c", "x", "b", "a"]);
    const out = await join(s, ["b", "a"]);
    expect(out.error).toBeUndefined();
    expect(out.result.joined).toBe(2);
    expect(out.result.removedClipIds).toEqual(["b"]);
    expect(out.result.convertedToMidi).toBeUndefined();
    expect(out.result.convertedPatternClipIds).toBeUndefined();
    expect(out.state.clips.map((c) => c.id)).toEqual(["a", "c"]);
    expect(out.state.selectedClipIds).toEqual(["a", "c", "x"]);
    const head = out.state.clips[0]!;
    expect(head.durationMs).toBe(2 * BAR_MS);
    expect(head.inPointMs).toBe(0);
    expect(head.notes!.map((n) => [n.id, n.startTick])).toEqual([
      ["a_n", 0],
      ["b_n", 3840]
    ]);
  });

  it("keeps equal touching patterns as one pattern, dropping notes and phase 0", async () => {
    const p = patternFromText(KICK);
    const a = pat("a", p, { notes: [], controllers: [] });
    const b = pat("b", structuredClone(p), {
      startMs: BAR_MS,
      patternPhaseTicks: 3840
    });
    const out = await join(state([a, b]), ["a", "b"]);
    const head = out.state.clips[0]!;
    expect(out.result.convertedToMidi).toBeUndefined();
    expect(head.pattern).toEqual(p);
    expect(head.notes).toBeUndefined();
    expect(head.controllers).toBeUndefined();
    expect(head.patternPhaseTicks).toBeUndefined();
  });

  it("converts equal patterns that do not touch and reports their ids", async () => {
    const p = patternFromText(KICK);
    const a = pat("a", p);
    const b = pat("b", structuredClone(p), {
      startMs: BAR_MS + 500,
      patternPhaseTicks: 3840
    });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.result.convertedToMidi).toBe(true);
    expect(out.result.convertedPatternClipIds).toEqual(["a", "b"]);
    const head = out.state.clips[0]!;
    expect(head.pattern).toBeUndefined();
    expect(head.patternPhaseTicks).toBeUndefined();
    expect(head.notes!.length).toBe(8);
  });

  it("converts patterns whose phase is not continuous", async () => {
    const p = patternFromText(KICK);
    const a = pat("a", p);
    const b = pat("b", structuredClone(p), { startMs: BAR_MS, patternPhaseTicks: 960 });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.result.convertedToMidi).toBe(true);
    expect(out.state.clips[0]!.pattern).toBeUndefined();
  });

  it("does not treat a phase-0 restart as continuous when a step has chance", async () => {
    const p = patternFromText(KICK);
    const chancy = structuredClone(p);
    chancy.rows[0]!.steps[0] = { ...chancy.rows[0]!.steps[0]!, chance: 50 };
    const a = pat("a", chancy, { durationMs: 1000 });
    const b = pat("b", structuredClone(chancy), { startMs: 1000, durationMs: 1000 });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.result.convertedToMidi).toBe(true);
  });

  it("treats a phase-0 restart on a cycle boundary as continuous", async () => {
    const p = patternFromText(KICK);
    const a = pat("a", p);
    const b = pat("b", structuredClone(p), { startMs: BAR_MS });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.result.convertedToMidi).toBeUndefined();
    expect(out.state.clips[0]!.pattern).toEqual(p);
  });

  it("converts when either clip carries row cycle offsets", async () => {
    const p = patternFromText(KICK);
    const a = pat("a", p);
    const b = pat("b", structuredClone(p), {
      startMs: BAR_MS,
      patternPhaseTicks: 3840,
      patternRowCycles: { [p.rows[0]!.id]: 1 }
    });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.result.convertedToMidi).toBe(true);
  });

  it("converts equal patterns whose transpose differs", async () => {
    const p = patternFromText(KICK);
    const a = pat("a", p);
    const b = pat("b", structuredClone(p), {
      startMs: BAR_MS,
      patternPhaseTicks: 3840,
      transpose: 2
    });
    const out = await join(state([a, b]), ["a", "b"]);
    expect(out.result.convertedToMidi).toBe(true);
    const head = out.state.clips[0]!;
    expect(head.transpose).toBeUndefined();
    expect(head.velocityOffset).toBeUndefined();
    const pitches = head.notes!.map((n) => n.pitch);
    expect(pitches.slice(4).every((x, i) => x === pitches[i]! + 2)).toBe(true);
  });

  it("keeps shared transpose on the joined clip and writes differing ones into notes", async () => {
    const same = await join(
      state([note("a", 0, { transpose: 3 }), note("b", BAR_MS, { transpose: 3 })]),
      ["a", "b"]
    );
    expect(same.state.clips[0]!.transpose).toBe(3);
    expect(same.state.clips[0]!.notes!.map((n) => n.pitch)).toEqual([60, 60]);

    const differ = await join(
      state([note("a", 0, { transpose: 3 }), note("b", BAR_MS)]),
      ["a", "b"]
    );
    expect(differ.state.clips[0]!.transpose).toBeUndefined();
    expect(differ.state.clips[0]!.notes!.map((n) => n.pitch)).toEqual([63, 60]);
  });

  it("sets outPointMs to the joined duration only when the head had one", async () => {
    const withOut = await join(
      state([note("a", 0, { outPointMs: BAR_MS }), note("b", BAR_MS)]),
      ["a", "b"]
    );
    expect(withOut.state.clips[0]!.outPointMs).toBe(2 * BAR_MS);
    const without = await join(state([note("a", 0), note("b", BAR_MS)]), ["a", "b"]);
    expect(without.state.clips[0]!.outPointMs).toBeUndefined();
  });
});
