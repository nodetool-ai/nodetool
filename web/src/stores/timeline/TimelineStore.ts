import {
  assertTimelineColorSpaceSupported,
  automationModeOf
} from "@nodetool-ai/timeline";
import { DEFAULT_TIMELINE_INSTRUMENT } from "./instrumentPresets";
/**
 * TimelineStore
 *
 * Central Zustand store (with temporal undo/redo middleware) for the timeline sequence document.
 * Mirrors NodeStore's undo/redo wiring (temporal middleware, partialize).
 *
 * Responsibilities:
 *   - Holds an in-memory copy of the TimelineSequence document
 *     (tracks + clips + markers).
 *   - Exposes pure-reducer actions: move, trim, split, duplicate, delete,
 *     addTrack, insertTrack, duplicateTrack, removeTrack, reorderTracks,
 *     setTrackHeight.
 *   - Undo granularity: the temporal `equality` option dedupes no-op sets so
 *     guard-returns never create history entries, and drag handlers (e.g. in
 *     Clip.tsx) call the temporal middleware's `pause()` / `resume()` from the outside so each
 *     drag gesture collapses into a single undo entry.
 *
 * Usage:
 *   // Subscribe to a single clip's geometry only:
 *   const clip = useTimelineStore(state =>
 *     state.clips.find(c => c.id === clipId)
 *   );
 *
 *   // Mutations:
 *   const moveClip = useTimelineStore(state => state.moveClip);
 */

import { create } from "zustand";
import { temporal } from "../temporal";
import type { TemporalState } from "../temporal";
import {
  activeLoopMs,
  clipFitsTrack,
  unrollLoopedClip,
  unrollLoopedClips,
  isGroupClip,
  groupDescendantIds,
  moveGroup,
  moveUnitIds,
  splitClip,
  splitClipMediaTracks,
  rateStretchClips,
  slideClips,
  retimeCaption,
  trimClip,
  rippleTrim,
  rollEdit,
  findRollNeighbour,
  rippleDelete,
  planShift,
  closeGap,
  resolveDrop,
  applyTransitionAtCut,
  removeTransitionAtCut,
  applyAudioCrossfades,
  canClipFade,
  DEFAULT_CLIP_FADE_MS,
  DEFAULT_TRANSITION_MS,
  setKeyframe,
  removeKeyframe,
  trimGroup,
  ungroup,
  snap,
  makeTrack,
  makeClip,
  makeMarker,
  makeTrackEffect,
  createTimeOrderedUuid,
  createMidiNote,
  hasTimeRemap,
  isHoldRemap,
  MIDI_MAX_NOTES_PER_CLIP,
  validateControllerLanes,
  validateNotes,
  quantizeNotes,
  msToTicks,
  QUANTIZE_DIVISIONS,
  rescaleClipsForTempo,
  DEFAULT_TEMPO,
  resolveTempo,
  scaleVelocity,
  sortNotes,
  sortChords,
  stableSerialize,
  transposeNotes,
  clearGeneratedMatte as clearMatteOnClip,
  selectGeneratedMatteVersion as selectMatteVersionOnClip,
  findBakedAnimationIndex,
  AUDIO_BAKED_ANIMATION_KIND,
  applyTakeToClip,
  applyShotTakeToClip,
  clipsFollowingShot,
  selectTake,
  sourceRate,
  renameTake as renameTakeOnClip,
  deleteTake as deleteTakeOnClip,
  addReframeKeyframe as addReframeKeyframeOnClip,
  clearReframe as clearReframeOnClip,
  joinParamCurves,
  paramCurvesForEffects
} from "@nodetool-ai/timeline";
import type {
  AnimatedProperty,
  DropMode,
  QuantizeOptions,
  ShotTakeMedia,
  TransitionGrowthOptions
} from "@nodetool-ai/timeline";
import type {
  TimelineSequence,
  TimelineTrack,
  TimelineTrackFolder,
  TimelineClip,
  TimelineMarker,
  TrackEffect,
  ClipBindingKind,
  ClipAnimation,
  ClipGeneratedMatte,
  AutomationLane,
  AutomationMode,
  MidiInstrument,
  MidiControllerLane,
  MidiNote,
  TimelineChord,
  ClipHarmony,
  TimelineMusic,
  TimelineTempo,
  TimelineMasterChannel,
  TranscriptLine,
  TimelineBeat,
  TimelineSetup,
  MediaTrack,
  ReframeMode
} from "@nodetool-ai/timeline";
import type { Asset } from "../ApiTypes";
import { assetToClip } from "../../components/timeline/dnd/assetToClipAdapter";
import { useLastModelStore, modelKindForBinding } from "../lastModelStore";
import { trpcClient } from "../../trpc/client";
import { buildTimelineDocumentPayload } from "../../hooks/timeline/timelineDocumentPayload";
import { saveTimelineThroughEditor } from "./timelineSaveRegistry";
import {
  bakeAudioAnimation as postAudioAnimationBake,
  type BakeAudioAnimationBody,
  type BakeAudioAnimationResult
} from "../../utils/timelineAudioBake";
import {
  isolateSubject as postIsolateSubject,
  type IsolateSubjectBody,
  type IsolateSubjectResult
} from "../../utils/timelineIsolateSubject";
import { useNotificationStore } from "../NotificationStore";
import { cloneClips, cloneClipsToTrack } from "./clipboardOps";
import { attributePatch, type PasteAttributeGroup } from "./pasteAttributes";
import { getKnownSourceDurationMs } from "../../components/timeline/Tracks/useClipSourceDuration";
import {
  migrateTranscriptToClips,
  reflowGenerated,
  isTranscriptClip
} from "./transcriptOps";
import {
  adoptGeneratedClipField,
  mergeTimelineDocuments,
  timelineConflictKey,
  type GeneratedClipField,
  type TimelineMergeDoc
} from "./merge";
import { reportDocumentConflicts } from "../documentConflictReporter";
import { normalizeClipAssetRefs } from "./clipAssetRefs";
import { editingInstanceFor } from "../../lib/editingInstance";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type DocumentCheckpointOutcome,
  type DocumentHistorySummary,
  type DocumentOp,
  type TimelineDocumentDelta,
  type TimelineOperation
} from "@nodetool-ai/protocol";
import type { OptimisticApplyResult } from "@nodetool-ai/document-services/optimistic";
import {
  applyTimelineDeltaToState,
  liveDocumentToTimelineStatePatch,
  type TimelineLiveDocument,
  type TimelineLiveOpOptions,
  type TimelineLiveSession
} from "./timelineLiveSession";

// ── Snap threshold ─────────────────────────────────────────────────────────

const SNAP_THRESHOLD_PX = 8;

// ── Generated matte ────────────────────────────────────────────────────────

/** How long between polls of a running isolate-subject generation. */
const MATTE_POLL_INTERVAL_MS = 3_000;
/** How long to wait for one before leaving the clip as the server has it. */
const MATTE_POLL_TIMEOUT_MS = 10 * 60_000;

/**
 * What {@link TimelineStoreState.isolateSubject} runs with: the provider and
 * model that cut the matte, plus the two timings the poll uses (named so a test does not have to
 * wait out a real interval).
 */
export interface IsolateSubjectOptions extends Omit<
  IsolateSubjectBody,
  "clip_id"
> {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What a generating action adds to the route's own answer when the draft
 * refused the result: it is waiting in the conflict banner, not on the clip,
 * so the caller must not report the run as landed.
 */
export interface PendingUserResolution {
  /** True when the generated value needs the user to accept or discard it. */
  pendingUserResolution?: boolean;
}

/** The `generatedMatte` an isolate-subject run cuts onto one clip. */
const GENERATED_MATTE_FIELD: GeneratedClipField<TimelineClip> = {
  valueOf: (clip) => clip.generatedMatte,
  overlay: (target, source) => {
    const next: TimelineClip = {
      ...target,
      generatedMatte: source.generatedMatte
    };
    if (next.generatedMatte === undefined) delete next.generatedMatte;
    return next;
  }
};

/**
 * The one animation an audio bake owns on a clip.
 *
 * `animationId` is the id the route reports for the curve THIS bake wrote. An
 * append (`replace: false`) beside an earlier bake of the same property needs
 * it: the property selector returns the FIRST bake driving `property`, which
 * in append mode is the curve the bake left alone, so the pass would read the
 * same animation on base, draft and server and decide nothing was generated.
 * Without an id — an older server that reports none — it falls back to that
 * property selector: the curve an earlier bake of the same kind left driving
 * `property`.
 *
 * Every other animation on the clip — a hand-tuned curve, a bake of another
 * property — belongs to whoever wrote it and is carried through untouched.
 */
export const bakedAudioAnimationField = (
  property: string,
  animationId?: string
): GeneratedClipField<TimelineClip> => {
  const indexIn = (clip: TimelineClip): number => {
    if (animationId === undefined) {
      return findBakedAnimationIndex(
        clip.animations,
        AUDIO_BAKED_ANIMATION_KIND,
        property
      );
    }
    return (clip.animations ?? []).findIndex(
      (animation) => animation.id === animationId
    );
  };
  return {
    valueOf: (clip) => {
      const index = indexIn(clip);
      return index < 0 ? undefined : clip.animations?.[index];
    },
    overlay: (target, source) => {
      const sourceIndex = indexIn(source);
      const generated = source.animations?.[sourceIndex];
      const animations = [...(target.animations ?? [])];
      const targetIndex = indexIn(target);
      if (generated === undefined) {
        if (targetIndex < 0) return target;
        animations.splice(targetIndex, 1);
      } else if (targetIndex < 0) {
        animations.push(generated);
      } else {
        animations[targetIndex] = generated;
      }
      return { ...target, animations };
    }
  };
};

// ── State interface ────────────────────────────────────────────────────────

/** What {@link TimelineStoreState.addMarker} places. */
export interface TimelineMarkerInput {
  timeMs: number;
  label?: string;
  color?: string;
  note?: string;
  /** Length of a range marker. Absent or 0 places a point marker. */
  durationMs?: number;
}

export interface TimelineStoreState {
  // ── Document ─────────────────────────────────────────────────────────────
  sequenceId: string | null;
  /** Latest server-side `updatedAt` for the loaded sequence; used as the
   * `baseUpdatedAt` optimistic-concurrency token by autosave. */
  baseUpdatedAt: string | null;
  fps: number;
  /** Sequence width in pixels (project resolution). */
  width: number;
  /** Sequence height in pixels (project resolution). */
  height: number;
  durationMs: number;
  tracks: TimelineTrack[];
  trackFolders: TimelineTrackFolder[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  mediaTracks: MediaTrack[];
  /** Studio transcript lines (document state, persisted + undo-able). */
  transcript: TranscriptLine[];
  /**
   * Whether the script feature (transcript lane + transcript panel) is shown.
   * Single source of truth, always a definite boolean post-normalization.
   */
  scriptEnabled: boolean;
  /**
   * The document's constant tempo. Absent means `DEFAULT_TEMPO` (120 BPM,
   * 4/4, beat one at 0) — `resolveTempo` is the one place that decides, so a
   * document written before midi existed reads the same everywhere.
   */
  tempo?: TimelineTempo;
  /**
   * The music-project marker (CE7 reads `autoCrossfadeMs`). Loaded and saved
   * with the document; it has no editor and no undo entry.
   */
  music?: TimelineMusic;
  /** The master channel. Absent means 0 dB with no effects. */
  master?: TimelineMasterChannel;
  storyboardMaterializations?: TimelineSequence["storyboardMaterializations"];
  camera2d?: TimelineSequence["camera2d"];
  setCamera2D: (camera: TimelineSequence["camera2d"]) => void;
  /**
   * Guided video-flow state (PRD § 8.5). Null on every sequence not built
   * through the flow, which is what makes those open straight in the editor.
   * Document state — it is persisted with the document — but deliberately
   * outside the undo partialize: Ctrl+Z belongs to the cut, not to the wizard.
   */
  setup: TimelineSetup | null;
  /**
   * Linked selection: a clip's linked siblings (a video and its extracted
   * audio) move and trim with it. Editor state, not part of the document.
   */
  linkedSelection: boolean;
  /**
   * Track targeting, Premiere's V1/A1 toggles: the edits at the playhead,
   * the source edits and paste act on targeted tracks only. Every track is
   * targeted until switched off, so this holds the exceptions. Editor state.
   */
  untargetedTrackIds: ReadonlySet<string>;
  /**
   * Tracks with sync lock off. A ripple on another track leaves their clips
   * where they are. Editor state.
   */
  syncLockOffTrackIds: ReadonlySet<string>;
  /**
   * The document as the editor last read or wrote it — the merge base for an
   * external change into a dirty draft. Refreshed by `loadSequence` and by
   * `setBaseUpdatedAt` (which only autosave calls after a landed write).
   */
  syncedDocument: {
    tracks: TimelineTrack[];
    trackFolders: TimelineTrackFolder[];
    clips: TimelineClip[];
    markers: TimelineMarker[];
    mediaTracks: MediaTrack[];
    transcript: TranscriptLine[];
    scriptEnabled: boolean;
    fps: number;
    width: number;
    height: number;
    storyboardMaterializations?: TimelineSequence["storyboardMaterializations"];
    camera2d?: TimelineSequence["camera2d"];
    tempo?: TimelineTempo;
    master?: TimelineMasterChannel;
    setup?: TimelineSetup | null;
    music?: TimelineMusic;
  } | null;

  // ── Initialisation ───────────────────────────────────────────────────────

  /** Load a full sequence document into the store (replaces all state). */
  loadSequence: (seq: TimelineSequence) => void;
  /**
   * Apply a document merged with an external change. Callers pause the
   * temporal middleware around it so no undo entry is recorded (ADR 0001).
   * Clips are reflowed and `durationMs` recomputed after the patch.
   */
  applyExternalMerge: (patch: {
    music?: TimelineMusic;
    tempo?: TimelineTempo;
    master?: TimelineMasterChannel;
    setup?: TimelineSetup | null;
    tracks?: TimelineTrack[];
    trackFolders?: TimelineTrackFolder[];
    clips?: TimelineClip[];
    markers?: TimelineMarker[];
    mediaTracks?: MediaTrack[];
    transcript?: TranscriptLine[];
    scriptEnabled?: boolean;
    fps?: number;
    width?: number;
    height?: number;
    storyboardMaterializations?: TimelineSequence["storyboardMaterializations"];
    camera2d?: TimelineSequence["camera2d"];
  }) => void;
  /**
   * Write back the document `applyTimelineOp` returned, in one `set` so one
   * agent tool call is one undo entry. Clips are reflowed and `durationMs`
   * recomputed, as `applyExternalMerge` does. Track edits pass `preserveTiming`
   * to keep voiceover placement unchanged.
   */
  applyAgentEdit: (
    next: {
      tracks: TimelineTrack[];
      trackFolders?: TimelineTrackFolder[];
      clips: TimelineClip[];
      markers: TimelineMarker[];
      mediaTracks: MediaTrack[];
      storyboardMaterializations?: TimelineSequence["storyboardMaterializations"];
      tempo?: TimelineTempo;
      music?: TimelineMusic;
      master?: TimelineMasterChannel;
      setup?: TimelineSetup | null;
      transcript?: TimelineSequence["transcript"];
      scriptEnabled?: boolean;
      camera2d?: TimelineSequence["camera2d"];
    },
    options?: { preserveTiming: boolean }
  ) => void;
  /** Reset the store to an empty document. */
  reset: () => void;
  /**
   * Roll `baseUpdatedAt` forward after a successful server save, snapshotting
   * the current document as the next merge base — or an explicit server
   * snapshot when the caller has one (an external merge must record what the
   * server holds, never the dirty draft it produced).
   */
  setBaseUpdatedAt: (
    updatedAt: string,
    synced?: NonNullable<TimelineStoreState["syncedDocument"]> | null
  ) => void;
  /** Show or hide the script feature (non-destructive; does not touch clips). */
  setScriptEnabled: (enabled: boolean) => void;
  /**
   * Write the guided flow's state. Fields you pass replace what is stored;
   * the rest is left alone. The first write on a sequence with no setup starts
   * one at stage `idea` with an empty brief.
   */
  setSetup: (
    patch: Partial<
      Pick<
        TimelineSetup,
        | "stage"
        | "brief"
        | "format"
        | "beats"
        | "voiceover"
        | "directorModel"
        | "creative_context"
        | "production_review_fingerprint"
        | "generation_settings"
        | "prepared_generation"
      >
    >
  ) => void;
  /**
   * Change one beat of the plan. Undefined fields are left alone; an explicit
   * `null` transition clears it. A beat id that is not in the plan is a no-op.
   */
  updateBeat: (
    beatId: string,
    patch: Partial<Omit<TimelineBeat, "id">> & { transition?: string | null }
  ) => void;
  /**
   * Drop one beat from the plan. The review tells a creator to remove a beat
   * that does not earn its length, so there is an operation that does it. A
   * beat id that is not in the plan is a no-op.
   */
  removeBeat: (beatId: string) => void;
  setLinkedSelection: (on: boolean) => void;
  setTrackTargeted: (trackId: string, targeted: boolean) => void;
  setTrackSyncLocked: (trackId: string, syncLocked: boolean) => void;

  /**
   * Patch the project settings — canvas resolution (`width`/`height`) and frame
   * rate (`fps`). These drive the preview compositor's reference size and the
   * export render dimensions/frame stepping. Persisted via the
   * `timeline.update` top-level fields (not the document), so they are not part
   * of the undo history. A patch that changes nothing is a no-op.
   */
  setProjectSettings: (patch: {
    fps?: number;
    width?: number;
    height?: number;
  }) => void;

  // ── Track mutations ──────────────────────────────────────────────────────

  addTrack: (type: TimelineTrack["type"], name?: string) => void;
  addTrackFolder: (name?: string) => string;
  createTrackFolderForTrack: (trackId: string) => string | null;
  renameTrackFolder: (folderId: string, name: string) => void;
  removeTrackFolder: (folderId: string) => void;
  setTrackFolder: (trackId: string, folderId: string | null) => void;
  /**
   * Insert a new track at `atIndex` (clamped to 0..tracks.length) and
   * renumber `index` on every track. Returns the new track id.
   */
  insertTrack: (
    type: TimelineTrack["type"],
    atIndex: number,
    name?: string
  ) => string;
  /**
   * Copy a track (fresh id, "<name> copy", same settings, effects re-id'd)
   * right after the source, with every clip on it copied under fresh ids.
   * Returns the new track id, or null when `trackId` is unknown.
   */
  duplicateTrack: (trackId: string) => string | null;
  /**
   * Remove a track and every clip on it. Refused (returns false) when the
   * track is locked or any clip on it belongs to a locked edit unit. Partners,
   * children and media-track bindings of the removed clips are released, and
   * the remaining tracks are re-indexed.
   */
  removeTrack: (trackId: string) => boolean;
  /** Reorder tracks by supplying the new ordered array of track IDs. */
  reorderTracks: (orderedIds: string[]) => void;
  setTrackHeight: (trackId: string, heightPx: number) => void;
  setTrackVisible: (trackId: string, visible: boolean) => void;
  setTrackLocked: (trackId: string, locked: boolean) => void;
  setTrackMuted: (trackId: string, muted: boolean) => void;
  setTrackSolo: (trackId: string, solo: boolean) => void;
  setTrackName: (trackId: string, name: string) => void;

  // ── Track DSP effects ────────────────────────────────────────────────────

  /**
   * Append an effect to the track's DSP chain: a new one of `type` with its
   * defaults, or the given effect as is.
   */
  addTrackEffect: (
    trackId: string,
    effect: TrackEffect["type"] | TrackEffect
  ) => void;
  /** Patch a single effect by id. Type-narrowed at the call site. */
  updateTrackEffect: (
    trackId: string,
    effectId: string,
    patch: Partial<TrackEffect>
  ) => void;
  /** Remove an effect from the track's chain. */
  removeTrackEffect: (trackId: string, effectId: string) => void;
  /** Move an effect within the chain (oldIndex → newIndex). */
  moveTrackEffect: (
    trackId: string,
    oldIndex: number,
    newIndex: number
  ) => void;

  // ── Mixer ────────────────────────────────────────────────────────────────

  /** Set an audio or midi track's fader, clamped to -120..24 dB. */
  setTrackVolume: (trackId: string, db: number) => void;
  /** Set a track's stereo position, clamped to -1 (left)..1 (right). */
  setTrackPan: (trackId: string, pan: number) => void;
  /** Set the master fader, clamped to -120..24 dB. */
  setMasterVolume: (db: number) => void;
  /** Set the master stereo balance, clamped to -1 (left)..1 (right). */
  setMasterPan: (pan: number) => void;
  /**
   * Append an effect to the master chain: a new one of `type` with its
   * defaults, or the given effect as is.
   */
  addMasterEffect: (effect: TrackEffect["type"] | TrackEffect) => void;
  updateMasterEffect: (effectId: string, patch: Partial<TrackEffect>) => void;
  removeMasterEffect: (effectId: string) => void;
  moveMasterEffect: (oldIndex: number, newIndex: number) => void;

  // ── MIDI ─────────────────────────────────────────────────────────────────

  /**
   * Set the document tempo and rescale the midi clips for it (through
   * `rescaleClipsForTempo`, from the tempo the document is currently read at).
   * Clips that are not midi keep their position: milliseconds are the master
   * clock and a picture cut is where the editor put it. One undo entry.
   */
  setTempo: (tempo: TimelineTempo) => void;
  /**
   * Set the tempo "Detect beats" measured and add its bar markers, as one undo
   * entry. A bar that already has a marker at that time keeps it alone.
   */
  applyDetectedBeats: (
    tempo: TimelineTempo,
    barTimesMs: readonly number[]
  ) => void;
  /** Set the synth a midi track plays. Every clip on the track uses it. */
  setTrackInstrument: (trackId: string, instrument: MidiInstrument) => void;
  /**
   * Replace a track's automation lanes. One undo entry; a locked track keeps
   * its lanes. An empty list removes the field.
   */
  setTrackAutomation: (trackId: string, automation: AutomationLane[]) => void;
  /** Set a track's automation mode. One undo entry; `read` clears the field. */
  setTrackAutomationMode: (trackId: string, mode: AutomationMode) => void;
  /** Replace a chord track's chord regions (sorted by onset). */
  setTrackChords: (trackId: string, chords: TimelineChord[]) => void;
  /** Set or clear (`undefined`) a midi clip's arp, comp and scale settings. */
  setClipHarmony: (clipId: string, harmony: ClipHarmony | undefined) => void;
  /**
   * Place a midi clip and return its id. The notes ride inside the clip in
   * ticks from its content start; ids and velocities are filled in by
   * `createMidiNote`.
   */
  addMidiClip: (opts: {
    trackId: string;
    startMs: number;
    durationMs: number;
    name?: string;
    notes?: Array<
      Pick<MidiNote, "pitch" | "startTick" | "durationTick"> & Partial<MidiNote>
    >;
  }) => string;
  /** Replace a midi clip's whole note list. */
  setClipNotes: (
    clipId: string,
    notes: Array<
      Pick<MidiNote, "pitch" | "startTick" | "durationTick"> & Partial<MidiNote>
    >
  ) => void;
  /**
   * Replace a midi clip's controller lanes. Lanes are checked with
   * `validateControllerLanes`: an invalid list is refused with a notice and
   * nothing is written. One undo entry, like `setClipNotes`.
   */
  setClipControllers: (clipId: string, lanes: MidiControllerLane[]) => void;
  /**
   * Move every note in a midi clip by whole semitones, clamped to the 0..127
   * MIDI range. Ids survive, so the selection still points at the same notes.
   * One undo entry; a non-midi clip and a zero shift are both no-ops.
   */
  transposeClip: (clipId: string, semitones: number) => void;
  /**
   * Set or clear a midi clip's non-destructive region parameters (CE6, D53).
   * Null or zero clears a field. The stored notes stay as written.
   */
  setMidiRegionParams: (
    clipId: string,
    patch: {
      transpose?: number | null;
      velocityOffset?: number | null;
      quantize?: TimelineClip["quantize"] | null;
    }
  ) => void;
  /**
   * Snap a midi clip's onsets — and, with `target: "start_and_length"`, its
   * held lengths — to a note grid anchored at `tempo.offsetMs`, the grid the
   * piano roll draws. One undo entry.
   */
  quantizeClip: (clipId: string, options: QuantizeOptions) => void;
  /**
   * Scale how hard every note in a midi clip is struck, clamped to 1..127.
   * One undo entry.
   */
  scaleClipVelocity: (clipId: string, factor: number) => void;

  // ── Clip mutations ───────────────────────────────────────────────────────

  /**
   * Move one clip by `deltaMs` and optionally reassign to a different track.
   * Snap candidates are computed from all clip boundaries + playhead + 1-s ticks.
   */
  moveClip: (
    clipId: string,
    deltaMs: number,
    toTrackId?: string,
    snapCandidates?: number[],
    msPerPx?: number,
    disableSnap?: boolean
  ) => void;

  /**
   * Move all currently-selected clips together by `deltaMs`.
   * Individual clips are snapped independently; toTrackId only applies to the
   * primary (pointer) clip — others maintain relative track positions.
   */
  moveSelectedClips: (
    primaryClipId: string,
    selectedIds: Set<string>,
    deltaMs: number,
    toTrackId?: string,
    snapCandidates?: number[],
    msPerPx?: number,
    disableSnap?: boolean
  ) => void;

  /**
   * Trim the start or end of a clip.
   * Throws (and no-ops) if the result would produce a non-positive duration.
   */
  trimClipStart: (clipId: string, deltaMs: number) => void;
  trimClipEnd: (
    clipId: string,
    deltaMs: number,
    maxSourceDurationMs?: number
  ) => void;

  /**
   * Region loop (CE3): extend a midi or audio clip to end at `endMs` and
   * repeat its window until then. The window is the clip's current loop
   * length, or its whole length when it does not loop yet. An end at or
   * before the window's end removes the loop. A drag passes `windowMs`, the
   * window it started with, so shrinking and growing again keeps it. Invalid
   * input no-ops.
   */
  loopClipToEnd: (clipId: string, endMs: number, windowMs?: number) => void;

  /**
   * Trim an edge and ripple: every clip on an unlocked track that started at
   * or after the clip's old end moves by the change in duration. Same delta
   * convention as trimClipStart/trimClipEnd. A start-edge ripple keeps the
   * clip parked at its startMs. Invalid trims no-op.
   */
  rippleTrimClipStart: (clipId: string, deltaMs: number) => void;
  rippleTrimClipEnd: (
    clipId: string,
    deltaMs: number,
    maxSourceDurationMs?: number
  ) => void;

  /**
   * Roll the cut on one edge of a clip: the neighbour across the cut gives up
   * what this clip gains. Positive delta moves the cut later. No-ops when the
   * edge has no neighbour or either side runs out of source.
   */
  rollClipEdge: (
    clipId: string,
    edge: "start" | "end",
    deltaMs: number,
    /**
     * Source length of the clip left of the cut, whose end grows when the
     * cut rolls later: `clipId` for "end", its neighbour for "start".
     */
    sourceDurationMs?: number
  ) => void;

  /** Delete the selection and close the time it covered on unlocked tracks. */
  rippleDeleteSelected: (selectedIds: Set<string>) => void;

  /**
   * Remove the span [startMs, endMs) from every targeted track: clips across
   * either edge are cut there and the pieces inside are deleted. Premiere's
   * Lift leaves the gap (`ripple` false); Extract closes it, pulling every
   * later clip on a sync-locked track left by the span (`ripple` true).
   * Linked partners are cut with their clip. One undo entry.
   */
  removeRange: (startMs: number, endMs: number, ripple: boolean) => void;

  /**
   * Cut every clip that crosses any of `atMs`, linked partners included, in
   * one write and so one undo entry. A locked clip, or one that cannot be cut,
   * stays whole.
   */
  splitClipsAtTimes: (atMs: number[]) => {
    skipped: Array<{ id: string; name: string }>;
  };

  /** Close the empty stretch on `trackId` containing `timeMs`. */
  closeGapAt: (trackId: string, timeMs: number) => void;

  /**
   * Settle a finished drop: overwrite what the moved clips cover, insert and
   * push everything right, or leave the overlap for the renderer.
   */
  resolveDrop: (movedIds: ReadonlySet<string>, mode: DropMode) => void;

  /**
   * Transient drag preview helpers (never committed to live session or undo
   * stack until `commitClipDragPreview` runs on pointer-up).
   */
  updateClipDragPreview: (
    primaryClipId: string,
    selectedIds: ReadonlySet<string>,
    deltaMs: number,
    toTrackId?: string,
    copiedClips?: readonly TimelineClip[]
  ) => void;
  commitClipDragPreview: (
    primaryClipId: string,
    selectedIds: ReadonlySet<string>,
    deltaMs: number,
    toTrackId: string | undefined,
    dropMode: DropMode,
    copiedClips?: readonly TimelineClip[]
  ) => void;
  cancelClipDragPreview: () => void;

  /**
   * Cross-fade into each clip: its abutting predecessor is extended under it
   * by the transition length so the dissolve has two pictures. A clip that
   * already carries a transition keeps its type. One undo step.
   */
  applyDefaultTransition: (
    clipIds: ReadonlySet<string>,
    durationMs?: number
  ) => void;
  /** Ramps both ends of every audible clip in `clipIds` in and out. */
  applyFades: (clipIds: ReadonlySet<string>, durationMs?: number) => void;
  /** Remove both fades from the unlocked clips among `clipIds`. */
  clearFades: (clipIds: ReadonlySet<string>) => void;
  /**
   * Premiere's default audio transition: a constant power cross-fade at each
   * edit of the unlocked audio clips among `clipIds`. See
   * `applyAudioCrossfades`. One undo step.
   */
  applyDefaultAudioTransition: (
    clipIds: ReadonlySet<string>,
    durationMs?: number
  ) => void;
  /**
   * Premiere's Audio Gain (G): set each audible clip's volume to `db`
   * (`mode: "set"`) or move it by `db` (`mode: "adjust"`), clamped to the
   * fader range. Locked clips keep theirs. One undo step.
   */
  setClipsGain: (
    clipIds: ReadonlySet<string>,
    db: number,
    mode: "set" | "adjust"
  ) => void;
  /**
   * Paste Attributes: give the unlocked clips among `clipIds` the chosen
   * groups of `source`'s settings (see `pasteAttributes.ts`). Speed is not a
   * field patch: the caller runs `setClipSpeed` for it. One undo step.
   */
  pasteClipAttributes: (
    clipIds: ReadonlySet<string>,
    source: TimelineClip,
    groups: ReadonlySet<PasteAttributeGroup>
  ) => void;
  /** Resize a clip's incoming transition, growing the predecessor as needed. */
  setTransitionDuration: (clipId: string, durationMs: number) => void;
  removeTransition: (clipId: string) => void;

  /** Keyframe `property` at a clip-relative time (see `keyframes.ts`). */
  setClipKeyframe: (
    clipId: string,
    property: AnimatedProperty,
    atMs: number,
    value: number
  ) => void;
  removeClipKeyframe: (
    clipId: string,
    property: AnimatedProperty,
    atMs: number
  ) => void;
  /**
   * One keyframe edit as one undo step: `edit` returns the patch to apply
   * (new `animations`, and the authored value it bakes into, such as
   * `transform` when a stopwatch turns off), or null to leave the clip alone.
   * Refused on a locked clip, like the single-keyframe actions.
   */
  editClipKeyframes: (
    clipId: string,
    edit: (clip: TimelineClip) => Partial<TimelineClip> | null
  ) => void;

  /**
   * Add the marked range of an asset as a clip (three-point editing from the
   * source viewer). Returns the new clip's id.
   */
  addSourceRange: (
    asset: Asset,
    trackId: string,
    startMs: number,
    inMs: number,
    outMs: number
  ) => string;

  /** Split the clip at the given time. The clip must contain that time. */
  splitClipAtTime: (
    clipId: string,
    atMs: number,
    /** A midi note crossing the cut: end it at the cut (default) or also continue it on the right. */
    crossing?: "shorten" | "split"
  ) => void;

  /**
   * Split all selected clips at the current playhead (passed as argument).
   * Returns the ids of the right halves on the tracks of the selected clips,
   * so the caller can keep a selection: both halves get new ids, which drops
   * the old selection, and an empty selection means every clip on
   * `trackIds` (every track when omitted).
   */
  splitSelectedAtPlayhead: (
    currentTimeMs: number,
    selectedIds: Set<string>,
    trackIds?: ReadonlySet<string>
  ) => string[];

  /**
   * Duplicate selected clips. Each duplicate is placed immediately after its
   * source clip (startMs = source.startMs + source.durationMs + offsetMs).
   * Default `offsetMs` of 0 means "right after"; pass a positive value to add
   * a gap between source and duplicate.
   *
   * Returns the IDs of the newly created clips so callers can update selection.
   */
  duplicateSelected: (
    selectedIds: Set<string>,
    offsetMs?: number,
    /** Copies, 1..64. Each starts where the previous copy ends (D51). */
    count?: number
  ) => string[];

  /** Delete selected clips. */
  deleteSelected: (selectedIds: Set<string>) => void;

  /** Delete a single clip by ID. Pass `{ linked: false }` to delete only that clip and unlink survivors. */
  deleteClip: (clipId: string, options?: { linked?: boolean }) => void;

  /** Ungroup one or more group clips, releasing descendants without deleting them. */
  ungroupClips: (groupIds: Iterable<string>) => boolean;

  /** Add a pre-built clip object directly (used by NOD-304 import). */
  addClip: (clip: TimelineClip) => void;

  /** Add several pre-built clips in one update (one undo entry) — paste. */
  addClips: (clips: TimelineClip[]) => void;

  /**
   * Return the id of an audio track to drop an audio clip onto, creating one
   * named "Audio" (appended after existing tracks) when needed.
   *
   * Without `range`, returns the first audio track (or creates one).
   *
   * With `range` ([startMs, startMs+durationMs)), returns the first audio track
   * that is free across that span; if every audio track already has a clip
   * overlapping it (or none exist), a fresh audio track is created so the new
   * clip never overlaps an existing one.
   */
  getOrCreateAudioTrack: (range?: {
    startMs: number;
    durationMs: number;
  }) => string;

  /**
   * Remove the `linkId` from every clip in the acted clip's link group,
   * detaching them so they edit independently. No-op if the clip is unlinked.
   */
  unlinkClip: (clipId: string) => void;

  /**
   * Link the clips in `clipIds` into one new link group, so they select,
   * move and trim together (Premiere's Link). Locked clips and groups are
   * left out; fewer than two clips is a no-op. A former group left with one
   * member drops its link.
   */
  linkClips: (clipIds: ReadonlySet<string>) => void;

  /**
   * Create an imported clip from an Asset and insert it into the store.
   * The clip geometry is derived from the asset's content type and duration.
   * Use this action to add clips created by asset drag-and-drop.
   */
  addImportedClip: (asset: Asset, trackId: string, startMs: number) => string;

  /** Update an arbitrary subset of fields on a clip. */
  patchClip: (clipId: string, patch: Partial<TimelineClip>) => void;

  /**
   * Set a clip's playback speed, and its linked partners' with linked
   * selection on. The source window stays put: the duration scales by
   * old rate / new rate. A clip that would grow into the next clip on its
   * track is capped there and its out point pulled in to match, by the same
   * amount for every partner so the link stays in sync. Refused for a locked
   * edit unit. With `ripple` (Premiere's "Ripple edit, shifting trailing
   * clips") later clips on sync-locked tracks move by the change in length
   * instead, so nothing is capped. One undo entry.
   */
  setClipSpeed: (
    clipId: string,
    speedMultiplier: number,
    options?: { ripple?: boolean }
  ) => void;

  /**
   * Rate stretch (Premiere's R tool): give a clip a new length by changing
   * its speed, keeping its source window and the opposite edge. Linked
   * partners stretch with it under linked selection. Refused for a locked
   * edit unit. See `rateStretchClips`.
   */
  rateStretchClip: (
    clipId: string,
    edge: "start" | "end",
    durationMs: number
  ) => void;

  /**
   * Slide (Premiere's U tool): move a clip and its linked partners by
   * `deltaMs` with their source unchanged, trimming the clips against them
   * so the cuts on both sides move together. Clamped to what the neighbours
   * allow. Refused when the clip or a neighbour is locked. See `slideClips`.
   */
  slideClip: (
    clipId: string,
    deltaMs: number,
    sourceDurationMsFor?: (clip: TimelineClip) => number | undefined
  ) => void;

  /**
   * Wrap clips in a new group clip (D4) spanning them, placed on the topmost
   * member's track. Members in a locked edit unit are left out. Returns the
   * group id, or null when fewer than two members remain. One undo entry.
   */
  groupClips: (clipIds: ReadonlySet<string>) => string | null;

  /** Replace a clip's motion-design animations. One patch per call so undo
   *  granularity stays per-edit. */
  setClipAnimations: (clipId: string, animations: ClipAnimation[]) => void;

  /**
   * Drive a clip's motion from an audio clip. The measuring and the write both
   * happen on the server, which reads the STORED document — so this saves the
   * open document first, posts the bake, and takes back the document the
   * server wrote in one `applyAgentEdit`, i.e. one undo entry. What comes back
   * is merged against the document that was saved, so an edit made while the
   * bake ran survives instead of being overwritten by the server's copy.
   *
   * A draft that edited or deleted this same baked curve while the bake ran
   * contests it: the draft stands, the server's clip goes to the conflict
   * banner, and the answer carries `pendingUserResolution`.
   */
  bakeAudioAnimation: (
    body: BakeAudioAnimationBody
  ) => Promise<BakeAudioAnimationResult & PendingUserResolution>;

  /**
   * The look knobs on a clip's generated matte (D2): how hard it cuts, which
   * side it keeps, how soft the edge is. One history entry per call, and a
   * no-op on a clip with no generated matte.
   */
  setGeneratedMatteKnobs: (
    clipId: string,
    knobs: { invert?: boolean; strength?: number; featherPx?: number }
  ) => void;
  /**
   * Make a stored matte version current, the displaced one taking its place in
   * the list. An asset no version carries is a no-op.
   */
  selectGeneratedMatteVersion: (clipId: string, assetId: string) => void;
  /** Drop a clip's generated matte, versions and all. */
  clearGeneratedMatte: (clipId: string) => void;
  /**
   * Set a clip's `trackBinding` (P0 AI Video, Phase 2) — plain `set()`, so
   * undo/redo comes for free the way every other clip-field action here gets
   * it. Refuses (leaves the store untouched) a `mode` other than `"position"`/
   * `"position_scale"`, the only ones the scene model resolves today.
   */
  bindToTrack: (
    clipId: string,
    trackId: string,
    mode: "position" | "position_scale",
    opts?: {
      offset?: { x: number; y: number };
      scale?: number;
      rotationOffset?: number;
      smoothing?: number;
    }
  ) => void;
  /** Clear a clip's `trackBinding`. A no-op on an already-unbound clip. */
  unbindTrack: (clipId: string) => void;

  /** Choose the signal that drives a visual clip's nondestructive crop. */
  setClipReframeSubject: (
    clipId: string,
    mode: ReframeMode,
    trackId?: string,
    options?: { safeMargin?: number; smoothing?: number }
  ) => void;
  /** Pin the desired framing at a source-media time. */
  addClipReframeKeyframe: (
    clipId: string,
    sourceMs: number,
    x: number,
    y: number,
    zoom?: number
  ) => void;
  /** Remove automatic and manual framing without changing the clip transform. */
  clearClipReframe: (clipId: string) => void;
  /**
   * Cut a matte from the clip's own source on the server.
   *
   * The segmentation reads the STORED document and writes the result onto the
   * clip, so this saves the open document first, marks the clip generating for
   * the editor to show, waits for the run to settle, and takes back the
   * document the server wrote — merged against the document that was saved, so
   * an edit made while the run was in flight survives. Each round of the wait
   * is one undo entry. Resolves null when the run failed — the error
   * reaches the user as a notification rather than an unhandled rejection.
   *
   * A draft that changed the matte itself while the run was in flight
   * contests it: the draft stands, the server's clip goes to the conflict
   * banner, and the answer carries `pendingUserResolution`.
   */
  isolateSubject: (
    clipId: string,
    options: IsolateSubjectOptions
  ) => Promise<(IsolateSubjectResult & PendingUserResolution) | null>;

  /** Restore a clip to a previously generated version (purely local; autosave persists on next save cycle). */
  restoreVersion: (clipId: string, versionId: string) => void;

  /** Apply a successful take as one undoable editorial operation. */
  applyTake: (clipId: string, versionId: string) => string | null;

  /** Set a take's display label (purely local; autosave persists on next save cycle). */
  renameTake: (clipId: string, versionId: string, label: string) => void;

  /**
   * Remove a take from a clip's history. Refuses (see `deleteTake` in
   * `@nodetool-ai/timeline`) when `versionId` is the active take — select a
   * different take first. Returns an error message on refusal, `null` on
   * success.
   */
  deleteTake: (clipId: string, versionId: string) => string | null;

  /**
   * Duplicate a clip. Both the source and the duplicate reference the same
   * source workflow id; their `paramOverrides` are independent. Tweak the
   * duplicate's overrides to get a variation.
   *
   * The duplicate is placed immediately after the source clip
   * (startMs = source.startMs + source.durationMs + deltaMs). Default
   * `deltaMs` of 0 means "right after"; pass a positive value for a gap.
   */
  duplicateClip: (clipId: string, deltaMs?: number) => Promise<string>;

  setClipLocked: (clipId: string, locked: boolean) => void;

  replaceClipOutput: (clipId: string, assetId: string) => void;

  /**
   * Put a storyboard shot's selected take on every unlocked clip that follows
   * the shot (`applyShotTakeToClip`). One undo entry; a no-op when no clip
   * changes. Returns the ids of the clips that changed.
   */
  applyShotTake: (
    boardId: string,
    shotId: string,
    take: ShotTakeMedia
  ) => string[];

  /** Mark all clips referencing the given workflowId as stale. */
  markClipsStaleForWorkflow: (workflowId: string) => void;

  /**
   * Update a single Input* node override for a generated clip.
   *
   * Steps:
   *  1. Sets `paramOverrides[inputNodeName] = value`.
   *  2. Marks the clip as "stale" when it has already been generated
   *     (i.e. `lastGeneratedHash` is set), because the new param value means
   *     the current asset no longer matches the current inputs.
   */
  setParamOverride: (
    clipId: string,
    inputNodeName: string,
    value: unknown
  ) => void;

  /**
   * Apply Input* node drift: seed added inputs with defaults, drop removed ones.
   * No status change — caller is responsible for marking stale if needed.
   */
  applyInputDrift: (
    workflowId: string,
    added: Array<{ name: string; defaultValue: unknown }>,
    removed: string[]
  ) => void;

  /**
   * Set `selectedOutputNodeId` for every clip with the given workflowId.
   * Also marks those clips as stale so they will be regenerated.
   */
  setClipsOutputNode: (
    workflowId: string,
    selectedOutputNodeId: string
  ) => void;

  /**
   * Create a generated clip bound to `sourceWorkflowId` (no clone) and
   * insert it into the current sequence document. Returns the id of the
   * newly created clip.
   */
  addGeneratedClip: (
    sourceWorkflowId: string,
    trackId: string,
    startMs: number,
    opts?: { selectedOutputNodeId?: string; mediaTypeOverride?: "overlay" }
  ) => Promise<string>;

  /**
   * Create a direct-generation clip (text-to-image / image-to-image) bound
   * to a provider+model+prompt directly — no workflow. The clip is added
   * locally; autosave persists it. Returns the id of the new clip.
   */
  addDirectGenClip: (opts: {
    trackId: string;
    startMs: number;
    durationMs?: number;
    mediaType?: "image" | "video" | "audio" | "overlay";
    bindingKind?:
      | "text-to-image"
      | "image-to-image"
      | "text-to-video"
      | "image-to-video"
      | "text-to-audio"
      | "text-to-music";
    prompt: string;
    provider?: string;
    model?: string;
    voice?: string;
    sourceClipId?: string | null;
    width?: number;
    height?: number;
    aspectRatio?: string;
    resolution?: string;
    /** Video: image assets and entities the clip renders with. */
    referenceImageIds?: string[];
    referenceEntityIds?: string[];
    strength?: number;
    numInferenceSteps?: number;
    name?: string;
  }) => string;

  /** Update a direct-gen clip's prompt. Marks the clip stale if already generated. */
  setClipPrompt: (clipId: string, prompt: string) => void;

  /** Update a direct-gen clip's provider + model. Marks stale if already generated. */
  setClipDirectGenModel: (
    clipId: string,
    provider: string,
    model: string
  ) => void;

  /** Update arbitrary direct-gen binding fields on a clip. Marks stale when applicable. */
  patchClipBinding: (
    clipId: string,
    patch: Partial<
      Pick<
        TimelineClip,
        | "bindingKind"
        | "prompt"
        | "negativePrompt"
        | "provider"
        | "model"
        | "voice"
        | "sourceClipId"
        | "width"
        | "height"
        | "aspectRatio"
        | "resolution"
        | "strength"
        | "numInferenceSteps"
        | "seed"
      >
    >
  ) => void;

  /**
   * "Regenerate as a new clip" — duplicates the clip immediately to the
   * right, preserving its full binding (workflow + paramOverrides, OR
   * direct-gen prompt + model). The new clip starts in `draft` so the
   * caller can immediately kick off `useGenerateClip(newClipId)`.
   *
   * The original clip is left untouched — useful when a clip has been
   * split and you want a fresh roll without losing the existing render.
   */
  regenerateAsCopy: (clipId: string, deltaMs?: number) => string;

  /**
   * Atomically replace any of the transcript / clips / duration document
   * slices in a single store update (one undo entry). Studio transcript ops
   * compute the next document with pure helpers and commit it here so a
   * delete-line + clip-removal + re-flow lands as one coherent edit.
   */
  setTranscriptAndClips: (patch: {
    transcript?: TranscriptLine[];
    clips?: TimelineClip[];
    durationMs?: number;
  }) => void;

  /**
   * Append a timeline marker (e.g. a scene boundary) and return it, so a
   * caller that has to report what it placed does not have to go looking.
   */
  addMarker: (input: TimelineMarkerInput) => TimelineMarker;

  /** Remove one marker by id. Unknown ids are a no-op. */
  deleteMarker: (markerId: string) => void;

  /**
   * Merge clip halves that were split at `timeMs` back into single clips — the
   * inverse of {@link splitClipAtTime}. Per track, a left clip ending at `timeMs`
   * and a right clip starting at `timeMs` that are contiguous in the same source
   * (`right.inPointMs === left.outPointMs`, same asset) collapse into one.
   */
  mergeClipsAt: (timeMs: number) => void;

  /**
   * Drop a scene boundary at `timeMs`: add a marker AND split every clip there,
   * as a SINGLE undo step. Inverse of {@link removeScene}.
   */
  addScene: (timeMs: number, label?: string) => void;

  /**
   * Remove a scene's marker AND merge back the clip it split, as a SINGLE undo
   * step. A no-op merge is harmless for non-scene markers.
   */
  removeScene: (markerId: string) => void;

  // ── Live optimistic WASM session ─────────────────────────────────────────

  /** Attached live WASM + OptimisticDocumentSession controller, or null offline. */
  liveSession: TimelineLiveSession | null;
  liveHistory: DocumentHistorySummary;
  liveRevision: number | null;

  attachLiveSession: (session: TimelineLiveSession) => void;
  detachLiveSession: () => void;
  applyLiveDelta: (delta: TimelineDocumentDelta) => void;
  applyLiveSnapshot: (doc: TimelineLiveDocument, revision: number) => void;
  setLiveHistory: (history: DocumentHistorySummary) => void;
  setLiveRevision: (revision: number) => void;
  applyLiveOp: (
    op: TimelineOperation,
    options?: TimelineLiveOpOptions
  ) => OptimisticApplyResult | null;
  applyLiveBatch: (
    ops: readonly TimelineOperation[],
    options?: TimelineLiveOpOptions
  ) => OptimisticApplyResult | null;
  checkpoint: (options?: {
    readonly name?: string;
    readonly saveType?: "autosave" | "manual" | "checkpoint";
  }) => Promise<DocumentCheckpointOutcome | null>;
  undo: (options?: { readonly allowCrossUserUndo?: boolean }) => void;
  redo: () => void;
}

/**
 * The tempo a document with midi tracks and no stored tempo plays at. Stored
 * explicitly rather than left implicit: the PATCH merge keeps the server's
 * tempo when the payload carries none, so an undo that restored `undefined`
 * after the first tempo change would leave the row at the new BPM while the
 * clips went back to their old positions.
 */
/** Fader range the document schema accepts. */
const MIXER_MIN_DB = -120;
const MIXER_MAX_DB = 24;

/**
 * A clip may change track only to an unlocked track of a kind that holds its
 * media (`clipFitsTrack`), as the native editor and `ops/apply` require.
 */
function canMoveClipToTrack(
  tracks: readonly TimelineTrack[],
  clip: TimelineClip,
  toTrackId: string | undefined
): boolean {
  if (toTrackId === undefined || toTrackId === clip.trackId) {
    return true;
  }
  const track = tracks.find((t) => t.id === toTrackId);
  return (
    track !== undefined &&
    !track.locked &&
    clipFitsTrack(clip.mediaType, track.type)
  );
}

function clampMixerDb(db: number): number {
  if (Number.isNaN(db)) return 0;
  return Math.min(MIXER_MAX_DB, Math.max(MIXER_MIN_DB, db));
}

function impliedTempo(
  tracks: readonly TimelineTrack[]
): TimelineTempo | undefined {
  return tracks.some((t) => t.type === "midi") ? DEFAULT_TEMPO : undefined;
}

// ── Partialized type for the temporal middleware (only document state is undo-able)

type PartializedState = Pick<
  TimelineStoreState,
  | "tracks"
  | "trackFolders"
  | "clips"
  | "markers"
  | "mediaTracks"
  | "durationMs"
  | "transcript"
  | "scriptEnabled"
  | "tempo"
  | "music"
  | "master"
  | "storyboardMaterializations"
  | "camera2d"
  | "setup"
>;

// ── Temporal equality (dedupe no-op sets) ───────────────────────────────────

/** Structural equality with O(1) reference fast path for plain document values. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
  return (
    keysA.length === keysB.length &&
    keysA.every((k) => deepEqual(recA[k], recB[k]))
  );
}

/**
 * temporal `equality`: returns true when two partialized snapshots are
 * equivalent, so no-op sets (guard-returns, `{}` patches, value-identical
 * remaps, and cloned agent-op no-ops) don't push duplicate undo entries.
 */
function partializedEqual(
  pastState: PartializedState,
  currentState: PartializedState
): boolean {
  // Fast path: when every array slice is the same reference (the common case
  // for a scalar-only change or a guard-returned no-op), skip the O(n)
  // element-wise comparisons entirely and only check the scalars.
  if (
    pastState.tracks === currentState.tracks &&
    pastState.trackFolders === currentState.trackFolders &&
    pastState.clips === currentState.clips &&
    pastState.storyboardMaterializations ===
      currentState.storyboardMaterializations &&
    pastState.markers === currentState.markers &&
    pastState.mediaTracks === currentState.mediaTracks &&
    pastState.transcript === currentState.transcript
  ) {
    return (
      pastState.durationMs === currentState.durationMs &&
      pastState.scriptEnabled === currentState.scriptEnabled &&
      deepEqual(pastState.tempo, currentState.tempo) &&
      deepEqual(pastState.music, currentState.music) &&
      deepEqual(pastState.master, currentState.master) &&
      deepEqual(pastState.camera2d, currentState.camera2d) &&
      deepEqual(pastState.setup, currentState.setup)
    );
  }
  // `&&` short-circuits, so a diverging earlier slice avoids scanning later
  // ones; `deepEqual` itself returns immediately on reference equality.
  return (
    pastState.durationMs === currentState.durationMs &&
    deepEqual(pastState.tracks, currentState.tracks) &&
    deepEqual(pastState.trackFolders, currentState.trackFolders) &&
    deepEqual(pastState.clips, currentState.clips) &&
    deepEqual(
      pastState.storyboardMaterializations,
      currentState.storyboardMaterializations
    ) &&
    deepEqual(pastState.markers, currentState.markers) &&
    deepEqual(pastState.mediaTracks, currentState.mediaTracks) &&
    deepEqual(pastState.transcript, currentState.transcript) &&
    pastState.scriptEnabled === currentState.scriptEnabled &&
    deepEqual(pastState.tempo, currentState.tempo) &&
    deepEqual(pastState.music, currentState.music) &&
    deepEqual(pastState.master, currentState.master) &&
    deepEqual(pastState.camera2d, currentState.camera2d) &&
    deepEqual(pastState.setup, currentState.setup)
  );
}

// ── Single-item field-patch helper (pure) ───────────────────────────────────

/**
 * Map `items`, applying `patch` to the element whose `id` matches. Returns the
 * SAME array reference when the target is absent or the patch is shallow-equal
 * to the current field values, so callers can `return state` on a no-op and
 * avoid a needless allocation + subscriber re-render. Unchanged elements keep
 * their object identity (only the matched element is re-created).
 */
/**
 * Insert `track` at `atIndex` (clamped) and renumber `index` on every track so
 * it always matches array position, as `reorderTracks` does.
 */
function insertTrackAt(
  tracks: readonly TimelineTrack[],
  track: TimelineTrack,
  atIndex: number
): TimelineTrack[] {
  const at = Math.max(0, Math.min(atIndex, tracks.length));
  const next = [...tracks.slice(0, at), track, ...tracks.slice(at)];
  return next.map((t, index) => (t.index === index ? t : { ...t, index }));
}

function patchById<T extends { id: string }>(
  items: T[],
  id: string,
  patch: Partial<T>
): T[] {
  const target = items.find((it) => it.id === id);
  if (!target) {
    return items;
  }
  const keys = Object.keys(patch) as Array<keyof T>;
  const unchanged = keys.every((k) => Object.is(target[k], patch[k]));
  if (unchanged) {
    return items;
  }
  return items.map((it) => (it.id === id ? { ...it, ...patch } : it));
}

/**
 * Rewrite one midi clip's note list through `edit`, as one undo entry.
 *
 * The clip's other fields do not move: a note edit changes what is played
 * inside the window, never where the window sits. A clip that is not midi, or
 * an edit that returns the notes unchanged, writes nothing.
 */
function editMidiNotes(
  set: (
    updater: (state: TimelineStoreState) => Partial<TimelineStoreState>
  ) => void,
  clipId: string,
  edit: (
    notes: readonly MidiNote[],
    clip: TimelineClip,
    state: TimelineStoreState
  ) => MidiNote[]
): void {
  set((state) => {
    const clip = state.clips.find((c) => c.id === clipId);
    if (
      !clip ||
      clip.mediaType !== "midi" ||
      clipLockError(state, clipId) !== null
    ) {
      return state;
    }
    const notes = sortNotes(edit(clip.notes ?? [], clip, state));
    if (sameNotes(clip.notes ?? [], notes)) {
      return state;
    }
    if (notes.length > MIDI_MAX_NOTES_PER_CLIP) {
      notifyNoteLimit(notes.length);
      return state;
    }
    // A list that fails the save schema fails every autosave after it.
    const problems = validateNotes(notes);
    if (problems.length > 0) {
      notifyControllerLimit(problems[0].message);
      return state;
    }
    return {
      clips: state.clips.map((c) => (c.id === clipId ? { ...c, notes } : c))
    };
  });
}

/**
 * A clip over the note cap fails the save schema, and every autosave after it
 * with it, so the edit is refused here with a notice instead.
 */
function notifyNoteLimit(count: number): void {
  useNotificationStore.getState().addNotification({
    type: "warning",
    alert: true,
    content: `A MIDI clip holds at most ${MIDI_MAX_NOTES_PER_CLIP} notes. This edit would make ${count}.`
  });
}

/** Tell the user a controller edit was refused. */
function notifyControllerLimit(message: string): void {
  useNotificationStore.getState().addNotification({
    type: "warning",
    content: message
  });
}

/** Whether two lane lists are equal, field for field. */
function sameControllers(
  a: readonly MidiControllerLane[],
  b: readonly MidiControllerLane[]
): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two note lists carry the same notes, field for field. */
function sameNotes(a: readonly MidiNote[], b: readonly MidiNote[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((note, index) => {
    const other = b[index];
    return (
      note.id === other.id &&
      note.pitch === other.pitch &&
      note.velocity === other.velocity &&
      note.startTick === other.startTick &&
      note.durationTick === other.durationTick &&
      Boolean(note.muted) === Boolean(other.muted) &&
      (note.channel ?? 0) === (other.channel ?? 0) &&
      note.releaseVelocity === other.releaseVelocity &&
      JSON.stringify(note.expression ?? null) ===
        JSON.stringify(other.expression ?? null)
    );
  });
}

/** Ids of the tracks a ripple must leave alone. */
function lockedTrackIds(tracks: readonly TimelineTrack[]): Set<string> {
  return new Set(tracks.filter((t) => t.locked).map((t) => t.id));
}

/**
 * The tracks a ripple leaves alone: locked tracks, and tracks with sync lock
 * off unless the edit itself happens on them.
 */
function rippleFrozenTrackIds(
  state: Pick<TimelineStoreState, "tracks" | "syncLockOffTrackIds">,
  editedTrackIds: Iterable<string>
): Set<string> {
  const edited = new Set(editedTrackIds);
  return new Set(
    state.tracks
      .filter(
        (t) =>
          t.locked || (state.syncLockOffTrackIds.has(t.id) && !edited.has(t.id))
      )
      .map((t) => t.id)
  );
}

/** Tracks of `clipId` and, when `followLinks`, of its link group. */
function linkedTrackIds(
  clips: readonly TimelineClip[],
  clipId: string,
  followLinks: boolean
): Set<string> {
  const clip = clips.find((c) => c.id === clipId);
  if (!clip) return new Set();
  return new Set(
    clips
      .filter(
        (c) =>
          c.id === clipId ||
          (followLinks && clip.linkId !== undefined && c.linkId === clip.linkId)
      )
      .map((c) => c.trackId)
  );
}

/** Ids of the unlocked tracks the edits at the playhead act on. */
export function targetedTrackIds(
  state: Pick<TimelineStoreState, "tracks" | "untargetedTrackIds">
): Set<string> {
  return new Set(
    state.tracks
      .filter((t) => !t.locked && !state.untargetedTrackIds.has(t.id))
      .map((t) => t.id)
  );
}

/** `ids` with `id` added (`on`) or removed, the same set when unchanged. */
function toggledIn(
  ids: ReadonlySet<string>,
  id: string,
  on: boolean
): ReadonlySet<string> {
  if (ids.has(id) === on) return ids;
  const next = new Set(ids);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * Keep user edits away from locked clips and tracks, including clips the
 * action would touch indirectly through a link or group. The returned ids are
 * the requested roots whose complete edit unit is writable. Synchronization
 * and generation paths do not use this helper, so locks remain a user-edit
 * policy rather than a document-update policy.
 */
function editableUserTargets(
  clips: readonly TimelineClip[],
  tracks: readonly TimelineTrack[],
  targetIds: ReadonlySet<string>,
  options: {
    followLinks: boolean;
    includeGroupDescendants: boolean;
  }
): Set<string> {
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const lockedTracks = lockedTrackIds(tracks);
  const byLink = new Map<string, TimelineClip[]>();
  const childrenByParent = new Map<string, TimelineClip[]>();

  for (const clip of clips) {
    if (clip.linkId !== undefined) {
      const linked = byLink.get(clip.linkId) ?? [];
      linked.push(clip);
      byLink.set(clip.linkId, linked);
    }
    if (clip.parentId !== undefined) {
      const children = childrenByParent.get(clip.parentId) ?? [];
      children.push(clip);
      childrenByParent.set(clip.parentId, children);
    }
  }

  const editable = new Set<string>();
  for (const targetId of targetIds) {
    const target = byId.get(targetId);
    if (!target) continue;

    const pending = [target];
    const unit = new Set<string>();
    let blocked = false;
    while (pending.length > 0) {
      const clip = pending.pop();
      if (!clip || unit.has(clip.id)) continue;
      unit.add(clip.id);
      if (clip.locked || lockedTracks.has(clip.trackId)) {
        blocked = true;
      }
      if (options.followLinks && clip.linkId !== undefined) {
        pending.push(...(byLink.get(clip.linkId) ?? []));
      }
      if (options.includeGroupDescendants && isGroupClip(clip)) {
        pending.push(...(childrenByParent.get(clip.id) ?? []));
      }
    }
    if (!blocked) editable.add(targetId);
  }
  return editable;
}

/** Ids of every clip whose complete link/group edit unit is writable. */
function editableAllClips(state: {
  clips: readonly TimelineClip[];
  tracks: readonly TimelineTrack[];
}): Set<string> {
  return editableUserTargets(
    state.clips,
    state.tracks,
    new Set(state.clips.map((c) => c.id)),
    { followLinks: true, includeGroupDescendants: true }
  );
}

/** Clips whose complete linked/grouped edit unit contains a lock. */
export function lockedUserTargetIds(
  clips: readonly TimelineClip[],
  tracks: readonly TimelineTrack[]
): Set<string> {
  const allIds = new Set(clips.map((clip) => clip.id));
  const editable = editableUserTargets(clips, tracks, allIds, {
    followLinks: true,
    includeGroupDescendants: true
  });
  return new Set([...allIds].filter((id) => !editable.has(id)));
}

/**
 * Why a user edit of one clip's own content is refused: the clip or its track
 * is locked. Null when the edit may go ahead.
 */
function clipLockError(
  state: { clips: readonly TimelineClip[]; tracks: readonly TimelineTrack[] },
  clipId: string
): string | null {
  const clip = state.clips.find((c) => c.id === clipId);
  if (!clip) return null;
  if (clip.locked) return `Unlock "${clip.name}" to change it.`;
  if (state.tracks.find((t) => t.id === clip.trackId)?.locked) {
    return `Unlock the track to change "${clip.name}".`;
  }
  return null;
}

/** The clips a transition or fade shortcut may change: those not locked. */
function editableTransitionTargets(
  state: { clips: readonly TimelineClip[]; tracks: readonly TimelineTrack[] },
  clipIds: ReadonlySet<string>
): Set<string> {
  return editableUserTargets(state.clips, state.tracks, clipIds, {
    followLinks: false,
    includeGroupDescendants: false
  });
}

/**
 * How a transition may grow the clip before the cut: only when that clip's
 * edit unit is unlocked, and never past its probed source length. A source
 * that has not been probed yet is not capped.
 */
function transitionGrowthOptions(state: {
  clips: readonly TimelineClip[];
  tracks: readonly TimelineTrack[];
}): TransitionGrowthOptions {
  return {
    canExtend: (clip) =>
      editableUserTargets(state.clips, state.tracks, new Set([clip.id]), {
        followLinks: true,
        includeGroupDescendants: false
      }).has(clip.id),
    sourceDurationMs: (clip) =>
      clip.mediaType === "audio" || clip.mediaType === "video"
        ? getKnownSourceDurationMs(clip.currentAssetId)
        : undefined
  };
}

/** Clamp a timeline-space end trim to the remaining source-space window. */
function clampEndTrimDeltaToSource(
  clip: TimelineClip,
  deltaMs: number,
  maxSourceDurationMs: number | undefined
): number {
  // An end trim of a looped clip repeats the window and reads no more source.
  if (
    isHoldRemap(clip) ||
    activeLoopMs(clip) !== undefined ||
    maxSourceDurationMs === undefined ||
    deltaMs <= 0
  ) {
    return deltaMs;
  }
  const rate = sourceRate(clip);
  const inPointMs = clip.inPointMs ?? 0;
  const currentOutPointMs =
    clip.outPointMs ?? inPointMs + clip.durationMs * rate;
  const maxTimelineGrowMs = Math.max(
    0,
    (maxSourceDurationMs - currentOutPointMs) / rate
  );
  return Math.min(deltaMs, maxTimelineGrowMs);
}

/**
 * Remove `ids` from `clips`: a deleted group releases its children, and a
 * link group left with one member drops its linkId.
 */
function removeClipsLinkAware(
  clips: readonly TimelineClip[],
  ids: ReadonlySet<string>
): TimelineClip[] {
  const affectedLinkIds = new Set<string>();
  let remaining: TimelineClip[] = [...clips];
  for (const c of clips) {
    if (!ids.has(c.id)) continue;
    if (c.linkId !== undefined) affectedLinkIds.add(c.linkId);
    if (isGroupClip(c)) remaining = ungroup(remaining, c.id);
  }
  const next = remaining.filter((c) => !ids.has(c.id));

  if (affectedLinkIds.size > 0) {
    const linkCounts = new Map<string, number>();
    const lastSeenLinkIndex = new Map<string, number>();
    for (let j = 0; j < next.length; j++) {
      const linkId = next[j].linkId;
      if (linkId !== undefined && affectedLinkIds.has(linkId)) {
        const count = (linkCounts.get(linkId) ?? 0) + 1;
        linkCounts.set(linkId, count);
        if (count === 1) {
          lastSeenLinkIndex.set(linkId, j);
        } else if (count === 2) {
          lastSeenLinkIndex.delete(linkId);
        }
      }
    }
    for (const idx of lastSeenLinkIndex.values()) {
      next[idx] = { ...next[idx], linkId: undefined };
    }
  }
  return next;
}

// ── Scene split/merge helpers (pure) ───────────────────────────────────────

/**
 * Split `targetIds` at absolute `atMs`, link-aware. When a split clip carries
 * a `linkId`, every linked sibling that contains `atMs` is split at the same
 * point so the link stays a pair on each side: all LEFT halves get one fresh
 * linkId, all RIGHT halves another (so neither side is a 3-member group). A
 * sibling that does not contain `atMs` (rare — links stay time-aligned) is
 * left untouched and excluded from the new groups. `targetIds` is deduped so a
 * sibling that is also a target is split only once. The media tracks each
 * split clip owned are resliced per half, and a half's reframe follows its
 * own half's track.
 */
function splitClipsLinkAware(
  clips: TimelineClip[],
  mediaTracks: MediaTrack[],
  atMs: number,
  targetIds: string[],
  options?: { bpm?: number; gridOffsetMs?: number; crossing?: "shorten" | "split" }
): {
  clips: TimelineClip[];
  mediaTracks: MediaTrack[];
  /** Clips left whole because they cannot be cut, with their link partners. */
  skipped: Array<{ id: string; name: string }>;
} {
  // A group is a transform parent, not media: `splitClip` refuses it, so it is
  // never a target and its children are split individually.
  const contains = (c: TimelineClip) =>
    !isGroupClip(c) && atMs > c.startMs && atMs < c.startMs + c.durationMs;

  // Expand targets to include linked siblings that also contain atMs, deduped.
  const toSplit = new Map<string, TimelineClip>();
  const targetIdSet = new Set(targetIds);
  const affectedLinkIds = new Set<string>();

  // First pass: find target clips and record their link groups
  for (const clip of clips) {
    if (targetIdSet.has(clip.id) && contains(clip)) {
      toSplit.set(clip.id, clip);
      if (clip.linkId !== undefined) {
        affectedLinkIds.add(clip.linkId);
      }
    }
  }

  // Second pass: add linked siblings that also contain atMs
  if (affectedLinkIds.size > 0) {
    for (const clip of clips) {
      if (
        clip.linkId !== undefined &&
        affectedLinkIds.has(clip.linkId) &&
        contains(clip) &&
        !toSplit.has(clip.id)
      ) {
        toSplit.set(clip.id, clip);
      }
    }
  }
  if (toSplit.size === 0) {
    return { clips, mediaTracks, skipped: [] };
  }
  // A clip that cannot be cut (a time remap) refuses its own group: its link
  // partners stay whole so they stay in step. Unrelated clips still split.
  const refused = new Set<string>();
  const skipped: Array<{ id: string; name: string }> = [];
  const groupOf = (c: TimelineClip): string => c.linkId ?? c.id;
  for (const original of toSplit.values()) {
    const loopMs = activeLoopMs(original);
    const pieces =
      loopMs === undefined
        ? [original]
        : unrollLoopedClip(original, options?.bpm ?? 120, loopMs, {
            newId: createTimeOrderedUuid,
            gridOffsetMs: options?.gridOffsetMs
          });
    const clip = pieces.find(
      (p) => atMs > p.startMs && atMs < p.startMs + p.durationMs
    );
    if (!clip) continue;
    try {
      splitClip(clip, atMs, options);
    } catch {
      refused.add(groupOf(original));
    }
  }
  if (refused.size > 0) {
    for (const [id, original] of [...toSplit]) {
      if (!refused.has(groupOf(original))) continue;
      toSplit.delete(id);
      skipped.push({ id, name: original.name });
    }
    if (toSplit.size === 0) {
      return { clips, mediaTracks, skipped };
    }
  }

  // One fresh linkId per original group, for each side. Lone (unlinked) clips
  // keep no link on their halves.
  const leftLinkByGroup = new Map<string, string>();
  const rightLinkByGroup = new Map<string, string>();
  const groupLink = (
    map: Map<string, string>,
    sourceLinkId: string
  ): string => {
    let id = map.get(sourceLinkId);
    if (id === undefined) {
      id = createTimeOrderedUuid();
      map.set(sourceLinkId, id);
    }
    return id;
  };

  const next: TimelineClip[] = [];
  let nextMediaTracks = mediaTracks;
  for (const original of clips) {
    if (toSplit.has(original.id)) {
      // A looped clip is written out as plain copies first (CE3); the cut
      // lands in the copy that holds it, as part of the same set.
      const loopMs = activeLoopMs(original);
      const pieces =
        loopMs === undefined
          ? [original]
          : unrollLoopedClip(original, options?.bpm ?? 120, loopMs, {
              newId: createTimeOrderedUuid,
              gridOffsetMs: options?.gridOffsetMs
            });
      const clip = pieces.find(
        (p) => atMs > p.startMs && atMs < p.startMs + p.durationMs
      );
      if (!clip) {
        // The cut falls on a repeat boundary: the unroll is the split. The
        // pieces beside the cut join the link halves of the partners.
        if (original.linkId !== undefined) {
          const before = pieces.find(
            (p) => Math.abs(p.startMs + p.durationMs - atMs) < 1e-6
          );
          const after = pieces.find((p) => Math.abs(p.startMs - atMs) < 1e-6);
          if (before) {
            before.linkId = groupLink(leftLinkByGroup, original.linkId);
          }
          if (after) {
            after.linkId = groupLink(rightLinkByGroup, original.linkId);
          }
        }
        next.push(...pieces);
        continue;
      }
      try {
        const [left, right] = splitClip(clip, atMs, options);
        // Later repeats of an unrolled clip carry no link, so the group is the original's.
        const sourceLinkId = original.linkId ?? clip.linkId;
        if (sourceLinkId !== undefined) {
          left.linkId = groupLink(leftLinkByGroup, sourceLinkId);
          right.linkId = groupLink(rightLinkByGroup, sourceLinkId);
        } else {
          delete left.linkId;
          delete right.linkId;
        }
        const resliced = splitClipMediaTracks(
          nextMediaTracks,
          clip.id,
          left,
          right,
          createTimeOrderedUuid
        );
        nextMediaTracks = resliced.mediaTracks;
        next.push(
          ...pieces.filter((p) => p !== clip && p.startMs < clip.startMs),
          resliced.left,
          resliced.right,
          ...pieces.filter((p) => p.startMs > clip.startMs)
        );
      } catch {
        // The clip cannot be cut (a time remap): leave it, and its loop, as it was.
        next.push(original);
      }
    } else {
      next.push(original);
    }
  }
  // A link that a cut or an unroll left with one clip links nothing.
  const touched = new Set<string>([
    ...affectedLinkIds,
    ...leftLinkByGroup.values(),
    ...rightLinkByGroup.values()
  ]);
  const counts = new Map<string, number>();
  for (const c of next) {
    if (c.linkId !== undefined && touched.has(c.linkId)) {
      counts.set(c.linkId, (counts.get(c.linkId) ?? 0) + 1);
    }
  }
  const pruned = next.map((c) => {
    if (c.linkId === undefined || counts.get(c.linkId) !== 1) return c;
    const { linkId: _alone, ...rest } = c;
    return rest as TimelineClip;
  });
  return { clips: pruned, mediaTracks: nextMediaTracks, skipped };
}

/**
 * Merge clip halves split at `timeMs` back into single clips — inverse of
 * `splitClip`. Returns the same array reference when nothing merges.
 */
function mergeClipsAtTime(
  clips: TimelineClip[],
  timeMs: number,
  editable?: ReadonlySet<string>,
  bpm = DEFAULT_TEMPO.bpm
): TimelineClip[] {
  const EPS = 1;
  const removed = new Set<string>();
  const replaced = new Map<string, TimelineClip>();

  // Pre-group potential left clips that end near timeMs by track and asset ID
  // for O(1) candidate lookup instead of an O(N) array search on every right clip.
  const candidatesByTrackAsset = new Map<string, TimelineClip[]>();
  for (const c of clips) {
    if (Math.abs(c.startMs + c.durationMs - timeMs) <= EPS) {
      const key = `${c.trackId}::${c.currentAssetId}`;
      let list = candidatesByTrackAsset.get(key);
      if (!list) {
        list = [];
        candidatesByTrackAsset.set(key, list);
      }
      list.push(c);
    }
  }

  if (candidatesByTrackAsset.size === 0) return clips;

  for (const right of clips) {
    if (removed.has(right.id)) continue;
    if (Math.abs(right.startMs - timeMs) > EPS) continue;
    // A looped clip is not half of a split: its repeats are not contiguous source.
    if (activeLoopMs(right) !== undefined) continue;

    const key = `${right.trackId}::${right.currentAssetId}`;
    const potentialLefts = candidatesByTrackAsset.get(key);

    let left: TimelineClip | undefined;
    if (potentialLefts) {
      for (const c of potentialLefts) {
        if (
          c.id === right.id ||
          removed.has(c.id) ||
          activeLoopMs(c) !== undefined
        ) {
          continue;
        }
        const leftIsPattern = c.pattern !== undefined;
        const rightIsPattern = right.pattern !== undefined;
        if (leftIsPattern !== rightIsPattern) continue;
        if (leftIsPattern && rightIsPattern) {
          if (stableSerialize(c.pattern) !== stableSerialize(right.pattern)) {
            continue;
          }
          const leftPhase =
            (c.patternPhaseTicks ?? 0) +
            Math.round(msToTicks(c.inPointMs ?? 0, bpm));
          const rightPhase =
            (right.patternPhaseTicks ?? 0) +
            Math.round(msToTicks(right.inPointMs ?? 0, bpm));
          const expectedPhase =
            leftPhase + Math.round(msToTicks(c.durationMs, bpm));
          if (Math.abs(rightPhase - expectedPhase) <= 2) {
            left = c;
            break;
          }
          continue;
        }
        if (
          // Source contiguity: the left half's source out-point must meet the
          // right half's source in-point. Use outPointMs (set on every split half)
          // rather than inPointMs + durationMs, which only holds at 1× speed.
          Math.abs(
            (c.outPointMs ?? (c.inPointMs ?? 0) + c.durationMs) -
              (right.inPointMs ?? 0)
          ) <= EPS
        ) {
          left = c;
          break;
        }
      }
    }

    if (!left) continue;
    if (editable && !(editable.has(left.id) && editable.has(right.id))) {
      continue;
    }
    const base = replaced.get(left.id) ?? left;
    const isPatternMerge =
      base.pattern !== undefined && right.pattern !== undefined;
    const mergedDurationMs = base.durationMs + right.durationMs;
    const merged: TimelineClip = {
      ...base,
      durationMs: mergedDurationMs,
      outPointMs: isPatternMerge
        ? mergedDurationMs
        : (right.outPointMs ??
          (base.inPointMs ?? 0) + base.durationMs + right.durationMs)
    };
    if (isPatternMerge) {
      const mergedPhase =
        (base.patternPhaseTicks ?? 0) +
        Math.round(msToTicks(base.inPointMs ?? 0, bpm));
      merged.inPointMs = 0;
      if (mergedPhase > 0) merged.patternPhaseTicks = mergedPhase;
      else delete merged.patternPhaseTicks;
      delete merged.notes;
      delete merged.controllers;
    }
    // Inverse of splitClip: the right half's outgoing fade, caption words and
    // end/emphasis animations belong to the merged clip.
    if (right.fadeOutMs !== undefined) merged.fadeOutMs = right.fadeOutMs;
    else delete merged.fadeOutMs;
    if (right.fadeOutShape !== undefined) {
      merged.fadeOutShape = right.fadeOutShape;
    } else {
      delete merged.fadeOutShape;
    }
    const shiftMs = base.durationMs;
    if (right.caption?.words.length) {
      merged.caption = {
        ...(base.caption ?? right.caption),
        words: [
          ...(base.caption?.words ?? []),
          ...right.caption.words.map((w) => ({
            ...w,
            startMs: w.startMs + shiftMs,
            endMs: w.endMs + shiftMs
          }))
        ]
      };
    }
    if (right.animations?.length) {
      const carried = right.animations
        .filter((a) => a.role === "out" || a.role === "emphasis")
        .map((a) =>
          a.role === "emphasis"
            ? {
                ...a,
                id: createTimeOrderedUuid(),
                delayMs: (a.delayMs ?? 0) + shiftMs
              }
            : { ...a }
        );
      const leftOut = (base.animations ?? []).filter((a) => a.role !== "out");
      merged.animations = [
        ...leftOut,
        ...carried.filter(
          (a) =>
            a.role !== "out" ||
            !(base.animations ?? []).some(
              (b) => b.role === "out" && b.preset === a.preset
            )
        )
      ];
    }
    const paramCurves = joinParamCurves(
      base.paramCurves,
      right.paramCurves,
      base.durationMs,
      right.durationMs
    );
    if (paramCurves) merged.paramCurves = paramCurves;
    replaced.set(left.id, merged);
    removed.add(right.id);
  }
  if (removed.size === 0) return clips;
  return clips
    .filter((c) => !removed.has(c.id))
    .map((c) => replaced.get(c.id) ?? c);
}

// ── Empty defaults ─────────────────────────────────────────────────────────

const emptyState = {
  sequenceId: null,
  baseUpdatedAt: null,
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 0,
  tracks: [],
  trackFolders: [],
  clips: [],
  markers: [],
  mediaTracks: [],
  transcript: [],
  scriptEnabled: false,
  tempo: undefined,
  music: undefined,
  master: undefined,
  storyboardMaterializations: undefined,
  camera2d: null,
  setup: null,
  linkedSelection: true,
  untargetedTrackIds: new Set<string>(),
  syncLockOffTrackIds: new Set<string>(),
  syncedDocument: null,
  liveSession: null,
  liveHistory: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
  liveRevision: null
} satisfies {
  sequenceId: string | null;
  baseUpdatedAt: string | null;
  fps: number;
  width: number;
  height: number;
  durationMs: number;
  tracks: TimelineTrack[];
  trackFolders: TimelineTrackFolder[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  mediaTracks: MediaTrack[];
  transcript: TranscriptLine[];
  scriptEnabled: boolean;
  tempo: TimelineTempo | undefined;
  music: TimelineMusic | undefined;
  master: TimelineMasterChannel | undefined;
  storyboardMaterializations: TimelineSequence["storyboardMaterializations"];
  camera2d: TimelineSequence["camera2d"];
  setup: TimelineSetup | null;
  linkedSelection: boolean;
  untargetedTrackIds: ReadonlySet<string>;
  syncLockOffTrackIds: ReadonlySet<string>;
  syncedDocument: TimelineStoreState["syncedDocument"];
  liveSession: TimelineLiveSession | null;
  liveHistory: DocumentHistorySummary;
  liveRevision: number | null;
};

/**
 * Whether `candidate` is a strictly older concurrency token than `current`.
 *
 * `updated_at` tokens are ISO timestamps, so ordering them is a date compare.
 * A pair that does not parse as dates carries no ordering, and reads as "not
 * older" — the caller then proceeds as it did before this check existed.
 */
export function isOlderUpdatedAt(
  candidate: string,
  current: string | null
): boolean {
  if (current == null || candidate === current) return false;
  const candidateMs = Date.parse(candidate);
  const currentMs = Date.parse(current);
  if (Number.isNaN(candidateMs) || Number.isNaN(currentMs)) return false;
  return candidateMs < currentMs;
}

/** The current document as the merge base for the next external change. */
const syncedSnapshotOf = (
  state: Pick<
    TimelineStoreState,
    | "tracks"
    | "trackFolders"
    | "clips"
    | "markers"
    | "mediaTracks"
    | "transcript"
    | "scriptEnabled"
    | "fps"
    | "width"
    | "height"
    | "storyboardMaterializations"
    | "camera2d"
    | "tempo"
    | "master"
    | "setup"
    | "music"
  >
): NonNullable<TimelineStoreState["syncedDocument"]> => ({
  tracks: state.tracks,
  trackFolders: state.trackFolders,
  clips: state.clips,
  markers: state.markers,
  mediaTracks: state.mediaTracks,
  transcript: state.transcript,
  scriptEnabled: state.scriptEnabled,
  fps: state.fps,
  width: state.width,
  height: state.height,
  storyboardMaterializations: state.storyboardMaterializations,
  camera2d: state.camera2d ?? null,
  tempo: state.tempo,
  master: state.master,
  setup: state.setup ?? null,
  music: state.music
});

// ── Server-write adoption ──────────────────────────────────────────────────

/** The document as the editor last read or wrote it. */
type TimelineSyncedDoc = NonNullable<TimelineStoreState["syncedDocument"]>;

/** What `trpc.timeline.get` answers with. */
type FetchedSequence = Awaited<
  ReturnType<typeof trpcClient.timeline.get.query>
>;

/**
 * The write a server route made, as merge ops: it wrote the clips it was
 * pointed at and nothing else. Without ops the merge engine reads the fetched
 * copy as a whole-document replacement, which a dirty draft refuses whole —
 * the generated field would never arrive.
 */
const clipWriteOps = (clipIds: readonly string[]): DocumentOp[] =>
  clipIds.map((clipId) => ({
    tool: "ui_timeline_update_clip",
    input: { clip_id: clipId }
  }));

/**
 * Make the server hold the open document before a route reads it, and return
 * the document it now holds. An open editor's autosave controller does the
 * write so it queues behind an in-flight save; with none, write directly and
 * record the sent document as the merge base.
 */
async function persistOpenDocument(
  get: () => TimelineStoreState,
  sequenceId: string
): Promise<TimelineSyncedDoc> {
  const queued = saveTimelineThroughEditor(sequenceId);
  if (queued) {
    const result = await queued;
    if (!result.ok) throw new Error(result.error);
    if (result.sent) return result.sent;
  }
  const beforeSave = get();
  const saved = await trpcClient.timeline.update.mutate({
    id: sequenceId,
    baseUpdatedAt: beforeSave.baseUpdatedAt ?? undefined,
    editingInstance: editingInstanceFor("timeline", sequenceId),
    document: buildTimelineDocumentPayload(beforeSave)
  });
  const sent = syncedSnapshotOf(beforeSave);
  const savedAt = (saved as { updatedAt?: unknown } | undefined)?.updatedAt;
  if (typeof savedAt === "string" && get().sequenceId === sequenceId) {
    get().setBaseUpdatedAt(savedAt, sent);
  }
  return sent;
}

/**
 * Take back the document a server route wrote, keeping every edit the user
 * made while the request was in flight.
 *
 * `base` is the document as the action saved it — the copy the server started
 * from — so the three-way merge of (base, current draft, fetched copy) hands
 * the generated field to the clips the route wrote and leaves every other
 * local edit, addition and deletion alone. Adopting the fetched copy wholesale
 * (what this replaced) dropped any edit made inside the request window,
 * because `setBaseUpdatedAt` then marked the replacement as synchronized and
 * autosave had nothing left to write.
 *
 * The unit merge is atomic per clip, so the field the route generated gets a
 * second, field-scoped pass (`adoptGeneratedClipField`): a matte or a baked
 * curve lands on a clip the user renamed meanwhile, and only a draft that
 * changed that same field contests it. What is contested reaches the user
 * through the conflict banner and is reported back as `pending` — dropping it
 * left the action claiming success while the inspector sat on a placeholder.
 *
 * The whole write is one `applyAgentEdit`, i.e. one undo entry. Returns the
 * base for the next adoption, so a polling caller rolls forward instead of
 * merging against a copy two rounds old.
 *
 * The caller has already checked that the store still holds this sequence.
 */
function adoptServerSequence(
  get: () => TimelineStoreState,
  sequence: FetchedSequence,
  base: TimelineSyncedDoc,
  touchedClipIds: readonly string[],
  field: GeneratedClipField<TimelineClip>
): { synced: TimelineSyncedDoc; pending: boolean } {
  const state = get();
  const draft: TimelineMergeDoc = {
    tracks: state.tracks,
    trackFolders: state.trackFolders,
    clips: state.clips,
    markers: state.markers,
    mediaTracks: state.mediaTracks,
    transcript: state.transcript,
    scriptEnabled: state.scriptEnabled,
    fps: state.fps,
    width: state.width,
    height: state.height,
    storyboardMaterializations: state.storyboardMaterializations,
    camera2d: state.camera2d ?? null,
    tempo: state.tempo,
    master: state.master,
    setup: state.setup ?? null,
    music: state.music
  };
  // A field the response leaves out is one the route did not write, so the
  // base stands in for it rather than reading as an external clear.
  const server: TimelineMergeDoc = {
    tracks: sequence.tracks ?? base.tracks,
    trackFolders: sequence.trackFolders ?? base.trackFolders,
    clips: sequence.clips ?? base.clips,
    markers: sequence.markers ?? base.markers,
    mediaTracks: sequence.mediaTracks ?? base.mediaTracks,
    transcript: sequence.transcript ?? base.transcript,
    scriptEnabled: sequence.scriptEnabled ?? base.scriptEnabled,
    fps: sequence.fps ?? base.fps,
    width: sequence.width ?? base.width,
    height: sequence.height ?? base.height,
    storyboardMaterializations:
      sequence.storyboardMaterializations ?? base.storyboardMaterializations,
    camera2d:
      sequence.camera2d === undefined ? base.camera2d : sequence.camera2d,
    tempo: sequence.tempo ?? base.tempo,
    master: sequence.master ?? base.master,
    setup: sequence.setup ?? base.setup ?? null,
    music: sequence.music ?? base.music
  };

  const { doc, nextBase, conflicts, pending } = adoptGeneratedClipField(
    mergeTimelineDocuments(base, draft, server, clipWriteOps(touchedClipIds)),
    { base, draft, server },
    touchedClipIds,
    field
  );

  get().applyAgentEdit({
    tracks: doc.tracks as TimelineTrack[],
    trackFolders: doc.trackFolders as TimelineTrackFolder[],
    clips: doc.clips as TimelineClip[],
    markers: doc.markers as TimelineMarker[],
    mediaTracks: doc.mediaTracks as MediaTrack[],
    storyboardMaterializations: doc.storyboardMaterializations
  });
  // The base for the next external change is what the SERVER holds, minus the
  // slots the draft refused, which keep the base they had — the rule
  // `MergeResult.nextBase` documents.
  const synced: TimelineSyncedDoc = {
    tracks: nextBase.tracks as TimelineTrack[],
    trackFolders: nextBase.trackFolders as TimelineTrackFolder[],
    clips: nextBase.clips as TimelineClip[],
    markers: nextBase.markers as TimelineMarker[],
    mediaTracks: nextBase.mediaTracks as MediaTrack[],
    transcript: nextBase.transcript as TranscriptLine[],
    scriptEnabled: nextBase.scriptEnabled,
    fps: nextBase.fps,
    width: nextBase.width,
    height: nextBase.height,
    storyboardMaterializations: nextBase.storyboardMaterializations,
    camera2d: nextBase.camera2d ?? null,
    tempo: nextBase.tempo,
    master: nextBase.master,
    setup: nextBase.setup ?? null,
    music: nextBase.music
  };
  get().setBaseUpdatedAt(sequence.updatedAt, synced);

  const sequenceId = get().sequenceId;
  if (conflicts.length > 0 && sequenceId) {
    const touched = new Set(touchedClipIds);
    reportDocumentConflicts(timelineConflictKey(sequenceId), conflicts, {
      // Accepting takes the external value in through a normal store
      // mutation, so it lands on the undo stack (ADR 0001). For the clip the
      // route wrote that is the generated field alone — the rest of the
      // server's copy predates the edits the draft won with.
      onAccept: (unitId) => {
        const conflict = conflicts.find((c) => c.unit.id === unitId);
        const external = conflict?.external as TimelineClip | null | undefined;
        if (!conflict || conflict.unit.kind !== "clip" || !external) return;
        const current = get().clips.find((c) => c.id === unitId);
        if (!current) return;
        get().patchClip(
          unitId,
          touched.has(unitId) ? field.overlay(current, external) : external
        );
      },
      // Discard keeps the draft exactly as the merge left it.
      onDiscard: () => {}
    });
  }
  return { synced, pending: pending.length > 0 };
}

// ── Factory ────────────────────────────────────────────────────────────────

export const createTimelineStore = (
  initial: Partial<
    Pick<
      TimelineStoreState,
      "tracks" | "clips" | "markers" | "mediaTracks" | "durationMs"
    >
  > = {}
) => {
  type TemporalApi = {
    getState: () => TemporalState<PartializedState>;
    setState: (partial: Partial<TemporalState<PartializedState>>) => void;
  };
  let temporalApiRef: TemporalApi | null = null;
  let dragBaseClips: TimelineClip[] | null = null;
  let savedTemporalMethods: {
    undo: TemporalState<PartializedState>["undo"];
    redo: TemporalState<PartializedState>["redo"];
    pause: TemporalState<PartializedState>["pause"];
    resume: TemporalState<PartializedState>["resume"];
    beginGroup: TemporalState<PartializedState>["beginGroup"];
    endGroup: TemporalState<PartializedState>["endGroup"];
  } | null = null;

  const getMatchingLiveSession = (): TimelineLiveSession | null => {
    const { liveSession, sequenceId } = store.getState();
    if (!liveSession || liveSession.isDisposed()) {
      return null;
    }
    if (sequenceId === null || liveSession.sequenceId !== sequenceId) {
      return null;
    }
    return liveSession;
  };

  const notifyLiveFailure = (message: string, dedupeKey: string): void => {
    useNotificationStore.getState().addNotification({
      content: message,
      type: "error",
      alert: false,
      dedupeKey,
      replaceExisting: true
    });
  };

  const withoutHistory = (fn: () => void): void => {
    const api = temporalApiRef;
    if (!api) {
      fn();
      return;
    }
    const wasTracking = api.getState().isTracking;
    if (wasTracking) {
      api.getState().pause();
    }
    try {
      fn();
    } finally {
      if (wasTracking) {
        api.getState().resume();
      }
    }
  };

  const store = create<TimelineStoreState>()(
    temporal(
      (set, get) => ({
        ...emptyState,
        ...initial,

        // ── Live optimistic WASM session ───────────────────────────────────

        attachLiveSession: (session) => {
          const currentSequenceId = get().sequenceId;
          if (
            currentSequenceId !== null &&
            session.sequenceId !== currentSequenceId
          ) {
            console.warn(
              `[TimelineStore] Refusing to attach live session for sequence ${session.sequenceId} while ${currentSequenceId} is loaded.`
            );
            return;
          }
          const prev = get().liveSession;
          if (prev && prev !== session) {
            prev.dispose();
          }
          if (temporalApiRef) {
            const tState = temporalApiRef.getState();
            if (!savedTemporalMethods) {
              savedTemporalMethods = {
                undo: tState.undo,
                redo: tState.redo,
                pause: tState.pause,
                resume: tState.resume,
                beginGroup: tState.beginGroup,
                endGroup: tState.endGroup
              };
            }
            tState.pause();
            tState.clear();
            const noop = (): void => {};
            temporalApiRef.setState({
              isTracking: false,
              pastStates: [],
              futureStates: [],
              undo: () => {
                const active = getMatchingLiveSession();
                if (active) {
                  active.undo();
                }
              },
              redo: () => {
                const active = getMatchingLiveSession();
                if (active) {
                  active.redo();
                }
              },
              pause: noop,
              resume: noop,
              beginGroup: noop,
              endGroup: noop
            });
          }
          set({
            liveSession: session,
            liveHistory: session.getHistorySummary(),
            liveRevision: session.getConfirmedRevision()
          });
          // Recover cleanly if lazy WASM loading or snapshot init rejects.
          void session.ready.catch((error) => {
            if (get().liveSession === session) {
              console.error(
                "[TimelineStore] Live session initialization failed; falling back to offline editing:",
                error
              );
              get().detachLiveSession();
            }
          });
        },

        detachLiveSession: () => {
          const current = get().liveSession;
          if (current) {
            current.dispose();
          }
          if (temporalApiRef && savedTemporalMethods) {
            temporalApiRef.setState({
              ...savedTemporalMethods,
              isTracking: true
            });
            savedTemporalMethods = null;
          }
          if (current !== null) {
            set({
              liveSession: null,
              liveHistory: { ...EMPTY_DOCUMENT_HISTORY_SUMMARY },
              liveRevision: null
            });
          }
        },

        applyLiveDelta: (delta) => {
          if (!getMatchingLiveSession()) {
            return;
          }
          if (dragBaseClips !== null) {
            // Re-apply incoming delta against the pre-drag baseline so cancel
            // never wipes remote changes that arrived mid-drag.
            const basePatch = applyTimelineDeltaToState(
              { ...get(), clips: dragBaseClips },
              delta
            );
            if (basePatch.clips) {
              dragBaseClips = basePatch.clips;
            }
          }
          const patch = applyTimelineDeltaToState(get(), delta);
          if (Object.keys(patch).length === 0) {
            return;
          }
          withoutHistory(() => {
            set(patch);
          });
        },

        applyLiveSnapshot: (doc, revision) => {
          if (!getMatchingLiveSession()) {
            return;
          }
          dragBaseClips = null;
          const patch = liveDocumentToTimelineStatePatch(doc, get());
          withoutHistory(() => {
            set({
              ...patch,
              liveRevision: revision
            });
          });
        },

        setLiveHistory: (history) => {
          if (!getMatchingLiveSession()) {
            return;
          }
          set({ liveHistory: history });
        },

        setLiveRevision: (revision) => {
          if (!getMatchingLiveSession()) {
            return;
          }
          set({ liveRevision: revision });
        },

        applyLiveOp: (op, options) => {
          const live = getMatchingLiveSession();
          if (!live) {
            return null;
          }
          return live.applyOp(op, options);
        },

        applyLiveBatch: (ops, options) => {
          const live = getMatchingLiveSession();
          if (!live) {
            return null;
          }
          return live.applyBatch(ops, options);
        },

        checkpoint: async (options) => {
          const live = getMatchingLiveSession();
          if (!live) {
            return null;
          }
          return live.checkpoint(options);
        },

        undo: (options) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.undo(options);
            return;
          }
          temporalApiRef?.getState().undo();
        },

        redo: () => {
          const live = getMatchingLiveSession();
          if (live) {
            live.redo();
            return;
          }
          temporalApiRef?.getState().redo();
        },

        // ── Init ────────────────────────────────────────────────────────────

        loadSequence: (loaded) => {
          assertTimelineColorSpaceSupported(loaded);
          const seq = {
            ...loaded,
            clips: normalizeClipAssetRefs(loaded.clips)
          };
          const activeLive = get().liveSession;
          if (activeLive && activeLive.sequenceId !== seq.id) {
            get().detachLiveSession();
          }
          dragBaseClips = null;
          const transcript = seq.transcript ?? [];

          // Legacy sequences stored the transcript as `TranscriptLine[]` binding
          // a voiceover clip + a separate caption clip. Fold those words onto
          // the voiceover clips so clips become the single source of truth; the
          // transcript field is then cleared (and stays empty going forward).
          if (transcript.length > 0) {
            let tracks = seq.tracks;
            let audioTrack = tracks.find((t) => t.type === "audio");
            if (!audioTrack) {
              audioTrack = makeTrack({
                type: "audio",
                name: "Voiceover",
                index: tracks.length
              });
              tracks = [...tracks, audioTrack];
            }
            const migrated = migrateTranscriptToClips(
              transcript,
              seq.clips,
              audioTrack.id
            );
            const { clips, durationMs } = reflowGenerated(migrated);
            // A caption track the migration emptied would sit in the editor
            // as an empty "Captions" lane while the preview still shows the
            // captions, which now ride on the voiceover clips (UX study 3).
            const emptied = new Set(
              tracks
                .filter(
                  (t) =>
                    t.type === "subtitle" &&
                    seq.clips.some((c) => c.trackId === t.id) &&
                    !clips.some((c) => c.trackId === t.id)
                )
                .map((t) => t.id)
            );
            if (emptied.size > 0) {
              tracks = tracks.filter((t) => !emptied.has(t.id));
            }
            const next = {
              sequenceId: seq.id,
              baseUpdatedAt: seq.updatedAt,
              fps: seq.fps,
              width: seq.width,
              height: seq.height,
              durationMs: Math.max(seq.durationMs, durationMs),
              tracks,
              trackFolders: seq.trackFolders ?? [],
              clips,
              markers: seq.markers,
              mediaTracks: seq.mediaTracks ?? [],
              transcript: [] as TranscriptLine[],
              scriptEnabled: seq.scriptEnabled ?? clips.some(isTranscriptClip),
              tempo: seq.tempo ?? impliedTempo(seq.tracks),
              music: seq.music,
              master: seq.master,
              storyboardMaterializations: seq.storyboardMaterializations,
              camera2d: seq.camera2d ?? null,
              setup: seq.setup ?? null
            };
            set({
              ...next,
              syncedDocument: syncedSnapshotOf(next)
            });
            return;
          }

          const next = {
            sequenceId: seq.id,
            baseUpdatedAt: seq.updatedAt,
            fps: seq.fps,
            width: seq.width,
            height: seq.height,
            durationMs: seq.durationMs,
            tracks: seq.tracks,
            trackFolders: seq.trackFolders ?? [],
            clips: seq.clips,
            markers: seq.markers,
            mediaTracks: seq.mediaTracks ?? [],
            transcript: [],
            scriptEnabled:
              seq.scriptEnabled ?? seq.clips.some(isTranscriptClip),
            tempo: seq.tempo ?? impliedTempo(seq.tracks),
            music: seq.music,
            master: seq.master,
            storyboardMaterializations: seq.storyboardMaterializations,
            camera2d: seq.camera2d ?? null,
            setup: seq.setup ?? null
          };
          set({
            ...next,
            syncedDocument: syncedSnapshotOf(next)
          });
        },

        setCamera2D: (camera2d) => set({ camera2d: camera2d ?? null }),

        reset: () => {
          dragBaseClips = null;
          get().detachLiveSession();
          set({ ...emptyState });
        },

        applyExternalMerge: (patch) => {
          set((state) => {
            const clips = patch.clips ?? state.clips;
            const next: Partial<TimelineStoreState> = { ...patch, clips };
            if (patch.clips !== undefined || patch.tracks !== undefined) {
              const reflowed = reflowGenerated(clips);
              next.clips = reflowed.clips;
              // Recomputed from the merged clips, not raised to fit them: a
              // merge that drops or shortens clips must shorten the sequence
              // too, or the timeline keeps empty tail the document no longer
              // has. A patch that leaves the clips alone leaves it alone.
              if (patch.clips !== undefined) {
                next.durationMs = reflowed.durationMs;
              }
            }
            return next;
          });
        },

        applyAgentEdit: (next, options) => {
          set((state) => {
            const reflowed = options?.preserveTiming
              ? {
                  clips: next.clips,
                  durationMs: next.clips.reduce(
                    (end, clip) =>
                      Math.max(end, clip.startMs + clip.durationMs),
                    0
                  )
                }
              : reflowGenerated(next.clips);
            const candidate: PartializedState = {
              storyboardMaterializations:
                next.storyboardMaterializations ??
                state.storyboardMaterializations,
              tempo: next.tempo ?? state.tempo,
              music: next.music ?? state.music,
              master: next.master ?? state.master,
              setup: next.setup === undefined ? state.setup : next.setup,
              transcript: next.transcript ?? state.transcript,
              scriptEnabled: next.scriptEnabled ?? state.scriptEnabled,
              camera2d:
                next.camera2d === undefined ? state.camera2d : next.camera2d,
              tracks: next.tracks,
              trackFolders: next.trackFolders ?? state.trackFolders,
              clips: reflowed.clips,
              markers: next.markers,
              mediaTracks: next.mediaTracks,
              durationMs: reflowed.durationMs
            };
            const current: PartializedState = {
              storyboardMaterializations: state.storyboardMaterializations,
              tempo: state.tempo,
              music: state.music,
              master: state.master,
              setup: state.setup,
              transcript: state.transcript,
              scriptEnabled: state.scriptEnabled,
              camera2d: state.camera2d ?? null,
              tracks: state.tracks,
              trackFolders: state.trackFolders,
              clips: state.clips,
              markers: state.markers,
              mediaTracks: state.mediaTracks,
              durationMs: state.durationMs
            };
            if (
              partializedEqual(current, {
                ...candidate,
                camera2d: candidate.camera2d ?? null
              })
            ) {
              return state;
            }
            return candidate;
          });
        },

        setBaseUpdatedAt: (updatedAt, synced) =>
          set((state) => {
            if (synced !== undefined) {
              return { baseUpdatedAt: updatedAt, syncedDocument: synced };
            }
            return {
              baseUpdatedAt: updatedAt,
              // A landed save is the server accepting this document: it
              // becomes the merge base for the next external change.
              syncedDocument:
                state.sequenceId != null ? syncedSnapshotOf(state) : null
            };
          }),

        setScriptEnabled: (enabled) => set({ scriptEnabled: enabled }),

        setSetup: (patch) =>
          set((state) => ({
            setup: {
              stage: "idea",
              brief: "",
              ...(state.setup ?? {}),
              ...patch
            }
          })),

        updateBeat: (beatId, patch) =>
          set((state) => {
            const beats = state.setup?.beats;
            if (!beats?.some((beat) => beat.id === beatId)) {
              return {};
            }
            const { transition, ...rest } = patch;
            return {
              setup: {
                ...state.setup,
                stage: state.setup?.stage ?? "review",
                brief: state.setup?.brief ?? "",
                beats: beats.map((beat) =>
                  beat.id === beatId
                    ? {
                        ...beat,
                        ...rest,
                        transition:
                          transition === undefined
                            ? beat.transition
                            : (transition ?? undefined)
                      }
                    : beat
                )
              }
            };
          }),

        removeBeat: (beatId) =>
          set((state) => {
            const beats = state.setup?.beats;
            if (!beats?.some((beat) => beat.id === beatId)) {
              return {};
            }
            return {
              setup: {
                ...state.setup,
                stage: state.setup?.stage ?? "review",
                brief: state.setup?.brief ?? "",
                beats: beats.filter((beat) => beat.id !== beatId)
              }
            };
          }),

        setLinkedSelection: (on) => set({ linkedSelection: on }),
        setTrackTargeted: (trackId, targeted) =>
          set((state) => ({
            untargetedTrackIds: toggledIn(
              state.untargetedTrackIds,
              trackId,
              !targeted
            )
          })),
        setTrackSyncLocked: (trackId, syncLocked) =>
          set((state) => ({
            syncLockOffTrackIds: toggledIn(
              state.syncLockOffTrackIds,
              trackId,
              !syncLocked
            )
          })),

        setProjectSettings: (patch) => {
          const live = getMatchingLiveSession();
          if (live) {
            const state = get();
            const op: TimelineOperation = {
              op: "setTimelineMeta",
              ...(patch.fps != null &&
                patch.fps !== state.fps && { fps: patch.fps }),
              ...(patch.width != null &&
                patch.width !== state.width && { width: patch.width }),
              ...(patch.height != null &&
                patch.height !== state.height && { height: patch.height })
            };
            if (
              op.fps !== undefined ||
              op.width !== undefined ||
              op.height !== undefined
            ) {
              live.applyOp(op, { label: "Update timeline settings" });
            }
            return;
          }
          set((state) => {
            const next: Partial<TimelineStoreState> = {};
            if (patch.fps != null && patch.fps !== state.fps) {
              next.fps = patch.fps;
            }
            if (patch.width != null && patch.width !== state.width) {
              next.width = patch.width;
            }
            if (patch.height != null && patch.height !== state.height) {
              next.height = patch.height;
            }
            return next;
          });
        },

        // ── Tracks ──────────────────────────────────────────────────────────

        addTrack: (type, name) => {
          get().insertTrack(type, get().tracks.length, name);
        },

        addTrackFolder: (name) => {
          const id = createTimeOrderedUuid();
          set((state) => ({
            trackFolders: [
              ...state.trackFolders,
              {
                id,
                name: name?.trim() || `Folder ${state.trackFolders.length + 1}`
              }
            ]
          }));
          return id;
        },

        createTrackFolderForTrack: (trackId) => {
          if (!get().tracks.some((track) => track.id === trackId)) {
            return null;
          }
          const id = createTimeOrderedUuid();
          set((state) => ({
            trackFolders: [
              ...state.trackFolders,
              { id, name: `Folder ${state.trackFolders.length + 1}` }
            ],
            tracks: patchById(state.tracks, trackId, { folderId: id })
          }));
          return id;
        },

        renameTrackFolder: (folderId, name) =>
          set((state) => {
            const trimmed = name.trim();
            if (!trimmed) {
              return state;
            }
            const trackFolders = patchById(state.trackFolders, folderId, {
              name: trimmed
            });
            return trackFolders === state.trackFolders
              ? state
              : { trackFolders };
          }),

        removeTrackFolder: (folderId) =>
          set((state) => {
            if (!state.trackFolders.some((folder) => folder.id === folderId)) {
              return state;
            }
            return {
              trackFolders: state.trackFolders.filter(
                (folder) => folder.id !== folderId
              ),
              tracks: state.tracks.map((track) =>
                track.folderId === folderId
                  ? { ...track, folderId: undefined }
                  : track
              )
            };
          }),

        setTrackFolder: (trackId, folderId) =>
          set((state) => {
            if (
              folderId &&
              !state.trackFolders.some((folder) => folder.id === folderId)
            ) {
              return state;
            }
            const tracks = patchById(state.tracks, trackId, {
              folderId: folderId ?? undefined
            });
            return tracks === state.tracks ? state : { tracks };
          }),

        insertTrack: (type, atIndex, name) => {
          const live = getMatchingLiveSession();
          if (live) {
            const state = get();
            const trackId = createTimeOrderedUuid();
            const clampedIndex = Math.max(
              0,
              Math.min(atIndex, state.tracks.length)
            );
            const trackName = name ?? `${type} ${state.tracks.length + 1}`;
            const ops: TimelineOperation[] = [
              {
                op: "createTrack",
                type,
                name: trackName,
                atIndex: clampedIndex,
                trackId
              }
            ];
            if (type === "midi") {
              // Match offline defaults atomically so MIDI clips have a voice
              // and the first MIDI track establishes the initial tempo.
              ops.push({
                op: "setTrackInstrument",
                trackId,
                instrument: DEFAULT_TIMELINE_INSTRUMENT
              });
              if (state.tempo === undefined) {
                ops.push({
                  op: "setTempo",
                  tempo: DEFAULT_TEMPO,
                  rescaleMidi: false
                });
              }
            }
            if (ops.length === 1) {
              live.applyOp(ops[0], { label: "Add track" });
            } else {
              live.applyBatch(ops, { label: "Add MIDI track" });
            }
            return trackId;
          }
          const track = makeTrack({
            type,
            name: name ?? `${type} ${get().tracks.length + 1}`
          });
          // A midi track is nothing without a voice: a clip on an
          // instrument-less track would render silence. `makeTrack` in
          // `@nodetool-ai/timeline` does not fill it in, so the store does.
          if (type === "midi") {
            track.instrument = DEFAULT_TIMELINE_INSTRUMENT;
          }
          set((state) => {
            const next: Partial<TimelineStoreState> = {
              tracks: insertTrackAt(state.tracks, track, atIndex)
            };
            // The first midi track fixes the tempo the part is written at.
            if (type === "midi" && state.tempo === undefined) {
              next.tempo = DEFAULT_TEMPO;
            }
            return next;
          });
          return track.id;
        },

        duplicateTrack: (trackId) => {
          const state = get();
          const sourceIndex = state.tracks.findIndex((t) => t.id === trackId);
          if (sourceIndex === -1) {
            return null;
          }
          const source = state.tracks[sourceIndex];
          const copy = makeTrack({
            ...structuredClone(source),
            id: createTimeOrderedUuid(),
            name: `${source.name} copy`,
            effects: source.effects?.map((e) => ({
              ...structuredClone(e),
              id: createTimeOrderedUuid()
            }))
          });
          const copiedClips = cloneClipsToTrack(
            state.clips.filter((c) => c.trackId === trackId),
            copy.id
          );
          set((s) => ({
            tracks: insertTrackAt(s.tracks, copy, sourceIndex + 1),
            clips: [...s.clips, ...copiedClips]
          }));
          return copy.id;
        },

        getOrCreateAudioTrack: (range) => {
          const audioTracks = get().tracks.filter((t) => t.type === "audio");

          // With a range, reuse an audio track only when it has room across the
          // whole span; otherwise (all spans occupied, or no audio track yet)
          // fall through and create a fresh one. Without a range, reuse the
          // first audio track if any exists.
          const reusable = range
            ? audioTracks.find((track) => {
                const endMs = range.startMs + range.durationMs;
                return !get().clips.some(
                  (c) =>
                    c.trackId === track.id &&
                    c.startMs < endMs &&
                    c.startMs + c.durationMs > range.startMs
                );
              })
            : audioTracks[0];

          if (reusable) {
            return reusable.id;
          }

          const live = getMatchingLiveSession();
          if (live) {
            const trackId = createTimeOrderedUuid();
            live.applyOp(
              {
                op: "createTrack",
                type: "audio",
                name: "Audio",
                atIndex: get().tracks.length,
                trackId
              },
              { label: "Add audio track" }
            );
            return trackId;
          }
          const track = makeTrack({
            type: "audio",
            name: "Audio",
            index: get().tracks.length
          });
          set((state) => ({ tracks: [...state.tracks, track] }));
          return track.id;
        },

        removeTrack: (trackId) => {
          const live = getMatchingLiveSession();
          if (live) {
            const res = live.applyOp(
              { op: "removeTrack", trackId },
              { label: "Remove track" }
            );
            return res === null ? true : res.ok;
          }
          const state = get();
          const track = state.tracks.find((t) => t.id === trackId);
          if (!track || track.locked) return false;
          const removed = new Set(
            state.clips.filter((c) => c.trackId === trackId).map((c) => c.id)
          );
          const editable = editableUserTargets(
            state.clips,
            state.tracks,
            removed,
            { followLinks: true, includeGroupDescendants: true }
          );
          if (editable.size !== removed.size) return false;

          // Subject tracks belong to a clip; they go with it, and a clip bound
          // to one of them is released (the rule delete_track applies).
          const droppedMediaTracks = new Set(
            state.mediaTracks
              .filter((t) => removed.has(t.clipId))
              .map((t) => t.id)
          );
          const clips = removeClipsLinkAware(state.clips, removed).map((c) => {
            if (
              c.trackBinding === undefined ||
              !droppedMediaTracks.has(c.trackBinding.trackId)
            ) {
              return c;
            }
            const { trackBinding: _dropped, ...rest } = c;
            return rest;
          });
          set({
            tracks: state.tracks
              .filter((t) => t.id !== trackId)
              .map((t, index) => (t.index === index ? t : { ...t, index })),
            clips,
            mediaTracks:
              droppedMediaTracks.size === 0
                ? state.mediaTracks
                : state.mediaTracks.filter((t) => !droppedMediaTracks.has(t.id))
          });
          return true;
        },

        reorderTracks: (orderedIds) => {
          const live = getMatchingLiveSession();
          if (live) {
            if (orderedIds.length > 0) {
              live.applyOp(
                { op: "reorderTracks", orderedIds },
                { label: "Reorder tracks" }
              );
            }
            return;
          }
          set((state) => {
            const byId = new Map(state.tracks.map((t) => [t.id, t]));
            const orderedIdSet = new Set(orderedIds);
            // Unknown ids are skipped before numbering, so indexes stay dense.
            const reordered = orderedIds
              .map((id) => byId.get(id))
              .filter((t): t is TimelineTrack => t !== undefined)
              .map((t, index) => ({ ...t, index }));
            // Tracks missing from `orderedIds` (e.g. a caller passed a stale
            // subset) are appended in their original relative order rather
            // than dropped, so their clips are never orphaned.
            let nextIndex = reordered.length;
            for (const t of state.tracks) {
              if (!orderedIdSet.has(t.id)) {
                reordered.push({ ...t, index: nextIndex });
                nextIndex += 1;
              }
            }
            return { tracks: reordered };
          });
        },

        setTrackHeight: (trackId, heightPx) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "setTrack", trackId, property: "heightPx", value: heightPx },
              { label: "Resize track", groupId: `track:${trackId}:heightPx` }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, { heightPx });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackVisible: (trackId, visible) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "setTrack", trackId, property: "visible", value: visible },
              { label: "Toggle track visibility" }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, { visible });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackLocked: (trackId, locked) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "setTrack", trackId, property: "locked", value: locked },
              { label: "Toggle track lock" }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, { locked });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackMuted: (trackId, muted) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "setTrack", trackId, property: "muted", value: muted },
              { label: "Toggle track mute" }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, { muted });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackSolo: (trackId, solo) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "setTrack", trackId, property: "solo", value: solo },
              { label: "Toggle track solo" }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, { solo });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackName: (trackId, name) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "setTrack", trackId, property: "name", value: name },
              { label: "Rename track", groupId: `track:${trackId}:name` }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, { name });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        // ── Track DSP effects ─────────────────────────────────────────────

        addTrackEffect: (trackId, effect) => {
          const live = getMatchingLiveSession();
          if (live) {
            const track = get().tracks.find((t) => t.id === trackId);
            if (!track) return;
            const nextEffect =
              typeof effect === "string" ? makeTrackEffect(effect) : effect;
            const effects = [...(track.effects ?? []), nextEffect];
            live.applyOp(
              { op: "setTrackEffects", trackId, effects },
              { label: "Add track effect" }
            );
            return;
          }
          set((state) => ({
            tracks: state.tracks.map((t) => {
              if (t.id !== trackId) return t;
              const effects = [
                ...(t.effects ?? []),
                typeof effect === "string" ? makeTrackEffect(effect) : effect
              ];
              return { ...t, effects };
            })
          }));
        },

        updateTrackEffect: (trackId, effectId, patch) => {
          const live = getMatchingLiveSession();
          if (live) {
            const track = get().tracks.find((t) => t.id === trackId);
            const effect = track?.effects?.find((e) => e.id === effectId);
            if (!track || !effect) return;
            const current = new Map<string, unknown>(Object.entries(effect));
            const unchanged = Object.entries(patch).every(([key, value]) =>
              Object.is(current.get(key), value)
            );
            if (unchanged) return;
            const effects = (track.effects ?? []).map((e) =>
              e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
            );
            live.applyOp(
              { op: "setTrackEffects", trackId, effects },
              {
                label: "Update track effect",
                groupId: `track:${trackId}:effect:${effectId}`
              }
            );
            return;
          }
          set((state) => {
            const track = state.tracks.find((t) => t.id === trackId);
            const effect = track?.effects?.find((e) => e.id === effectId);
            if (!effect) {
              return state;
            }
            const current = new Map<string, unknown>(Object.entries(effect));
            const unchanged = Object.entries(patch).every(([key, value]) =>
              Object.is(current.get(key), value)
            );
            if (unchanged) {
              return state;
            }
            return {
              tracks: state.tracks.map((t) => {
                if (t.id !== trackId) return t;
                const effects = (t.effects ?? []).map((e) =>
                  e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
                );
                return { ...t, effects };
              })
            };
          });
        },

        removeTrackEffect: (trackId, effectId) => {
          const live = getMatchingLiveSession();
          if (live) {
            const track = get().tracks.find((t) => t.id === trackId);
            if (!track?.effects?.some((e) => e.id === effectId)) return;
            const effects = track.effects.filter((e) => e.id !== effectId);
            live.applyOp(
              { op: "setTrackEffects", trackId, effects },
              { label: "Remove track effect" }
            );
            return;
          }
          set((state) => ({
            tracks: state.tracks.map((t) => {
              if (t.id !== trackId) return t;
              const effects = (t.effects ?? []).filter(
                (e) => e.id !== effectId
              );
              return { ...t, effects };
            })
          }));
        },

        moveTrackEffect: (trackId, oldIndex, newIndex) => {
          const live = getMatchingLiveSession();
          if (live) {
            const track = get().tracks.find((t) => t.id === trackId);
            const effects = [...(track?.effects ?? [])];
            if (
              !track ||
              oldIndex < 0 ||
              oldIndex >= effects.length ||
              newIndex < 0 ||
              newIndex >= effects.length ||
              oldIndex === newIndex
            ) {
              return;
            }
            const [moved] = effects.splice(oldIndex, 1);
            effects.splice(newIndex, 0, moved);
            live.applyOp(
              { op: "setTrackEffects", trackId, effects },
              { label: "Reorder track effects" }
            );
            return;
          }
          set((state) => ({
            tracks: state.tracks.map((t) => {
              if (t.id !== trackId) return t;
              const effects = [...(t.effects ?? [])];
              if (
                oldIndex < 0 ||
                oldIndex >= effects.length ||
                newIndex < 0 ||
                newIndex >= effects.length ||
                oldIndex === newIndex
              ) {
                return t;
              }
              const [moved] = effects.splice(oldIndex, 1);
              effects.splice(newIndex, 0, moved);
              return { ...t, effects };
            })
          }));
        },

        // ── Mixer ───────────────────────────────────────────────────────────

        setTrackVolume: (trackId, db) => {
          const live = getMatchingLiveSession();
          if (live) {
            const track = get().tracks.find((t) => t.id === trackId);
            if (!track) return;
            const volumeDb = clampMixerDb(db);
            if (track.volumeDb === volumeDb) return;
            live.applyOp(
              { op: "setTrackMixer", trackId, volumeDb },
              { label: "Adjust track volume", groupId: `track:${trackId}:volumeDb` }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, {
              volumeDb: clampMixerDb(db)
            });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackPan: (trackId, pan) => {
          const live = getMatchingLiveSession();
          if (live) {
            const track = get().tracks.find((t) => t.id === trackId);
            if (!track) return;
            const clamped = Number.isFinite(pan)
              ? Math.min(1, Math.max(-1, pan))
              : 0;
            if (track.pan === clamped) return;
            live.applyOp(
              { op: "setTrackMixer", trackId, pan: clamped },
              { label: "Adjust track pan", groupId: `track:${trackId}:pan` }
            );
            return;
          }
          set((state) => {
            const tracks = patchById(state.tracks, trackId, {
              pan: Number.isFinite(pan) ? Math.min(1, Math.max(-1, pan)) : 0
            });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setMasterVolume: (db) => {
          const live = getMatchingLiveSession();
          if (live) {
            const volumeDb = clampMixerDb(db);
            const state = get();
            if (state.master?.volumeDb === volumeDb) return;
            live.applyOp(
              {
                op: "setMasterChannel",
                master: { ...(state.master ?? {}), volumeDb }
              },
              { label: "Adjust master volume", groupId: "master:volumeDb" }
            );
            return;
          }
          set((state) => {
            const volumeDb = clampMixerDb(db);
            if (state.master?.volumeDb === volumeDb) return state;
            return { master: { ...(state.master ?? {}), volumeDb } };
          });
        },

        setMasterPan: (pan) => {
          const live = getMatchingLiveSession();
          if (live) {
            const clamped = Number.isFinite(pan)
              ? Math.min(1, Math.max(-1, pan))
              : 0;
            const state = get();
            if (state.master !== undefined && (state.master.pan ?? 0) === clamped) {
              return;
            }
            live.applyOp(
              {
                op: "setMasterChannel",
                master: {
                  ...(state.master ?? {}),
                  volumeDb: state.master?.volumeDb ?? 0,
                  pan: clamped
                }
              },
              { label: "Adjust master pan", groupId: "master:pan" }
            );
            return;
          }
          set((state) => {
            const clamped = Number.isFinite(pan) ? Math.min(1, Math.max(-1, pan)) : 0;
            if (state.master !== undefined && (state.master.pan ?? 0) === clamped) {
              return state;
            }
            return {
              master: {
                ...(state.master ?? {}),
                volumeDb: state.master?.volumeDb ?? 0,
                pan: clamped
              }
            };
          });
        },

        addMasterEffect: (effect) => {
          const live = getMatchingLiveSession();
          if (live) {
            const state = get();
            const nextEffect =
              typeof effect === "string" ? makeTrackEffect(effect) : effect;
            live.applyOp(
              {
                op: "setMasterChannel",
                master: {
                  ...(state.master ?? {}),
                  volumeDb: state.master?.volumeDb ?? 0,
                  effects: [...(state.master?.effects ?? []), nextEffect]
                }
              },
              { label: "Add master effect" }
            );
            return;
          }
          set((state) => ({
            master: {
              ...(state.master ?? {}),
              volumeDb: state.master?.volumeDb ?? 0,
              effects: [
                ...(state.master?.effects ?? []),
                typeof effect === "string" ? makeTrackEffect(effect) : effect
              ]
            }
          }));
        },

        updateMasterEffect: (effectId, patch) => {
          const live = getMatchingLiveSession();
          if (live) {
            const master = get().master;
            const effect = master?.effects?.find((e) => e.id === effectId);
            if (!master || !effect) return;
            const current = new Map<string, unknown>(Object.entries(effect));
            const unchanged = Object.entries(patch).every(([key, value]) =>
              Object.is(current.get(key), value)
            );
            if (unchanged) return;
            live.applyOp(
              {
                op: "setMasterChannel",
                master: {
                  ...master,
                  effects: (master.effects ?? []).map((e) =>
                    e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
                  )
                }
              },
              {
                label: "Update master effect",
                groupId: `master:effect:${effectId}`
              }
            );
            return;
          }
          set((state) => {
            const master = state.master;
            const effect = master?.effects?.find((e) => e.id === effectId);
            if (!master || !effect) return state;
            const current = new Map<string, unknown>(Object.entries(effect));
            const unchanged = Object.entries(patch).every(([key, value]) =>
              Object.is(current.get(key), value)
            );
            if (unchanged) return state;
            return {
              master: {
                ...master,
                effects: (master.effects ?? []).map((e) =>
                  e.id === effectId ? ({ ...e, ...patch } as TrackEffect) : e
                )
              }
            };
          });
        },

        removeMasterEffect: (effectId) => {
          const live = getMatchingLiveSession();
          if (live) {
            const master = get().master;
            if (!master?.effects?.some((e) => e.id === effectId)) return;
            live.applyOp(
              {
                op: "setMasterChannel",
                master: {
                  ...master,
                  effects: master.effects.filter((e) => e.id !== effectId)
                }
              },
              { label: "Remove master effect" }
            );
            return;
          }
          set((state) => {
            const master = state.master;
            if (!master?.effects?.some((e) => e.id === effectId)) return state;
            return {
              master: {
                ...master,
                effects: master.effects.filter((e) => e.id !== effectId)
              }
            };
          });
        },

        moveMasterEffect: (oldIndex, newIndex) => {
          const live = getMatchingLiveSession();
          if (live) {
            const master = get().master;
            const effects = [...(master?.effects ?? [])];
            if (
              !master ||
              oldIndex < 0 ||
              oldIndex >= effects.length ||
              newIndex < 0 ||
              newIndex >= effects.length ||
              oldIndex === newIndex
            ) {
              return;
            }
            const [moved] = effects.splice(oldIndex, 1);
            effects.splice(newIndex, 0, moved);
            live.applyOp(
              { op: "setMasterChannel", master: { ...master, effects } },
              { label: "Reorder master effects" }
            );
            return;
          }
          set((state) => {
            const master = state.master;
            const effects = [...(master?.effects ?? [])];
            if (
              !master ||
              oldIndex < 0 ||
              oldIndex >= effects.length ||
              newIndex < 0 ||
              newIndex >= effects.length ||
              oldIndex === newIndex
            ) {
              return state;
            }
            const [moved] = effects.splice(oldIndex, 1);
            effects.splice(newIndex, 0, moved);
            return { master: { ...master, effects } };
          });
        },

        // ── Clips ───────────────────────────────────────────────────────────

        moveClip: (
          clipId,
          deltaMs,
          toTrackId,
          snapCandidates,
          msPerPx,
          disableSnap
        ) => {
          const live = getMatchingLiveSession();
          if (live) {
            const state = get();
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return;
            let appliedDelta = deltaMs;
            if (!disableSnap && snapCandidates && msPerPx !== undefined) {
              let newStartMs = Math.max(0, clip.startMs + deltaMs);
              newStartMs = snap(
                newStartMs,
                snapCandidates,
                SNAP_THRESHOLD_PX,
                msPerPx
              );
              const endSnap = snap(
                newStartMs + clip.durationMs,
                snapCandidates,
                SNAP_THRESHOLD_PX,
                msPerPx
              );
              if (endSnap !== newStartMs + clip.durationMs) {
                newStartMs = endSnap - clip.durationMs;
              }
              appliedDelta = Math.max(0, newStartMs) - clip.startMs;
            }
            live.applyOp(
              {
                op: "moveClips",
                clipId,
                deltaMs: appliedDelta,
                ...(toTrackId !== undefined && { toTrackId }),
                linked: state.linkedSelection
              },
              { label: "Move clip" }
            );
            return;
          }
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (
              !clip ||
              !canMoveClipToTrack(state.tracks, clip, toTrackId) ||
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: true
                }
              ).has(clipId)
            ) {
              return state;
            }

            let newStartMs = Math.max(0, clip.startMs + deltaMs);

            if (!disableSnap && snapCandidates && msPerPx !== undefined) {
              newStartMs = snap(
                newStartMs,
                snapCandidates,
                SNAP_THRESHOLD_PX,
                msPerPx
              );
              const endSnap = snap(
                newStartMs + clip.durationMs,
                snapCandidates,
                SNAP_THRESHOLD_PX,
                msPerPx
              );
              if (endSnap !== newStartMs + clip.durationMs) {
                newStartMs = endSnap - clip.durationMs;
              }
            }

            newStartMs = Math.max(0, newStartMs);
            let appliedDelta = newStartMs - clip.startMs;

            // Clamp the delta once for the whole link set (or group with its
            // children and their partners) so offsets survive a drag against
            // t=0 (same rule as moveSelectedClips).
            if (
              isGroupClip(clip) ||
              (clip.linkId !== undefined && state.linkedSelection)
            ) {
              const moving = moveUnitIds(state.clips, [clipId], {
                followLinks: state.linkedSelection
              });
              const minStartMs = state.clips.reduce(
                (min, c) => (moving.has(c.id) ? Math.min(min, c.startMs) : min),
                clip.startMs
              );
              appliedDelta = Math.max(appliedDelta, -minStartMs);
              newStartMs = clip.startMs + appliedDelta;
            }

            // A group carries what it holds (D4): the children follow the same
            // delta and keep their own tracks, so their z-order is untouched.
            if (isGroupClip(clip)) {
              const moved = moveGroup(state.clips, clipId, appliedDelta, {
                followLinks: state.linkedSelection
              });
              return {
                clips: toTrackId
                  ? moved.map((c) =>
                      c.id === clipId ? { ...c, trackId: toTrackId } : c
                    )
                  : moved
              };
            }

            const linkedIds =
              state.linkedSelection && clip.linkId !== undefined
                ? new Set(
                    state.clips
                      .filter(
                        (c) => c.linkId === clip.linkId && c.id !== clipId
                      )
                      .map((c) => c.id)
                  )
                : null;

            return {
              clips: state.clips.map((c) => {
                if (c.id === clipId) {
                  return {
                    ...c,
                    startMs: newStartMs,
                    trackId: toTrackId ?? c.trackId
                  };
                }
                // Linked siblings follow the same start delta but keep their
                // own track — audio stays on the audio track.
                if (linkedIds?.has(c.id)) {
                  return {
                    ...c,
                    startMs: Math.max(0, c.startMs + appliedDelta)
                  };
                }
                return c;
              })
            };
          });
        },

        moveSelectedClips: (
          primaryClipId,
          selectedIds,
          deltaMs,
          toTrackId,
          snapCandidates,
          msPerPx,
          disableSnap
        ) => {
          const live = getMatchingLiveSession();
          if (live) {
            const state = get();
            const primary = state.clips.find((c) => c.id === primaryClipId);
            let snappedDelta = deltaMs;
            if (
              primary &&
              !disableSnap &&
              snapCandidates &&
              msPerPx !== undefined
            ) {
              const rawStart = Math.max(0, primary.startMs + deltaMs);
              const snappedStart = snap(
                rawStart,
                snapCandidates,
                SNAP_THRESHOLD_PX,
                msPerPx
              );
              snappedDelta = snappedStart - primary.startMs;
            }
            const uniqueIds = [...new Set([primaryClipId, ...selectedIds])];
            live.applyOp(
              {
                op: "moveClips",
                clipId: primaryClipId,
                selectedIds: uniqueIds,
                deltaMs: snappedDelta,
                ...(toTrackId !== undefined && { toTrackId }),
                linked: state.linkedSelection
              },
              { label: "Move clips" }
            );
            return;
          }
          set((state) => {
            const editableSelectedIds = editableUserTargets(
              state.clips,
              state.tracks,
              selectedIds,
              {
                followLinks: state.linkedSelection,
                includeGroupDescendants: true
              }
            );
            const effectivePrimaryId = editableSelectedIds.has(primaryClipId)
              ? primaryClipId
              : toTrackId === undefined
                ? editableSelectedIds.values().next().value
                : undefined;
            const primary = state.clips.find(
              (c) => c.id === effectivePrimaryId
            );
            if (
              !primary ||
              !canMoveClipToTrack(state.tracks, primary, toTrackId)
            ) {
              return state;
            }

            // Compute snapped delta based on primary clip
            let snappedDelta = deltaMs;
            if (!disableSnap && snapCandidates && msPerPx !== undefined) {
              const rawStart = Math.max(0, primary.startMs + deltaMs);
              const snappedStart = snap(
                rawStart,
                snapCandidates,
                SNAP_THRESHOLD_PX,
                msPerPx
              );
              snappedDelta = snappedStart - primary.startMs;
            }

            // Linked siblings of the selection, a selected group's descendants
            // (D4) and their linked partners all shift by the same delta and
            // keep their own tracks, so a move can't desync a link.
            const moving = moveUnitIds(state.clips, editableSelectedIds, {
              followLinks: state.linkedSelection
            });
            // Clamp the delta ONCE for everything that moves so relative
            // spacing (J-cut offsets included) survives a drag against t=0.
            const minStartMs = state.clips.reduce(
              (min, c) => (moving.has(c.id) ? Math.min(min, c.startMs) : min),
              primary.startMs
            );
            const effectiveDelta = Math.max(snappedDelta, -minStartMs);

            return {
              clips: state.clips.map((c) => {
                if (!moving.has(c.id)) return c;
                return {
                  ...c,
                  startMs: c.startMs + effectiveDelta,
                  trackId:
                    c.id === effectivePrimaryId
                      ? (toTrackId ?? c.trackId)
                      : c.trackId
                };
              })
            };
          });
        },

        // Trims change only duration/in-out points. Animations need no rewrite:
        // `compileClipAnimations` clamps windows to the clip's current duration
        // and drops windows that fall off the end at sample time.
        trimClipStart: (clipId, deltaMs) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              {
                op: "trimClip",
                clipId,
                edge: "start",
                deltaMs,
                linked: get().linkedSelection
              },
              { label: "Trim clip" }
            );
            return;
          }
          set((state) => {
            const original = state;
            let clip = state.clips.find((c) => c.id === clipId);
            if (!clip) {
              return original;
            }
            if (
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: true
                }
              ).has(clipId)
            ) {
              return original;
            }
            // A start trim of a looped clip writes it out as plain copies
            // first (CE3): the first copy keeps the id and takes the trim. The
            // unroll is kept only when the trim succeeds, so a refused trim
            // leaves the loop alone.
            const bpm = resolveTempo(state).bpm;
            let unrolled = state.clips;
            const unrollSet = new Set([clipId]);
            if (state.linkedSelection && clip.linkId !== undefined) {
              for (const c of state.clips) {
                if (c.linkId === clip.linkId) unrollSet.add(c.id);
              }
            }
            if (!isGroupClip(clip)) {
              unrolled = unrollLoopedClips(
                state.clips,
                unrollSet,
                bpm,
                createTimeOrderedUuid,
                resolveTempo(state).offsetMs
              );
              clip = unrolled.find((c) => c.id === clipId)!;
            }
            // Trimming a group pulls its children inside the new window; an
            // invalid trim throws and leaves the document alone (D4).
            if (isGroupClip(clip)) {
              try {
                return {
                  clips: trimGroup(state.clips, clipId, "start", deltaMs)
                };
              } catch {
                return original;
              }
            }
            const linkId = state.linkedSelection ? clip.linkId : undefined;
            // All-or-nothing: compute the primary AND every linked sibling
            // first. If any trim is invalid, abort so the link never desyncs.
            const trimmed = new Map<string, TimelineClip>();
            try {
              trimmed.set(clip.id, trimClip(clip, "start", deltaMs, undefined, bpm));
              if (linkId !== undefined) {
                for (const c of unrolled) {
                  if (c.id !== clipId && c.linkId === linkId) {
                    trimmed.set(c.id, trimClip(c, "start", deltaMs, undefined, bpm));
                  }
                }
              }
            } catch {
              return original;
            }
            return {
              clips: unrolled.map((c) => trimmed.get(c.id) ?? c)
            };
          });
        },

        loopClipToEnd: (clipId, endMs, windowArg) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (
              !clip ||
              (clip.mediaType !== "midi" && clip.mediaType !== "audio") ||
              !Number.isFinite(endMs) ||
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                { followLinks: false, includeGroupDescendants: false }
              ).has(clipId)
            ) {
              return state;
            }
            // A time remap plays no loop, so the grip does nothing there.
            if (hasTimeRemap(clip)) {
              return state;
            }
            const windowMs = windowArg ?? clip.loopLengthMs ?? clip.durationMs;
            const durationMs = Math.max(1, endMs - clip.startMs);
            if (durationMs === clip.durationMs) {
              return state;
            }
            const next: TimelineClip = { ...clip, durationMs };
            if (durationMs > windowMs) {
              next.loopLengthMs = windowMs;
            } else {
              delete next.loopLengthMs;
            }
            if (clip.mediaType === "audio" && clip.outPointMs !== undefined) {
              next.outPointMs =
                (clip.inPointMs ?? 0) +
                Math.min(windowMs, durationMs) * sourceRate(clip);
            }
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        trimClipEnd: (clipId, deltaMs, maxSourceDurationMs) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              {
                op: "trimClip",
                clipId,
                edge: "end",
                deltaMs,
                ...(maxSourceDurationMs !== undefined && {
                  maxSourceDurationMs
                }),
                linked: get().linkedSelection
              },
              { label: "Trim clip" }
            );
            return;
          }
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) {
              return state;
            }
            if (
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: true
                }
              ).has(clipId)
            ) {
              return state;
            }
            // The gesture delta is timeline time. Source bounds are source
            // time, so convert the remaining window by the clip's effective
            // playback rate before clamping.
            const clampedDelta = clampEndTrimDeltaToSource(
              clip,
              deltaMs,
              maxSourceDurationMs
            );
            if (isGroupClip(clip)) {
              try {
                return {
                  clips: trimGroup(state.clips, clipId, "end", clampedDelta)
                };
              } catch {
                return state;
              }
            }
            const linkId = state.linkedSelection ? clip.linkId : undefined;
            // All-or-nothing: compute the primary AND every linked sibling
            // first. If any trim is invalid, abort so the link never desyncs.
            const trimmed = new Map<string, TimelineClip>();
            try {
              trimmed.set(
                clip.id,
                trimClip(clip, "end", clampedDelta, maxSourceDurationMs)
              );
              if (linkId !== undefined) {
                for (const c of state.clips) {
                  if (c.id !== clipId && c.linkId === linkId) {
                    trimmed.set(c.id, trimClip(c, "end", clampedDelta));
                  }
                }
              }
            } catch {
              return state;
            }
            return {
              clips: state.clips.map((c) => trimmed.get(c.id) ?? c)
            };
          });
        },

        rippleTrimClipStart: (clipId, deltaMs) =>
          set((state) => {
            if (
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: true
                }
              ).has(clipId)
            ) {
              return state;
            }
            try {
              return {
                clips: rippleTrim(state.clips, clipId, "start", deltaMs, {
                  bpm: resolveTempo(state).bpm,
                  gridOffsetMs: resolveTempo(state).offsetMs,
                  lockedTrackIds: rippleFrozenTrackIds(
                    state,
                    linkedTrackIds(state.clips, clipId, state.linkedSelection)
                  ),
                  lockedClipIds: lockedUserTargetIds(state.clips, state.tracks),
                  followLinks: state.linkedSelection
                })
              };
            } catch {
              return state;
            }
          }),

        rippleTrimClipEnd: (clipId, deltaMs, maxSourceDurationMs) =>
          set((state) => {
            const clip = state.clips.find(
              (candidate) => candidate.id === clipId
            );
            if (!clip) return state;
            if (
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: true
                }
              ).has(clipId)
            ) {
              return state;
            }
            try {
              return {
                clips: rippleTrim(
                  state.clips,
                  clipId,
                  "end",
                  clampEndTrimDeltaToSource(clip, deltaMs, maxSourceDurationMs),
                  {
                    lockedTrackIds: rippleFrozenTrackIds(
                      state,
                      linkedTrackIds(state.clips, clipId, state.linkedSelection)
                    ),
                    lockedClipIds: lockedUserTargetIds(
                      state.clips,
                      state.tracks
                    ),
                    followLinks: state.linkedSelection,
                    maxSourceDurationMs
                  }
                )
              };
            } catch {
              return state;
            }
          }),

        rollClipEdge: (clipId, edge, deltaMs, sourceDurationMs) =>
          set((state) => {
            try {
              const clip = state.clips.find((c) => c.id === clipId);
              const neighbour = clip
                ? findRollNeighbour(state.clips, clip, edge)
                : undefined;
              if (!clip || !neighbour) return state;
              // Both sides of the cut (and their links) must be writable.
              const editable = editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clip.id, neighbour.id]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: false
                }
              );
              if (!editable.has(clip.id) || !editable.has(neighbour.id)) {
                return state;
              }
              deltaMs = clampEndTrimDeltaToSource(
                edge === "end" ? clip : neighbour,
                deltaMs,
                sourceDurationMs
              );
              return {
                clips: rollEdit(state.clips, clipId, edge, deltaMs, {
                  bpm: resolveTempo(state).bpm,
                  gridOffsetMs: resolveTempo(state).offsetMs,
                  followLinks: state.linkedSelection
                })
              };
            } catch {
              return state;
            }
          }),

        rippleDeleteSelected: (selectedIds) =>
          set((state) => {
            const editableIds = editableUserTargets(
              state.clips,
              state.tracks,
              selectedIds,
              { followLinks: true, includeGroupDescendants: true }
            );
            // Which clips left and the spans they covered come from the
            // pre-delete array; the shift runs over the survivors.
            const removed = state.clips.filter((c) => editableIds.has(c.id));
            if (removed.length === 0) return state;
            const survivors = removeClipsLinkAware(state.clips, editableIds);
            return {
              clips: rippleDelete([...removed, ...survivors], editableIds, {
                lockedTrackIds: rippleFrozenTrackIds(
                  state,
                  removed.map((c) => c.trackId)
                ),
                lockedClipIds: lockedUserTargetIds(state.clips, state.tracks)
              })
            };
          }),

        removeRange: (startMs, endMs, ripple) =>
          set((state) => {
            if (!(endMs > startMs)) return state;
            const targeted = targetedTrackIds(state);
            let cut = { clips: state.clips, mediaTracks: state.mediaTracks };
            for (const atMs of [startMs, endMs]) {
              const across = new Set(
                cut.clips
                  .filter(
                    (c) =>
                      targeted.has(c.trackId) &&
                      atMs > c.startMs &&
                      atMs < c.startMs + c.durationMs
                  )
                  .map((c) => c.id)
              );
              cut = splitClipsLinkAware(
                cut.clips,
                cut.mediaTracks,
                atMs,
                [
                  ...editableUserTargets(cut.clips, state.tracks, across, {
                    followLinks: true,
                    includeGroupDescendants: false
                  })
                ],
                {
                  bpm: resolveTempo(state).bpm,
                  gridOffsetMs: resolveTempo(state).offsetMs
                }
              );
            }
            const inside = new Set(
              cut.clips
                .filter(
                  (c) =>
                    targeted.has(c.trackId) &&
                    !isGroupClip(c) &&
                    c.startMs >= startMs &&
                    c.startMs + c.durationMs <= endMs
                )
                .map((c) => c.id)
            );
            const editable = editableUserTargets(
              cut.clips,
              state.tracks,
              inside,
              { followLinks: true, includeGroupDescendants: false }
            );
            const removeIds = new Set(
              [...editable].filter((id) => inside.has(id))
            );
            if (removeIds.size === 0 && !ripple) return state;
            let clips = removeClipsLinkAware(cut.clips, removeIds);
            if (ripple) {
              clips =
                planShift(clips, endMs, startMs - endMs, new Set(), {
                  lockedTrackIds: rippleFrozenTrackIds(state, targeted),
                  lockedClipIds: lockedUserTargetIds(clips, state.tracks)
                }) ?? clips;
            }
            return clips.length === state.clips.length &&
              clips.every((c, i) => c === state.clips[i])
              ? state
              : { clips, mediaTracks: cut.mediaTracks };
          }),

        closeGapAt: (trackId, timeMs) =>
          set((state) => {
            const next = closeGap(state.clips, trackId, timeMs, {
              lockedTrackIds: rippleFrozenTrackIds(state, [trackId]),
              lockedClipIds: lockedUserTargetIds(state.clips, state.tracks)
            });
            return next.length === state.clips.length &&
              next.every((c, i) => c === state.clips[i])
              ? state
              : { clips: next };
          }),

        resolveDrop: (movedIds, mode) => {
          const live = getMatchingLiveSession();
          if (live) {
            if (mode === "overlap") return;
            const state = get();
            const lockedClipIds = lockedUserTargetIds(
              state.clips,
              state.tracks
            );
            const moved = [...movedIds].filter((id) => !lockedClipIds.has(id));
            if (moved.length === 0) return;
            const untargetedTrackIds = [...state.untargetedTrackIds];
            const syncLockOffTrackIds = [...state.syncLockOffTrackIds];
            live.applyOp(
              {
                op: "resolveDropAction",
                selectedIds: moved,
                mode,
                linked: state.linkedSelection,
                ...(untargetedTrackIds.length > 0 && { untargetedTrackIds }),
                ...(syncLockOffTrackIds.length > 0 && { syncLockOffTrackIds })
              },
              { label: "Resolve drop" }
            );
            return;
          }
          set((state) => {
            if (mode === "overlap") return state;
            const lockedClipIds = lockedUserTargetIds(
              state.clips,
              state.tracks
            );
            // A locked clip in the selection did not move with the drag, so
            // it neither clears what is under it nor sets the insert point.
            const moved = new Set(
              [...movedIds].filter((id) => !lockedClipIds.has(id))
            );
            if (moved.size === 0) return state;
            return {
              clips: resolveDrop(state.clips, moved, mode, {
                bpm: resolveTempo(state).bpm,
                gridOffsetMs: resolveTempo(state).offsetMs,
                lockedTrackIds: rippleFrozenTrackIds(
                  state,
                  state.clips
                    .filter((c) => moved.has(c.id))
                    .map((c) => c.trackId)
                ),
                lockedClipIds
              })
            };
          });
        },

        updateClipDragPreview: (
          primaryClipId,
          selectedIds,
          deltaMs,
          toTrackId,
          copiedClips
        ) => {
          const state = get();
          if (dragBaseClips === null) {
            dragBaseClips = state.clips;
          }
          const baseClips = dragBaseClips;
          const editableSelectedIds = editableUserTargets(
            baseClips,
            state.tracks,
            new Set(selectedIds),
            {
              followLinks: state.linkedSelection,
              includeGroupDescendants: true
            }
          );
          const effectivePrimaryId = editableSelectedIds.has(primaryClipId)
            ? primaryClipId
            : toTrackId === undefined
              ? editableSelectedIds.values().next().value
              : undefined;
          const primary = baseClips.find((c) => c.id === effectivePrimaryId);
          if (
            !primary ||
            !canMoveClipToTrack(state.tracks, primary, toTrackId)
          ) {
            return;
          }
          const moving = moveUnitIds(baseClips, editableSelectedIds, {
            followLinks: state.linkedSelection
          });
          const minStartMs = baseClips.reduce(
            (min, c) => (moving.has(c.id) ? Math.min(min, c.startMs) : min),
            primary.startMs
          );
          const effectiveDelta = Math.max(deltaMs, -minStartMs);
          const previewClips = baseClips.map((c) => {
            if (!moving.has(c.id)) return c;
            return {
              ...c,
              startMs: c.startMs + effectiveDelta,
              trackId:
                c.id === effectivePrimaryId
                  ? (toTrackId ?? c.trackId)
                  : c.trackId
            };
          });
          const combined =
            copiedClips && copiedClips.length > 0
              ? [...previewClips, ...copiedClips]
              : previewClips;
          withoutHistory(() => {
            set({ clips: combined });
          });
        },

        cancelClipDragPreview: () => {
          if (dragBaseClips === null) {
            return;
          }
          const restored = dragBaseClips;
          dragBaseClips = null;
          withoutHistory(() => {
            set({ clips: restored });
          });
        },

        commitClipDragPreview: (
          primaryClipId,
          selectedIds,
          deltaMs,
          toTrackId,
          dropMode,
          copiedClips
        ) => {
          const baseClips = dragBaseClips ?? get().clips;
          if (dragBaseClips !== null) {
            dragBaseClips = null;
            withoutHistory(() => {
              set({ clips: baseClips });
            });
          }
          const state = get();
          const hasCopies = Boolean(copiedClips && copiedClips.length > 0);
          const uniqueIds = [...new Set([primaryClipId, ...selectedIds])];
          const live = getMatchingLiveSession();
          if (live) {
            const ops: TimelineOperation[] = [];
            if (hasCopies && copiedClips) {
              ops.push({
                op: "addClips",
                clips: copiedClips.map((clip) => ({
                  ...(clip as unknown as Record<string, unknown>),
                  trackId: clip.trackId,
                  startMs: clip.startMs,
                  durationMs: clip.durationMs
                }))
              });
            }
            const primary = state.clips.find((c) => c.id === primaryClipId);
            if (!primary) return;
            const movedTrackChanged =
              toTrackId !== undefined && toTrackId !== primary.trackId;
            if (deltaMs !== 0 || movedTrackChanged || hasCopies) {
              ops.push({
                op: "moveClips",
                clipId: primaryClipId,
                selectedIds: uniqueIds,
                deltaMs,
                ...(toTrackId !== undefined && { toTrackId }),
                linked: state.linkedSelection
              });
            }
            if (dropMode !== "overlap") {
              const lockedClipIds = lockedUserTargetIds(
                state.clips,
                state.tracks
              );
              const moved = uniqueIds.filter((id) => !lockedClipIds.has(id));
              if (moved.length > 0) {
                const untargetedTrackIds = [...state.untargetedTrackIds];
                const syncLockOffTrackIds = [...state.syncLockOffTrackIds];
                ops.push({
                  op: "resolveDropAction",
                  selectedIds: moved,
                  mode: dropMode,
                  linked: state.linkedSelection,
                  ...(untargetedTrackIds.length > 0 && { untargetedTrackIds }),
                  ...(syncLockOffTrackIds.length > 0 && { syncLockOffTrackIds })
                });
              }
            }
            if (ops.length === 0) return;
            const res =
              ops.length === 1
                ? live.applyOp(ops[0], { label: "Move clip" })
                : live.applyBatch(ops, { label: "Move clip" });
            if (res !== null && !res.ok) {
              notifyLiveFailure(
                res.message || "Could not move clip.",
                "timeline-move-failed"
              );
            }
            return;
          }
          // Offline fallback: apply copies + move + drop resolution as one undo entry.
          const run = () => {
            if (hasCopies && copiedClips) {
              get().addClips([...copiedClips]);
            }
            if (selectedIds.size > 1 && selectedIds.has(primaryClipId)) {
              get().moveSelectedClips(
                primaryClipId,
                new Set(selectedIds),
                deltaMs,
                toTrackId,
                undefined,
                undefined,
                true
              );
            } else {
              get().moveClip(
                primaryClipId,
                deltaMs,
                toTrackId,
                undefined,
                undefined,
                true
              );
            }
            if (dropMode !== "overlap") {
              get().resolveDrop(new Set(uniqueIds), dropMode);
            }
          };
          if (temporalApiRef) {
            const temporal = temporalApiRef.getState();
            temporal.beginGroup();
            try {
              run();
            } finally {
              temporal.endGroup();
            }
          } else {
            run();
          }
        },

        applyDefaultTransition: (clipIds, durationMs = DEFAULT_TRANSITION_MS) =>
          set((state) => {
            const editable = editableTransitionTargets(state, clipIds);
            let clips: TimelineClip[] = state.clips;
            for (const id of editable) {
              if (!clips.some((c) => c.id === id)) continue;
              clips = applyTransitionAtCut(
                clips,
                id,
                durationMs,
                undefined,
                transitionGrowthOptions(state)
              );
            }
            return clips === state.clips ? state : { clips };
          }),

        applyFades: (clipIds, durationMs = DEFAULT_CLIP_FADE_MS) =>
          set((state) => {
            const editable = editableTransitionTargets(state, clipIds);
            let changed = false;
            const clips = state.clips.map((clip) => {
              if (!editable.has(clip.id) || !canClipFade(clip.mediaType)) {
                return clip;
              }
              // Half the clip is the most each end can take without the two
              // fades crossing, so a clip shorter than two fades gets what
              // fits rather than nothing.
              const span = Math.floor(
                Math.min(durationMs, clip.durationMs / 2)
              );
              if (span <= 0) return clip;
              if (clip.fadeInMs === span && clip.fadeOutMs === span)
                return clip;
              changed = true;
              return { ...clip, fadeInMs: span, fadeOutMs: span };
            });
            return changed ? { clips } : state;
          }),

        applyDefaultAudioTransition: (
          clipIds,
          durationMs = DEFAULT_TRANSITION_MS
        ) =>
          set((state) => {
            const editable = editableTransitionTargets(state, clipIds);
            const editableNeighbours = editableTransitionTargets(
              state,
              new Set(state.clips.map((clip) => clip.id))
            );
            const growth = transitionGrowthOptions(state);
            const clips = applyAudioCrossfades(
              state.clips,
              editable,
              durationMs,
              {
                canEdit: (clip) => editableNeighbours.has(clip.id),
                canExtend: growth.canExtend,
                sourceDurationMs: growth.sourceDurationMs
              }
            );
            return clips === state.clips ? state : { clips: [...clips] };
          }),

        setClipsGain: (clipIds, db, mode) =>
          set((state) => {
            if (!Number.isFinite(db)) return state;
            const editable = editableTransitionTargets(state, clipIds);
            let changed = false;
            const clips = state.clips.map((clip) => {
              if (!editable.has(clip.id) || !canClipFade(clip.mediaType)) {
                return clip;
              }
              const volumeDb = clampMixerDb(
                mode === "set" ? db : (clip.volumeDb ?? 0) + db
              );
              if ((clip.volumeDb ?? 0) === volumeDb) return clip;
              changed = true;
              return { ...clip, volumeDb };
            });
            return changed ? { clips } : state;
          }),

        pasteClipAttributes: (clipIds, source, groups) =>
          set((state) => {
            const editable = editableTransitionTargets(state, clipIds);
            let changed = false;
            const clips = state.clips.map((clip) => {
              if (!editable.has(clip.id) || clip.id === source.id) {
                return clip;
              }
              const patch = attributePatch(source, clip, groups);
              if (Object.keys(patch).length === 0) return clip;
              changed = true;
              return { ...clip, ...patch };
            });
            return changed ? { clips } : state;
          }),

        clearFades: (clipIds) =>
          set((state) => {
            const editable = editableTransitionTargets(state, clipIds);
            let changed = false;
            const clips = state.clips.map((clip) => {
              if (
                !editable.has(clip.id) ||
                (!clip.fadeInMs && !clip.fadeOutMs)
              ) {
                return clip;
              }
              changed = true;
              return { ...clip, fadeInMs: 0, fadeOutMs: 0 };
            });
            return changed ? { clips } : state;
          }),

        setTransitionDuration: (clipId, durationMs) =>
          set((state) => {
            if (
              !state.clips.some((c) => c.id === clipId) ||
              !editableTransitionTargets(state, new Set([clipId])).has(clipId)
            ) {
              return state;
            }
            return {
              clips: applyTransitionAtCut(
                state.clips,
                clipId,
                durationMs,
                undefined,
                transitionGrowthOptions(state)
              )
            };
          }),

        removeTransition: (clipId) =>
          set((state) => {
            if (
              !editableTransitionTargets(state, new Set([clipId])).has(clipId)
            ) {
              return state;
            }
            return { clips: removeTransitionAtCut(state.clips, clipId) };
          }),

        setClipKeyframe: (clipId, property, atMs, value) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip || clipLockError(state, clipId)) return state;
            const animations = setKeyframe(clip, property, atMs, value);
            return {
              clips: state.clips.map((c) =>
                c.id === clipId ? { ...c, animations } : c
              )
            };
          }),

        removeClipKeyframe: (clipId, property, atMs) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip || clipLockError(state, clipId)) return state;
            const animations = removeKeyframe(clip, property, atMs);
            return {
              clips: state.clips.map((c) =>
                c.id === clipId ? { ...c, animations } : c
              )
            };
          }),

        editClipKeyframes: (clipId, edit) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip || clipLockError(state, clipId)) return state;
            const patch = edit(clip);
            if (!patch) return state;
            return {
              clips: state.clips.map((c) =>
                c.id === clipId ? { ...c, ...patch } : c
              )
            };
          }),

        addSourceRange: (asset, trackId, startMs, inMs, outMs) => {
          const base = assetToClip(asset, trackId, startMs);
          const ranged: TimelineClip =
            base.mediaType === "image"
              ? {
                  ...base,
                  durationMs: Math.max(1, outMs - inMs) || base.durationMs
                }
              : {
                  ...base,
                  inPointMs: inMs,
                  outPointMs: outMs,
                  durationMs: Math.max(1, outMs - inMs)
                };
          set((state) => ({ clips: [...state.clips, ranged] }));
          return ranged.id;
        },

        splitClipAtTime: (clipId, atMs, crossing) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              {
                op: "splitClips",
                scope: "clip",
                clipId,
                atMs,
                ...(crossing !== undefined && { crossing }),
                linked: true
              },
              { label: "Split clip" }
            );
            return;
          }
          set((state) => {
            if (
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: true,
                  includeGroupDescendants: false
                }
              ).has(clipId)
            ) {
              return state;
            }
            const next = splitClipsLinkAware(
              state.clips,
              state.mediaTracks,
              atMs,
              [clipId],
              {
                bpm: resolveTempo(state).bpm,
                gridOffsetMs: resolveTempo(state).offsetMs,
                crossing
              }
            );
            return next.clips === state.clips ? state : next;
          });
        },

        splitClipsAtTimes: (times) => {
          const live = getMatchingLiveSession();
          if (live) {
            if (times.length === 1) {
              live.applyOp(
                {
                  op: "splitClips",
                  scope: "all",
                  atMs: times[0],
                  linked: true
                },
                { label: "Split clips" }
              );
            } else if (times.length > 1) {
              live.applyBatch(
                times.map((atMs) => ({
                  op: "splitClips" as const,
                  scope: "all" as const,
                  atMs,
                  linked: true
                })),
                { label: "Split clips" }
              );
            }
            return { skipped: [] };
          }
          const skipped = new Map<string, { id: string; name: string }>();
          set((state) => {
            let clips = state.clips;
            let mediaTracks = state.mediaTracks;
            for (const atMs of times) {
              const crossing = new Set(
                clips
                  .filter(
                    (c) =>
                      !isGroupClip(c) &&
                      atMs > c.startMs &&
                      atMs < c.startMs + c.durationMs
                  )
                  .map((c) => c.id)
              );
              const targets = editableUserTargets(
                clips,
                state.tracks,
                crossing,
                { followLinks: true, includeGroupDescendants: false }
              );
              const next = splitClipsLinkAware(
                clips,
                mediaTracks,
                atMs,
                [...targets],
                {
                  bpm: resolveTempo(state).bpm,
                  gridOffsetMs: resolveTempo(state).offsetMs
                }
              );
              clips = next.clips;
              mediaTracks = next.mediaTracks;
              for (const k of next.skipped) skipped.set(k.id, k);
            }
            return clips === state.clips ? state : { clips, mediaTracks };
          });
          return { skipped: [...skipped.values()] };
        },

        splitSelectedAtPlayhead: (currentTimeMs, selectedIds, trackIds) => {
          const rightHalfIds: string[] = [];
          set((state) => {
            // Target every selected clip containing the playhead (or all clips
            // when nothing is selected). splitClipsLinkAware dedupes so a
            // sibling that is also selected is split only once.
            const requestedTargetIds = new Set(
              state.clips
                .filter(
                  (c) =>
                    (selectedIds.size > 0
                      ? selectedIds.has(c.id)
                      : trackIds === undefined || trackIds.has(c.trackId)) &&
                    currentTimeMs > c.startMs &&
                    currentTimeMs < c.startMs + c.durationMs
                )
                .map((c) => c.id)
            );
            const targetIds = editableUserTargets(
              state.clips,
              state.tracks,
              requestedTargetIds,
              { followLinks: true, includeGroupDescendants: false }
            );
            const next = splitClipsLinkAware(
              state.clips,
              state.mediaTracks,
              currentTimeMs,
              [...targetIds],
              {
                bpm: resolveTempo(state).bpm,
                gridOffsetMs: resolveTempo(state).offsetMs
              }
            );
            if (next.clips === state.clips) return state;
            const oldIds = new Set(state.clips.map((c) => c.id));
            const targetTracks = new Set(
              state.clips
                .filter((c) => targetIds.has(c.id))
                .map((c) => c.trackId)
            );
            for (const c of next.clips) {
              if (
                !oldIds.has(c.id) &&
                targetTracks.has(c.trackId) &&
                c.startMs === currentTimeMs
              ) {
                rightHalfIds.push(c.id);
              }
            }
            return next;
          });
          return rightHalfIds;
        },

        duplicateSelected: (selectedIds, offsetMs = 0, count = 1) => {
          const newIds: string[] = [];
          set((state) => {
            // A selected group brings its children, or the copy is empty.
            const requested = new Set(selectedIds);
            for (const c of state.clips) {
              if (selectedIds.has(c.id) && isGroupClip(c)) {
                for (const id of groupDescendantIds(state.clips, c.id)) {
                  requested.add(id);
                }
              }
            }
            const editable = editableUserTargets(
              state.clips,
              state.tracks,
              requested,
              { followLinks: false, includeGroupDescendants: false }
            );
            const sources = state.clips.filter((c) => editable.has(c.id));
            if (sources.length === 0) return state;
            // Copies land after the whole selection, so adjacent selected
            // clips keep their spacing and never overlap each other's copy.
            const spanMs =
              Math.max(...sources.map((c) => c.startMs + c.durationMs)) -
              Math.min(...sources.map((c) => c.startMs));
            // cloneClips remaps parentId to the copied parent (or drops it)
            // and gives fully-duplicated link groups a fresh shared linkId.
            const copies = Math.min(64, Math.max(1, Math.floor(count)));
            const newClips: TimelineClip[] = [];
            for (let n = 1; n <= copies; n++) {
              newClips.push(
                ...cloneClips(sources).map((c) => ({
                  ...c,
                  startMs: c.startMs + n * (spanMs + offsetMs)
                }))
              );
            }
            newIds.push(...newClips.map((c) => c.id));
            return { clips: [...state.clips, ...newClips] };
          });
          return newIds;
        },

        deleteSelected: (selectedIds) => {
          const live = getMatchingLiveSession();
          if (live) {
            const ids = [...selectedIds];
            if (ids.length > 0) {
              live.applyOp(
                { op: "deleteClips", selectedIds: ids, linked: true },
                { label: "Delete clips" }
              );
            }
            return;
          }
          set((state) => {
            const editableIds = editableUserTargets(
              state.clips,
              state.tracks,
              selectedIds,
              { followLinks: true, includeGroupDescendants: true }
            );
            if (editableIds.size === 0) return state;
            return { clips: removeClipsLinkAware(state.clips, editableIds) };
          });
        },

        deleteClip: (clipId, options) => {
          const linked = options?.linked ?? true;
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "deleteClips", clipId, linked },
              { label: "Delete clip" }
            );
            return;
          }
          set((state) => {
            if (
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                { followLinks: linked, includeGroupDescendants: true }
              ).has(clipId)
            ) {
              return state;
            }
            const target = state.clips.find((c) => c.id === clipId);
            const linkId = target?.linkId;
            // Deleting a group deletes the parent, not the picture: its
            // children stay where they are and stop inheriting (D4).
            const remaining =
              target && isGroupClip(target)
                ? ungroup(state.clips, clipId)
                : state.clips;
            const clips = remaining.filter((c) => c.id !== clipId);
            if (linkId !== undefined) {
              let linkedClipCount = 0;
              let lastLinkedClipIndex = -1;
              for (let j = 0; j < clips.length; j++) {
                if (clips[j].linkId === linkId) {
                  linkedClipCount++;
                  lastLinkedClipIndex = j;
                  if (linkedClipCount >= 2) break;
                }
              }
              if (linkedClipCount < 2 && lastLinkedClipIndex !== -1) {
                clips[lastLinkedClipIndex] = {
                  ...clips[lastLinkedClipIndex],
                  linkId: undefined
                };
              }
            }
            return { clips };
          });
        },

        ungroupClips: (groupIds) => {
          const state = get();
          const lockedTracks = new Set(
            state.tracks.filter((t) => t.locked).map((t) => t.id)
          );
          const targetGroupIds = [...new Set(groupIds)].filter((id) => {
            const clip = state.clips.find((c) => c.id === id);
            return clip !== undefined && isGroupClip(clip);
          });
          if (targetGroupIds.length === 0) {
            return false;
          }
          // Refuse ungrouping if any target group or any descendant (direct or
          // nested) is locked or sits on a locked track so locked clips are
          // never mutated or left pointing at a deleted parent.
          for (const gid of targetGroupIds) {
            const groupClip = state.clips.find((c) => c.id === gid);
            if (
              !groupClip ||
              groupClip.locked ||
              lockedTracks.has(groupClip.trackId)
            ) {
              return false;
            }
            const descendants = groupDescendantIds(state.clips, gid);
            for (const descendantId of descendants) {
              const descendant = state.clips.find((c) => c.id === descendantId);
              if (
                descendant &&
                (descendant.locked || lockedTracks.has(descendant.trackId))
              ) {
                return false;
              }
            }
          }
          const live = getMatchingLiveSession();
          if (live) {
            const res = live.applyOp(
              { op: "ungroupClips", selectedIds: targetGroupIds },
              { label: "Ungroup clips" }
            );
            if (res !== null && !res.ok) {
              notifyLiveFailure(
                res.message || "Could not ungroup clips.",
                "timeline-ungroup-failed"
              );
              return false;
            }
            return true;
          }
          const removeSet = new Set(targetGroupIds);
          let remaining = state.clips;
          for (const gid of targetGroupIds) {
            remaining = ungroup(remaining, gid);
          }
          set({ clips: remaining.filter((c) => !removeSet.has(c.id)) });
          return true;
        },

        // ── MIDI ──────────────────────────────────────────────────────────

        setTempo: (tempo) => {
          const live = getMatchingLiveSession();
          if (live) {
            const state = get();
            const previous = resolveTempo(state);
            if (
              state.tempo !== undefined &&
              previous.bpm === tempo.bpm &&
              previous.offsetMs === tempo.offsetMs &&
              previous.timeSignature.beatsPerBar ===
                tempo.timeSignature.beatsPerBar &&
              previous.timeSignature.beatUnit === tempo.timeSignature.beatUnit &&
              previous.key?.tonic === tempo.key?.tonic &&
              previous.key?.mode === tempo.key?.mode
            ) {
              return;
            }
            live.applyOp(
              { op: "setTempo", tempo, rescaleMidi: true },
              { label: "Set tempo" }
            );
            return;
          }
          set((state) => {
            const previous = resolveTempo(state);
            // A repeat of the stored tempo is a no-op. A document that stores
            // none is NOT: setting it to 120 changes nothing about playback but
            // does record the tempo the part was written at, which is what a
            // later change rescales from.
            if (
              state.tempo !== undefined &&
              previous.bpm === tempo.bpm &&
              previous.offsetMs === tempo.offsetMs &&
              previous.timeSignature.beatsPerBar ===
                tempo.timeSignature.beatsPerBar &&
              previous.timeSignature.beatUnit === tempo.timeSignature.beatUnit &&
              previous.key?.tonic === tempo.key?.tonic &&
              previous.key?.mode === tempo.key?.mode
            ) {
              return state;
            }
            return {
              tempo,
              clips: rescaleClipsForTempo(
                state.clips,
                state.tracks,
                previous,
                tempo
              )
            };
          });
        },

        applyDetectedBeats: (tempo, barTimesMs) =>
          set((state) => {
            const taken = new Set(
              state.markers.map((m) => Math.round(m.timeMs))
            );
            const added = barTimesMs
              .map((timeMs, index) => ({
                timeMs: Math.max(0, Math.round(timeMs)),
                label: `Bar ${index + 1}`
              }))
              .filter((bar) => !taken.has(bar.timeMs))
              .map((bar) => makeMarker(bar));
            return {
              tempo,
              clips: rescaleClipsForTempo(
                state.clips,
                state.tracks,
                resolveTempo(state),
                tempo
              ),
              markers: added.length
                ? [...state.markers, ...added]
                : state.markers
            };
          }),

        setTrackInstrument: (trackId, instrument) => {
          const live = getMatchingLiveSession();
          if (live) {
            if (get().tracks.find((t) => t.id === trackId)?.locked) {
              return;
            }
            live.applyOp(
              { op: "setTrackInstrument", trackId, instrument },
              { label: "Set track instrument" }
            );
            return;
          }
          set((state) => {
            if (state.tracks.find((t) => t.id === trackId)?.locked) {
              return state;
            }
            const tracks = patchById(state.tracks, trackId, { instrument });
            return tracks === state.tracks ? state : { tracks };
          });
        },

        setTrackAutomation: (trackId, automation) =>
          set((state) => {
            const track = state.tracks.find((t) => t.id === trackId);
            if (!track || track.locked) {
              return state;
            }
            return {
              tracks: patchById(state.tracks, trackId, {
                automation: automation.length > 0 ? automation : undefined
              })
            };
          }),

        setTrackAutomationMode: (trackId, mode) =>
          set((state) => {
            const track = state.tracks.find((t) => t.id === trackId);
            if (!track || track.locked || automationModeOf(track) === mode) {
              return state;
            }
            return {
              tracks: patchById(state.tracks, trackId, {
                automationMode: mode === "read" ? undefined : mode
              })
            };
          }),

        setTrackChords: (trackId, chords) =>
          set((state) => {
            const track = state.tracks.find((t) => t.id === trackId);
            if (!track || track.locked || track.type !== "chord") {
              return state;
            }
            return {
              tracks: patchById(state.tracks, trackId, {
                chords: sortChords(chords)
              })
            };
          }),

        setClipHarmony: (clipId, harmony) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip || clip.locked || clip.mediaType !== "midi") {
              return state;
            }
            const next: TimelineClip = { ...clip, harmony };
            if (!harmony) {
              delete next.harmony;
            }
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        addMidiClip: (opts) => {
          const clip = makeClip({
            id: createTimeOrderedUuid(),
            trackId: opts.trackId,
            name: opts.name ?? "MIDI",
            startMs: Math.max(0, opts.startMs),
            durationMs: Math.max(1, opts.durationMs),
            mediaType: "midi",
            // The notes ARE the clip's content — nothing generates it and
            // there is no asset to wait for — so it is imported+generated,
            // exactly as an authored text clip is, and no generation path
            // picks it up.
            sourceType: "imported",
            status: "generated",
            locked: false,
            versions: [],
            notes: sortNotes((opts.notes ?? []).map(createMidiNote))
          });
          set((state) => ({ clips: [...state.clips, clip] }));
          return clip.id;
        },

        setClipNotes: (clipId, notes) =>
          editMidiNotes(set, clipId, () => notes.map(createMidiNote)),

        setClipControllers: (clipId, lanes) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (
              !clip ||
              clip.mediaType !== "midi" ||
              clipLockError(state, clipId) !== null
            ) {
              return state;
            }
            if (sameControllers(clip.controllers ?? [], lanes)) {
              return state;
            }
            const problems = validateControllerLanes(lanes);
            if (problems.length > 0) {
              notifyControllerLimit(problems[0].message);
              return state;
            }
            return {
              clips: state.clips.map((c) => {
                if (c.id !== clipId) {
                  return c;
                }
                const { controllers: _previous, ...rest } = c;
                void _previous;
                return lanes.length > 0
                  ? { ...rest, controllers: lanes }
                  : rest;
              })
            };
          }),

        setMidiRegionParams: (clipId, patch) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (
              !clip ||
              clip.mediaType !== "midi" ||
              clipLockError(state, clipId) !== null
            ) {
              return state;
            }
            // A value the document cannot store (NaN, Infinity, a grid that
            // is not a division) refuses the whole patch: a NaN written to
            // the clip serializes as null and fails every later save.
            const finite = (v: number | null | undefined): boolean =>
              v === undefined || v === null || Number.isFinite(v);
            if (
              !finite(patch.transpose) ||
              !finite(patch.velocityOffset) ||
              (patch.quantize != null &&
                (!Number.isFinite(patch.quantize.strength) ||
                  !(QUANTIZE_DIVISIONS as readonly string[]).includes(
                    patch.quantize.grid
                  )))
            ) {
              return state;
            }
            const next = { ...clip };
            if (patch.transpose !== undefined) {
              const v = Math.max(-48, Math.min(48, Math.round(patch.transpose ?? 0)));
              if (v === 0) delete next.transpose;
              else next.transpose = v;
            }
            if (patch.velocityOffset !== undefined) {
              const v = Math.max(-127, Math.min(127, Math.round(patch.velocityOffset ?? 0)));
              if (v === 0) delete next.velocityOffset;
              else next.velocityOffset = v;
            }
            if (patch.quantize !== undefined) {
              if (patch.quantize === null) delete next.quantize;
              else {
                next.quantize = {
                  grid: patch.quantize.grid,
                  strength: Math.max(0, Math.min(100, patch.quantize.strength))
                };
              }
            }
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        transposeClip: (clipId, semitones) =>
          editMidiNotes(set, clipId, (notes) =>
            transposeNotes(notes, Math.trunc(semitones))
          ),

        // The grid is anchored at `tempo.offsetMs` on the timeline, the same
        // phase the piano roll draws and snaps to.
        quantizeClip: (clipId, options) =>
          editMidiNotes(set, clipId, (notes, clip, state) => {
            const tempo = resolveTempo(state);
            const phaseTick = msToTicks(
              tempo.offsetMs - clip.startMs + (clip.inPointMs ?? 0),
              tempo.bpm
            );
            return quantizeNotes(notes, { phaseTick, ...options });
          }),

        scaleClipVelocity: (clipId, factor) =>
          editMidiNotes(set, clipId, (notes) => scaleVelocity(notes, factor)),

        addClip: (clip) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              {
                op: "addClip",
                clip: {
                  ...(clip as unknown as Record<string, unknown>),
                  trackId: clip.trackId,
                  startMs: clip.startMs,
                  durationMs: clip.durationMs
                }
              },
              { label: "Add clip" }
            );
            return;
          }
          set((state) => ({
            clips: [...state.clips, clip]
          }));
        },

        addClips: (clips) => {
          const live = getMatchingLiveSession();
          if (live) {
            if (clips.length > 0) {
              live.applyOp(
                {
                  op: "addClips",
                  clips: clips.map((clip) => ({
                    ...(clip as unknown as Record<string, unknown>),
                    trackId: clip.trackId,
                    startMs: clip.startMs,
                    durationMs: clip.durationMs
                  }))
                },
                { label: "Add clips" }
              );
            }
            return;
          }
          set((state) =>
            clips.length === 0 ? state : { clips: [...state.clips, ...clips] }
          );
        },

        addImportedClip: (asset, trackId, startMs) => {
          const clip = assetToClip(asset, trackId, startMs);
          set((state) => ({ clips: [...state.clips, clip] }));
          return clip.id;
        },

        unlinkClip: (clipId) =>
          set((state) => {
            const linkId = state.clips.find((c) => c.id === clipId)?.linkId;
            if (
              !linkId ||
              state.clips.some(
                (c) => c.linkId === linkId && clipLockError(state, c.id)
              )
            ) {
              return state;
            }
            return {
              clips: state.clips.map((c) =>
                c.linkId === linkId ? { ...c, linkId: undefined } : c
              )
            };
          }),

        linkClips: (clipIds) =>
          set((state) => {
            const ids = new Set(
              state.clips
                .filter(
                  (c) =>
                    clipIds.has(c.id) &&
                    !isGroupClip(c) &&
                    !clipLockError(state, c.id)
                )
                .map((c) => c.id)
            );
            if (ids.size < 2) return state;
            const linkId = createTimeOrderedUuid();
            const relinked = state.clips.map((c) =>
              ids.has(c.id) ? { ...c, linkId } : c
            );
            const counts = new Map<string, number>();
            for (const c of relinked) {
              if (c.linkId !== undefined) {
                counts.set(c.linkId, (counts.get(c.linkId) ?? 0) + 1);
              }
            }
            return {
              clips: relinked.map((c) =>
                c.linkId !== undefined && counts.get(c.linkId) === 1
                  ? { ...c, linkId: undefined }
                  : c
              )
            };
          }),

        setClipSpeed: (clipId, speedMultiplier, options) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (
              !clip ||
              isGroupClip(clip) ||
              !Number.isFinite(speedMultiplier) ||
              speedMultiplier <= 0 ||
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: false
                }
              ).has(clipId)
            ) {
              return state;
            }
            const members =
              state.linkedSelection && clip.linkId !== undefined
                ? state.clips.filter((c) => c.linkId === clip.linkId)
                : [clip];
            // A time remap names absolute source times over the clip's window,
            // so a speed change would retime it. Trim refuses the same clip.
            if (members.some((m) => hasTimeRemap(m))) return state;
            const memberIds = new Set(members.map((m) => m.id));
            let base: readonly TimelineClip[] = state.clips;
            if (options?.ripple) {
              const growthMs = Math.max(
                ...members.map(
                  (m) =>
                    (m.durationMs * sourceRate(m)) /
                      sourceRate({ ...m, speedMultiplier }) -
                    m.durationMs
                )
              );
              const shifted = planShift(
                state.clips,
                Math.max(...members.map((m) => m.startMs + m.durationMs)),
                growthMs,
                memberIds,
                {
                  lockedTrackIds: rippleFrozenTrackIds(
                    state,
                    members.map((m) => m.trackId)
                  ),
                  lockedClipIds: lockedUserTargetIds(state.clips, state.tracks)
                }
              );
              if (!shifted) return state;
              base = shifted;
            }
            const planned = members.map((m) => {
              const newRate = sourceRate({ ...m, speedMultiplier });
              const targetMs = (m.durationMs * sourceRate(m)) / newRate;
              const nextStartMs = base.reduce(
                (min, c) =>
                  c.trackId === m.trackId &&
                  !memberIds.has(c.id) &&
                  c.startMs > m.startMs
                    ? Math.min(min, c.startMs)
                    : min,
                Number.POSITIVE_INFINITY
              );
              const allowedMs = Math.max(m.durationMs, nextStartMs - m.startMs);
              return { m, newRate, targetMs, overflowMs: targetMs - allowedMs };
            });
            const overflowMs = Math.max(0, ...planned.map((p) => p.overflowMs));
            const next = new Map<string, TimelineClip>();
            for (const { m, newRate, targetMs } of planned) {
              const durationMs = Math.max(1, targetMs - overflowMs);
              const retimed: TimelineClip = {
                ...m,
                speedMultiplier,
                durationMs
              };
              // The loop window keeps its source length, so it scales too.
              if (m.loopLengthMs !== undefined) {
                retimed.loopLengthMs =
                  (m.loopLengthMs * sourceRate(m)) / newRate;
              }
              if (overflowMs > 0 && m.outPointMs !== undefined) {
                retimed.outPointMs = (m.inPointMs ?? 0) + durationMs * newRate;
              }
              // Words are timed on the clip's clock, which the new speed
              // stretches by the same factor as the clip.
              if (m.caption) {
                retimed.caption = retimeCaption(
                  m.caption,
                  0,
                  sourceRate(m) / newRate
                );
              }
              next.set(m.id, retimed);
            }
            return { clips: base.map((c) => next.get(c.id) ?? c) };
          }),

        rateStretchClip: (clipId, edge, durationMs) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (
              !clip ||
              !editableUserTargets(
                state.clips,
                state.tracks,
                new Set([clipId]),
                {
                  followLinks: state.linkedSelection,
                  includeGroupDescendants: false
                }
              ).has(clipId)
            ) {
              return state;
            }
            const memberIds = new Set(
              state.linkedSelection && clip.linkId !== undefined
                ? state.clips
                    .filter((c) => c.linkId === clip.linkId)
                    .map((c) => c.id)
                : [clip.id]
            );
            const clips = rateStretchClips(
              state.clips,
              memberIds,
              clipId,
              edge,
              durationMs
            );
            return clips.every((c, i) => c === state.clips[i])
              ? state
              : { clips };
          }),

        slideClip: (clipId, deltaMs, sourceDurationMsFor) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return state;
            const memberIds = new Set(
              state.linkedSelection && clip.linkId !== undefined
                ? state.clips
                    .filter((c) => c.linkId === clip.linkId)
                    .map((c) => c.id)
                : [clip.id]
            );
            let clips: readonly TimelineClip[];
            try {
              clips = slideClips(
                state.clips,
                memberIds,
                deltaMs,
                sourceDurationMsFor
              );
            } catch {
              return state;
            }
            if (clips === state.clips) return state;
            // The members and every neighbour the slide trims must be
            // writable.
            const touched = new Set(
              clips.filter((c, i) => c !== state.clips[i]).map((c) => c.id)
            );
            const editable = editableUserTargets(
              state.clips,
              state.tracks,
              touched,
              { followLinks: false, includeGroupDescendants: false }
            );
            return [...touched].every((id) => editable.has(id))
              ? { clips: [...clips] }
              : state;
          }),

        groupClips: (clipIds) => {
          const state = get();
          const editable = editableUserTargets(
            state.clips,
            state.tracks,
            new Set(clipIds),
            {
              followLinks: state.linkedSelection,
              includeGroupDescendants: true
            }
          );
          const members = state.clips.filter((c) => editable.has(c.id));
          if (members.length < 2) return null;
          const startMs = Math.min(...members.map((m) => m.startMs));
          const endMs = Math.max(
            ...members.map((m) => m.startMs + m.durationMs)
          );
          const trackIndexOf = (trackId: string) => {
            const index = state.tracks.findIndex((t) => t.id === trackId);
            return index < 0 ? Number.MAX_SAFE_INTEGER : index;
          };
          // The group sits on the topmost member's track so its bracket
          // renders above what it holds; children keep their tracks (I9).
          const topTrackId = members.reduce((top, m) =>
            trackIndexOf(m.trackId) < trackIndexOf(top.trackId) ? m : top
          ).trackId;
          const group = makeClip({
            trackId: topTrackId,
            name: "Group",
            mediaType: "group",
            sourceType: "imported",
            status: "generated",
            startMs,
            durationMs: Math.max(1, endMs - startMs)
          });
          set({
            clips: [
              ...state.clips.map((c) =>
                editable.has(c.id) ? { ...c, parentId: group.id } : c
              ),
              group
            ]
          });
          return group.id;
        },

        patchClip: (clipId, patch) => {
          const live = getMatchingLiveSession();
          if (live) {
            const keys = Object.keys(patch);
            if (keys.length === 0) return;
            // Translate explicit `undefined` removals to `null` because JSON
            // serialization strips `undefined` keys, while the timeline core
            // erases fields whose patch value is `null`.
            const wirePatch: Record<string, unknown> = {};
            for (const key of keys) {
              const value = (patch as Record<string, unknown>)[key];
              wirePatch[key] = value === undefined ? null : value;
            }
            const groupId =
              keys.length === 1 ? `clip:${clipId}:${keys[0]}` : undefined;
            const res = live.applyOp(
              {
                op: "patchClip",
                clipId,
                patch: wirePatch
              },
              {
                label: "Edit clip",
                ...(groupId !== undefined && { groupId })
              }
            );
            if (res !== null && !res.ok) {
              notifyLiveFailure(
                res.message || "Could not update clip.",
                "timeline-patch-failed"
              );
            }
            return;
          }
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            // Clip gone → nothing to patch. Return the SAME state so no
            // subscriber re-renders and no undo entry is pushed.
            if (!clip) {
              return state;
            }
            // Shallow-equal patch → the result would be value-identical, so
            // skip the array allocation entirely.
            const keys = Object.keys(patch) as Array<keyof TimelineClip>;
            const unchanged = keys.every((k) => Object.is(clip[k], patch[k]));
            if (unchanged) {
              return state;
            }
            return {
              clips: state.clips.map((c) => {
                if (c.id !== clipId) return c;
                const next = { ...c, ...patch };
                // An effect's keys go when the effect goes.
                if ("effects" in patch && next.paramCurves) {
                  const curves = paramCurvesForEffects(
                    next.paramCurves,
                    next.effects
                  );
                  if (curves) next.paramCurves = curves;
                  else delete next.paramCurves;
                }
                return next;
              })
            };
          });
        },

        // patchClip replaces the `animations` array wholesale (spread, no
        // array merge) and flows through the temporal middleware, so this is
        // just a typed, discoverable entry point for animation edits.
        setClipAnimations: (clipId, animations) =>
          get().patchClip(clipId, { animations }),

        bakeAudioAnimation: async (body) => {
          const sequenceId = get().sequenceId;
          if (!sequenceId) {
            throw new Error("No timeline is open.");
          }

          // The bake measures and writes against the STORED document, so the
          // open one is persisted first — unconditionally, because a save that
          // is only "probably" unnecessary is not worth the chance that the
          // reload below hands the user back a document without their last
          // edit. Autosave's own debounce may have the same bytes in flight;
          // it is single-flight against the same token, so the loser reports a
          // conflict rather than writing twice.
          // What the server now holds, and so the base the bake's own write
          // is merged against below — captured from the document that was
          // SENT, not from the store after the save, which may already carry
          // an edit the user made while the save was in flight.
          const base = await persistOpenDocument(get, sequenceId);

          const result = await postAudioAnimationBake(sequenceId, body);
          const sequence = await trpcClient.timeline.get.query({
            id: sequenceId
          });

          // The editor may have moved to another sequence while the bake ran;
          // loading this one over it is the clobber every reload path avoids.
          if (get().sequenceId !== sequenceId) return result;

          const { pending } = adoptServerSequence(
            get,
            sequence,
            base,
            [result.clip_id || body.target_clip_id],
            // The id of the curve THIS bake wrote, so an append beside an
            // earlier bake of the same property adopts the new curve.
            bakedAudioAnimationField(
              result.property || body.property,
              result.animationId
            )
          );
          return pending ? { ...result, pendingUserResolution: true } : result;
        },

        setGeneratedMatteKnobs: (clipId, knobs) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            const matte = clip?.generatedMatte;
            if (!clip || !matte) return state;
            const next: ClipGeneratedMatte = { ...matte };
            if (knobs.invert !== undefined) next.invert = knobs.invert;
            if (knobs.strength !== undefined) {
              next.strength = Math.min(1, Math.max(0, knobs.strength));
            }
            if (knobs.featherPx !== undefined) {
              next.featherPx = Math.max(0, knobs.featherPx);
            }
            // A knob set to the value it already holds is not an edit, so it
            // gets no undo entry and no re-render.
            if (
              next.invert === matte.invert &&
              next.strength === matte.strength &&
              next.featherPx === matte.featherPx
            ) {
              return state;
            }
            return {
              clips: state.clips.map((c) =>
                c.id === clipId ? { ...c, generatedMatte: next } : c
              )
            };
          }),

        selectGeneratedMatteVersion: (clipId, assetId) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return state;
            const next = selectMatteVersionOnClip(clip, assetId);
            if (next === clip) return state;
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        clearGeneratedMatte: (clipId) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return state;
            const next = clearMatteOnClip(clip);
            if (next === clip) return state;
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        bindToTrack: (clipId, trackId, mode, opts = {}) => {
          if (mode !== "position" && mode !== "position_scale") return;
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return state;
            const trackBinding: TimelineClip["trackBinding"] = {
              trackId,
              mode
            };
            if (opts.offset !== undefined) trackBinding.offset = opts.offset;
            if (opts.scale !== undefined) trackBinding.scale = opts.scale;
            if (opts.rotationOffset !== undefined) {
              trackBinding.rotationOffset = opts.rotationOffset;
            }
            if (opts.smoothing !== undefined) {
              trackBinding.smoothing = opts.smoothing;
            }
            return {
              clips: state.clips.map((c) =>
                c.id === clipId ? { ...c, trackBinding } : c
              )
            };
          });
        },

        unbindTrack: (clipId) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip || !clip.trackBinding) return state;
            return {
              clips: state.clips.map((c) => {
                if (c.id !== clipId) return c;
                const { trackBinding: _dropped, ...rest } = c;
                return rest;
              })
            };
          }),

        setClipReframeSubject: (clipId, mode, trackId, options = {}) =>
          set((state) => ({
            clips: state.clips.map((clip) => {
              if (clip.id !== clipId) return clip;
              const reframe = {
                ...(clip.reframe ?? { mode }),
                mode,
                ...options
              };
              if (mode === "track" && trackId) {
                return { ...clip, reframe: { ...reframe, trackId } };
              }
              const { trackId: _trackId, ...withoutTrack } = reframe;
              return { ...clip, reframe: withoutTrack };
            })
          })),

        addClipReframeKeyframe: (clipId, sourceMs, x, y, zoom) =>
          set((state) => ({
            clips: state.clips.map((clip) => {
              if (clip.id !== clipId) return clip;
              const reframe = clip.reframe ?? { mode: "auto" as const };
              const keyframe: {
                sourceMs: number;
                x: number;
                y: number;
                zoom?: number;
              } = { sourceMs, x, y };
              if (zoom !== undefined) {
                keyframe.zoom = zoom;
              }
              return {
                ...clip,
                reframe: addReframeKeyframeOnClip(reframe, keyframe)
              };
            })
          })),

        clearClipReframe: (clipId) =>
          set((state) => ({
            clips: state.clips.map((clip) =>
              clip.id === clipId ? clearReframeOnClip(clip) : clip
            )
          })),

        isolateSubject: async (clipId, options) => {
          const sequenceId = get().sequenceId;
          if (!sequenceId) {
            throw new Error("No timeline is open.");
          }
          const clip = get().clips.find((c) => c.id === clipId);
          if (!clip) {
            throw new Error(`Clip ${clipId} not found`);
          }
          const previous = clip.generatedMatte;

          const {
            pollIntervalMs = MATTE_POLL_INTERVAL_MS,
            timeoutMs = MATTE_POLL_TIMEOUT_MS,
            ...body
          } = options;

          /**
           * The matte this action writes optimistically at `status`. Pure, so
           * the merge base below can carry the same placeholder built from the
           * clip as it was SENT instead of reading it back off the store.
           */
          const placeholderMatte = (
            source: TimelineClip,
            status: ClipGeneratedMatte["status"],
            error?: string
          ): ClipGeneratedMatte => {
            // A new run supersedes the last failure's reason.
            const { error: _superseded, ...kept } = previous ?? {};
            const matte: ClipGeneratedMatte = {
              // Nothing has been cut yet on a first run, so the placeholder
              // carries no asset — the scene model draws a matte only when it
              // is `ready`, so it never reaches the picture.
              assetId: "",
              sourceAssetId: source.currentAssetId ?? "",
              sourceRange: { fromMs: 0, toMs: 0 },
              settings: { provider: body.provider, model: body.model },
              ...kept,
              status
            };
            if (error) matte.error = error;
            return matte;
          };

          /** Write one status onto the clip's matte without touching the rest. */
          const mark = (
            status: ClipGeneratedMatte["status"],
            error?: string
          ): void => {
            set((state) => ({
              clips: state.clips.map((c) =>
                c.id === clipId
                  ? { ...c, generatedMatte: placeholderMatte(c, status, error) }
                  : c
              )
            }));
          };

          /** The failure in front of the user, with the provider's reason. */
          const notifyFailure = (reason: string | undefined): void => {
            useNotificationStore.getState().addNotification({
              type: "error",
              alert: true,
              content: reason
                ? `Isolate subject failed: ${reason}`
                : "Isolate subject failed."
            });
          };

          /**
           * Take back the document the server wrote, in one undo entry,
           * merged against `base` so an edit the user made while the matte ran
           * survives. Answers with the SERVER's copy of the clip — whether the
           * run has settled is a question about the row, not about the draft —
           * and with the base for the next round.
           */
          const adopt = async (
            base: TimelineSyncedDoc
          ): Promise<{
            clip: TimelineClip | undefined;
            base: TimelineSyncedDoc;
            pending: boolean;
          }> => {
            const sequence = await trpcClient.timeline.get.query({
              id: sequenceId
            });
            const clips = (sequence.clips ?? []) as TimelineClip[];
            // The editor may have moved to another sequence while the matte
            // ran; loading this one over it is the clobber every reload path
            // avoids.
            if (get().sequenceId !== sequenceId) {
              return { clip: undefined, base, pending: false };
            }
            const adopted = adoptServerSequence(
              get,
              sequence,
              base,
              [clipId],
              GENERATED_MATTE_FIELD
            );
            return {
              clip: clips.find((c) => c.id === clipId),
              base: adopted.synced,
              pending: adopted.pending
            };
          };

          try {
            // The segmentation reads the STORED document, so the open one is
            // persisted first — unconditionally, for the reason the audio bake
            // gives above.
            const persisted = await persistOpenDocument(get, sequenceId);

            mark("generating");
            // What the server started from: the document that was SENT, with
            // this action's own placeholder folded onto the target clip. The
            // placeholder is optimistic state, not a user edit — leaving it
            // out of the base would make the clip read as edited on both sides
            // and the merge would refuse the matte the run produced.
            //
            // Only the placeholder is folded in: reading the marked clip back
            // off the store would carry in every edit the user made while the
            // save was in flight, and telling the merge those already existed
            // on the server is how a rename made during the save was silently
            // reverted to the server's copy.
            const sent = persisted;
            const sentClip = sent.clips.find((c) => c.id === clipId);
            let base: TimelineSyncedDoc = sentClip
              ? {
                  ...sent,
                  clips: sent.clips.map((c) =>
                    c.id === clipId
                      ? {
                          ...sentClip,
                          generatedMatte: placeholderMatte(
                            sentClip,
                            "generating"
                          )
                        }
                      : c
                  )
                }
              : sent;

            const result = await postIsolateSubject(sequenceId, {
              ...body,
              clip_id: clipId
            });

            if (result.status !== "generating") {
              const settled = await adopt(base);
              // A run that failed still answers 200, with the provider's
              // reason, so the failure is reported here and not only inline.
              if (result.status === "failed") notifyFailure(result.error);
              return settled.pending
                ? { ...result, pendingUserResolution: true }
                : result;
            }

            // The generation outlives this call's socket and settles in the
            // document, so waiting for it is reading the row until it stops
            // saying "generating".
            const deadline = Date.now() + timeoutMs;
            // A round the draft refused stays refused until the user answers
            // the banner, so the flag survives the rounds that follow it.
            let pendingUserResolution = false;
            const answer = ():
              | IsolateSubjectResult
              | (IsolateSubjectResult & PendingUserResolution) =>
              pendingUserResolution
                ? { ...result, pendingUserResolution: true }
                : result;
            for (;;) {
              await sleep(pollIntervalMs);
              if (get().sequenceId !== sequenceId) return answer();
              const settled = await adopt(base);
              base = settled.base;
              pendingUserResolution = pendingUserResolution || settled.pending;
              if (
                settled.clip === undefined ||
                (settled.clip.generatedMatte?.status ?? "ready") !==
                  "generating"
              ) {
                return answer();
              }
              if (Date.now() >= deadline) return answer();
            }
          } catch (error) {
            // A run that never landed costs the clip nothing: the result it had
            // goes back exactly as it was, and only a clip with no result to
            // keep gets a `failed` marker carrying the reason — the same rule
            // the server-side capability follows. A failed first run's marker
            // carries no mask, so it is not a result to put back.
            const reason = error instanceof Error ? error.message : undefined;
            if (get().clips.some((c) => c.id === clipId)) {
              if (previous && previous.assetId !== "") {
                set((state) => ({
                  clips: state.clips.map((c) =>
                    c.id === clipId ? { ...c, generatedMatte: previous } : c
                  )
                }));
              } else {
                mark("failed", reason);
              }
            }
            notifyFailure(reason);
            return null;
          }
        },

        restoreVersion: (clipId, versionId) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return state;
            const next = selectTake(clip, versionId);
            if (next === clip) return state;
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        applyTake: (clipId, versionId) => {
          const clip = get().clips.find((c) => c.id === clipId);
          if (!clip) return `Clip ${clipId} not found`;
          const locked = clipLockError(get(), clipId);
          if (locked) return locked;
          const result = applyTakeToClip(clip, versionId);
          if (result.error) return result.error;
          if (result.clip === clip) return null;
          set((state) => ({
            clips: state.clips.map((c) => (c.id === clipId ? result.clip : c))
          }));
          return null;
        },

        renameTake: (clipId, versionId, label) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) return state;
            const next = renameTakeOnClip(clip, versionId, label);
            if (next === clip) return state;
            return {
              clips: state.clips.map((c) => (c.id === clipId ? next : c))
            };
          }),

        deleteTake: (clipId, versionId) => {
          const clip = get().clips.find((c) => c.id === clipId);
          if (!clip) return `Clip ${clipId} not found`;
          const locked = clipLockError(get(), clipId);
          if (locked) return locked;
          const { clip: next, error } = deleteTakeOnClip(clip, versionId);
          if (error) return error;
          set((state) => ({
            clips: state.clips.map((c) => (c.id === clipId ? next : c))
          }));
          return null;
        },

        duplicateClip: async (clipId, deltaMs = 0) => {
          const src = get().clips.find((c) => c.id === clipId);
          if (!src) {
            throw new Error(`Clip ${clipId} not found`);
          }

          if (get().tracks.find((t) => t.id === src.trackId)?.locked) {
            throw new Error(`Unlock the track to duplicate "${src.name}".`);
          }
          let newClipId: string | undefined;
          set((state) => {
            const currentSrc = state.clips.find((c) => c.id === clipId);
            if (!currentSrc) {
              return state;
            }
            // Imported media has nothing to regenerate, so its copy keeps the
            // asset. A generated clip's copy is a fresh draft of the binding.
            const media =
              currentSrc.sourceType === "imported"
                ? {}
                : {
                    status: "draft" as const,
                    currentAssetId: undefined,
                    lastGeneratedHash: undefined,
                    versions: []
                  };
            const newClip = makeClip({
              ...currentSrc,
              id: createTimeOrderedUuid(),
              startMs: currentSrc.startMs + currentSrc.durationMs + deltaMs,
              workflowId: currentSrc.workflowId,
              paramOverrides: currentSrc.paramOverrides
                ? structuredClone(currentSrc.paramOverrides)
                : undefined,
              pattern: currentSrc.pattern
                ? structuredClone(currentSrc.pattern)
                : undefined,
              ...media,
              locked: false,
              // A lone duplicate is not linked to the source group.
              linkId: undefined,
              // Copy animations with fresh ids so the two clips edit
              // independently (trim/split re-derive windows per clip).
              animations: currentSrc.animations?.map((a) => ({
                ...a,
                id: createTimeOrderedUuid()
              })),
              versions:
                currentSrc.sourceType === "imported"
                  ? structuredClone(currentSrc.versions)
                  : []
            });
            newClipId = newClip.id;
            return { clips: [...state.clips, newClip] };
          });

          if (!newClipId) {
            throw new Error(
              `Source clip ${clipId} was deleted before duplicate could be created`
            );
          }
          return newClipId;
        },

        setClipLocked: (clipId, locked) =>
          set((state) => {
            const clips = patchById(state.clips, clipId, { locked });
            return clips === state.clips ? state : { clips };
          }),

        applyShotTake: (boardId, shotId, take) => {
          const followers = new Set(
            clipsFollowingShot(get().clips, boardId, shotId).map((c) => c.id)
          );
          const changed: string[] = [];
          set((state) => {
            const clips = state.clips.map((clip) => {
              if (!followers.has(clip.id)) {
                return clip;
              }
              const next = applyShotTakeToClip(clip, take);
              if (next !== clip) {
                changed.push(clip.id);
              }
              return next;
            });
            return changed.length > 0 ? { clips } : state;
          });
          return changed;
        },

        replaceClipOutput: (clipId, assetId) =>
          set((state) => {
            if (clipLockError(state, clipId)) return state;
            const clips = patchById(state.clips, clipId, {
              currentAssetId: assetId
            });
            return clips === state.clips ? state : { clips };
          }),

        markClipsStaleForWorkflow: (workflowId) =>
          set((state) => {
            // Skip the allocation when nothing actually changes status.
            const hasChange = state.clips.some(
              (c) => c.workflowId === workflowId && c.status !== "stale"
            );
            if (!hasChange) {
              return state;
            }
            return {
              clips: state.clips.map((c) =>
                c.workflowId === workflowId && c.status !== "stale"
                  ? { ...c, status: "stale" }
                  : c
              )
            };
          }),

        setParamOverride: (clipId, inputNodeName, value) =>
          set((state) => {
            const clip = state.clips.find((c) => c.id === clipId);
            if (!clip) {
              return state;
            }
            // Mark as stale only when the clip has already been generated.
            const status: TimelineClip["status"] = clip.lastGeneratedHash
              ? "stale"
              : clip.status;
            const unchanged =
              Object.is(clip.paramOverrides?.[inputNodeName], value) &&
              clip.status === status;
            if (unchanged) {
              return state;
            }
            return {
              clips: state.clips.map((c) => {
                if (c.id !== clipId) return c;
                const paramOverrides = {
                  ...(c.paramOverrides ?? {}),
                  [inputNodeName]: value
                };
                return { ...c, paramOverrides, status };
              })
            };
          }),

        applyInputDrift: (workflowId, added, removed) =>
          set((state) => {
            let changed = false;
            const clips = state.clips.map((c) => {
              if (c.workflowId !== workflowId) return c;
              const current = c.paramOverrides ?? {};
              const hasAddition = added.some(({ name }) => !(name in current));
              const hasRemoval = removed.some((name) => name in current);
              if (!hasAddition && !hasRemoval) {
                return c;
              }
              changed = true;
              const overrides = { ...current };
              for (const { name, defaultValue } of added) {
                if (!(name in overrides)) {
                  overrides[name] = defaultValue;
                }
              }
              for (const name of removed) {
                delete overrides[name];
              }
              return { ...c, paramOverrides: overrides };
            });
            return changed ? { clips } : state;
          }),

        setClipsOutputNode: (workflowId, selectedOutputNodeId) =>
          set((state) => ({
            clips: state.clips.map((c) =>
              c.workflowId === workflowId
                ? { ...c, selectedOutputNodeId, status: "stale" }
                : c
            )
          })),

        addGeneratedClip: async (sourceWorkflowId, trackId, startMs, opts) => {
          const sequenceId = get().sequenceId;
          if (!sequenceId) {
            throw new Error("No timeline sequence loaded");
          }

          const newClip = await trpcClient.timeline.clips.create.mutate({
            id: sequenceId,
            trackId,
            startMs,
            sourceWorkflowId,
            selectedOutputNodeId: opts?.selectedOutputNodeId,
            mediaTypeOverride: opts?.mediaTypeOverride
          });

          // The wire schema and the store's TimelineClip type the loose
          // forward-compat strings the same way, and the compiler tolerates a
          // value it cannot read at sample time, so the cast is safe here.
          set((state) => ({
            clips: [...state.clips, newClip as TimelineClip]
          }));

          return newClip.id;
        },

        addDirectGenClip: (opts) => {
          const bindingKind: ClipBindingKind =
            opts.bindingKind ?? "text-to-image";
          const mediaType = opts.mediaType ?? "image";
          const durationMs = opts.durationMs ?? 4000;
          const trimmedPrompt = opts.prompt.trim();
          const fallbackName =
            trimmedPrompt.length > 0
              ? trimmedPrompt.slice(0, 40)
              : bindingKind === "image-to-image"
                ? "Image-to-Image"
                : bindingKind === "text-to-video"
                  ? "Text-to-Video"
                  : bindingKind === "image-to-video"
                    ? "Image-to-Video"
                    : bindingKind === "text-to-music"
                      ? "Text-to-Music"
                      : bindingKind === "text-to-audio"
                        ? "Text-to-Audio"
                        : "Text-to-Image";

          const clip = makeClip({
            id: createTimeOrderedUuid(),
            name: opts.name ?? fallbackName,
            trackId: opts.trackId,
            startMs: opts.startMs,
            durationMs,
            mediaType,
            sourceType: "generated",
            bindingKind,
            prompt: opts.prompt,
            provider: opts.provider,
            model: opts.model,
            voice: opts.voice,
            sourceClipId: opts.sourceClipId ?? null,
            width: opts.width,
            height: opts.height,
            aspectRatio: opts.aspectRatio,
            resolution: opts.resolution,
            ...(opts.referenceImageIds?.length && {
              referenceImageIds: [...opts.referenceImageIds]
            }),
            ...(opts.referenceEntityIds?.length && {
              referenceEntityIds: [...opts.referenceEntityIds]
            }),
            strength: opts.strength,
            numInferenceSteps: opts.numInferenceSteps,
            status: "draft",
            locked: false,
            versions: []
          });

          set((state) => ({ clips: [...state.clips, clip] }));
          const addedKind = modelKindForBinding(bindingKind);
          if (addedKind && opts.provider && opts.model) {
            useLastModelStore.getState().remember(addedKind, {
              provider: opts.provider,
              model: opts.model,
              voice: opts.voice
            });
          }
          return clip.id;
        },

        setClipPrompt: (clipId, prompt) =>
          set((state) => ({
            clips: state.clips.map((c) => {
              if (c.id !== clipId) return c;
              // Mark stale once a render exists, so the inspector hints "regenerate".
              const status: TimelineClip["status"] =
                c.lastGeneratedHash || c.currentAssetId ? "stale" : c.status;
              return { ...c, prompt, status };
            })
          })),

        setClipDirectGenModel: (clipId, provider, model) => {
          set((state) => ({
            clips: state.clips.map((c) => {
              if (c.id !== clipId) return c;
              const status: TimelineClip["status"] =
                c.lastGeneratedHash || c.currentAssetId ? "stale" : c.status;
              return { ...c, provider, model, status };
            })
          }));
          const clip = get().clips.find((c) => c.id === clipId);
          const kind = modelKindForBinding(clip?.bindingKind);
          if (kind) {
            useLastModelStore
              .getState()
              .remember(kind, { provider, model, voice: clip?.voice });
          }
        },

        patchClipBinding: (clipId, patch) => {
          set((state) => ({
            clips: state.clips.map((c) => {
              if (c.id !== clipId) return c;
              const status: TimelineClip["status"] =
                c.lastGeneratedHash || c.currentAssetId ? "stale" : c.status;
              return { ...c, ...patch, status };
            })
          }));
          if (patch.provider && patch.model) {
            const clip = get().clips.find((c) => c.id === clipId);
            const kind = modelKindForBinding(clip?.bindingKind);
            if (kind) {
              useLastModelStore.getState().remember(kind, {
                provider: patch.provider,
                model: patch.model,
                voice: patch.voice ?? clip?.voice
              });
            }
          }
        },

        regenerateAsCopy: (clipId, deltaMs = 0) => {
          const source = get().clips.find((c) => c.id === clipId);
          if (
            source &&
            get().tracks.find((t) => t.id === source.trackId)?.locked
          ) {
            throw new Error(`Unlock the track to copy "${source.name}".`);
          }
          let newId: string | undefined;
          set((state) => {
            const src = state.clips.find((c) => c.id === clipId);
            if (!src) return state;
            const clone = makeClip({
              ...src,
              id: createTimeOrderedUuid(),
              startMs: src.startMs + src.durationMs + deltaMs,
              // The copy is a new clip, not a member of the source's link
              // group or group, and its animations edit independently.
              linkId: undefined,
              parentId: undefined,
              animations: src.animations?.map((a) => ({
                ...a,
                id: createTimeOrderedUuid()
              })),
              // Clone independent overrides / binding so edits diverge.
              paramOverrides: src.paramOverrides
                ? structuredClone(src.paramOverrides)
                : undefined,
              pattern: src.pattern ? structuredClone(src.pattern) : undefined,
              // Reset render state so it generates fresh.
              status: "draft",
              locked: false,
              currentAssetId: undefined,
              lastGeneratedHash: undefined,
              inPointMs: undefined,
              outPointMs: undefined,
              // The fresh generation has no window to repeat.
              loopLengthMs: undefined,
              versions: []
            });
            newId = clone.id;
            return { clips: [...state.clips, clone] };
          });
          if (!newId) {
            throw new Error(`Clip ${clipId} not found`);
          }
          return newId;
        },

        setTranscriptAndClips: (patch) =>
          set((state) => {
            const transcript = patch.transcript ?? state.transcript;
            const clips = patch.clips ?? state.clips;
            const durationMs = patch.durationMs ?? state.durationMs;
            // Transcript ripple/reflow ops return the SAME array reference when
            // nothing changed; skip the state update entirely so a no-op edit
            // doesn't re-render subscribers or push an undo entry.
            if (
              transcript === state.transcript &&
              clips === state.clips &&
              durationMs === state.durationMs
            ) {
              return state;
            }
            return { transcript, clips, durationMs };
          }),

        addMarker: (input) => {
          const marker = makeMarker({
            timeMs: Math.max(0, Math.round(input.timeMs)),
            label: input.label ?? ""
          });
          if (input.color !== undefined) marker.color = input.color;
          if (input.note !== undefined) marker.note = input.note;
          if (input.durationMs !== undefined && input.durationMs > 0) {
            marker.durationMs = Math.round(input.durationMs);
          }
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              {
                op: "markers.add",
                id: marker.id,
                timeMs: marker.timeMs,
                label: marker.label,
                ...(marker.color !== undefined && { color: marker.color }),
                ...(marker.note !== undefined && { note: marker.note }),
                ...(marker.durationMs !== undefined && {
                  durationMs: marker.durationMs
                })
              },
              { label: "Add marker", allowIndependent: true }
            );
            return marker;
          }
          set((state) => ({ markers: [...state.markers, marker] }));
          return marker;
        },

        deleteMarker: (markerId) => {
          const live = getMatchingLiveSession();
          if (live) {
            live.applyOp(
              { op: "markers.remove", id: markerId },
              { label: "Delete marker", allowIndependent: true }
            );
            return;
          }
          set((state) => {
            const markers = state.markers.filter((m) => m.id !== markerId);
            return markers.length === state.markers.length ? {} : { markers };
          });
        },

        mergeClipsAt: (timeMs) =>
          set((state) => {
            const next = mergeClipsAtTime(
              state.clips,
              timeMs,
              editableAllClips(state),
              resolveTempo(state).bpm
            );
            return next === state.clips ? {} : { clips: next };
          }),

        addScene: (timeMs, label) =>
          set((state) => {
            const cut = splitClipsLinkAware(
              state.clips,
              state.mediaTracks,
              Math.round(timeMs),
              [...editableAllClips(state)],
              {
                bpm: resolveTempo(state).bpm,
                gridOffsetMs: resolveTempo(state).offsetMs
              }
            );
            return {
              markers: [
                ...state.markers,
                makeMarker({
                  timeMs: Math.max(0, Math.round(timeMs)),
                  label: label ?? ""
                })
              ],
              clips: cut.clips,
              mediaTracks: cut.mediaTracks
            };
          }),

        removeScene: (markerId) =>
          set((state) => {
            const marker = state.markers.find((m) => m.id === markerId);
            const markers = state.markers.filter((m) => m.id !== markerId);
            return {
              markers,
              clips: marker
                ? mergeClipsAtTime(
                    state.clips,
                    marker.timeMs,
                    editableAllClips(state),
                    resolveTempo(state).bpm
                  )
                : state.clips
            };
          })
      }),
      {
        limit: 100,
        equality: partializedEqual,
        partialize: (state): PartializedState => ({
          tracks: state.tracks,
          trackFolders: state.trackFolders,
          clips: state.clips,
          markers: state.markers,
          mediaTracks: state.mediaTracks,
          durationMs: state.durationMs,
          transcript: state.transcript,
          scriptEnabled: state.scriptEnabled,
          tempo: state.tempo,
          music: state.music,
          master: state.master,
          storyboardMaterializations: state.storyboardMaterializations,
          setup: state.setup,
          camera2d: state.camera2d ?? null
        })
      }
    )
  );
  temporalApiRef = store.temporal;
  return store;
};

// ── Store handle type ───────────────────────────────────────────────────────

/** A single timeline-document store instance (with its `temporal` sub-store). */
export type TimelineStoreApi = ReturnType<typeof createTimelineStore>;

/** Read the temporal (undo/redo) state of a given store instance. */
export const timelineTemporalOf = (
  store: TimelineStoreApi
): TemporalState<PartializedState> => store.temporal.getState();

/** Live-aware history availability and depths for a timeline store instance. */
export interface TimelineHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoDepth: number;
  readonly redoDepth: number;
}

export function getTimelineHistoryState(
  store: TimelineStoreApi
): TimelineHistoryState {
  const state = store.getState();
  const live = state.liveSession;
  if (
    live &&
    !live.isDisposed() &&
    state.sequenceId !== null &&
    live.sequenceId === state.sequenceId
  ) {
    const undoDepth = state.liveHistory.undoDepth;
    const redoDepth = state.liveHistory.redoDepth;
    return {
      canUndo: undoDepth > 0,
      canRedo: redoDepth > 0,
      undoDepth,
      redoDepth
    };
  }
  const temporal = timelineTemporalOf(store);
  const undoDepth = temporal.pastStates.length;
  const redoDepth = temporal.futureStates.length;
  return {
    canUndo: undoDepth > 0,
    canRedo: redoDepth > 0,
    undoDepth,
    redoDepth
  };
}

export type { PartializedState as TimelinePartializedState };

// The context-bound `useTimelineStore` hook and the active-instance
// `getTimelineTemporal` accessor are defined against the surrounding instance
// in the instance module and re-exported so existing imports keep resolving
// from this path.
export {
  useTimelineStore,
  useTimelineStoreApi,
  getTimelineTemporal
} from "./TimelineInstance";
