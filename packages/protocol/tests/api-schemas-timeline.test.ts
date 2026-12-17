import { describe, expect, it } from "vitest";
import {
  patchTimelineInput,
  clipGrainEffect,
  clipVersion,
  timelineClip,
  timelineDocument,
  timelineMasterChannel,
  timelineSequenceResponse,
  timelineMarker,
  timelineSetup,
  timelineSetupStage,
  type ClipModel3DStyle,
  type ClipVersion,
  type TimelineSetupStage
} from "../src/api-schemas/timeline.js";

describe("film grain effect", () => {
  const grain = { id: "grain", type: "grain", enabled: true, amount: 0.25 };

  it("accepts saved effects without texture controls and preserves explicit controls", () => {
    expect(clipGrainEffect.parse(grain)).toEqual(grain);
    const textured = { ...grain, roughness: 0.6, softness: 0.4 };
    expect(clipGrainEffect.parse(textured)).toEqual(textured);
  });

  it.each(["roughness", "softness"])("bounds %s to 0..1", (field) => {
    for (const value of [0, 1]) {
      expect(clipGrainEffect.safeParse({ ...grain, [field]: value }).success).toBe(true);
    }
    for (const value of [-0.01, 1.01]) {
      expect(clipGrainEffect.safeParse({ ...grain, [field]: value }).success).toBe(false);
    }
  });
});

/** A sequence as it was persisted before the guided flow existed. */
const legacySequence = {
  id: "seq_1",
  projectId: "proj_1",
  name: "Untitled",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 0,
  tracks: [],
  clips: [],
  markers: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
};

const beat = {
  id: "beat_1",
  prompt: "wide shot of a pier at dawn, slow push in",
  duration_ms: 4000,
  transition: "crossfade",
  voiceover: "It starts before the light does.",
  music: true
};

describe("native editor fields", () => {
  it("preserves optional drop-frame display through root sequence schemas", () => {
    for (const dropFrame of [true, false]) {
      const sequence = { ...legacySequence, dropFrame };
      expect(timelineDocument.parse(sequence)).toHaveProperty("dropFrame", dropFrame);
      expect(timelineSequenceResponse.parse(sequence)).toHaveProperty("dropFrame", dropFrame);
      // The patch document is strict, so it takes the document keys without the row keys.
      const document = { tracks: sequence.tracks, clips: sequence.clips, markers: sequence.markers, dropFrame };
      expect(patchTimelineInput.parse({ document }).document).toHaveProperty("dropFrame", dropFrame);
      expect(patchTimelineInput.safeParse({ document: sequence }).success).toBe(false);
    }
    for (const schema of [timelineDocument, timelineSequenceResponse]) {
      expect(schema.parse(legacySequence)).not.toHaveProperty("dropFrame");
      expect(schema.safeParse({ ...legacySequence, dropFrame: 1 }).success).toBe(false);
    }
    expect(patchTimelineInput.safeParse({ document: { tracks: [], clips: [], markers: [], dropFrame: "true" } }).success).toBe(false);
  });

  const base = { id: "m1", timeMs: 1000, label: "Beat" };

  it("keeps a marker's duration and author through the document and sequence schemas", () => {
    const marker = { ...base, durationMs: 2500, author: "Ana" };
    expect(timelineMarker.parse(marker)).toEqual(marker);
    expect(timelineDocument.parse({ ...legacySequence, markers: [marker] }).markers).toEqual([marker]);
    expect(timelineSequenceResponse.parse({ ...legacySequence, markers: [marker] }).markers).toEqual([marker]);
  });

  it("still accepts a marker without the new fields", () => {
    expect(timelineMarker.parse(base)).toEqual(base);
  });

  it("refuses a negative marker duration", () => {
    expect(timelineMarker.safeParse({ ...base, durationMs: -1 }).success).toBe(false);
  });

  it("keeps the values of a switched-off fixed effect", () => {
    const clip = model3dClip;
    const bypassedFixedEffects = {
      motion: {
        transform: { position: { x: 4, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 } },
        curves: [{ property: "rotation", keyframes: [{ t: 0, value: 1, easing: "cubic-bezier(0.2,0,0.8,1)" }] }]
      },
      opacity: { opacity: 0.5 },
      volume: { volumeDb: -6, curves: [{ property: "volumeDb", keyframes: [{ t: 0, value: -3 }] }] }
    };
    expect(timelineClip.parse(clip).bypassedFixedEffects).toBeUndefined();
    expect(timelineClip.parse({ ...clip, bypassedFixedEffects }).bypassedFixedEffects).toEqual(bypassedFixedEffects);
  });

  it("keeps param curves under any name, in the keyframe shape", () => {
    const clip = model3dClip;
    expect(timelineClip.parse(clip).paramCurves).toBeUndefined();
    const paramCurves = [
      { property: "volumeDb", keyframes: [{ t: 0, value: -3, easing: "hold" }, { t: 1, value: 0 }] },
      { property: "effect:abc:radius", keyframes: [{ t: 0.5, value: 4 }] },
      { property: "some.name.from.a.newer.build", keyframes: [{ t: 0, value: 1 }] }
    ];
    expect(timelineClip.parse({ ...clip, paramCurves }).paramCurves).toEqual(paramCurves);
    expect(timelineClip.safeParse({ ...clip, paramCurves: [{ property: "x", keyframes: [{ t: 0 }] }] }).success).toBe(false);
  });

  it("keeps a clip's audio role and refuses an unknown one", () => {
    const clip = model3dClip;
    expect(timelineClip.parse(clip).audioRole).toBeUndefined();
    for (const audioRole of ["dialogue", "music", "sfx", "ambience"]) {
      expect(timelineClip.parse({ ...clip, audioRole }).audioRole).toBe(audioRole);
    }
    expect(timelineClip.safeParse({ ...clip, audioRole: "narration" }).success).toBe(false);
  });
});

describe("track folders", () => {
  it("preserves folder membership through document and sequence schemas", () => {
    const track = {
      id: "track_1",
      name: "Picture",
      type: "video",
      index: 0,
      folderId: "folder_1",
      visible: true,
      locked: false
    };
    const trackFolders = [{ id: "folder_1", name: "Scene" }];
    const document = timelineDocument.parse({
      tracks: [track], trackFolders, clips: [], markers: []
    });
    const sequence = timelineSequenceResponse.parse({
      ...legacySequence, tracks: document.tracks, trackFolders: document.trackFolders
    });
    expect(sequence.tracks[0].folderId).toBe("folder_1");
    expect(sequence.trackFolders).toEqual(trackFolders);
  });
});

describe("timeline setup (PRD § 8.5)", () => {
  it("parses a sequence that has no setup at all", () => {
    const parsed = timelineSequenceResponse.parse(legacySequence);
    expect(parsed.setup).toBeUndefined();
  });

  it("parses a document that has no setup at all", () => {
    const parsed = timelineDocument.parse({
      tracks: [],
      clips: [],
      markers: []
    });
    expect(parsed.setup).toBeUndefined();
  });

  it("round-trips every stage", () => {
    for (const stage of timelineSetupStage.options) {
      const parsed = timelineSetup.parse({ stage, brief: "a pier at dawn" });
      expect(parsed.stage).toBe(stage);
    }
  });

  it("round-trips a beat plan through the document", () => {
    const parsed = timelineDocument.parse({
      tracks: [],
      clips: [],
      markers: [],
      setup: {
        stage: "review" satisfies TimelineSetupStage,
        brief: "a pier at dawn",
        format: "ad-15",
        beats: [beat]
      }
    });
    expect(parsed.setup?.beats).toEqual([beat]);
  });

  it("round-trips draft-specific generation choices and a prepared batch", () => {
    const parsed = timelineSetup.parse({
      stage: "look",
      brief: "a pier at dawn",
      generation_settings: {
        video: { provider: "fal", model: "fal/video-a" },
        voice: {
          provider: "openai",
          model: "gpt-4o-mini-tts",
          voice: "alloy"
        }
      },
      prepared_generation: {
        batch_id: "batch-1",
        fingerprint: "v1:prepared",
        status: "prepared",
        requests: [
          {
            clip_id: "clip-1",
            request_id: "request-1",
            kind: "video",
            variation_index: 1
          }
        ]
      }
    });

    expect(parsed.generation_settings?.video?.model).toBe("fal/video-a");
    expect(parsed.generation_settings?.voice?.voice).toBe("alloy");
    expect(parsed.prepared_generation?.requests[0]).toEqual({
      clip_id: "clip-1",
      request_id: "request-1",
      kind: "video",
      variation_index: 1
    });
    expect(parsed.prepared_generation?.fingerprint).toBe("v1:prepared");
  });

  it("keeps fields it does not know, on the setup and on a beat", () => {
    const parsed = timelineSetup.parse({
      stage: "look",
      brief: "a pier at dawn",
      lookNotes: "cold, blue",
      beats: [{ ...beat, cameraNote: "handheld" }]
    });
    expect(parsed["lookNotes"]).toBe("cold, blue");
    expect(parsed.beats?.[0]["cameraNote"]).toBe("handheld");
  });

  it("refuses a stage that is not one of the five", () => {
    expect(() =>
      timelineSetup.parse({ stage: "shipping", brief: "" })
    ).toThrow();
  });

  it("keeps the beat id a generated clip was cut from", () => {
    const parsed = timelineDocument.parse({
      tracks: [],
      clips: [
        {
          id: "clip_1",
          trackId: "track_1",
          name: "Beat 1",
          startMs: 0,
          durationMs: 4000,
          mediaType: "video",
          sourceType: "generated",
          beatId: "beat_1",
          status: "queued",
          locked: false,
          versions: []
        }
      ],
      markers: []
    });
    expect(parsed.clips[0].beatId).toBe("beat_1");
  });
});

/** A 3D clip with every `model3dStyle` field set, none of them defaults. */
const model3dClip = {
  id: "clip_3d",
  trackId: "track_overlay",
  name: "Statue",
  startMs: 0,
  durationMs: 4000,
  mediaType: "model3d",
  sourceType: "imported",
  status: "generated",
  locked: false,
  versions: [],
  currentAssetId: "asset_glb",
  model3dStyle: {
    camera: {
      mode: "scene",
      azimuthDeg: 120,
      elevationDeg: -10,
      fovDeg: 50,
      zoom: 1.4,
      targetOffset: [0.5, -1, 2],
      sceneCameraName: "HeroCam"
    },
    animation: { clipName: "Idle", loop: false, speed: 0.5 },
    lighting: "soft",
    lightIntensity: 2.5,
    background: { transparent: false, color: "#101820" },
    bake: { assetId: "asset_bake", dependencyHash: "abc123" }
  }
} satisfies Record<string, unknown> & { model3dStyle: ClipModel3DStyle };

describe("model3d clips", () => {
  it("keeps every model3dStyle field through a clip parse", () => {
    const parsed = timelineClip.parse(model3dClip);
    // The schema strips anything it does not list, so a deep equality against
    // the input is the only check that a field actually survives a PATCH.
    expect(parsed.model3dStyle).toEqual(model3dClip.model3dStyle);
    expect(parsed.mediaType).toBe("model3d");
  });

  it("keeps a model3d clip through the whole document", () => {
    const parsed = timelineDocument.parse({
      tracks: [
        {
          id: "track_overlay",
          name: "Overlay 1",
          type: "overlay",
          index: 0,
          visible: true,
          locked: false
        }
      ],
      clips: [model3dClip],
      markers: []
    });
    expect(parsed.clips[0].model3dStyle).toEqual(model3dClip.model3dStyle);
  });

  it("parses a transparent background and a style with no bake", () => {
    const parsed = timelineClip.parse({
      ...model3dClip,
      model3dStyle: {
        camera: {
          mode: "orbit",
          azimuthDeg: 45,
          elevationDeg: 25,
          fovDeg: 35,
          zoom: 1
        },
        animation: { loop: true, speed: 1 },
        lighting: "studio",
        lightIntensity: 1,
        background: { transparent: true }
      }
    });
    expect(parsed.model3dStyle?.background).toEqual({ transparent: true });
    expect(parsed.model3dStyle?.bake).toBeUndefined();
    expect(parsed.model3dStyle?.animation.clipName).toBeUndefined();
  });

  it("refuses an opaque background with no color", () => {
    expect(() =>
      timelineClip.parse({
        ...model3dClip,
        model3dStyle: {
          ...model3dClip.model3dStyle,
          background: { transparent: false }
        }
      })
    ).toThrow();
  });
});

/** A take with every optional take field set (P0 AI Video, PRD § 8.10). */
const fullTake = {
  id: "take_1",
  createdAt: "2026-01-01T00:00:00.000Z",
  jobId: "job_1",
  assetId: "asset_1",
  workflowUpdatedAt: "2026-01-01T00:00:00.000Z",
  dependencyHash: "hash_1",
  paramOverridesSnapshot: { prompt: "a cat" },
  costCredits: 4,
  durationMs: 5000,
  status: "success",
  favorite: true,
  label: "Wide shot",
  source: "extended",
  provider: "fal_ai",
  model: "wan/2.6",
  prompt: "a cat on a pier",
  negativePrompt: "blurry",
  parentTakeId: "take_0"
} satisfies Record<string, unknown> & { status: ClipVersion["status"] };

describe("take fields (P0 AI Video, PRD § 8.10)", () => {
  it("keeps every take field through a ClipVersion parse", () => {
    const parsed = clipVersion.parse(fullTake);
    expect(parsed).toEqual(fullTake);
  });

  it("keeps a legacy take with none of the new fields", () => {
    const legacyTake = {
      id: "take_legacy",
      createdAt: "2025-01-01T00:00:00.000Z",
      jobId: "",
      assetId: "asset_legacy",
      workflowUpdatedAt: "2025-01-01T00:00:00.000Z",
      dependencyHash: "",
      paramOverridesSnapshot: {},
      status: "success"
    };
    const parsed = clipVersion.parse(legacyTake);
    expect(parsed.label).toBeUndefined();
    expect(parsed.source).toBeUndefined();
    expect(parsed.assetId).toBe("asset_legacy");
  });

  it("refuses a source outside the declared union", () => {
    expect(() =>
      clipVersion.parse({ ...fullTake, source: "cloned" })
    ).toThrow();
  });

  it("keeps a clip's activeTakeId and its takes' fields through the whole document — the PATCH round-trip", () => {
    const clip = {
      id: "clip_take",
      trackId: "track_1",
      name: "Shot A",
      startMs: 0,
      durationMs: 5000,
      mediaType: "video",
      sourceType: "generated",
      status: "generated",
      locked: false,
      currentAssetId: "asset_1",
      activeTakeId: "take_1",
      versions: [fullTake]
    };
    const parsed = timelineDocument.parse({
      tracks: [],
      clips: [clip],
      markers: []
    });
    expect(parsed.clips[0].activeTakeId).toBe("take_1");
    expect(parsed.clips[0].versions).toEqual([fullTake]);
  });
});

describe("timelineMasterChannel pan", () => {
  it("preserves optional pan in -1..1 and rejects out-of-range values", () => {
    expect(timelineMasterChannel.parse({ volumeDb: -3 })).toEqual({ volumeDb: -3 });
    expect(timelineMasterChannel.parse({ volumeDb: -3, pan: -0.5 })).toEqual({
      volumeDb: -3,
      pan: -0.5
    });
    expect(
      timelineDocument.parse({
        tracks: [],
        clips: [],
        markers: [],
        master: { volumeDb: 0, pan: 0.75 }
      }).master
    ).toEqual({ volumeDb: 0, pan: 0.75 });
    expect(timelineMasterChannel.safeParse({ volumeDb: 0, pan: -1.1 }).success).toBe(false);
    expect(timelineMasterChannel.safeParse({ volumeDb: 0, pan: 1.1 }).success).toBe(false);
  });
});
