import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { navigateTo } from "../../appNavigation";
jest.mock("../../appNavigation", () => ({ navigateTo: jest.fn() }));
import { applyTimelineOp } from "@nodetool-ai/timeline/ops";
/**
 * @jest-environment node
 */
import { SHARED_TIMELINE_TOOL_NAMES } from "@nodetool-ai/protocol/api-schemas/timeline-tool-params.js";
import { findInstrumentPreset, makeClip } from "@nodetool-ai/timeline";
import { FrontendToolRegistry } from "../frontendTools";
import type { FrontendToolState } from "../frontendTools";
import {
  setTimelineAgentHandler,
  listOpenTimelineSequenceIds,
  type TimelineAgentHandler,
  type TimelineClipFrameNode,
  type TimelineClipNode,
  type TimelineSnapshot,
  type TimelineTrackNode
} from "../../../editor_host/timeline/timelineAgentBridge";
import "../builtin/timeline";

const clipNode = (
  overrides: Partial<TimelineClipNode> = {}
): TimelineClipNode => ({
  id: "clip-1",
  name: "Clip 1",
  trackId: "track-1",
  trackName: "Video 1",
  mediaType: "video",
  sourceType: "generated",
  bindingKind: "text-to-video",
  startMs: 0,
  durationMs: 4000,
  endMs: 4000,
  status: "draft",
  hasRender: false,
  hidden: false,
  muted: false,
  locked: false,
  ...overrides
});

const trackNode = (
  overrides: Partial<TimelineTrackNode> = {}
): TimelineTrackNode => ({
  id: "track-1",
  name: "Video 1",
  type: "video",
  index: 0,
  visible: true,
  locked: false,
  muted: false,
  solo: false,
  clipCount: 1,
  ...overrides
});

const snapshot = (): TimelineSnapshot => ({
  sequenceId: "seq-1",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 4000,
  playheadMs: 0,
  selectedClipIds: [],
  tracks: [trackNode()],
  clips: [clipNode()],
  markers: [],
  mediaTracks: [],
  tempo: {
    bpm: 120,
    offsetMs: 0,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 }
  }
});

const createMockHandler = (): jest.Mocked<TimelineAgentHandler> => {
  const handler: jest.Mocked<TimelineAgentHandler> = {
    applyOp: jest.fn(),
    undo: jest.fn(),
    getSnapshot: jest.fn(),
    retargetFormat: jest.fn(),
    setReframeSubject: jest.fn(),
    addReframeKeyframe: jest.fn(),
    clearReframe: jest.fn(),
    addTrack: jest.fn(),
    moveTrack: jest.fn(),
    deleteTrack: jest.fn(),
    addMediaClip: jest.fn(),
    addTextClip: jest.fn(),
    addShapeClip: jest.fn(),
    addModel3DClip: jest.fn(),
    setModel3DStyle: jest.fn(),
    bakeModel3DClip: jest.fn(),
    generateClip: jest.fn(),
    generativelyEditClip: jest.fn(),
    applyTake: jest.fn(),
    splitClip: jest.fn(),
    trimClip: jest.fn(),
    moveClip: jest.fn(),
    deleteClip: jest.fn(),
    duplicateClip: jest.fn(),
    setClipParams: jest.fn(),
    setClipBinding: jest.fn(),
    setClipAnimations: jest.fn(),
    staggerAnimations: jest.fn(),
    clearClipAnimations: jest.fn(),
    getClipFrames: jest.fn(),
    addGroup: jest.fn(),
    setParent: jest.fn(),
    setTransition: jest.fn(),
    setMask: jest.fn(),
    setMatte: jest.fn(),
    setTimeRemap: jest.fn(),
    setEffects: jest.fn(),
    selectClip: jest.fn(),
    seek: jest.fn(),
    addMarker: jest.fn(),
    deleteMarker: jest.fn(),
    addMidiClip: jest.fn(),
    setNotes: jest.fn(),
    setTempo: jest.fn(),
    setTrackInstrument: jest.fn(),
    transposeClip: jest.fn(),
    quantizeClip: jest.fn(),
    scaleClipVelocity: jest.fn(),
    setSetup: jest.fn(),
    planBeats: jest.fn(),
    updateBeat: jest.fn(),
    removeBeat: jest.fn(),
    generateFromBeats: jest.fn()
  };
  handler.getSnapshot.mockReturnValue({
    ...snapshot(),
    selectedClipIds: ["clip-1"]
  });
  let nextId = 0;
  handler.applyOp.mockImplementation(async (op) => {
    const current = handler.getSnapshot();
    const outcome = await applyTimelineOp(
      {
        ...current,
        mediaTracks: [],
        clips: current.clips.map(({ pattern: _patternSummary, ...clip }) =>
          makeClip({ ...clip, status: "draft", bindingKind: undefined, versions: [] })
        )
      },
      { ...op },
      { newId: (kind) => `${kind}_${++nextId}` }
    );
    if (outcome.error) throw new Error(outcome.error);
    return outcome.result;
  });
  return handler;
};

// The timeline tools never touch the workflow state, so a bare stub satisfies ctx.
const ctx = { getState: () => ({}) as FrontendToolState };

/** Sequence id every test registers its handler under. */
const SEQ_ID = "seq-1";

afterEach(() => {
  for (const id of listOpenTimelineSequenceIds()) {
    setTimelineAgentHandler(id, null);
  }
});

describe("ui_timeline_* tools", () => {
  // I11: the headless bridge and this registry must expose one tool set. The
  // list this used to spell out was hand-maintained, which is how four
  // structural tools stayed in the bridge and never reached the browser.
  // `packages/agents/tests/timelines-op-input.test.ts` asserts the other half.
  it("registers every tool the headless bridge also exposes", () => {
    const names = FrontendToolRegistry.getManifest().map((t) => t.name);
    expect(SHARED_TIMELINE_TOOL_NAMES.length).toBeGreaterThan(0);
    for (const name of SHARED_TIMELINE_TOOL_NAMES) {
      expect(names).toContain(name);
    }
    // Browser-only: it samples rendered video frames, so no headless twin.
    expect(names).toContain("ui_timeline_get_clip_frames");
  });

  it("exposes split_clip's parameter schema with target required", () => {
    // The model only learns `target` is required from this schema. If the
    // manifest ships an empty schema (or the server reads the wrong field), the
    // model calls split with no target and the tool rejects with a Zod error.
    const splitTool = FrontendToolRegistry.getManifest().find(
      (t) => t.name === "ui_timeline_split_clip"
    );
    expect(splitTool).toBeDefined();
    const schema = splitTool?.parameters as {
      type?: string;
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(schema.type).toBe("object");
    expect(schema.properties).toHaveProperty("target");
    expect(schema.required).toContain("target");
    expect(schema.properties).toHaveProperty("timeline_id");
    expect(schema.required).toContain("timeline_id");
  });

  it("rejects with a descriptive error when the sequence is not open", async () => {
    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_get_state",
        { timeline_id: SEQ_ID },
        "tc-1",
        ctx
      )
    ).rejects.toThrow('No timeline sequence "seq-1" is open');
  });

  it("routes a closed sequence edit to the server without opening a tab", async () => {
    const tabs = useWorkspaceTabsStore.getState();
    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_set_clip_params",
        { timeline_id: SEQ_ID, target: "clip-1", opacity: 0.5 },
        "closed-edit",
        ctx
      )
    ).rejects.toThrow("Use edit_timeline to edit it");
    expect(useWorkspaceTabsStore.getState()).toBe(tabs);
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("deletes a track through the handler, in either spelling", async () => {
    const handler = createMockHandler();
    handler.deleteTrack.mockResolvedValue({
      deleted: trackNode(),
      deletedClipIds: [],
      tracks: []
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_delete_track",
      { timeline_id: SEQ_ID, trackId: "Video 1", deleteClips: true },
      "tc-del-track",
      ctx
    )) as { ok: boolean; deletedClipIds: string[] };

    expect(handler.deleteTrack).toHaveBeenCalledWith("Video 1", true);
    expect(result.ok).toBe(true);
  });

  it("returns the timeline snapshot through the handler", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue(snapshot());
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_get_state",
      { timeline_id: SEQ_ID },
      "tc-2",
      ctx
    )) as { ok: boolean } & TimelineSnapshot;

    expect(handler.getSnapshot).toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.clips).toHaveLength(1);
    expect(result.tracks[0].name).toBe("Video 1");
  });

  it("generates a clip via the handler", async () => {
    const handler = createMockHandler();
    handler.generateClip.mockResolvedValue({
      clip: clipNode({ name: "city at night" }),
      generationStarted: true
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_generate_clip",
      {
        timeline_id: SEQ_ID,
        kind: "text-to-video",
        prompt: "city at night",
        provider: "fal",
        model: "some-video-model"
      },
      "tc-3",
      ctx
    )) as { ok: boolean; clip: TimelineClipNode; generationStarted: boolean };

    expect(handler.generateClip).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "text-to-video",
        prompt: "city at night",
        provider: "fal",
        model: "some-video-model"
      })
    );
    expect(result.ok).toBe(true);
    expect(result.generationStarted).toBe(true);
    expect(result.clip.name).toBe("city at night");
  });

  it("starts an edit as a candidate without applying it", async () => {
    const handler = createMockHandler();
    handler.generativelyEditClip.mockResolvedValue({
      requestId: "generation-1",
      generationId: "generation-1",
      activeTakeId: "take-original",
      candidate: {
        id: "generation-1",
        status: "pending",
        source: "video_to_video"
      },
      clip: clipNode({
        inPointMs: 40000,
        outPointMs: 44000
      })
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_generatively_edit_clip",
      {
        timeline_id: SEQ_ID,
        clip_id: "clip-1",
        instruction: "Make the station deserted at night",
        provider: "fal",
        model: "video-edit-model"
      },
      "tc-edit",
      ctx
    )) as {
      ok: boolean;
      generationId: string;
      candidate: { id: string; status: string };
    };

    expect(handler.generativelyEditClip).toHaveBeenCalledWith({
      clipId: "clip-1",
      instruction: "Make the station deserted at night",
      provider: "fal",
      model: "video-edit-model"
    });
    expect(result).toMatchObject({
      ok: true,
      generationId: "generation-1",
      candidate: { id: "generation-1", status: "pending" }
    });
    expect(handler.applyTake).not.toHaveBeenCalled();
  });

  it("applies a candidate through the handler's shared take action", async () => {
    const handler = createMockHandler();
    handler.applyTake.mockReturnValue(clipNode({ activeTakeId: "take-edit" }));
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_apply_take",
      { timeline_id: SEQ_ID, clip_id: "clip-1", take_id: "take-edit" },
      "tc-apply-edit",
      ctx
    )) as { ok: boolean; clip: TimelineClipNode };

    expect(handler.applyTake).toHaveBeenCalledWith("clip-1", "take-edit");
    expect(result.clip.activeTakeId).toBe("take-edit");
  });

  it("places an existing asset as a clip", async () => {
    const handler = createMockHandler();
    handler.addMediaClip.mockResolvedValue(
      clipNode({ mediaType: "video", name: "panda.mp4" })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_add_media_clip",
      { timeline_id: SEQ_ID, asset: "asset://abc123.mp4" },
      "tc-media",
      ctx
    )) as { ok: boolean; clip: { name: string } };

    expect(handler.addMediaClip).toHaveBeenCalledWith({
      asset: "asset://abc123.mp4"
    });
    expect(result.ok).toBe(true);
    expect(result.clip.name).toBe("panda.mp4");
  });

  it("adds authored text with optional styling", async () => {
    const handler = createMockHandler();
    handler.addTextClip.mockResolvedValue(
      clipNode({
        mediaType: "text",
        textStyle: {
          text: "Launch",
          fontSizePx: 72,
          color: "#fff"
        }
      })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_add_text_clip",
      {
        timeline_id: SEQ_ID,
        text: "Launch",
        style: { fontSizePx: 72, color: "#fff" }
      },
      "tc-text",
      ctx
    );

    expect(handler.addTextClip).toHaveBeenCalledWith({
      text: "Launch",
      style: { fontSizePx: 72, color: "#fff" }
    });
  });

  it("rejects blank authored text", async () => {
    setTimelineAgentHandler(SEQ_ID, createMockHandler());

    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_add_text_clip",
        { timeline_id: SEQ_ID, text: "   " },
        "tc-blank-text",
        ctx
      )
    ).rejects.toThrow();
  });

  it("accepts a minimal shape and forwards it to the handler", async () => {
    const handler = createMockHandler();
    handler.addShapeClip.mockResolvedValue(
      clipNode({
        mediaType: "shape",
        shapeStyle: { kind: "rect", fill: "#fff" }
      })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_add_shape_clip",
      { timeline_id: SEQ_ID, shape: { kind: "rect" } },
      "tc-shape",
      ctx
    );

    // A shape that names no box is the full frame, written out rather than
    // left to the renderer's default.
    expect(handler.addShapeClip).toHaveBeenCalledWith({
      shape: { kind: "rect", x: 0, y: 0, width: 1, height: 1 }
    });
  });

  it("places a 3D clip and patches its style through the handler", async () => {
    const handler = createMockHandler();
    handler.addModel3DClip.mockResolvedValue(
      clipNode({ mediaType: "model3d" })
    );
    handler.setModel3DStyle.mockResolvedValue(
      clipNode({ mediaType: "model3d" })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_add_model3d_clip",
      { timeline_id: SEQ_ID, assetId: "asset_glb" },
      "tc-model3d-add",
      ctx
    );
    expect(handler.addModel3DClip).toHaveBeenCalledWith(
      expect.objectContaining({ assetId: "asset_glb" })
    );

    await FrontendToolRegistry.call(
      "ui_timeline_set_model3d_style",
      {
        timeline_id: SEQ_ID,
        target: "selected",
        patch: { camera: { azimuthDeg: 90 } }
      },
      "tc-model3d-style",
      ctx
    );
    expect(handler.setModel3DStyle).toHaveBeenCalledWith("selected", {
      camera: { azimuthDeg: 90 }
    });
  });

  it("keys a free camera and applies a camera move through the shared ops", async () => {
    const handler = createMockHandler();
    handler.applyOp.mockResolvedValue({ ok: true });
    setTimelineAgentHandler(SEQ_ID, handler);

    const keyed = await FrontendToolRegistry.call(
      "ui_timeline_set_model3d_style",
      {
        timeline_id: SEQ_ID,
        target: "selected",
        patch: { camera: { mode: "free", focalLengthMm: 35 } },
        keyAtMs: 1000
      },
      "tc-model3d-key",
      ctx
    );
    expect(handler.setModel3DStyle).not.toHaveBeenCalled();
    expect(handler.applyOp).toHaveBeenLastCalledWith({
      op: "set_model3d_style",
      target: "selected",
      patch: { camera: { mode: "free", focalLengthMm: 35 } },
      keyAtMs: 1000
    });
    expect(keyed).toMatchObject({ ok: true, url: `timeline://${SEQ_ID}` });

    await FrontendToolRegistry.call(
      "ui_timeline_apply_model3d_camera_move",
      {
        timeline_id: SEQ_ID,
        target: "selected",
        move: "pushIn",
        amount: 0.4,
        durationMs: 2000
      },
      "tc-model3d-move",
      ctx
    );
    expect(handler.applyOp).toHaveBeenLastCalledWith({
      op: "apply_model3d_camera_move",
      target: "selected",
      move: "pushIn",
      amount: 0.4,
      durationMs: 2000
    });

    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_apply_model3d_camera_move",
        { timeline_id: SEQ_ID, target: "selected", move: "whip" },
        "tc-model3d-bad-move",
        ctx
      )
    ).rejects.toThrow();
  });

  it("renders a 3D clip's reference through the shared op", async () => {
    const handler = createMockHandler();
    handler.applyOp.mockResolvedValue({ ok: true, referenceRendered: true });
    setTimelineAgentHandler(SEQ_ID, handler);
    const result = await FrontendToolRegistry.call(
      "ui_timeline_render_model3d_reference",
      { timeline_id: SEQ_ID, target: "selected", pass: "depth" },
      "tc-model3d-reference",
      ctx
    );
    expect(handler.applyOp).toHaveBeenLastCalledWith({
      op: "render_model3d_reference",
      target: "selected",
      pass: "depth"
    });
    expect(result).toMatchObject({
      ok: true,
      referenceRendered: true,
      url: `timeline://${SEQ_ID}`
    });
    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_render_model3d_reference",
        { timeline_id: SEQ_ID, target: "selected", pass: "wireframe" },
        "tc-model3d-reference-bad",
        ctx
      )
    ).rejects.toThrow();
  });

  it("rejects an unknown generation kind during validation", async () => {
    setTimelineAgentHandler(SEQ_ID, createMockHandler());
    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_generate_clip",
        { timeline_id: SEQ_ID, kind: "text-to-hologram", prompt: "x" },
        "tc-4",
        ctx
      )
    ).rejects.toThrow();
  });

  it("splits a clip at a time through the handler", async () => {
    const handler = createMockHandler();
    handler.splitClip.mockResolvedValue([
      clipNode({ id: "left", durationMs: 1000, endMs: 1000 }),
      clipNode({ id: "right", startMs: 1000, durationMs: 3000, endMs: 4000 })
    ]);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_split_clip",
      { timeline_id: SEQ_ID, target: "Clip 1", atMs: 1000 },
      "tc-5",
      ctx
    )) as { ok: boolean; clips: TimelineClipNode[] };

    expect(handler.splitClip).toHaveBeenCalledWith("Clip 1", 1000, {});
    expect(result.clips.map((c) => c.id)).toEqual(["left", "right"]);
  });

  it("forwards clip param patches to the handler", async () => {
    const handler = createMockHandler();
    handler.setClipParams.mockResolvedValue(clipNode({ opacity: 0.5 }));
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_set_clip_params",
      { timeline_id: SEQ_ID, target: "selected", opacity: 0.5, fadeOutMs: 500 },
      "tc-6",
      ctx
    );

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "set_clip_params",
      target: "selected",
      patch: {
        opacity: 0.5,
        fadeOutMs: 500
      }
    });
  });

  it("forwards shape style patches to the handler", async () => {
    const handler = createMockHandler();
    handler.setClipParams.mockResolvedValue(
      clipNode({ mediaType: "shape", shapeStyle: { kind: "ellipse" } })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_set_clip_params",
      {
        timeline_id: SEQ_ID,
        target: "selected",
        shapeStyle: { kind: "ellipse", fill: "#123456" }
      },
      "tc-shape-style",
      ctx
    );

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "set_clip_params",
      target: "selected",
      patch: {
        shapeStyle: { kind: "ellipse", fill: "#123456" }
      }
    });
  });

  it("gets video frames through the handler", async () => {
    const handler = createMockHandler();
    const frame: TimelineClipFrameNode = {
      clipId: "clip-1",
      clipName: "Clip 1",
      timelineTimeMs: 1000,
      sourceTimeMs: 1000,
      width: 512,
      height: 288,
      dataUrl: "data:image/jpeg;base64,abc"
    };
    handler.getClipFrames.mockResolvedValue({
      clip: clipNode({ hasRender: true }),
      frames: [frame]
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_get_clip_frames",
      { timeline_id: SEQ_ID, target: "Clip 1", timesMs: [1000], width: 512 },
      "tc-frames",
      ctx
    )) as { ok: boolean; frames: TimelineClipFrameNode[] };

    expect(handler.getClipFrames).toHaveBeenCalledWith("Clip 1", {
      timesMs: [1000],
      count: undefined,
      width: 512
    });
    expect(result.ok).toBe(true);
    expect(result.frames[0].dataUrl).toBe("data:image/jpeg;base64,abc");
  });

  it("moves a clip to a new start and track", async () => {
    const handler = createMockHandler();
    handler.moveClip.mockResolvedValue(
      clipNode({ startMs: 2000, endMs: 6000, trackId: "track-2" })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_move_clip",
      {
        timeline_id: SEQ_ID,
        target: "clip-1",
        startMs: 2000,
        trackId: "track-2"
      },
      "tc-7",
      ctx
    );

    expect(handler.moveClip).toHaveBeenCalledWith("clip-1", {
      startMs: 2000,
      trackId: "track-2"
    });
  });

  it("seeks the playhead through the handler", async () => {
    const handler = createMockHandler();
    handler.seek.mockReturnValue(1500);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_seek",
      { timeline_id: SEQ_ID, timeMs: 1500 },
      "tc-8",
      ctx
    )) as { ok: boolean; playheadMs: number };

    expect(handler.seek).toHaveBeenCalledWith(1500);
    expect(result.playheadMs).toBe(1500);
  });

  it("animates a clip, defaulting mode to replace", async () => {
    const handler = createMockHandler();
    handler.setClipAnimations.mockResolvedValue(clipNode());
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_animate_clip",
      {
        timeline_id: SEQ_ID,
        target: "selected",
        animations: [{ role: "in", preset: "pop", durationMs: 400 }]
      },
      "tc-anim",
      ctx
    );

    expect(handler.setClipAnimations).toHaveBeenCalledWith(
      "selected",
      [{ role: "in", preset: "pop", durationMs: 400 }],
      "replace"
    );
  });

  it("passes mode add through to the handler", async () => {
    const handler = createMockHandler();
    handler.setClipAnimations.mockResolvedValue(clipNode());
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_animate_clip",
      {
        timeline_id: SEQ_ID,
        target: "clip-1",
        mode: "add",
        animations: [{ role: "loop", preset: "float" }]
      },
      "tc-anim-add",
      ctx
    );

    expect(handler.setClipAnimations).toHaveBeenCalledWith(
      "clip-1",
      [{ role: "loop", preset: "float" }],
      "add"
    );
  });

  it("passes ordered clip IDs and offset to cross-clip stagger", async () => {
    const handler = createMockHandler();
    handler.staggerAnimations.mockResolvedValue([clipNode()]);
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_stagger_animations",
      { timeline_id: SEQ_ID, clip_ids: ["logo", "wordmark"], offset_ms: 120 },
      "tc-stagger",
      ctx
    );

    expect(handler.staggerAnimations).toHaveBeenCalledWith(
      ["logo", "wordmark"],
      120
    );
  });

  it("rejects an animation with an unknown role during validation", async () => {
    setTimelineAgentHandler(SEQ_ID, createMockHandler());
    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_animate_clip",
        {
          timeline_id: SEQ_ID,
          target: "clip-1",
          animations: [{ role: "wiggle", preset: "pop" }]
        },
        "tc-anim-bad",
        ctx
      )
    ).rejects.toThrow();
  });

  it("clears animations, forwarding an optional role filter", async () => {
    const handler = createMockHandler();
    handler.clearClipAnimations.mockResolvedValue(clipNode());
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_clear_animations",
      { timeline_id: SEQ_ID, target: "clip-1", role: "out" },
      "tc-clear",
      ctx
    );

    expect(handler.clearClipAnimations).toHaveBeenCalledWith("clip-1", "out");
  });

  it("lists the animation preset catalog without needing an editor", async () => {
    const result = (await FrontendToolRegistry.call(
      "ui_timeline_list_animation_presets",
      {},
      "tc-presets",
      ctx
    )) as {
      ok: boolean;
      presets: Array<{ id: string; roles: string[]; describe: string }>;
    };

    expect(result.ok).toBe(true);
    const ids = result.presets.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining(["fade", "slide", "pop", "kenBurns", "float"])
    );
    const kenBurns = result.presets.find((p) => p.id === "kenBurns");
    expect(kenBurns?.roles).toContain("loop");
  });
});

describe("marker tools", () => {
  const marker = {
    id: "marker-1",
    timeMs: 4500,
    label: "Chorus",
    color: "#ff0055"
  };

  it("adds a marker, passing every field through to the handler", async () => {
    const handler = createMockHandler();
    handler.addMarker.mockResolvedValue(marker);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_add_marker",
      {
        timeline_id: SEQ_ID,
        timeMs: 4500,
        label: "Chorus",
        color: "#ff0055"
      },
      "tc-marker-add",
      ctx
    )) as { ok: boolean; marker: typeof marker };

    expect(handler.addMarker).toHaveBeenCalledWith({
      timeMs: 4500,
      label: "Chorus",
      color: "#ff0055"
    });
    expect(result).toMatchObject({ ok: true, marker });
  });

  it("deletes a marker by label", async () => {
    const handler = createMockHandler();
    handler.deleteMarker.mockResolvedValue(marker);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_delete_marker",
      { timeline_id: SEQ_ID, target: "Chorus" },
      "tc-marker-del",
      ctx
    )) as { ok: boolean; deleted: typeof marker };

    expect(handler.deleteMarker).toHaveBeenCalledWith("Chorus");
    expect(result.deleted).toEqual(marker);
  });

  it("requires timeMs, so a marker cannot land at an unstated time", () => {
    const tool = FrontendToolRegistry.getManifest().find(
      (t) => t.name === "ui_timeline_add_marker"
    );
    const schema = tool?.parameters as { required?: string[] };
    expect(schema.required).toEqual(
      expect.arrayContaining(["timeline_id", "timeMs"])
    );
  });
});

describe("ui_timeline_edit (batch)", () => {
  it("applies every op in order through the single-tool handlers", async () => {
    const handler = createMockHandler();
    handler.addTrack.mockResolvedValue(trackNode({ id: "track-2" }));
    handler.seek.mockReturnValue(1200);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_edit",
      {
        timeline_id: SEQ_ID,
        ops: [
          // Both spellings reach the same tool.
          { tool: "add_track", input: { type: "audio", name: "Music" } },
          { tool: "ui_timeline_seek", input: { timeMs: 1200 } }
        ]
      },
      "tc-edit-1",
      ctx
    )) as {
      ok: boolean;
      applied: number;
      failed: number;
      results: { tool: string; ok: boolean }[];
    };

    expect(handler.addTrack).toHaveBeenCalledWith("audio", "Music");
    expect(handler.seek).toHaveBeenCalledWith(1200);
    expect(result).toMatchObject({ ok: true, applied: 2, failed: 0 });
    expect(result.results.map((r) => r.tool)).toEqual([
      "ui_timeline_add_track",
      "ui_timeline_seek"
    ]);
  });

  it("continues past a failing op and reports it", async () => {
    const handler = createMockHandler();
    handler.trimClip.mockImplementation(() => {
      throw new Error("Clip not found on the timeline: ghost");
    });
    handler.seek.mockReturnValue(80);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_edit",
      {
        timeline_id: SEQ_ID,
        ops: [
          { tool: "trim_clip", input: { target: "ghost", durationMs: 100 } },
          { tool: "seek", input: { timeMs: 80 } }
        ]
      },
      "tc-edit-2",
      ctx
    )) as {
      ok: boolean;
      applied: number;
      failed: number;
      results: { tool: string; ok: boolean; error?: string }[];
    };

    // The second op still ran: a bad edit must not abandon the rest.
    expect(handler.seek).toHaveBeenCalledWith(80);
    expect(result).toMatchObject({ ok: false, applied: 1, failed: 1 });
    expect(result.results[0]).toMatchObject({ ok: false });
    expect(result.results[0].error).toContain("ghost");
    expect(result.results[1].ok).toBe(true);
  });

  it("refuses an unknown op name without aborting the batch", async () => {
    const handler = createMockHandler();
    handler.seek.mockReturnValue(10);
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_edit",
      {
        timeline_id: SEQ_ID,
        ops: [
          { tool: "frobnicate", input: {} },
          // A batch inside a batch is refused the same way.
          { tool: "edit", input: { ops: [] } },
          { tool: "seek", input: { timeMs: 10 } }
        ]
      },
      "tc-edit-3",
      ctx
    )) as {
      applied: number;
      failed: number;
      results: { ok: boolean; error?: string }[];
    };

    expect(result).toMatchObject({ applied: 1, failed: 2 });
    expect(result.results[0].error).toContain(
      'No timeline operation named "frobnicate"'
    );
    // The refusal names what it could have called instead.
    expect(result.results[0].error).toContain("seek");
    expect(result.results[1].error).toContain('named "edit"');
    expect(handler.seek).toHaveBeenCalledWith(10);
  });
});

describe("beat tools", () => {
  it("lays a marker on every beat of a tempo grid", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue(snapshot());
    handler.addMarker.mockImplementation(async (opts) => ({
      id: `m-${opts.timeMs}`,
      timeMs: opts.timeMs,
      label: opts.label ?? ""
    }));
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_set_markers_from_beats",
      { timeline_id: SEQ_ID, bpm: 120, count: 3 },
      "tc-beats-1",
      ctx
    )) as { ok: boolean; grid: { count: number }; added: { timeMs: number }[] };

    // 120bpm is one beat every 500ms.
    expect(handler.applyOp).toHaveBeenCalledTimes(1);
    expect(result.grid.count).toBe(3);
    expect(result.added.map((m) => m.timeMs)).toEqual([0, 500, 1000]);
  });

  it("skips a beat that already carries a marker", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue({
      ...snapshot(),
      markers: [{ id: "m-0", timeMs: 0, label: "Beat 1" }]
    });
    handler.addMarker.mockImplementation(async (opts) => ({
      id: `m-${opts.timeMs}`,
      timeMs: opts.timeMs,
      label: opts.label ?? ""
    }));
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_set_markers_from_beats",
      { timeline_id: SEQ_ID, onsets_ms: [0, 500], label: "Hit" },
      "tc-beats-2",
      ctx
    )) as { added: { timeMs: number }[]; skipped_times_ms: number[] };

    expect(result.skipped_times_ms).toEqual([0]);
    expect(result.added.map((m) => m.timeMs)).toEqual([500]);
  });

  it("snaps a clip start onto the nearest beat through the handler", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue(snapshot());
    handler.moveClip.mockResolvedValue(clipNode({ startMs: 50 }));
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_snap_to_beats",
      { timeline_id: SEQ_ID, onsets_ms: [50, 4000], targets: "all" },
      "tc-snap-1",
      ctx
    )) as {
      snapped: number;
      skipped: number;
      clips: { clipId: string; snapped: boolean; after: { startMs: number } }[];
    };

    expect(handler.applyOp).toHaveBeenCalledWith(
      expect.objectContaining({ op: "snap_to_beats" })
    );
    // `move` keeps the length, so nothing is trimmed.
    expect(handler.trimClip).not.toHaveBeenCalled();
    expect(result.snapped).toBe(1);
    expect(result.clips[0]).toMatchObject({ clipId: "clip-1", snapped: true });
    expect(result.clips[0].after.startMs).toBe(50);
  });

  it("reports a boundary out of tolerance and a name nothing matches", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue(snapshot());
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_snap_to_beats",
      {
        timeline_id: SEQ_ID,
        onsets_ms: [900],
        tolerance_ms: 60,
        targets: ["clip-1", "ghost"]
      },
      "tc-snap-2",
      ctx
    )) as {
      snapped: number;
      skipped: number;
      clips: { clipId: string; snapped: boolean; reason?: string }[];
    };

    expect(handler.moveClip).not.toHaveBeenCalled();
    expect(result.snapped).toBe(0);
    expect(result.skipped).toBe(2);
    expect(result.clips[1]).toMatchObject({
      clipId: "ghost",
      reason: 'no clip matches "ghost"'
    });
  });
});

describe("ui_timeline_set_time_remap", () => {
  it("passes the curve to the handler", async () => {
    const handler = createMockHandler();
    handler.setTimeRemap.mockResolvedValue(clipNode());
    setTimelineAgentHandler(SEQ_ID, handler);

    const keyframes = [
      { t: 0, sourceMs: 0 },
      { t: 1, sourceMs: 2000 }
    ];
    const result = (await FrontendToolRegistry.call(
      "ui_timeline_set_time_remap",
      { timeline_id: SEQ_ID, target: "clip-1", timeRemap: { keyframes } },
      "tc-remap-1",
      ctx
    )) as { ok: boolean };

    expect(handler.setTimeRemap).toHaveBeenCalledWith("clip-1", { keyframes });
    expect(result.ok).toBe(true);
  });

  it("clears the curve with null", async () => {
    const handler = createMockHandler();
    handler.setTimeRemap.mockResolvedValue(clipNode());
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_set_time_remap",
      { timeline_id: SEQ_ID, target: "clip-1", timeRemap: null },
      "tc-remap-2",
      ctx
    );

    expect(handler.setTimeRemap).toHaveBeenCalledWith("clip-1", null);
  });

  it("refuses a single keyframe — one point is a freeze, not a curve", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);

    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_set_time_remap",
        {
          timeline_id: SEQ_ID,
          target: "clip-1",
          timeRemap: { keyframes: [{ t: 0, sourceMs: 0 }] }
        },
        "tc-remap-3",
        ctx
      )
    ).rejects.toThrow();
    expect(handler.setTimeRemap).not.toHaveBeenCalled();
  });
  it("maps a midi note's snake_case ticks onto the document's fields", async () => {
    const handler = createMockHandler();
    handler.addMidiClip.mockResolvedValue(
      clipNode({ mediaType: "midi", noteCount: 1 })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_add_midi_clip",
      {
        timeline_id: SEQ_ID,
        track: "Bass",
        start_ms: 1000,
        duration_ms: 2000,
        name: "Riff",
        notes: [{ pitch: 60, start_tick: 0, duration_tick: 480 }]
      },
      "tc-midi-1",
      ctx
    );

    expect(handler.addMidiClip).toHaveBeenCalledWith({
      trackId: "Bass",
      startMs: 1000,
      durationMs: 2000,
      name: "Riff",
      notes: [{ pitch: 60, startTick: 0, durationTick: 480 }]
    });
  });

  it("passes a note's id and velocity through when given", async () => {
    const handler = createMockHandler();
    handler.applyOp.mockResolvedValue({
      ok: true,
      clip: clipNode({ id: "clip-midi", mediaType: "midi", noteCount: 1 })
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_set_notes",
      {
        timeline_id: SEQ_ID,
        clip: "Riff",
        notes: [
          {
            id: "n1",
            pitch: 62,
            velocity: 80,
            start_tick: 240,
            duration_tick: 240
          }
        ]
      },
      "tc-midi-2",
      ctx
    )) as { url: string };

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "set_notes",
      clip: "Riff",
      notes: [
        {
          id: "n1",
          velocity: 80,
          pitch: 62,
          start_tick: 240,
          duration_tick: 240
        }
      ]
    });
    expect(handler.setNotes).not.toHaveBeenCalled();
    expect(result.url).toContain("clip=clip-midi");
  });

  it("runs set_tempo through the shared op, which keeps what the call leaves out", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_set_tempo",
      { timeline_id: SEQ_ID, bpm: 90, key: { tonic: "A", mode: "minor" } },
      "tc-midi-3",
      ctx
    );

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "set_tempo",
      bpm: 90,
      key: { tonic: "A", mode: "minor" }
    });
    expect(handler.setTempo).not.toHaveBeenCalled();
  });

  it("sends a note function, controller lanes and a selection to the shared op", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);
    handler.applyOp.mockResolvedValue({ ok: true });

    await FrontendToolRegistry.call(
      "ui_timeline_set_notes",
      { timeline_id: SEQ_ID, clip: "Riff", function: "legato", note_ids: ["n1"] },
      "tc-midi-4",
      ctx
    );
    await FrontendToolRegistry.call(
      "ui_timeline_set_notes",
      {
        timeline_id: SEQ_ID,
        clip: "Riff",
        controllers: [{ kind: "cc", cc: 1, points: [{ tick: 0, value: 9 }] }]
      },
      "tc-midi-5",
      ctx
    );

    expect(handler.applyOp).toHaveBeenNthCalledWith(1, {
      op: "set_notes",
      clip: "Riff",
      function: "legato",
      note_ids: ["n1"]
    });
    expect(handler.applyOp).toHaveBeenNthCalledWith(2, {
      op: "set_notes",
      clip: "Riff",
      controllers: [{ kind: "cc", cc: 1, points: [{ tick: 0, value: 9 }] }]
    });
    expect(handler.setNotes).not.toHaveBeenCalled();
  });

  it("sends track automation and the master bus to the shared op", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);
    handler.applyOp.mockResolvedValue({ ok: true });

    await FrontendToolRegistry.call(
      "ui_timeline_set_track",
      { timeline_id: SEQ_ID, track: "master", volumeDb: -3 },
      "tc-mix-1",
      ctx
    );
    await FrontendToolRegistry.call(
      "ui_timeline_set_track",
      {
        timeline_id: SEQ_ID,
        track: "Bass",
        automationMode: "touch",
        automation: [
          { target: { kind: "mixer", param: "pan" }, points: [{ timeMs: 0, value: 0 }] }
        ]
      },
      "tc-mix-2",
      ctx
    );

    expect(handler.applyOp).toHaveBeenNthCalledWith(1, {
      op: "set_track",
      track: "master",
      volumeDb: -3
    });
    expect(handler.applyOp).toHaveBeenNthCalledWith(2, expect.objectContaining({
      op: "set_track",
      automationMode: "touch"
    }));
  });

  it("forwards master pan through ui_timeline_set_track and mentions pan in its contract", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);
    handler.applyOp.mockResolvedValue({ ok: true, master: { volumeDb: 0, pan: -0.35 } });

    const def = FrontendToolRegistry.get("ui_timeline_set_track");
    expect(def?.description).toMatch(/master[^.]*pan/i);

    await FrontendToolRegistry.call(
      "ui_timeline_set_track",
      { timeline_id: SEQ_ID, track: "master", pan: -0.35 },
      "tc-master-pan",
      ctx
    );
    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "set_track",
      track: "master",
      pan: -0.35
    });
  });

  it("reads a midi clip and a track in full through get_state", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue(snapshot());
    setTimelineAgentHandler(SEQ_ID, handler);
    handler.applyOp.mockResolvedValue({
      ok: true,
      clipDetail: { id: "c1", notes: [], controllers: [] },
      trackDetail: { id: "t1", automation: [], effects: [] }
    });

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_get_state",
      { timeline_id: SEQ_ID, clip: "Riff", track: "Bass" },
      "tc-state-1",
      ctx
    )) as { clipDetail: unknown; trackDetail: unknown };

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "get_state",
      clip: "Riff",
      track: "Bass"
    });
    expect(result.clipDetail).toEqual({ id: "c1", notes: [], controllers: [] });
    expect(result.trackDetail).toEqual({ id: "t1", automation: [], effects: [] });
  });

  it("forwards a track instrument unchanged", async () => {
    const handler = createMockHandler();
    handler.setTrackInstrument.mockResolvedValue(
      trackNode({ type: "midi", name: "Bass" })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    const instrument = {
      type: "subtractive" as const,
      waveform: "square" as const,
      attackMs: 1,
      decayMs: 50,
      sustain: 0.5,
      releaseMs: 100,
      cutoffHz: 2000,
      resonance: 1,
      gainDb: -3
    };
    await FrontendToolRegistry.call(
      "ui_timeline_set_track_instrument",
      { timeline_id: SEQ_ID, track: "Bass", instrument },
      "tc-midi-4",
      ctx
    );

    expect(handler.setTrackInstrument).toHaveBeenCalledWith("Bass", instrument);
  });

  it("forwards native modal fields without treating their preset as a web preset selector", async () => {
    const handler = createMockHandler();
    handler.setTrackInstrument.mockResolvedValue(trackNode({ type: "midi", name: "Mallets" }));
    setTimelineAgentHandler(SEQ_ID, handler);
    const instrument = { type: "modal", preset: "modal-marimba", malletMix: 0.4 } as const;
    await FrontendToolRegistry.call(
      "ui_timeline_set_track_instrument",
      { timeline_id: SEQ_ID, track: "Mallets", instrument }, "tc-modal", ctx
    );
    expect(handler.setTrackInstrument).toHaveBeenCalledWith("Mallets", instrument);
  });

  it("resolves a named preset to the instrument it stands for", async () => {
    const handler = createMockHandler();
    handler.setTrackInstrument.mockResolvedValue(
      trackNode({ type: "midi", name: "Bass" })
    );
    setTimelineAgentHandler(SEQ_ID, handler);

    await FrontendToolRegistry.call(
      "ui_timeline_set_track_instrument",
      {
        timeline_id: SEQ_ID,
        track: "Bass",
        instrument: { preset: "soft-pad" }
      },
      "tc-midi-5",
      ctx
    );

    expect(handler.setTrackInstrument).toHaveBeenCalledWith(
      "Bass",
      findInstrumentPreset("soft-pad")?.instrument
    );
  });

  it("names the valid ids when the preset does not exist", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_set_track_instrument",
      { timeline_id: SEQ_ID, track: "Bass", instrument: { preset: "tuba" } },
      "tc-midi-6",
      ctx
    )) as { ok: boolean; error?: string };

    expect(result.ok).toBe(false);
    expect(result.error).toContain("saw-lead");
    expect(result.error).toContain("bell");
    expect(handler.setTrackInstrument).not.toHaveBeenCalled();
  });

  it("transposes a clip by whole semitones", async () => {
    const handler = createMockHandler();
    handler.applyOp.mockResolvedValue({
      ok: true,
      clip: clipNode({ id: "clip-midi", mediaType: "midi", noteCount: 2 }),
      noteCount: 2
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_transpose_clip",
      { timeline_id: SEQ_ID, clip: "Riff", semitones: -12 },
      "tc-midi-7",
      ctx
    )) as { noteCount: number; url: string };

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "transpose_clip",
      clip: "Riff",
      semitones: -12
    });
    expect(handler.transposeClip).not.toHaveBeenCalled();
    expect(result.noteCount).toBe(2);
    expect(result.url).toContain("clip=clip-midi");
  });

  it("refuses a transpose that is not a whole number of semitones", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);

    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_transpose_clip",
        { timeline_id: SEQ_ID, clip: "Riff", semitones: 1.5 },
        "tc-midi-8",
        ctx
      )
    ).rejects.toThrow();
    expect(handler.applyOp).not.toHaveBeenCalled();
  });

  it("passes only the quantize options the caller named", async () => {
    const handler = createMockHandler();
    handler.applyOp.mockResolvedValue({
      ok: true,
      clip: clipNode({ id: "clip-midi", mediaType: "midi", noteCount: 2 }),
      noteCount: 2,
      movedNoteCount: 1
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const first = (await FrontendToolRegistry.call(
      "ui_timeline_quantize_notes",
      { timeline_id: SEQ_ID, clip: "Riff", division: "1/16" },
      "tc-midi-9",
      ctx
    )) as { noteCount: number; movedNoteCount: number; url: string };
    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "quantize_notes",
      clip: "Riff",
      division: "1/16"
    });
    expect(first.noteCount).toBe(2);
    expect(first.movedNoteCount).toBe(1);
    expect(first.url).toContain("clip=clip-midi");

    await FrontendToolRegistry.call(
      "ui_timeline_quantize_notes",
      {
        timeline_id: SEQ_ID,
        clip: "Riff",
        division: "1/8T",
        strength: 0.5,
        target: "start_and_length"
      },
      "tc-midi-10",
      ctx
    );
    expect(handler.applyOp).toHaveBeenLastCalledWith({
      op: "quantize_notes",
      clip: "Riff",
      division: "1/8T",
      strength: 0.5,
      target: "start_and_length"
    });
    expect(handler.quantizeClip).not.toHaveBeenCalled();
  });

  it("scales a clip's velocities", async () => {
    const handler = createMockHandler();
    handler.applyOp.mockResolvedValue({
      ok: true,
      clip: clipNode({ id: "clip-midi", mediaType: "midi", noteCount: 2 }),
      noteCount: 2
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const result = (await FrontendToolRegistry.call(
      "ui_timeline_scale_velocity",
      { timeline_id: SEQ_ID, clip: "Riff", factor: 1.2 },
      "tc-midi-11",
      ctx
    )) as { noteCount: number; url: string };

    expect(handler.applyOp).toHaveBeenCalledWith({
      op: "scale_velocity",
      clip: "Riff",
      factor: 1.2
    });
    expect(handler.scaleClipVelocity).not.toHaveBeenCalled();
    expect(result.noteCount).toBe(2);
    expect(result.url).toContain("clip=clip-midi");
  });

  it("refuses a velocity factor outside 0.1..4", async () => {
    const handler = createMockHandler();
    setTimelineAgentHandler(SEQ_ID, handler);

    await expect(
      FrontendToolRegistry.call(
        "ui_timeline_scale_velocity",
        { timeline_id: SEQ_ID, clip: "Riff", factor: 10 },
        "tc-midi-12",
        ctx
      )
    ).rejects.toThrow();
    expect(handler.applyOp).not.toHaveBeenCalled();
  });

  it("routes nondestructive reframe tools through the open timeline", async () => {
    const handler = createMockHandler();
    handler.retargetFormat.mockResolvedValue({
      sequenceId: "derived-1",
      name: "Campaign — 9:16"
    });
    handler.setReframeSubject.mockResolvedValue(clipNode());
    handler.addReframeKeyframe.mockResolvedValue(clipNode());
    handler.clearReframe.mockResolvedValue(clipNode());
    setTimelineAgentHandler(SEQ_ID, handler);

    const retargeted = await FrontendToolRegistry.call(
      "ui_timeline_retarget_format",
      {
        timeline_id: SEQ_ID,
        aspect_ratio: "9:16",
        strategy: "track",
        safe_margin: 0.1,
        track_ids: { "clip-1": "subject-1" }
      },
      "tc-reframe-1",
      ctx
    );
    await FrontendToolRegistry.call(
      "ui_timeline_set_reframe_subject",
      {
        timeline_id: SEQ_ID,
        clip_id: "clip-1",
        track_id: "subject-1",
        safe_margin: 0.1,
        smoothing: 0.25
      },
      "tc-reframe-2",
      ctx
    );
    await FrontendToolRegistry.call(
      "ui_timeline_add_reframe_keyframe",
      {
        timeline_id: SEQ_ID,
        clip_id: "clip-1",
        source_ms: 500,
        x: 0.6,
        y: 0.4,
        zoom: 1.2
      },
      "tc-reframe-3",
      ctx
    );
    await FrontendToolRegistry.call(
      "ui_timeline_clear_reframe",
      { timeline_id: SEQ_ID, clip_id: "clip-1" },
      "tc-reframe-4",
      ctx
    );

    expect(retargeted).toMatchObject({
      ok: true,
      timeline_id: "derived-1"
    });
    expect(handler.retargetFormat).toHaveBeenCalledWith({
      aspectRatio: "9:16",
      strategy: "track",
      safeMargin: 0.1,
      trackIds: { "clip-1": "subject-1" }
    });
    expect(handler.setReframeSubject).toHaveBeenCalledWith(
      "clip-1",
      "subject-1",
      { safeMargin: 0.1, smoothing: 0.25 }
    );
    expect(handler.addReframeKeyframe).toHaveBeenCalledWith("clip-1", {
      sourceMs: 500,
      x: 0.6,
      y: 0.4,
      zoom: 1.2
    });
    expect(handler.clearReframe).toHaveBeenCalledWith("clip-1");
  });

  it("routes step sequencer tools through applyOp on the open timeline (SQ48–SQ54)", async () => {
    const handler = createMockHandler();
    handler.getSnapshot.mockReturnValue({
      ...snapshot(),
      tracks: [
        trackNode({
          id: "track-drums",
          name: "Drums",
          type: "midi" as TimelineTrackNode["type"],
          clipCount: 0
        })
      ],
      clips: []
    });
    setTimelineAgentHandler(SEQ_ID, handler);

    const created = (await FrontendToolRegistry.call(
      "ui_timeline_create_pattern_region",
      {
        timeline_id: SEQ_ID,
        trackId: "Drums",
        atBar: 1,
        bars: 2,
        text: "Kick: x... x... x... x..."
      },
      "tc-sq-1",
      ctx
    )) as { ok: boolean; clip: { id: string; pattern?: string } };
    expect(created.ok).toBe(true);
    expect(created.clip.pattern).toBe("1 rows x 16 @1/16");

    const listed = (await FrontendToolRegistry.call(
      "ui_timeline_list_step_patterns",
      { timeline_id: SEQ_ID, query: "Boom Bap" },
      "tc-sq-2",
      ctx
    )) as { ok: boolean; entries: Array<{ name: string }> };
    expect(listed.ok).toBe(true);
    expect(listed.entries.some((e) => e.name === "Boom Bap")).toBe(true);
  });
});
