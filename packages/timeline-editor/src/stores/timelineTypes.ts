import {
  findBakedAnimationIndex,
  AUDIO_BAKED_ANIMATION_KIND,
  type QuantizeOptions,
  type TimelineSequence,
  type TimelineTrack,
  type TimelineTrackFolder,
  type TimelineClip,
  type TimelineMarker,
  type TrackEffect,
  type AutomationLane,
  type AutomationMode,
  type MidiInstrument,
  type MidiControllerLane,
  type MidiNote,
  type TimelineChord,
  type ClipHarmony,
  type TimelineMusic,
  type TimelineTempo,
  type TimelineMasterChannel,
  type TranscriptLine,
  type TimelineBeat,
  type TimelineSetup,
  type MediaTrack
} from "@nodetool-ai/timeline";
import type { IsolateSubjectBody } from "../services.js";
import type { GeneratedClipField } from "./merge.js";
import type {
  DocumentCheckpointOutcome,
  DocumentHistorySummary,
  TimelineDocumentDelta,
  TimelineOperation
} from "@nodetool-ai/protocol";
import type { OptimisticApplyResult } from "@nodetool-ai/document-client";
import type { TimelineLiveDocument } from "./timelineDocument.js";
import type { TimelineLiveOpOptions, TimelineLiveSession } from "./timelineLiveSession.js";

// ── Snap threshold ─────────────────────────────────────────────────────────

export const SNAP_THRESHOLD_PX = 8;

// ── Generated matte ────────────────────────────────────────────────────────

/** How long between polls of a running isolate-subject generation. */
export const MATTE_POLL_INTERVAL_MS = 3_000;
/** How long to wait for one before leaving the clip as the server has it. */
export const MATTE_POLL_TIMEOUT_MS = 10 * 60_000;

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

export const sleep = (ms: number): Promise<void> =>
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
export const GENERATED_MATTE_FIELD: GeneratedClipField<TimelineClip> = {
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

export interface TimelineBaseState {
  // ── Document ─────────────────────────────────────────────────────────────
  sequenceId: string | null;
  /** Fallback export destination from the sequence envelope, outside the editable document. */
  sequenceProjectId?: string | null;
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
    synced?: NonNullable<TimelineBaseState["syncedDocument"]> | null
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
