import type {
  TimelineSequence,
  TimelineTrack,
  TimelineTrackFolder,
  TimelineClip,
  TimelineMarker,
  TimelineMusic,
  TimelineTempo,
  TimelineMasterChannel,
  TranscriptLine,
  TimelineSetup,
  MediaTrack
} from "@nodetool-ai/timeline";
import { buildTimelineDocumentPayload } from "../hooks/timelineDocumentPayload.js";
import type { TimelineSequenceResponse } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { requireTimelineService, type TimelineServices } from "../services.js";
import {
  adoptGeneratedClipField,
  mergeTimelineDocuments,
  timelineConflictKey,
  type GeneratedClipField,
  type TimelineMergeDoc
} from "./merge.js";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type DocumentHistorySummary,
  type DocumentOp
} from "@nodetool-ai/protocol";
import type { TimelineLiveSession } from "./timelineLiveSession.js";
import type { TimelineStoreState } from "./timelineStateTypes.js";

// ── Empty defaults ─────────────────────────────────────────────────────────

export const emptyState = {
  sequenceId: null,
  sequenceProjectId: null,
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
  sequenceProjectId: string | null;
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
export const syncedSnapshotOf = (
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
export type TimelineSyncedDoc = NonNullable<TimelineStoreState["syncedDocument"]>;

export type FetchedSequence = TimelineSequenceResponse;

/**
 * The write a server route made, as merge ops: it wrote the clips it was
 * pointed at and nothing else. Without ops the merge engine reads the fetched
 * copy as a whole-document replacement, which a dirty draft refuses whole —
 * the generated field would never arrive.
 */
export const clipWriteOps = (clipIds: readonly string[]): DocumentOp[] =>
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
export async function persistOpenDocument(
  services: TimelineServices,
  get: () => TimelineStoreState,
  sequenceId: string
): Promise<TimelineSyncedDoc> {
  if (services.readOnly) {
    services.onReadOnlyAttempt?.();
    throw new Error("Cannot save a read-only timeline.");
  }
  const queued = services.flush?.(sequenceId);
  if (queued) {
    const result = await queued;
    if (!result.ok) throw new Error(result.error);
    if (result.sent) return result.sent;
  }
  const beforeSave = get();
  const saved = await requireTimelineService(services, "updateSequence")({
    id: sequenceId,
    baseUpdatedAt: beforeSave.baseUpdatedAt ?? undefined,
    editingInstance: services.editingInstance,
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
export function adoptServerSequence(
  services: TimelineServices,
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
    services.reportConflicts?.(timelineConflictKey(sequenceId), conflicts, {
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
