/**
 * The midi half of the document: tempo, the track's instrument, and a clip's
 * notes — plus the one rule that ties them together, that changing the tempo
 * rescales the midi clips and nothing else.
 *
 * The round-trip case is the load-bearing one: notes, instrument and tempo all
 * live in fields Zod would strip if the payload or the schema forgot them, and
 * a silent strip only shows up as "my part came back at the wrong speed after
 * a save".
 */
import { DEFAULT_TIMELINE_INSTRUMENT } from "@nodetool-ai/timeline-editor/stores/instrumentPresets";
import { describe, it, expect } from "@jest/globals";
import { timeline } from "@nodetool-ai/protocol/api-schemas";
import {
  DEFAULT_MIDI_INSTRUMENT,
  DEFAULT_TEMPO,
  makeClip,
  resolveTempo
} from "@nodetool-ai/timeline";
import type {
  MidiInstrument,
  TimelineSequence,
  TimelineTempo
} from "@nodetool-ai/timeline";

/** The waveform of a voice, when the voice is the built-in synth. */
const waveformOf = (instrument: MidiInstrument | undefined) =>
  instrument?.type === "subtractive" ? instrument.waveform : undefined;
import { createTimelineStore, timelineTemporalOf } from "../../../editor_host/timeline/TimelineStore";
import { buildTimelineDocumentPayload } from "@nodetool-ai/timeline-editor/hooks/timelineDocumentPayload";

const tempoAt = (bpm: number): TimelineTempo => ({
  bpm,
  offsetMs: 0,
  timeSignature: { beatsPerBar: 4, beatUnit: 4 }
});

/** A store with one midi track holding one two-note clip. */
function seed() {
  const store = createTimelineStore();
  store.getState().addTrack("midi", "Bass");
  const trackId = store.getState().tracks[0].id;
  const clipId = store.getState().addMidiClip({
    trackId,
    startMs: 1000,
    durationMs: 2000,
    name: "Riff",
    notes: [
      { pitch: 60, startTick: 0, durationTick: 480 },
      { pitch: 64, startTick: 480, durationTick: 480 }
    ]
  });
  return { store, trackId, clipId };
}

describe("TimelineStore — midi tracks", () => {
  it("gives a new midi track the default instrument", () => {
    const { store } = seed();
    expect(store.getState().tracks[0].instrument).toEqual(
      DEFAULT_TIMELINE_INSTRUMENT
    );
  });

  it("adds a midi clip that no generation path can pick up", () => {
    const { store, clipId } = seed();
    const clip = store.getState().clips.find((c) => c.id === clipId)!;
    expect(clip.mediaType).toBe("midi");
    expect(clip.sourceType).toBe("imported");
    expect(clip.status).toBe("generated");
    expect(clip.currentAssetId).toBeUndefined();
    expect(clip.notes).toHaveLength(2);
  });

  it("mints ids and the default velocity for notes that lack them", () => {
    const { store, clipId } = seed();
    const notes = store.getState().clips.find((c) => c.id === clipId)!.notes!;
    expect(notes.every((n) => n.id.length > 0)).toBe(true);
    expect(new Set(notes.map((n) => n.id)).size).toBe(2);
    expect(notes.every((n) => n.velocity === 100)).toBe(true);
  });

  it("records no undo entry when the notes come back unchanged", () => {
    // The piano roll writes on every gesture end, including one that put the
    // notes back where they were (or in a new array of the same notes).
    const { store, clipId } = seed();
    const notes = store.getState().clips.find((c) => c.id === clipId)!.notes!;
    const depth = timelineTemporalOf(store).pastStates.length;
    store.getState().setClipNotes(clipId, notes.map((n) => ({ ...n })));
    store.getState().setClipNotes(clipId, [...notes].reverse());
    expect(timelineTemporalOf(store).pastStates).toHaveLength(depth);
    expect(store.getState().clips.find((c) => c.id === clipId)!.notes).toBe(
      notes
    );
  });

  it("orders the notes a clip stores by onset", () => {
    const { store, clipId } = seed();
    store.getState().setClipNotes(clipId, [
      { pitch: 67, startTick: 960, durationTick: 240 },
      { pitch: 62, startTick: 240, durationTick: 240 }
    ]);
    const notes = store.getState().clips.find((c) => c.id === clipId)!.notes!;
    expect(notes.map((n) => n.startTick)).toEqual([240, 960]);
  });

  it("reads a document with midi tracks and no tempo at the default, and stores it", () => {
    // A document saved before tempo existed, or by a host that never set one,
    // plays at 120 BPM. The store records that on load so the next save and
    // the next undo both carry a value the PATCH merge can read.
    const { store } = seed();
    const { tempo: _dropped, ...withoutTempo } = buildTimelineDocumentPayload(
      store.getState()
    );
    const reloaded = createTimelineStore();
    reloaded.getState().loadSequence({
      id: "seq-1",
      projectId: "proj-1",
      name: "Test",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 10_000,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...withoutTempo
    } as TimelineSequence);
    expect(reloaded.getState().tempo).toEqual(DEFAULT_TEMPO);

    // No midi track: nothing reads the tempo, so nothing is invented.
    const empty = createTimelineStore();
    expect(empty.getState().tempo).toBeUndefined();
    expect(resolveTempo(empty.getState())).toEqual(DEFAULT_TEMPO);
  });

  it("refuses region parameters the document cannot store (F19)", () => {
    const { store, clipId } = seed();
    const api = store.getState();
    api.setMidiRegionParams(clipId, { transpose: Number.NaN });
    api.setMidiRegionParams(clipId, { velocityOffset: Number.POSITIVE_INFINITY });
    api.setMidiRegionParams(clipId, {
      quantize: { grid: "1/16", strength: Number.NaN }
    });
    api.setMidiRegionParams(clipId, {
      quantize: { grid: "1/7" as never, strength: 50 }
    });
    const clip = store.getState().clips.find((c) => c.id === clipId)!;
    expect(clip.transpose).toBeUndefined();
    expect(clip.velocityOffset).toBeUndefined();
    expect(clip.quantize).toBeUndefined();
    api.setMidiRegionParams(clipId, { transpose: 3 });
    expect(store.getState().clips.find((c) => c.id === clipId)!.transpose).toBe(3);
  });

  it("loads the music marker and saves it again (CE7)", () => {
    const store = createTimelineStore();
    store.getState().loadSequence({
      id: "seq-1",
      projectId: "proj-1",
      name: "Test",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 10_000,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      tracks: [],
      clips: [],
      markers: [],
      music: { autoCrossfadeMs: 10 }
    } as unknown as TimelineSequence);
    expect(store.getState().music).toEqual({ autoCrossfadeMs: 10 });
    expect(buildTimelineDocumentPayload(store.getState()).music).toEqual({
      autoCrossfadeMs: 10
    });
  });

  it("halving the BPM doubles a midi clip's start and length", () => {
    const { store, clipId } = seed();
    store.getState().setTempo(tempoAt(60));
    const clip = store.getState().clips.find((c) => c.id === clipId)!;
    expect(clip.startMs).toBe(2000);
    expect(clip.durationMs).toBe(4000);
    // The notes keep their tick positions: the beat grid stretched, not the part.
    expect(clip.notes!.map((n) => n.startTick)).toEqual([0, 480]);
  });

  it("leaves clips that are not midi where the editor put them", () => {
    const { store } = seed();
    store.getState().addTrack("video", "V1");
    const videoTrackId = store.getState().tracks[1].id;
    store.getState().addClip(
      makeClip({
        id: "shot-1",
        trackId: videoTrackId,
        mediaType: "video",
        sourceType: "imported",
        startMs: 1000,
        durationMs: 2000
      })
    );

    store.getState().setTempo(tempoAt(60));

    const shot = store.getState().clips.find((c) => c.id === "shot-1")!;
    expect(shot.startMs).toBe(1000);
    expect(shot.durationMs).toBe(2000);
  });

  it("records one undo entry per tempo change and none for a repeat", () => {
    const { store } = seed();
    timelineTemporalOf(store).clear();

    store.getState().setTempo(tempoAt(90));
    expect(timelineTemporalOf(store).pastStates).toHaveLength(1);

    store.getState().setTempo(tempoAt(90));
    expect(timelineTemporalOf(store).pastStates).toHaveLength(1);

    timelineTemporalOf(store).undo();
    // Back to the tempo the first midi track recorded, not to "none".
    expect(store.getState().tempo).toEqual(tempoAt(120));
    expect(store.getState().clips[0].startMs).toBe(1000);
  });

  it("records the default tempo when the first midi track is added", () => {
    const store = createTimelineStore();
    expect(store.getState().tempo).toBeUndefined();
    store.getState().addTrack("midi", "Bass");
    expect(store.getState().tempo).toEqual(tempoAt(120));
  });

  it("undoing the first tempo change saves the default explicitly", () => {
    // The PATCH merge keeps the stored tempo when the payload carries none, so
    // an undo that restored `undefined` would leave the server at 60 BPM while
    // the clips went back to their 120 BPM positions. The payload after the
    // undo has to say 120.
    const { store } = seed();
    store.getState().setTempo(tempoAt(60));
    expect(buildTimelineDocumentPayload(store.getState()).tempo).toEqual(
      tempoAt(60)
    );
    timelineTemporalOf(store).undo();
    expect(buildTimelineDocumentPayload(store.getState()).tempo).toEqual(
      tempoAt(120)
    );
  });

  it("sets the instrument on the named track only", () => {
    const { store, trackId } = seed();
    store.getState().addTrack("midi", "Lead");
    const other = store.getState().tracks[1].id;

    store
      .getState()
      .setTrackInstrument(trackId, {
        ...DEFAULT_MIDI_INSTRUMENT,
        waveform: "square"
      });

    expect(waveformOf(store.getState().tracks[0].instrument)).toBe("square");
    expect(store.getState().tracks[1].id).toBe(other);
    expect(store.getState().tracks[1].instrument).toEqual(DEFAULT_TIMELINE_INSTRUMENT);
  });

  it("round-trips tempo, instrument and notes through the save payload", () => {
    const { store, clipId } = seed();
    store.getState().setTempo(tempoAt(90));
    store
      .getState()
      .setTrackInstrument(store.getState().tracks[0].id, {
        ...DEFAULT_MIDI_INSTRUMENT,
        waveform: "triangle",
        cutoffHz: 800
      });

    // What autosave PATCHes, through the schema the server validates it with.
    const payload = buildTimelineDocumentPayload(store.getState());
    const parsed = timeline.timelineDocument.parse(
      JSON.parse(JSON.stringify(payload))
    );

    const reloaded = createTimelineStore();
    reloaded.getState().loadSequence({
      id: "seq-1",
      projectId: "proj-1",
      name: "Test",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 10_000,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...parsed
    } as TimelineSequence);

    expect(reloaded.getState().tempo).toEqual(tempoAt(90));
    expect(reloaded.getState().tracks[0].instrument).toEqual({
      ...DEFAULT_MIDI_INSTRUMENT,
      waveform: "triangle",
      cutoffHz: 800
    });
    const clip = reloaded.getState().clips.find((c) => c.id === clipId)!;
    expect(clip.notes).toEqual(
      store.getState().clips.find((c) => c.id === clipId)!.notes
    );
  });

  it("would notice a payload that dropped tempo", () => {
    // The inverse of the round trip above: a payload without `tempo` must not
    // read back as the tempo that was set, or the test above passes on a
    // helper that silently drops it.
    const { store } = seed();
    store.getState().setTempo(tempoAt(90));
    const { tempo: _dropped, ...withoutTempo } = buildTimelineDocumentPayload(
      store.getState()
    );
    const parsed = timeline.timelineDocument.parse(
      JSON.parse(JSON.stringify(withoutTempo))
    );
    expect(parsed.tempo).toBeUndefined();
  });
});

describe("TimelineStore — midi controller lanes and note fields", () => {
  const lane = (over = {}) => ({
    id: "l1",
    kind: "cc" as const,
    cc: 1,
    points: [{ id: "p1", tick: 0, value: 64 }],
    ...over
  });

  it("sets controller lanes in one undo entry and undoes them", () => {
    const { store, clipId } = seed();
    const depth = timelineTemporalOf(store).pastStates.length;
    store.getState().setClipControllers(clipId, [lane()]);
    expect(store.getState().clips.find((c) => c.id === clipId)!.controllers).toHaveLength(1);
    expect(timelineTemporalOf(store).pastStates).toHaveLength(depth + 1);
    timelineTemporalOf(store).undo();
    expect(store.getState().clips.find((c) => c.id === clipId)!.controllers).toBeUndefined();
  });

  it("writes nothing for unchanged lanes, an invalid list or a clip that is not midi", () => {
    const { store, clipId } = seed();
    store.getState().setClipControllers(clipId, [lane()]);
    const depth = timelineTemporalOf(store).pastStates.length;
    store.getState().setClipControllers(clipId, [lane()]);
    store.getState().setClipControllers(clipId, [lane({ points: [{ id: "p", tick: 0, value: 999 }] })]);
    store.getState().setClipControllers("missing", [lane()]);
    expect(timelineTemporalOf(store).pastStates).toHaveLength(depth);
    expect(store.getState().clips.find((c) => c.id === clipId)!.controllers![0].points[0].value).toBe(64);
  });

  it("removes the field when the list is empty", () => {
    const { store, clipId } = seed();
    store.getState().setClipControllers(clipId, [lane()]);
    store.getState().setClipControllers(clipId, []);
    expect("controllers" in store.getState().clips.find((c) => c.id === clipId)!).toBe(false);
  });

  it("records a mute toggle and new note fields as changes", () => {
    const { store, clipId } = seed();
    const notes = store.getState().clips.find((c) => c.id === clipId)!.notes!;
    const depth = timelineTemporalOf(store).pastStates.length;
    store.getState().setClipNotes(clipId, notes.map((n, i) => (i === 0 ? { ...n, muted: true } : n)));
    store.getState().setClipNotes(clipId, store.getState().clips.find((c) => c.id === clipId)!.notes!.map((n, i) => (i === 0 ? { ...n, channel: 3, releaseVelocity: 20 } : n)));
    const after = store.getState().clips.find((c) => c.id === clipId)!.notes!;
    expect(after[0]).toMatchObject({ muted: true, channel: 3, releaseVelocity: 20 });
    expect(timelineTemporalOf(store).pastStates).toHaveLength(depth + 2);
  });

  it("round-trips lanes and note fields through the document schema", () => {
    const { store, clipId } = seed();
    store.getState().setClipControllers(clipId, [lane()]);
    store.getState().setClipNotes(clipId, [
      { pitch: 60, startTick: 0, durationTick: 480, muted: true, channel: 2, releaseVelocity: 5, expression: { pan: [{ tick: 0, value: 0.5 }] } }
    ]);
    const payload = buildTimelineDocumentPayload(store.getState());
    const parsed = timeline.timelineClip.parse(payload.clips.find((c: { id: string }) => c.id === clipId));
    expect(parsed.controllers).toHaveLength(1);
    expect(parsed.notes![0]).toMatchObject({ muted: true, channel: 2, releaseVelocity: 5 });
  });
});
