import { describe, expect, it } from "vitest";
import {
  TIMELINE_MUTATION_DOMAINS,
  TIMELINE_OP_DOMAINS,
  TIMELINE_OP_NAMES,
  areTimelineDomainsIndependent,
  classifyTimelineDeltaDomain,
  classifyTimelineOpDomain,
  timelineDocumentDeltaSchema,
  timelineOperationSchema,
  type TimelineDocumentDelta,
  type TimelineOperation
} from "../src/index.js";
import { deleteInput } from "../src/api-schemas/assets.js";

const SAMPLE_CLIP = {
  id: "clip_1",
  trackId: "track_v1",
  startMs: 0,
  durationMs: 3000,
  inPointMs: 0,
  outPointMs: 3000,
  mediaType: "video" as const,
  sourceType: "imported" as const,
  status: "generated" as const,
  locked: false,
  versions: [],
  name: "Shot 1"
};

const SAMPLE_TIMELINE_DOC = {
  tracks: [
    {
      id: "track_v1",
      name: "V1",
      type: "video" as const,
      index: 0,
      muted: false,
      locked: false,
      visible: true,
      heightPx: 64
    }
  ],
  clips: [SAMPLE_CLIP],
  markers: [{ id: "m_1", timeMs: 1000, label: "Beat 1" }]
};

const VALID_TIMELINE_OPS: readonly TimelineOperation[] = [
  // 1. Timing / edit (13)
  { op: "moveClips", clipId: "clip_1", deltaMs: 500, toTrackId: "track_v2" },
  { op: "trimClip", clipId: "clip_1", edge: "end", deltaMs: -250 },
  {
    op: "rippleTrimClip",
    clipId: "clip_1",
    edge: "start",
    deltaMs: 200,
    untargetedTrackIds: [],
    syncLockOffTrackIds: []
  },
  { op: "splitClips", scope: "clip", clipId: "clip_1", atMs: 1500 },
  { op: "deleteClips", selectedIds: ["clip_1"] },
  { op: "rippleDeleteClips", clipId: "clip_1", linked: true },
  { op: "resolveDropAction", selectedIds: ["clip_1"], mode: "overwrite" },
  { op: "rollClipEdge", clipId: "clip_1", edge: "end", deltaMs: 100 },
  { op: "rateStretchClip", clipId: "clip_1", edge: "end", durationMs: 4000 },
  { op: "slideClip", clipId: "clip_1", deltaMs: 150 },
  { op: "slipClip", clipId: "clip_1", sourceDeltaMs: -100 },
  { op: "closeGapAt", trackId: "track_v1", timeMs: 500 },
  {
    op: "removeRange",
    startMs: 500,
    endMs: 1500,
    ripple: true,
    joinFadeMs: 50,
    joinFadeTrackIds: ["track_a1"]
  },
  // 2. Groups & linked clips (4)
  { op: "groupClips", selectedIds: ["clip_1", "clip_2"] },
  { op: "ungroupClips", clipId: "group_1" },
  { op: "linkClips", clipIds: ["clip_1", "clip_a1"], linkId: "link_1" },
  { op: "unlinkClips", clipId: "clip_1" },
  // 3. Tracks (6)
  { op: "createTrack", type: "video", name: "V2", atIndex: 1 },
  { op: "setTrack", trackId: "track_v1", property: "locked", value: true },
  { op: "duplicateTrack", trackId: "track_v1" },
  { op: "removeTrack", trackId: "track_v1" },
  { op: "addTextOnTop", atMs: 1000, text: "Title", durationMs: 2000 },
  { op: "reorderTracks", orderedIds: ["track_v2", "track_v1"] },
  // 4. Transitions, fades & crossfades (6)
  { op: "setClipTransition", clipId: "clip_1", mode: "crossfade" },
  {
    op: "setTransitionDuration",
    clipId: "clip_1",
    durationMs: 500,
    sourceCaps: { clip_1: 5000 }
  },
  { op: "removeTransition", clipId: "clip_1" },
  {
    op: "applyFades",
    clipIds: ["clip_1"],
    fadeInMs: 250,
    fadeOutMs: 250,
    fadeInShape: "sCurve"
  },
  { op: "clearFades", clipIds: ["clip_1"] },
  { op: "applyAudioCrossfades", clipIds: ["clip_a1"], durationMs: 120 },
  // 5. Frame hold (3)
  { op: "frameHold.add", clipIds: ["clip_1"], atMs: 500 },
  {
    op: "frameHold.insertSegment",
    clipId: "clip_1",
    atMs: 500,
    durationMs: 1000
  },
  {
    op: "frameHold.options",
    clipIds: ["clip_1"],
    enabled: true,
    holdOn: "playhead",
    playheadMs: 750
  },
  // 6. Markers (3)
  {
    op: "markers.add",
    timeMs: 2000,
    id: "m_2",
    label: "Chorus",
    color: "#ff5500"
  },
  { op: "markers.update", ids: ["m_1"], patch: { label: "Intro", timeMs: 500 } },
  { op: "markers.remove", ids: ["m_1", "m_2"] },
  // 7. Automation (3)
  { op: "setTrackAutomationMode", trackId: "track_a1", mode: "touch" },
  {
    op: "writeTrackAutomationPass",
    trackId: "track_a1",
    param: "volumeDb",
    target: { kind: "mixer", param: "volumeDb" },
    pass: {
      startMs: 0,
      endMs: 1000,
      samples: [
        { timeMs: 0, value: 0 },
        { timeMs: 1000, value: -6 }
      ]
    }
  },
  { op: "setTrackAutomation", trackId: "track_a1", automation: [] },
  // 8. Keyframes (13)
  { op: "keyframes.input", clipId: "clip_1", row: "opacity", input: 0, value: 0.5, atMs: 500 },
  { op: "keyframes.field", clipId: "clip_1", field: "transform.x", value: 100, atMs: 500 },
  { op: "keyframes.stopwatch", clipId: "clip_1", row: "opacity", atMs: 0 },
  { op: "keyframes.toggle", clipId: "clip_1", row: "opacity", atMs: 500 },
  { op: "keyframes.delete", clipId: "clip_1", row: "opacity", atMs: 500 },
  { op: "keyframes.key", clipId: "clip_1", rows: ["opacity", "scale"], atMs: 500 },
  { op: "keyframes.move", clipId: "clip_1", row: "opacity", fromMs: 500, toMs: 750 },
  { op: "keyframes.easing", clipId: "clip_1", row: "opacity", easing: "easeInOut", atMs: 750 },
  { op: "keyframes.animations", clipId: "clip_1", animations: [] },
  { op: "keyframes.moveMany", clipId: "clip_1", keys: [{ row: "opacity", atMs: 500 }], deltaMs: 100 },
  {
    op: "keyframes.easingMany",
    clipId: "clip_1",
    keys: [{ row: "opacity", atMs: 500 }],
    easing: "linear"
  },
  { op: "keyframes.deleteMany", clipId: "clip_1", keys: [{ row: "opacity", atMs: 500 }] },
  { op: "keyframes.bypass", clipId: "clip_1", group: "motion", enabled: true },
  // 9. MIDI (9)
  { op: "midi.setNotes", clipId: "clip_m1", notes: [] },
  { op: "midi.setControllers", clipId: "clip_m1", controllers: [] },
  { op: "midi.setEvents", clipId: "clip_m1", notes: [], controllers: [] },
  {
    op: "midi.moveNotes",
    clipId: "clip_m1",
    noteIds: ["n_1"],
    deltaTick: 480,
    deltaPitch: 2
  },
  {
    op: "midi.resizeNotes",
    clipId: "clip_m1",
    noteIds: ["n_1"],
    deltaTick: 240,
    minTick: 60
  },
  { op: "midi.setNoteVelocities", clipId: "clip_m1", notes: [{ id: "n_1", velocity: 100 }] },
  { op: "midi.addNotes", clipId: "clip_m1", notes: [{ id: "n_2", pitch: 60, startTick: 0, durationTick: 480 }] },
  { op: "midi.removeNotes", clipId: "clip_m1", noteIds: ["n_1"] },
  { op: "midi.patchNotes", clipId: "clip_m1", notes: [], noteIds: ["n_1"], addedNotes: [] },
  // 10. Clipboard (6)
  { op: "paste", clips: [SAMPLE_CLIP], atMs: 3000, mode: "overwrite" },
  { op: "pasteInsert", clips: [SAMPLE_CLIP], atMs: 1000, mode: "insert" },
  {
    op: "pasteAttributes",
    selectedIds: ["clip_2"],
    source: { opacity: 0.8 },
    groups: ["opacity"]
  },
  { op: "duplicate", clipId: "clip_1", offsetMs: 0 },
  { op: "duplicateWithGap", selectedIds: ["clip_1"] },
  { op: "altDragCopy", clipId: "clip_1", deltaMs: 2000, toTrackId: "track_v1" },
  // 11. Transcription, subtitles & transcript (3)
  {
    op: "assist.applyTranscription",
    clipId: "clip_1",
    expectedClip: { id: "clip_1", currentAssetId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    words: [{ word: "Hello", startMs: 0, endMs: 400 }]
  },
  {
    op: "setTranscript",
    transcript: [
      { id: "tl_1", text: "Hello world", beatStartMs: 0, clipIds: ["clip_1"] }
    ],
    scriptEnabled: true
  },
  {
    op: "setClipCaption",
    clipId: "clip_1",
    caption: { words: [{ word: "Hello", startMs: 0, endMs: 400 }] }
  },
  // 12. Clip CRUD, speed, time-remap, transform, crop, mask, merge (9)
  { op: "addClip", clip: SAMPLE_CLIP },
  { op: "addClips", clips: [SAMPLE_CLIP] },
  { op: "patchClip", clipId: "clip_1", patch: { name: "Hero Shot", opacity: 0.9 } },
  { op: "mergeClipsAt", timeMs: 1500 },
  { op: "setClipSpeed", clipId: "clip_1", speedMultiplier: 2, ripple: true },
  { op: "setClipTimeRemap", clipId: "clip_1", timeRemap: null },
  {
    op: "setClipTransform",
    clipId: "clip_1",
    transform: {
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 }
    }
  },
  { op: "setClipCrop", clipId: "clip_1", crop: { left: 0.1, right: 0.1, top: 0, bottom: 0 } },
  { op: "setClipMask", clipId: "clip_1", mask: null },
  // 13. Audio, mixer, music, tempo, step-patterns, chords (10)
  { op: "setClipsGain", clipIds: ["clip_a1"], db: -3, mode: "adjust" },
  { op: "setTrackMixer", trackId: "track_a1", volumeDb: -2, pan: 0.25 },
  { op: "setTrackEffects", trackId: "track_a1", effects: [] },
  {
    op: "setTrackInstrument",
    trackId: "track_m1",
    instrument: {
      type: "subtractive",
      waveform: "sine",
      attackMs: 10,
      decayMs: 100,
      sustain: 0.7,
      releaseMs: 150,
      cutoffHz: 1200,
      resonance: 1,
      gainDb: 0
    }
  },
  { op: "setTrackChords", trackId: "track_c1", chords: [] },
  { op: "setTrackFolders", trackFolders: [{ id: "f_1", name: "Drums" }] },
  { op: "setClipStepPattern", clipId: "clip_m1", stepPattern: null },
  { op: "setMasterChannel", master: { volumeDb: 0, pan: 0, effects: [] } },
  {
    op: "setTempo",
    tempo: { bpm: 128, timeSignature: { beatsPerBar: 4, beatUnit: 4 }, offsetMs: 0 },
    rescaleMidi: true
  },
  { op: "setMusic", music: null },
  // 14. Metadata & escape hatch (2)
  {
    op: "setTimelineMeta",
    name: "Main Cut",
    fps: 24,
    width: 1920,
    height: 1080,
    durationMs: 3000,
    dropFrame: false
  },
  {
    op: "replaceTimeline",
    document: SAMPLE_TIMELINE_DOC,
    name: "Replaced Cut"
  }
];

describe("canonical timeline document op schemas", () => {
  it("parses every canonical op in TIMELINE_OP_NAMES with exact 1-to-1 coverage", () => {
    const covered = new Set<string>();
    for (const op of VALID_TIMELINE_OPS) {
      const parsed = timelineOperationSchema.parse(op);
      expect(parsed.op).toBe(op.op);
      covered.add(parsed.op);
    }
    expect(covered.size).toBe(TIMELINE_OP_NAMES.length);
    expect([...covered].sort()).toEqual([...TIMELINE_OP_NAMES].sort());
    expect(Object.keys(TIMELINE_OP_DOMAINS).sort()).toEqual(
      [...TIMELINE_OP_NAMES].sort()
    );
  });

  it("enforces CommandCatalogue.h contract refinements", () => {
    // moveClips: mutually exclusive deltaMs vs frames, frames forbids toTrackId
    expect(
      timelineOperationSchema.safeParse({
        op: "moveClips",
        clipId: "clip_1",
        deltaMs: 100,
        frames: 2
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "moveClips",
        clipId: "clip_1",
        frames: 2,
        toTrackId: "track_v2"
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "moveClips",
        clipId: "clip_1",
        frames: -3
      }).success
    ).toBe(true);

    // splitClips scope constraints
    expect(
      timelineOperationSchema.safeParse({
        op: "splitClips",
        scope: "clip",
        atMs: 500,
        selectedIds: ["clip_1"]
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "splitClips",
        scope: "all",
        atMs: 500
      }).success
    ).toBe(true);

    // setTrack property-to-value type matching
    expect(
      timelineOperationSchema.safeParse({
        op: "setTrack",
        trackId: "track_v1",
        property: "heightPx",
        value: "tall"
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTrack",
        trackId: "track_v1",
        property: "name",
        value: "Video 1"
      }).success
    ).toBe(true);

    // setClipTransition XOR mode/patch
    expect(
      timelineOperationSchema.safeParse({
        op: "setClipTransition",
        clipId: "clip_1",
        mode: "crossfade",
        patch: { softness: 0.5 }
      }).success
    ).toBe(false);

    // markers.update timeMs/durationMs single-ID restriction
    expect(
      timelineOperationSchema.safeParse({
        op: "markers.update",
        ids: ["m_1", "m_2"],
        patch: { timeMs: 1000 }
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "markers.update",
        ids: ["m_1", "m_2"],
        patch: { color: "#00ff00" }
      }).success
    ).toBe(true);

    // markers.remove XOR id/ids
    expect(
      timelineOperationSchema.safeParse({
        op: "markers.remove",
        id: "m_1",
        ids: ["m_1"]
      }).success
    ).toBe(false);

    // frameHold.options holdOn requirements
    expect(
      timelineOperationSchema.safeParse({
        op: "frameHold.options",
        clipIds: ["clip_1"],
        holdOn: "playhead"
      }).success
    ).toBe(false);

    // removeRange requires endMs > startMs
    expect(
      timelineOperationSchema.safeParse({
        op: "removeRange",
        startMs: 1000,
        endMs: 1000
      }).success
    ).toBe(false);

    // writeTrackAutomationPass sample monotonicity
    expect(
      timelineOperationSchema.safeParse({
        op: "writeTrackAutomationPass",
        trackId: "track_a1",
        param: "pan",
        pass: {
          startMs: 0,
          endMs: 500,
          samples: [
            { timeMs: 500, value: 0 },
            { timeMs: 0, value: 0 }
          ]
        }
      }).success
    ).toBe(false);

    // midi.moveNotes forbids mixing notes with deltaTick
    expect(
      timelineOperationSchema.safeParse({
        op: "midi.moveNotes",
        clipId: "clip_m1",
        notes: [],
        deltaTick: 120
      }).success
    ).toBe(false);

    // assist.applyTranscription expectedClip.id must equal clipId
    expect(
      timelineOperationSchema.safeParse({
        op: "assist.applyTranscription",
        clipId: "clip_1",
        expectedClip: { id: "clip_other", currentAssetId: "asset_1" },
        words: []
      }).success
    ).toBe(false);
  });

  it("classifies TimelineMutationDomain and allows disjoint markers <-> clips rebase only", () => {
    expect(TIMELINE_MUTATION_DOMAINS).toEqual([
      "markers",
      "clips",
      "tracks",
      "meta",
      "global"
    ]);
    expect(classifyTimelineOpDomain("markers.add")).toBe("markers");
    expect(classifyTimelineOpDomain("moveClips")).toBe("clips");
    expect(classifyTimelineOpDomain("createTrack")).toBe("tracks");
    expect(classifyTimelineOpDomain("setTimelineMeta")).toBe("meta");
    expect(classifyTimelineOpDomain("replaceTimeline")).toBe("global");
    expect(classifyTimelineOpDomain("unknownOp")).toBe("global");

    expect(areTimelineDomainsIndependent("markers", "clips")).toBe(true);
    expect(areTimelineDomainsIndependent("clips", "markers")).toBe(true);
    expect(areTimelineDomainsIndependent("markers", "markers")).toBe(false);
    expect(areTimelineDomainsIndependent("clips", "clips")).toBe(false);
    expect(areTimelineDomainsIndependent("tracks", "clips")).toBe(false);
    expect(areTimelineDomainsIndependent("meta", "clips")).toBe(false);
    expect(areTimelineDomainsIndependent("global", "markers")).toBe(false);
  });

  it("validates TimelineDocumentDelta and classifies delta domains", () => {
    const markerDelta: TimelineDocumentDelta = timelineDocumentDeltaSchema.parse({
      kind: "timeline",
      markers: {
        removed: [],
        inserted: [{ index: 0, marker: { id: "m_1", timeMs: 500 } }]
      }
    });
    expect(classifyTimelineDeltaDomain(markerDelta)).toBe("markers");

    const clipDelta: TimelineDocumentDelta = timelineDocumentDeltaSchema.parse({
      kind: "timeline",
      removed: ["clip_1"],
      inserted: [{ index: 0, clip: SAMPLE_CLIP }],
      clipOrder: ["clip_2"]
    });
    expect(classifyTimelineDeltaDomain(clipDelta)).toBe("clips");

    const trackDelta: TimelineDocumentDelta = timelineDocumentDeltaSchema.parse({
      kind: "timeline",
      tracks: {
        removed: [],
        inserted: [{ index: 0, track: { id: "track_v1", type: "video" } }]
      }
    });
    expect(classifyTimelineDeltaDomain(trackDelta)).toBe("tracks");

    const metaDelta: TimelineDocumentDelta = timelineDocumentDeltaSchema.parse({
      kind: "timeline",
      metadata: { set: { fps: 60 }, unset: [] }
    });
    expect(classifyTimelineDeltaDomain(metaDelta)).toBe("meta");

    const mixedDelta: TimelineDocumentDelta = timelineDocumentDeltaSchema.parse({
      kind: "timeline",
      removed: ["clip_1"],
      inserted: [],
      markers: { removed: ["m_1"], inserted: [] }
    });
    expect(classifyTimelineDeltaDomain(mixedDelta)).toBe("global");
  });

  it("accepts fractional and integer positive fps in setTimelineMeta (ASTRA-DOC-BE-41)", () => {
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: 23.976
      }).success
    ).toBe(true);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: 29.97
      }).success
    ).toBe(true);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: 24
      }).success
    ).toBe(true);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: 0
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: -24
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: Number.POSITIVE_INFINITY
      }).success
    ).toBe(false);
    expect(
      timelineOperationSchema.safeParse({
        op: "setTimelineMeta",
        fps: Number.NaN
      }).success
    ).toBe(false);
  });

  it("supports optional clearUndoReferences on assets.deleteInput", () => {
    expect(deleteInput.parse({ id: "asset_1" })).toEqual({ id: "asset_1" });
    expect(
      deleteInput.parse({ id: "asset_1", clearUndoReferences: true })
    ).toEqual({ id: "asset_1", clearUndoReferences: true });
  });
});
