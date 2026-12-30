import type { TimelineStoreApi } from "./TimelineStore";
import { createAgentHandlerRegistry } from "../../lib/tools/agentHandlerRegistry";
import type { TimelineOp, TimelineOpResult } from "@nodetool-ai/timeline/ops";
/**
 * timelineAgentBridge
 *
 * Bridge between the agent tooling layer (the `ui_timeline_*` frontend tools)
 * and the live timeline editor, mirroring `model3DToolBridge` for the 3D editor.
 *
 * Each open {@link TimelineEditor} registers a {@link TimelineAgentHandler}
 * under its sequence id on mount (and clears it on unmount). The handler closes
 * over that editor's per-instance stores (document, UI, playback) plus the
 * direct-generation job runner. Tools name the sequence they target, so every
 * open sequence is addressable regardless of which one has focus.
 *
 * Everything crossing the bridge is a plain serializable value: the agent reads
 * {@link TimelineSnapshot} / {@link TimelineClipNode} objects and never touches
 * Zustand store handles directly.
 */

import type {
  AutomationMode,
  ClipModel3DStylePatch,
  ClipShapeStyle,
  ClipTextStyle,
  MidiInstrument,
  MidiNote,
  MusicRole,
  QuantizeOptions,
  StaggerUnit,
  TimelineClip,
  TimelineMasterChannel,
  TimelineMusic,
  TimelineTempo,
  TimelineBeat,
  TimelineSetup,
  TimelineSetupStage
} from "@nodetool-ai/timeline";
import type { timeline } from "@nodetool-ai/protocol/api-schemas";
import type {
  AddGroupParams,
  EffectParams,
  MaskParams,
  MatteParams,
  TimeRemapParams,
  TransitionParams
} from "@nodetool-ai/protocol/api-schemas/timeline-tool-params.js";

/**
 * The style bags are the document's own types, not a copy. Three were
 * hand-written here and each fell behind the renderer — this file's
 * `TimelineShapeStyle` listed `path | polygon | star` while the tool schema
 * did not, so the two disagreed on what a shape could be and an agent could
 * build a document the tools could not express.
 */
type TimelineTextStyle = ClipTextStyle;
type TimelineShapeStyle = ClipShapeStyle;
type TimelineCaptionStyle = timeline.CaptionStyle;

/** Serializable view of a single timeline track. */
export interface TimelineTrackNode {
  id: string;
  name: string;
  type: "video" | "audio" | "overlay" | "subtitle" | "midi" | "chord";
  index: number;
  visible: boolean;
  locked: boolean;
  muted: boolean;
  solo: boolean;
  /** Number of clips currently on this track. */
  clipCount: number;
  /** The synth a midi track plays. Absent on every other track type. */
  instrument?: MidiInstrument;
  /**
   * The shipped preset this instrument sounds like, when one matches. A track
   * stores the instrument rather than the id it was picked from, so this is a
   * lookup by sound — absent means the voice was edited by hand.
   */
  presetId?: string;
  /** The channel fader and pan of an audio or midi track. */
  volumeDb?: number;
  pan?: number;
  heightPx?: number;
  folderId?: string;
  /** The stem the track holds in a music project. */
  musicRole?: MusicRole;
  /** How many insert effects the track carries. */
  effectCount?: number;
  automationMode?: AutomationMode;
  /** How many automation lanes the track carries. Read them with `get_state` and `track`. */
  automationLaneCount?: number;
  /** Chord tracks only: how many chords the track holds. */
  chordCount?: number;
  /** Chord tracks only: the chart from bar 1, as `get_state` shows it. */
  chordChart?: unknown;
  /** Chord tracks only: the key label, or null when the document has none. */
  key?: string | null;
  /** Chord tracks only: the time signature label. */
  signature?: string;
}

/** Serializable view of a single timeline clip (editor-friendly units). */
export interface TimelineClipNode {
  id: string;
  name: string;
  trackId: string;
  /** Name of the clip's track, or null when the track is gone. */
  trackName: string | null;
  mediaType:
    | "image"
    | "video"
    | "audio"
    | "overlay"
    | "text"
    | "shape"
    | "model3d"
    | "group"
    | "adjustment"
    | "midi";
  sourceType: "imported" | "generated";
  bindingKind?: string;
  /** Absolute start on the sequence timeline (ms). */
  startMs: number;
  durationMs: number;
  /** Absolute end on the sequence timeline (ms) — startMs + durationMs. */
  endMs: number;
  inPointMs?: number;
  outPointMs?: number;
  /** The repeating window of a looped clip (ms), when it loops. */
  loopLengthMs?: number;
  /** Midi region parameters (CE6). */
  transpose?: number;
  velocityOffset?: number;
  quantize?: import("@nodetool-ai/timeline").MidiRegionQuantize;
  /** How many windows a looped clip plays. */
  loopRepeats?: number;
  status: string;
  /** Whether the clip has a rendered asset (generated clips). */
  hasRender: boolean;
  /** The take currently accepted by this clip, when it has take history. */
  activeTakeId?: string;
  prompt?: string;
  provider?: string;
  model?: string;
  voice?: string;
  workflowId?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  resolution?: string;
  speedMultiplier?: number;
  opacity?: number;
  volumeDb?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  hidden: boolean;
  muted: boolean;
  locked: boolean;
  /** Motion-design animations attached to the clip, when any. */
  animations?: TimelineAnimationNode[];
  textStyle?: TimelineTextStyle;
  shapeStyle?: TimelineShapeStyle;
  /** The group clip this one inherits from, when it is in one. */
  parentId?: string;
  reframe?: {
    mode: "center" | "auto" | "track";
    trackId?: string;
    safeMargin?: number;
    smoothing?: number;
    sampleCount: number;
    keyframeCount: number;
  };
  /**
   * How many notes a midi clip carries. A snapshot names the count rather than
   * the notes: a phrase runs to thousands of them and the agent asks for the
   * clip it actually wants to edit.
   */
  noteCount?: number;
  /** How many controller lanes a midi clip carries. */
  controllerLaneCount?: number;
  /** Step sequencer pattern summary (e.g. "4 rows x 16 @1/16") when present. */
  pattern?: string;
  /** Step sequencer pattern display name when present. */
  patternName?: string;
  /** Expanded audible note count inside the clip's play window. */
  audibleNoteCount?: number;
}

/** Serializable view of one motion-design animation on a clip. */
export interface TimelineAnimationNode {
  id: string;
  role: "in" | "out" | "emphasis" | "loop";
  preset: string;
  durationMs: number;
  delayMs?: number;
  easing?: string;
  enabled?: boolean;
  params?: Record<string, number | string | boolean>;
}

/** Serializable view of a marker on the ruler. */
export interface TimelineMarkerNode {
  id: string;
  timeMs: number;
  label: string;
  color?: string;
  note?: string;
  durationMs?: number;
}

export interface TimelineMediaTrackNode {
  id: string;
  clipId: string;
  name: string;
  kind: "point" | "box" | "quad" | "mask";
  status: "ready" | "generating" | "stale" | "failed";
}

/** What `addMarker` places. */
export interface TimelineAddMarkerOptions {
  timeMs: number;
  label?: string;
  color?: string;
  note?: string;
  durationMs?: number;
}

/** Full snapshot of the open sequence the agent reads to plan edits. */
export interface TimelineSnapshot {
  sequenceId: string | null;
  fps: number;
  /** Sequence resolution. */
  width: number;
  height: number;
  durationMs: number;
  /** Current playhead position (ms). */
  playheadMs: number;
  /** Ids of the currently-selected clips. */
  selectedClipIds: string[];
  tracks: TimelineTrackNode[];
  clips: TimelineClipNode[];
  markers: TimelineMarkerNode[];
  mediaTracks: TimelineMediaTrackNode[];
  /** The tempo the midi clips are read against — always resolved, so a
   *  document that stores none still reports the 120 BPM it plays at. */
  tempo: TimelineTempo;
  /** Music-project settings when present. */
  music?: TimelineMusic;
  /** Crossfade length in ms for touching audio clips (0 outside music mode). */
  autoCrossfadeMs?: number;
  /** Formatted project key ("D minor"), or null when unset. */
  key?: string | null;
  /** Formatted time signature ("4/4"). */
  signature?: string;
  /** The master bus: fader and insert chain. */
  master?: TimelineMasterChannel;
  trackFolders?: { id: string; name: string }[];
}

/** Direct-generation kinds the agent can spawn. */
export type TimelineGenerateKind =
  | "text-to-video"
  | "text-to-image"
  | "text-to-audio";

interface TimelineGenerateOptions {
  kind: TimelineGenerateKind;
  prompt: string;
  /** Target track id; defaults to a sensible track for the media kind. */
  trackId?: string;
  /** Absolute start (ms); defaults to the end of the target track's content. */
  startMs?: number;
  durationMs?: number;
  provider?: string;
  model?: string;
  /** TTS voice for text-to-audio. */
  voice?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  resolution?: string;
  /** Kick off generation immediately (default true). */
  autoGenerate?: boolean;
}

interface TimelineGenerateResult {
  clip: TimelineClipNode;
  /** True when a generation job was dispatched for the new clip. */
  generationStarted: boolean;
  /** Why generation did not start, when applicable. */
  note?: string;
}

export interface TimelineEditCandidateNode {
  id: string;
  status: "pending" | "success" | "failed" | "cancelled";
  source: "video_to_video";
}

export interface TimelineGenerativeEditResult {
  requestId: string;
  generationId: string;
  activeTakeId: string | null;
  candidate: TimelineEditCandidateNode;
  clip: TimelineClipNode;
}

export interface TimelineAddTextClipOptions {
  text: string;
  trackId?: string;
  startMs?: number;
  durationMs?: number;
  /** Every field is optional — `textStyleWithDefaults` fills in the required ones. */
  style?: Partial<Omit<TimelineTextStyle, "text">>;
  /** Clip opacity, 0..1. */
  opacity?: number;
}

export interface TimelineAddModel3DClipOptions {
  /** Asset id of the .glb/.gltf model — a 3D clip's picture is its asset. */
  assetId: string;
  trackId?: string;
  startMs?: number;
  durationMs?: number;
  /** Merged over the default look; every block is optional. */
  style?: ClipModel3DStylePatch;
}

export interface TimelineAddShapeClipOptions {
  shape: TimelineShapeStyle;
  trackId?: string;
  startMs?: number;
  durationMs?: number;
  /** Clip opacity, 0..1. A scrim can be authored with this or with an alpha fill. */
  opacity?: number;
}

/** Render/audio params the agent can patch on any clip. */
interface TimelineClipParamsPatch {
  name?: string;
  opacity?: number;
  speedMultiplier?: number;
  volumeDb?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  blendMode?: TimelineClip["blendMode"] | null;
  borderRadius?: number;
  hidden?: boolean;
  muted?: boolean;
  locked?: boolean;
  /** Merged over the clip's own style — a partial patch, not a replacement. */
  textStyle?: Partial<TimelineTextStyle>;
  shapeStyle?: TimelineShapeStyle;
  captionStyle?: TimelineCaptionStyle;
}

/** Generation-binding fields the agent can change on a generated clip. */
interface TimelineClipBindingPatch {
  prompt?: string;
  negativePrompt?: string;
  provider?: string;
  model?: string;
  voice?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  resolution?: string;
  strength?: number;
  numInferenceSteps?: number;
  /** Re-run generation after applying the patch (default false). */
  regenerate?: boolean;
}

/** A time as a bar position (D49): `atBar` and `beat` count from 1. */
interface TimelineBarTime {
  atBar?: number;
  beat?: number;
}

interface TimelineTrimPatch extends TimelineBarTime {
  /** New absolute start on the timeline for a head trim (ms). */
  startMs?: number;
  /** New clip duration on the timeline (ms). */
  durationMs?: number;
  /** Source-time trim start (ms). */
  inPointMs?: number;
  /** Source-time trim end (ms). */
  outPointMs?: number;
}

interface TimelineMovePatch extends TimelineBarTime {
  /** New absolute start on the timeline (ms). */
  startMs?: number;
  /** Reassign the clip to a different track. */
  trackId?: string;
}

interface TimelineClipFramesOptions {
  /** Absolute timeline timestamps to sample. Defaults to evenly spaced samples. */
  timesMs?: number[];
  /** Number of evenly spaced samples when `timesMs` is omitted. */
  count?: number;
  /** Output JPEG width in pixels. */
  width?: number;
}

export interface TimelineClipFrameNode {
  clipId: string;
  clipName: string;
  /** Requested absolute timeline timestamp in milliseconds. */
  timelineTimeMs: number;
  /** Source-media timestamp in milliseconds after trim/speed mapping. */
  sourceTimeMs: number;
  width: number;
  height: number;
  dataUrl: string;
}

interface TimelineClipFramesResult {
  clip: TimelineClipNode;
  frames: TimelineClipFrameNode[];
}

/** One animation the agent asks to apply. Ids and defaults are filled in by
 *  the handler from the preset catalog. */
export interface ClipAnimationInput {
  role: "in" | "out" | "emphasis" | "loop";
  preset: string;
  /**
   * Keyframes for `preset: "custom"` — the motion no preset covers. `t` runs
   * 0..1 over the animation's window. The browser path takes curves only: a
   * `code` body is baked host-side, and the editor has no client for that
   * route, so it is refused here rather than silently ignored.
   */
  curves?: unknown;
  code?: string;
  mask?: unknown;
  durationMs?: number;
  delayMs?: number;
  easing?: string;
  enabled?: boolean;
  params?: Record<string, number | string | boolean>;
  /**
   * Per-unit stagger — text clips only. Each word, grapheme cluster or
   * wrapped line runs the animation for `durationMs`, delayed `offsetMs` from
   * the previous unit (`from` picks which unit leads; default "start"). The
   * handler throws when the target clip is not a text clip.
   */
  stagger?: {
    unit: StaggerUnit;
    offsetMs: number;
    from?: "start" | "end" | "center";
  };
}

/** A note as the agent writes it: ticks from the clip's content start, with
 *  the id and velocity filled in when they are absent. */
export type MidiNoteInput = Pick<
  MidiNote,
  "pitch" | "startTick" | "durationTick"
> &
  Partial<MidiNote>;

/** Place a midi clip — a phrase played by the track's synth. */
export interface TimelineAddMidiClipOptions {
  /** Defaults to the first midi track, creating one when there is none. */
  trackId?: string;
  /** Defaults to the end of the target track's content. */
  startMs?: number;
  durationMs: number;
  name?: string;
  notes?: MidiNoteInput[];
}

/** Place an asset the library already holds as a clip. */
export interface TimelineAddMediaClipOptions extends TimelineBarTime {
  /** Asset id or `asset://<id>.<ext>` URI. */
  asset: string;
  trackId?: string;
  startMs?: number;
  /** Overrides the asset's own duration. */
  durationMs?: number;
  /** Overrides the asset's name as the clip label. */
  name?: string;
}

/** How {@link TimelineAgentHandler.setClipAnimations} applies its inputs. */
type ClipAnimationMode = "add" | "replace";

/**
 * Operations the live {@link TimelineEditor} exposes to the agent tooling
 * layer. Clips and tracks are addressed by id or by (case-insensitive) name;
 * the literal `"selected"` resolves to the single selected clip. Each mutator
 * returns the affected node(s) so the agent gets immediate feedback.
 */
export interface TimelineAgentHandler {
  applyOp: (op: TimelineOp) => Promise<TimelineOpResult>;
  getSnapshot: () => TimelineSnapshot;
  /** Step the editor's undo history back (or forward with `redo`). */
  undo: (options: { steps: number; redo: boolean }) => Promise<{
    applied: number;
    undoAvailable: number;
    redoAvailable: number;
  }>;
  /** Create another sequence in a target format, leaving this one untouched. */
  retargetFormat: (options: {
    aspectRatio: string;
    strategy: "center" | "smart" | "track";
    safeMargin?: number;
    trackIds?: Record<string, string>;
  }) => Promise<{ sequenceId: string; name: string }>;
  setReframeSubject: (
    target: string,
    trackId: string,
    options?: { safeMargin?: number; smoothing?: number }
  ) => Promise<TimelineClipNode>;
  addReframeKeyframe: (
    target: string,
    keyframe: { sourceMs: number; x: number; y: number; zoom?: number }
  ) => Promise<TimelineClipNode>;
  clearReframe: (target: string) => Promise<TimelineClipNode>;
  addTrack: (
    type: TimelineTrackNode["type"],
    name?: string
  ) => Promise<TimelineTrackNode>;
  /**
   * Reorder one track. Track order is z-order, so this is how a picture track
   * added after its overlays stops covering them. Returns the whole stack in
   * its new order.
   */
  moveTrack: (
    target: string,
    destination: { toIndex?: number; before?: string; after?: string }
  ) => Promise<TimelineTrackNode[]>;
  /**
   * Remove one track, and with it the clips on it when `deleteClips` says so.
   * The editor's own track menu has done this all along; without it here the
   * agent could add a track and never take it back. Returns the stack that is
   * left, reindexed, plus the clips that went with it.
   */
  deleteTrack: (
    target: string,
    deleteClips: boolean
  ) => Promise<{
    deleted: TimelineTrackNode;
    deletedClipIds: string[];
    tracks: TimelineTrackNode[];
  }>;
  generateClip: (
    opts: TimelineGenerateOptions
  ) => Promise<TimelineGenerateResult>;
  /** Start a video edit and leave its result as an inactive candidate. */
  generativelyEditClip: (opts: {
    clipId: string;
    instruction: string;
    provider?: string;
    model?: string;
  }) => Promise<TimelineGenerativeEditResult>;
  /** Apply a successful take through the TimelineStore's undoable action. */
  applyTake: (clipId: string, takeId: string) => TimelineClipNode;
  /**
   * Place an existing library asset. Async because the asset row is fetched
   * for its media type, duration and thumbnail.
   */
  addMediaClip: (
    opts: TimelineAddMediaClipOptions
  ) => Promise<TimelineClipNode>;
  addTextClip: (opts: TimelineAddTextClipOptions) => Promise<TimelineClipNode>;
  addShapeClip: (
    opts: TimelineAddShapeClipOptions
  ) => Promise<TimelineClipNode>;
  addModel3DClip: (
    opts: TimelineAddModel3DClipOptions
  ) => Promise<TimelineClipNode>;
  /** Merge a patch into a 3D clip's camera, animation, lighting or background. */
  setModel3DStyle: (
    target: string,
    patch: ClipModel3DStylePatch
  ) => Promise<TimelineClipNode>;
  /**
   * Render a 3D clip through Blender and store the bake on it (design §D6).
   * Resolves once the video is an asset and the clip carries it.
   */
  bakeModel3DClip: (target: string) => Promise<TimelineClipNode>;
  /** Split a clip at the given time (defaults to the playhead). */
  splitClip: (
    target: string,
    atMs?: number,
    extra?: TimelineBarTime & { crossing?: "shorten" | "split" }
  ) => Promise<TimelineClipNode[]>;
  trimClip: (
    target: string,
    patch: TimelineTrimPatch
  ) => Promise<TimelineClipNode>;
  moveClip: (
    target: string,
    patch: TimelineMovePatch
  ) => Promise<TimelineClipNode>;
  deleteClip: (target: string) => Promise<TimelineClipNode>;
  duplicateClip: (
    target: string,
    gapMs?: number,
    extra?: TimelineBarTime & { count?: number }
  ) => Promise<
    TimelineClipNode & {
      /** The first copy of each source, when `count` is above 1. */
      clips?: TimelineClipNode[];
      /** The other copies, when a group was duplicated. */
      children?: string[];
    }
  >;
  setClipParams: (
    target: string,
    patch: TimelineClipParamsPatch
  ) => Promise<TimelineClipNode>;
  setClipBinding: (
    target: string,
    patch: TimelineClipBindingPatch
  ) => Promise<TimelineClipNode>;
  /**
   * Apply motion-design animations to a clip. `replace` (default) swaps the
   * clip's animations; `add` appends. Throws with the valid options when a
   * preset is unknown or a role is not allowed for the preset.
   */
  setClipAnimations: (
    target: string,
    animations: ClipAnimationInput[],
    mode: ClipAnimationMode
  ) => Promise<TimelineClipNode>;
  staggerAnimations: (
    clipIds: string[],
    offsetMs: number
  ) => Promise<TimelineClipNode[]>;
  /** Remove a clip's animations, optionally only those of one role. */
  clearClipAnimations: (
    target: string,
    role?: ClipAnimationInput["role"]
  ) => Promise<TimelineClipNode>;
  getClipFrames: (
    target: string,
    opts: TimelineClipFramesOptions
  ) => Promise<TimelineClipFramesResult>;
  /** Create a group clip and optionally parent clips to it. */
  addGroup: (opts: AddGroupParams) => Promise<{
    clip: TimelineClipNode;
    children: string[];
  }>;
  /** Parent a clip to a group, or release it with `parentId: null`. */
  setParent: (
    target: string,
    parentId: string | null
  ) => Promise<TimelineClipNode>;
  setTransition: (
    target: string,
    transition: TransitionParams | null
  ) => Promise<TimelineClipNode>;
  setMask: (
    target: string,
    mask: MaskParams | null
  ) => Promise<TimelineClipNode>;
  setMatte: (
    target: string,
    matte: MatteParams | null
  ) => Promise<TimelineClipNode>;
  /**
   * Retime a clip from a curve, or clear it with null so it plays at its own
   * rate. The curve is checked by `buildTimeRemap`, so both hosts refuse the
   * same shapes.
   */
  setTimeRemap: (
    target: string,
    timeRemap: TimeRemapParams | null
  ) => Promise<TimelineClipNode>;
  /** Replace the whole chain; an empty list clears it. */
  setEffects: (
    target: string,
    effects: EffectParams[]
  ) => Promise<TimelineClipNode>;
  selectClip: (target: string | null) => TimelineClipNode | null;
  /** Move the playhead and return the resulting position (ms). */
  seek: (timeMs: number) => number;
  /** Flag a moment on the ruler. Markers annotate; they do not render. */
  addMarker: (opts: TimelineAddMarkerOptions) => Promise<TimelineMarkerNode>;
  /** Remove a marker by id or by case-insensitive label. */
  deleteMarker: (target: string) => Promise<TimelineMarkerNode>;
  /**
   * Place a midi clip on a midi track. Notes ride inside the clip in ticks
   * from its content start, so trimming the window hides them rather than
   * deleting them.
   */
  addMidiClip: (opts: TimelineAddMidiClipOptions) => Promise<TimelineClipNode>;
  /** Replace a midi clip's whole note list — not a merge. */
  setNotes: (
    target: string,
    notes: MidiNoteInput[]
  ) => Promise<TimelineClipNode>;
  /**
   * Set the document's constant tempo. Milliseconds are the master clock, so
   * this rescales every midi clip around `offsetMs` and leaves the rest of the
   * timeline where the editor put it. Returns the whole new snapshot: the
   * clips that moved are the point of the call.
   */
  setTempo: (tempo: TimelineTempo) => Promise<TimelineSnapshot>;
  /** Set the synth a midi track plays. Every clip on the track uses it. */
  setTrackInstrument: (
    target: string,
    instrument: MidiInstrument
  ) => Promise<TimelineTrackNode>;
  /**
   * Move every note in a midi clip by whole semitones. Notes keep their ids;
   * one pushed past the 0..127 range is held at the end rather than dropped.
   */
  transposeClip: (
    target: string,
    semitones: number
  ) => Promise<TimelineClipNode>;
  /** Snap a midi clip's onsets (and optionally lengths) to a note grid. */
  quantizeClip: (
    target: string,
    options: QuantizeOptions
  ) => Promise<TimelineClipNode>;
  /** Scale every velocity in a midi clip, clamped to 1..127. */
  scaleClipVelocity: (
    target: string,
    factor: number
  ) => Promise<TimelineClipNode>;

  // ── Guided video flow (PRD § 8.6) ─────────────────────────────────────────

  /** Write the flow's stage, brief and format. Returns the whole setup. */
  setSetup: (patch: TimelineSetupPatch) => Promise<TimelineSetup>;
  /**
   * Write the beat plan, or draft one with the Director when no beats are
   * given. Creates no clip and starts no job either way (D4).
   */
  planBeats: (opts: TimelinePlanBeatsOptions) => Promise<TimelineBeat[]>;
  /** Change one beat, by id or 1-based position. */
  updateBeat: (
    target: string,
    patch: TimelineBeatPatch
  ) => Promise<TimelineBeat>;
  /**
   * Drop one beat, by id or 1-based position. Answers the beat that was
   * removed. A clip already generated from it is left where it is.
   */
  removeBeat: (target: string) => Promise<TimelineBeat>;
  /** Turn the plan into clips and enqueue them. */
  generateFromBeats: (
    opts: TimelineGenerateFromBeatsOptions
  ) => Promise<TimelineGenerateFromBeatsResult>;
}

/** What `ui_timeline_set_setup` may write. Omitted fields are left alone. */
export interface TimelineSetupPatch {
  stage?: TimelineSetupStage;
  brief?: string;
  format?: string;
  /**
   * Whether the cut is voiced. Absent leaves the choice unsaid, so the beats'
   * own lines decide; `false` is a deliberate silence the lines cannot state.
   */
  voiceover?: boolean;
}

export interface TimelinePlanBeatsOptions {
  /** The plan, written verbatim. Without it the Director drafts one. */
  beats?: readonly {
    prompt: string;
    durationMs: number;
    transition?: string;
    voiceover?: string;
    music?: boolean;
  }[];
  replan?: boolean;
}

export interface TimelineBeatPatch {
  prompt?: string;
  durationMs?: number;
  /** `null` clears it, making the beat a straight cut. */
  transition?: string | null;
  voiceover?: string;
  music?: boolean;
}

export interface TimelineGenerateFromBeatsOptions {
  provider?: string;
  model?: string;
  voice?: string;
  music?: boolean;
}

export interface TimelineGenerateFromBeatsResult {
  videoClipIds: string[];
  voiceoverClipIds: string[];
  musicClipId: string | null;
  startedClipIds: string[];
}

const handlers = createAgentHandlerRegistry<TimelineAgentHandler>();
const byEditor = new WeakMap<TimelineStoreApi, TimelineAgentHandler>();
const mounted = new Map<string, Set<TimelineAgentHandler>>();

/** Web tools name a sequence. Editor-local actions always use the supplied
 * store, including when two views show the same sequence. */
export function bindTimelineAgentHandler(
  sequenceId: string,
  doc: TimelineStoreApi,
  handler: TimelineAgentHandler
): () => void {
  const editors = mounted.get(sequenceId) ?? new Set<TimelineAgentHandler>();
  editors.add(handler);
  mounted.set(sequenceId, editors);
  byEditor.set(doc, handler);
  handlers.set(sequenceId, handler);
  return () => {
    if (!editors.delete(handler)) {
      return;
    }
    if (!editors.size) {
      mounted.delete(sequenceId);
    }
    if (byEditor.get(doc) === handler) {
      byEditor.delete(doc);
    }
    if (handlers.get(sequenceId) === handler) {
      handlers.set(sequenceId, Array.from(editors).at(-1) ?? null);
    }
  };
}

/**
 * Register (or clear, with null) the handler for one open sequence. Every
 * mounted {@link TimelineEditor} registers under its own sequence id, so the
 * ui_timeline_* tools address any open sequence explicitly — focus does not
 * enter into it.
 */
export function setTimelineAgentHandler(
  sequenceId: string,
  next: TimelineAgentHandler | null
): void {
  if (next) handlers.set(sequenceId, next);
  else handlers.set(sequenceId, null);
}

export function hasTimelineAgentHandler(sequenceId: string): boolean {
  return handlers.has(sequenceId);
}

export function getTimelineAgentHandler(
  target: string | TimelineStoreApi
): TimelineAgentHandler {
  if (typeof target !== "string") {
    const bound = byEditor.get(target);
    if (!bound) {
      throw new Error("This timeline is not open in the editor.");
    }
    return bound;
  }
  const sequenceId = target;
  const handler = handlers.get(sequenceId);
  if (!handler) {
    const open = listOpenTimelineSequenceIds();
    throw new Error(
      `No timeline sequence "${sequenceId}" is open. ` +
        (open.length > 0
          ? `Open sequences: ${open.join(", ")}. `
          : "No timeline sequences are currently open. ") +
        "Not open in the editor. Use edit_timeline to edit it, or ui_open_document to show it to the user."
    );
  }
  return handler;
}

/** Ids of every sequence currently open in a timeline editor. */
export function listOpenTimelineSequenceIds(): string[] {
  return [...handlers.keys()];
}

export const whenTimelineAgentReady = (
  id: string,
  signal: AbortSignal
): Promise<boolean> => handlers.whenReady(id, () => true, signal);
