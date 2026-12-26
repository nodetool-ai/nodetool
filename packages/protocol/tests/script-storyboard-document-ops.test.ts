import { describe, expect, it } from "vitest";
import {
  SCRIPT_OP_NAMES,
  STORYBOARD_OP_NAMES,
  scriptDocumentDeltaSchema,
  scriptOperationSchema,
  storyboardDocumentDeltaSchema,
  storyboardOperationSchema,
  type ScriptOperation,
  type StoryboardOperation
} from "../src/index.js";

const SAMPLE_VOICE = {
  provider: "elevenlabs",
  model: "eleven_multilingual_v2",
  voice: "rachel",
  settings: { stability: 0.5 }
};

const SAMPLE_TAKE = {
  id: "take_1",
  assetId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  durationMs: 2400,
  words: [{ word: "Hello", startMs: 0, endMs: 400 }],
  textSnapshot: "Hello world",
  voiceSnapshot: SAMPLE_VOICE,
  directionSnapshot: "warm",
  speedSnapshot: 1,
  createdAt: "2026-12-26T12:00:00.000Z",
  favorite: false,
  costCredits: 0.5
};

const SAMPLE_SCRIPT_LINE = {
  id: "line_1",
  speakerId: "spk_1",
  text: "Hello world",
  direction: "warm",
  pauseAfterMs: 250,
  targetDurationMs: 2500,
  voiceOverride: null,
  takes: [SAMPLE_TAKE],
  currentTakeId: "take_1"
};

const SAMPLE_SCRIPT_DOC = {
  cast: [
    {
      id: "spk_1",
      name: "Narrator",
      color: "#4a9eff",
      voice: SAMPLE_VOICE,
      entityId: null
    }
  ],
  sections: [
    {
      id: "sec_1",
      title: "Intro",
      lines: [SAMPLE_SCRIPT_LINE]
    }
  ],
  setup: {
    stage: "done" as const,
    brief: "Product launch spot",
    format: "voiceover",
    length_seconds: 30,
    pace: "normal" as const
  },
  templateId: null
};

const VALID_SCRIPT_OPS: readonly ScriptOperation[] = [
  { op: "addScriptLine", lineId: "line_2", sectionId: "sec_1" },
  { op: "patchScriptLineText", lineId: "line_1", text: "Updated text" },
  {
    op: "patchScriptLine",
    lineId: "line_1",
    patch: {
      speakerId: "spk_1",
      text: "Patched",
      direction: null,
      pauseAfterMs: 300,
      targetDurationMs: null,
      voiceOverride: SAMPLE_VOICE,
      currentTakeId: "take_1"
    }
  },
  { op: "removeEmptyScriptLine", lineId: "line_2" },
  { op: "removeScriptLine", lineId: "line_2" },
  {
    op: "insertScriptLine",
    sectionId: "sec_1",
    index: 0,
    lineId: "line_3",
    speakerId: "spk_1"
  },
  { op: "duplicateScriptLine", lineId: "line_1", newLineId: "line_4" },
  {
    op: "splitScriptLine",
    lineId: "line_1",
    before: "Hello",
    after: "world",
    newLineId: "line_5"
  },
  {
    op: "moveScriptLine",
    lineId: "line_1",
    targetSectionId: "sec_1",
    beforeLineId: null
  },
  { op: "stepScriptLine", lineId: "line_1", delta: -1 },
  {
    op: "reorderScriptLines",
    sectionId: "sec_1",
    orderedLineIds: ["line_1"]
  },
  {
    op: "addScriptSection",
    sectionId: "sec_2",
    title: "Body",
    afterSectionId: "sec_1",
    lineId: "line_6"
  },
  { op: "setScriptSectionTitle", sectionId: "sec_2", title: "Middle" },
  {
    op: "patchScriptSection",
    sectionId: "sec_2",
    patch: { title: "Revised", customNote: "keep" }
  },
  {
    op: "setScriptSectionLines",
    sectionId: "sec_1",
    lines: [SAMPLE_SCRIPT_LINE]
  },
  { op: "removeScriptSection", sectionId: "sec_2" },
  {
    op: "addScriptSpeaker",
    speakerId: "spk_2",
    name: "Guest",
    color: "#ff9900",
    voice: null,
    entityId: null,
    lineId: "line_1"
  },
  {
    op: "updateScriptSpeaker",
    speakerId: "spk_2",
    patch: { name: "Host", voice: SAMPLE_VOICE, entityId: null }
  },
  { op: "removeScriptSpeaker", speakerId: "spk_2" },
  { op: "appendScriptTake", lineId: "line_1", take: SAMPLE_TAKE },
  { op: "setScriptCurrentTake", lineId: "line_1", takeId: null },
  { op: "toggleScriptTakeFavorite", lineId: "line_1", takeId: "take_1" },
  { op: "removeScriptTake", lineId: "line_1", takeId: "take_1" },
  {
    op: "setScriptMeta",
    name: "Launch Script",
    timelineId: "tl_1",
    storyboardId: "sb_1",
    templateId: null,
    creative_context: {
      schema_version: 1,
      product_name: "NodeTool",
      tone: "direct"
    }
  },
  {
    op: "setScriptSetup",
    patch: { stage: "review", brief: "Tighten hook", pace: "fast" }
  },
  {
    op: "applyWrittenScript",
    cast: [{ id: "spk_1", name: "Narrator" }],
    sections: [
      {
        id: "sec_1",
        title: "Open",
        lines: [
          {
            id: "line_1",
            speakerId: "spk_1",
            text: "Rewritten opening",
            direction: "crisp"
          }
        ]
      }
    ]
  },
  {
    op: "replaceScript",
    document: SAMPLE_SCRIPT_DOC,
    name: "Imported Script",
    timelineId: null,
    storyboardId: null
  }
];

const SAMPLE_IMAGE_REF = {
  type: "image",
  asset_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  uri: "asset://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
};

const SAMPLE_CLIP_REF = {
  type: "video",
  asset_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  uri: "asset://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  waits_for_pick: false
};

const SAMPLE_SHOT = {
  type: "shot" as const,
  id: "shot_1",
  index: 0,
  action: "Wide establishing shot of a sunlit studio desk",
  status: "planned",
  scene_id: "scene_1",
  slug: "Opening",
  duration_seconds: 4,
  camera: { framing: "wide", movement: "slow push in" }
};

const SAMPLE_SCREENPLAY = {
  type: "screenplay" as const,
  id: "sp_1",
  title: "Launch Film",
  shots: [SAMPLE_SHOT],
  scenes: [
    {
      type: "scene" as const,
      id: "scene_1",
      slugline: "INT. STUDIO - MORNING",
      lighting: "warm morning window light"
    }
  ]
};

const SAMPLE_BEAT = {
  id: "beat_1",
  label: "Hook",
  line: "Open on the sunlit desk",
  duration_seconds: 4,
  entity_ids: ["cccccccccccccccccccccccccccccccc"],
  shot_id: "shot_1"
};

const SAMPLE_CLIP_EDIT = {
  id: "edit_1",
  base_asset_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  start_seconds: 0.5,
  end_seconds: 1.5,
  frame_seconds: 1.0,
  comment: "Smooth hand motion",
  marks: [{ kind: "note" as const, x: 0.5, y: 0.5, text: "fix hand" }],
  status: "ready" as const,
  result_asset_id: "dddddddddddddddddddddddddddddddd",
  created_by: "user" as const
};

const SAMPLE_TAKE_NOTE = {
  id: "note_1",
  take_asset_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  seconds: 1.2,
  text: "Slower pan",
  marks: [],
  created_by: "user" as const
};

const SAMPLE_ONE_TAKE = {
  prompt: "Single continuous Steadicam take",
  duration_seconds: 10,
  aspect_ratio: "16:9",
  resolution: "1080p",
  model: null,
  reference_source: "entities" as const
};

const SAMPLE_SCENE_CLIP = {
  ...SAMPLE_ONE_TAKE,
  id: "sc_clip_1",
  shot_ids: ["shot_1", "shot_2"]
};

const SAMPLE_STORYBOARD_DOC = {
  screenplay: SAMPLE_SCREENPLAY,
  shots: [SAMPLE_SHOT],
  brief: "Launch teaser",
  style: "naturalistic 35mm",
  entityIds: ["cccccccccccccccccccccccccccccccc"],
  aspectRatio: "16:9",
  setupStage: "done" as const,
  genre: "commercial",
  directorModel: null,
  imageModel: null,
  videoModel: null,
  beats: [SAMPLE_BEAT]
};

const VALID_STORYBOARD_OPS: readonly StoryboardOperation[] = [
  { op: "addShot", shotId: "shot_2", sceneId: "scene_1" },
  { op: "insertShot", afterShotId: "shot_1", newShotId: "shot_3" },
  { op: "duplicateShot", shotId: "shot_1", newShotId: "shot_4" },
  { op: "removeShot", shotId: "shot_4" },
  { op: "removeShots", shotIds: ["shot_2", "shot_3"] },
  {
    op: "moveShot",
    shotId: "shot_1",
    sceneId: "scene_1",
    position: 0,
    legacySceneId: "scene_legacy"
  },
  { op: "nudgeShot", shotId: "shot_1", direction: 1 },
  { op: "reorderShots", orderedIds: ["shot_1"] },
  { op: "upsertShot", shot: SAMPLE_SHOT },
  {
    op: "patchShotField",
    shotId: "shot_1",
    field: "camera.framing",
    value: "close-up"
  },
  {
    op: "updateShot",
    shotId: "shot_1",
    patch: { action: "Tight close-up", duration_seconds: 3 }
  },
  {
    op: "applyShotDraft",
    shotId: "shot_1",
    patch: { action: "Draft action", notes: null },
    sceneId: "scene_1",
    lighting: "soft bounce"
  },
  {
    op: "setShotStatus",
    shotId: "shot_1",
    status: "failed",
    failureReason: "Provider timeout"
  },
  {
    op: "assignShotMedia",
    shotId: "shot_1",
    mediaKind: "image",
    assetId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  { op: "setShotKeyframe", shotId: "shot_1", keyframe: SAMPLE_IMAGE_REF },
  {
    op: "setShotClip",
    shotId: "shot_1",
    clip: SAMPLE_CLIP_REF,
    clipEdits: [SAMPLE_CLIP_EDIT]
  },
  {
    op: "appendShotKeyframeVersion",
    shotId: "shot_1",
    keyframe: SAMPLE_IMAGE_REF
  },
  { op: "appendShotClipVersion", shotId: "shot_1", clip: SAMPLE_CLIP_REF },
  { op: "acceptShotKeyframeVersion", shotId: "shot_1", versionIndex: 0 },
  { op: "acceptShotClipVersion", shotId: "shot_1", versionIndex: 0 },
  {
    op: "removeShotVersion",
    shotId: "shot_1",
    mediaKind: "video",
    index: 0
  },
  {
    op: "setShotClipEdits",
    shotId: "shot_1",
    clipEdits: [SAMPLE_CLIP_EDIT]
  },
  {
    op: "setShotTakeNotes",
    shotId: "shot_1",
    takeNotes: [SAMPLE_TAKE_NOTE]
  },
  {
    op: "createScene",
    afterSceneId: "scene_1",
    sceneId: "scene_2",
    shotId: "shot_5",
    slugline: "EXT. STREET - DAY",
    lighting: "overcast daylight"
  },
  {
    op: "updateScene",
    sceneId: "scene_2",
    patch: { slugline: "EXT. STREET - DUSK", lighting: null }
  },
  { op: "mergeSceneIntoPrevious", sceneId: "scene_2" },
  { op: "setBeats", beats: [SAMPLE_BEAT] },
  { op: "addBeat", beat: SAMPLE_BEAT, index: 0 },
  {
    op: "updateBeat",
    beatId: "beat_1",
    patch: { label: "New Hook", duration_seconds: 5, shot_id: "shot_1" }
  },
  { op: "removeBeat", beatId: "beat_1" },
  { op: "moveBeat", beatId: "beat_1", toIndex: 0 },
  { op: "setEntityIds", entityIds: ["cccccccccccccccccccccccccccccccc"] },
  {
    op: "toggleShotEntity",
    shotId: "shot_1",
    entityId: "cccccccccccccccccccccccccccccccc",
    currentIds: []
  },
  {
    op: "setStylePreset",
    entityId: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    styleDescriptor: "Kodak Portra 400 grain",
    replacedStyleEntityIds: ["ffffffffffffffffffffffffffffffff"]
  },
  { op: "setOneTake", oneTake: SAMPLE_ONE_TAKE },
  { op: "setSceneClip", sceneClip: SAMPLE_SCENE_CLIP },
  { op: "removeSceneClip", sceneClipId: "sc_clip_1" },
  { op: "setSceneClips", sceneClips: [SAMPLE_SCENE_CLIP] },
  { op: "setScreenplay", screenplay: SAMPLE_SCREENPLAY },
  {
    op: "setScriptLink",
    scriptId: "script_1",
    lineIdsByShotId: { shot_1: ["line_1"] },
    textByLineId: { line_1: "Hello world" }
  },
  {
    op: "reprojectScriptShots",
    shotPatches: [
      {
        shotId: "shot_1",
        dialogue: "Hello world",
        script_text_snapshot: "Hello world",
        duration_seconds: 2.5,
        duration_source: "audio"
      }
    ]
  },
  { op: "clearScriptLink" },
  {
    op: "setBoardMeta",
    name: "Launch Storyboard",
    brief: "Updated brief",
    style: "35mm",
    aspectRatio: "16:9",
    genre: "commercial",
    look_preset_ids: ["preset_a"],
    timelineId: "tl_1",
    setupStage: "done",
    setupShotCount: 6,
    setupDirectedFrom: null
  },
  {
    op: "applyTextEdit",
    screenplay: SAMPLE_SCREENPLAY,
    shots: [SAMPLE_SHOT],
    brief: "Markdown brief",
    style: "35mm",
    entityIds: [],
    aspectRatio: "16:9",
    genre: "commercial"
  },
  {
    op: "replaceStoryboard",
    document: SAMPLE_STORYBOARD_DOC,
    name: "Replaced Storyboard",
    timelineId: null
  }
];

describe("script document ops protocol schemas", () => {
  it("parses all 27 canonical script ops", () => {
    expect(SCRIPT_OP_NAMES).toHaveLength(27);
    const seen = new Set<string>();
    for (const op of VALID_SCRIPT_OPS) {
      const parsed = scriptOperationSchema.parse(op);
      expect(parsed.op).toBe(op.op);
      seen.add(parsed.op);
    }
    expect([...seen].sort()).toEqual([...SCRIPT_OP_NAMES].sort());
  });

  it("enforces insertScriptLine anchor/section mutual exclusion and stepScriptLine delta bounds", () => {
    expect(
      scriptOperationSchema.safeParse({
        op: "insertScriptLine",
        anchorLineId: "line_1",
        placement: "above",
        lineId: "line_new"
      }).success
    ).toBe(true);

    // Mixing anchorLineId and sectionId/index is rejected.
    expect(
      scriptOperationSchema.safeParse({
        op: "insertScriptLine",
        anchorLineId: "line_1",
        placement: "below",
        sectionId: "sec_1",
        index: 0
      }).success
    ).toBe(false);

    // Missing placement with anchorLineId is rejected.
    expect(
      scriptOperationSchema.safeParse({
        op: "insertScriptLine",
        anchorLineId: "line_1"
      }).success
    ).toBe(false);

    // Missing index with sectionId is rejected.
    expect(
      scriptOperationSchema.safeParse({
        op: "insertScriptLine",
        sectionId: "sec_1"
      }).success
    ).toBe(false);

    // Invalid step delta (must be -1 or 1).
    expect(
      scriptOperationSchema.safeParse({
        op: "stepScriptLine",
        lineId: "line_1",
        delta: 0
      }).success
    ).toBe(false);
    expect(
      scriptOperationSchema.safeParse({
        op: "stepScriptLine",
        lineId: "line_1",
        delta: 2
      }).success
    ).toBe(false);
  });

  it("validates ScriptDocumentDelta (Script.h deltaTo + meta)", () => {
    const delta = scriptDocumentDeltaSchema.parse({
      kind: "script",
      sections: {
        removed: ["sec_old"],
        fields: [{ id: "sec_1", set: { title: "Open" }, unset: [] }],
        order: ["sec_1"]
      },
      lines: {
        removed: ["line_old"],
        fields: [
          {
            id: "line_1",
            set: { text: "Updated" },
            unset: ["pauseAfterMs"]
          }
        ]
      },
      cast: {
        fields: [{ id: "spk_1", set: { name: "Narrator" }, unset: [] }],
        order: ["spk_1"],
        present: true
      },
      lineOrder: [{ sectionId: "sec_1", ids: ["line_1"] }],
      meta: { set: { name: "Launch Script" }, unset: ["templateId"] }
    });
    expect(delta.kind).toBe("script");
    expect(delta.lineOrder?.[0]?.sectionId).toBe("sec_1");
  });
});

describe("storyboard document ops protocol schemas", () => {
  it("parses all 45 canonical storyboard ops", () => {
    expect(STORYBOARD_OP_NAMES).toHaveLength(45);
    const seen = new Set<string>();
    for (const op of VALID_STORYBOARD_OPS) {
      const parsed = storyboardOperationSchema.parse(op);
      expect(parsed.op).toBe(op.op);
      seen.add(parsed.op);
    }
    expect([...seen].sort()).toEqual([...STORYBOARD_OP_NAMES].sort());
  });

  it("validates assignShotMedia, nudgeShot, patchShotField, and removeShots constraints", () => {
    // assignShotMedia accepts uri alone, rejects missing both assetId and uri.
    expect(
      storyboardOperationSchema.safeParse({
        op: "assignShotMedia",
        shotId: "shot_1",
        mediaKind: "video",
        uri: "asset://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      }).success
    ).toBe(true);

    expect(
      storyboardOperationSchema.safeParse({
        op: "assignShotMedia",
        shotId: "shot_1",
        mediaKind: "image"
      }).success
    ).toBe(false);

    // nudgeShot rejects values outside -1 | 1.
    expect(
      storyboardOperationSchema.safeParse({
        op: "nudgeShot",
        shotId: "shot_1",
        direction: 0
      }).success
    ).toBe(false);

    // patchShotField rejects unsupported field names.
    expect(
      storyboardOperationSchema.safeParse({
        op: "patchShotField",
        shotId: "shot_1",
        field: "unknown.field",
        value: "x"
      }).success
    ).toBe(false);

    // removeShots requires at least 1 shotId.
    expect(
      storyboardOperationSchema.safeParse({
        op: "removeShots",
        shotIds: []
      }).success
    ).toBe(false);
  });

  it("validates StoryboardDocumentDelta (Storyboard.h deltaTo + extended sections)", () => {
    const delta = storyboardDocumentDeltaSchema.parse({
      kind: "storyboard",
      shots: {
        removed: ["shot_old"],
        order: [{ at: 0, id: "shot_1" }],
        orderIds: ["shot_1"],
        fields: [
          {
            id: "shot_1",
            set: { index: 0, scene_id: "scene_1" },
            unset: ["covered_by"]
          }
        ]
      },
      scenes: {
        removed: ["scene_old"],
        fields: [{ id: "scene_1", set: { slugline: "INT. LAB" }, unset: [] }],
        order: ["scene_1"]
      },
      beats: {
        fields: [{ id: "beat_1", set: { line: "Open" }, unset: [] }],
        order: ["beat_1"]
      },
      sceneClips: {
        removed: ["sc_clip_old"],
        order: ["sc_clip_1"]
      },
      screenplay: {
        set: { title: "Launch Film" },
        unset: ["script_id"],
        present: true
      },
      meta: {
        set: { brief: "Updated brief", aspectRatio: "16:9" },
        unset: ["one_take"]
      }
    });
    expect(delta.kind).toBe("storyboard");
    expect(delta.shots?.order?.[0]).toEqual({ at: 0, id: "shot_1" });
  });
});
