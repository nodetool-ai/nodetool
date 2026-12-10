import type {
  MediaTrack,
  TimelineClip,
  TimelineMarker,
  TimelineTrack,
  TranscriptLine
} from "@nodetool-ai/timeline";
import { timelineCamera2d } from "@nodetool-ai/protocol/api-schemas/timeline.js";

import {
  timelineTemporalOf,
  type TimelinePartializedState,
  type TimelineStoreState
} from "../../stores/timeline/TimelineStore";
import {
  rebaseDocumentSnapshots,
  type MergeConflict
} from "../../stores/documentMerge";
import {
  timelineMergeAdapter,
  type TimelineMergeDoc
} from "../../stores/timeline/merge";
import { reflowGenerated } from "../../stores/timeline/transcriptOps";

export type TimelineTypedDocument = Pick<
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
>;

export const timelineTypedDocumentOf = (
  document: TimelineMergeDoc
): TimelineTypedDocument =>
  // SAFETY: the merge adapter reads every slot of a TimelineMergeDoc from a
  // store state or a validated sequence, so the slots already hold the typed
  // store shapes. The adapter's generic doc type only erases them.
  document as unknown as TimelineTypedDocument;

/** The merge-engine view of a store state or document snapshot. */
export const timelineMergeDocumentOf = (
  state: TimelineMergeDoc
): TimelineMergeDoc => ({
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

/**
 * The merge-engine view of a fetched sequence. A field the wire copy omits
 * (tempo on a sequence that never stored one) falls back to `base`, so an
 * omission never reads as an external clear.
 */
export const timelineMergeDocumentOfSequence = (
  sequence: {
    tracks?: unknown[];
    trackFolders?: unknown[];
    clips?: unknown[];
    markers?: unknown[];
    mediaTracks?: unknown[];
    transcript?: unknown[];
    scriptEnabled?: boolean;
    fps: number;
    width: number;
    height: number;
    storyboardMaterializations?: TimelineMergeDoc["storyboardMaterializations"];
    camera2d?: TimelineMergeDoc["camera2d"];
    tempo?: TimelineMergeDoc["tempo"];
    master?: TimelineMergeDoc["master"];
    setup?: TimelineMergeDoc["setup"];
    music?: TimelineMergeDoc["music"];
  },
  base: TimelineMergeDoc
): TimelineMergeDoc => ({
  tracks: sequence.tracks ?? [],
  trackFolders: sequence.trackFolders ?? [],
  clips: sequence.clips ?? [],
  markers: sequence.markers ?? [],
  mediaTracks: sequence.mediaTracks ?? [],
  transcript: sequence.transcript ?? [],
  scriptEnabled: sequence.scriptEnabled ?? false,
  fps: sequence.fps,
  width: sequence.width,
  height: sequence.height,
  storyboardMaterializations: sequence.storyboardMaterializations,
  camera2d: sequence.camera2d ?? null,
  tempo: sequence.tempo ?? base.tempo,
  master: sequence.master ?? base.master,
  setup: sequence.setup ?? null,
  music: sequence.music ?? base.music
});

/**
 * Run `apply` with undo recording paused, then restore the state it found. A
 * merge that lands mid-gesture must not turn tracking back on under the
 * gesture's open history batch.
 */
export function withHistoryPaused(
  store: Parameters<typeof timelineTemporalOf>[0],
  apply: () => void
): void {
  const temporal = timelineTemporalOf(store);
  const wasTracking = temporal.isTracking;
  temporal.pause();
  try {
    apply();
  } finally {
    if (wasTracking) temporal.resume();
  }
}

export const listableTimelineConflicts = (
  conflicts: MergeConflict[]
): MergeConflict[] =>
  conflicts.map((conflict) =>
    conflict.unit.id
      ? conflict
      : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
  );

const replaceById = <T extends { id: string }>(items: T[], incoming: T): T[] =>
  items.some((item) => item.id === incoming.id)
    ? items.map((item) => (item.id === incoming.id ? incoming : item))
    : [...items, incoming];

/**
 * The external value a conflict refused, typed as the slot its unit names.
 * The merge engine is generic over its document, so `MergeConflict.external`
 * is `unknown`.
 */
function externalAs<T>(conflict: MergeConflict): T {
  // SAFETY: `timelineMergeAdapter` fills `external` from the slot that
  // `conflict.unit.kind` or `conflict.unit.id` names, and each caller asks for
  // the type of that slot.
  return conflict.external as T;
}

export function applyAcceptedTimelineConflict(
  state: TimelineStoreState,
  conflict: MergeConflict
): void {
  if (conflict.reason === "dangling") return;
  if (conflict.reason === "replaced" && conflict.external != null) {
    const doc = externalAs<TimelineMergeDoc>(conflict);
    state.applyExternalMerge(timelineTypedDocumentOf(doc));
    return;
  }
  if (conflict.unit.kind === "clip" && conflict.external != null) {
    const clip = externalAs<TimelineClip>(conflict);
    if (state.clips.some((candidate) => candidate.id === clip.id)) {
      state.patchClip(clip.id, clip);
    } else {
      state.addClip(clip);
    }
    return;
  }
  if (conflict.unit.kind === "track" && conflict.external != null) {
    state.applyExternalMerge({
      tracks: replaceById(state.tracks, externalAs<TimelineTrack>(conflict))
    });
    return;
  }
  if (conflict.unit.kind === "trackFolder" && conflict.external != null) {
    state.applyExternalMerge({
      trackFolders: replaceById(state.trackFolders, externalAs<TimelineStoreState["trackFolders"][number]>(conflict))
    });
    return;
  }
  if (conflict.unit.kind === "marker" && conflict.external != null) {
    state.applyExternalMerge({
      markers: replaceById(state.markers, externalAs<TimelineMarker>(conflict))
    });
    return;
  }
  if (conflict.unit.kind === "mediaTrack" && conflict.external != null) {
    state.applyExternalMerge({
      mediaTracks: replaceById(
        state.mediaTracks,
        externalAs<MediaTrack>(conflict)
      )
    });
    return;
  }
  if (conflict.unit.kind === "transcript" && conflict.external != null) {
    state.applyExternalMerge({
      transcript: replaceById(
        state.transcript,
        externalAs<TranscriptLine>(conflict)
      )
    });
    return;
  }
  if (conflict.unit.kind === "field") {
    if (conflict.unit.id === "storyboardMaterializations") {
      state.applyExternalMerge({ storyboardMaterializations: externalAs<TimelineStoreState["storyboardMaterializations"]>(conflict) });
      return;
    }
    if (conflict.unit.id === "camera2d") {
      state.setCamera2D(conflict.external == null ? null : timelineCamera2d.parse(conflict.external));
      return;
    }
    if (conflict.unit.id === "tempo") {
      state.applyExternalMerge({
        tempo: externalAs<TimelineStoreState["tempo"]>(conflict)
      });
      return;
    }
    if (conflict.unit.id === "master") {
      state.applyExternalMerge({
        master: externalAs<TimelineStoreState["master"]>(conflict)
      });
      return;
    }
    if (conflict.unit.id === "music") {
      state.applyExternalMerge({
        music: externalAs<TimelineStoreState["music"]>(conflict)
      });
      return;
    }
    if (conflict.unit.id === "setup") {
      state.applyExternalMerge({
        setup: externalAs<TimelineStoreState["setup"] | null>(conflict) ?? null
      });
      return;
    }
    if (conflict.unit.id === "scriptEnabled") {
      state.setScriptEnabled(Boolean(conflict.external));
      return;
    }
    if (
      conflict.unit.id === "fps" ||
      conflict.unit.id === "width" ||
      conflict.unit.id === "height"
    ) {
      state.setProjectSettings({
        [conflict.unit.id]: externalAs<number>(conflict)
      });
    }
    return;
  }
  if (conflict.reason === "deleted" && conflict.external === null) {
    if (conflict.unit.kind === "clip") {
      if (state.clips.some((clip) => clip.id === conflict.unit.id)) {
        state.deleteClip(conflict.unit.id);
      }
    } else if (conflict.unit.kind === "track") {
      state.removeTrack(conflict.unit.id);
    } else if (conflict.unit.kind === "trackFolder") {
      state.removeTrackFolder(conflict.unit.id);
    } else if (conflict.unit.kind === "marker") {
      state.applyExternalMerge({
        markers: state.markers.filter(
          (marker) => marker.id !== conflict.unit.id
        )
      });
    } else if (conflict.unit.kind === "mediaTrack") {
      state.applyExternalMerge({
        mediaTracks: state.mediaTracks.filter(
          (track) => track.id !== conflict.unit.id
        )
      });
    } else if (conflict.unit.kind === "transcript") {
      state.applyExternalMerge({
        transcript: state.transcript.filter(
          (line) => line.id !== conflict.unit.id
        )
      });
    }
  }
}

export function rebaseTimelineSnapshots(
  snapshots: readonly TimelinePartializedState[],
  before: TimelineMergeDoc,
  after: TimelineMergeDoc
): TimelinePartializedState[] {
  const rebased = rebaseDocumentSnapshots(
    snapshots.map((snapshot) => ({
      tracks: snapshot.tracks,
      trackFolders: snapshot.trackFolders,
      clips: snapshot.clips,
      markers: snapshot.markers,
      mediaTracks: snapshot.mediaTracks,
      transcript: snapshot.transcript,
      scriptEnabled: snapshot.scriptEnabled,
      fps: before.fps,
      width: before.width,
      height: before.height,
      storyboardMaterializations: snapshot.storyboardMaterializations,
      camera2d: snapshot.camera2d ?? null,
      tempo: snapshot.tempo,
      master: snapshot.master,
      setup: snapshot.setup ?? null,
      music: snapshot.music
    })),
    before,
    after,
    timelineMergeAdapter
  );
  return snapshots.map((snapshot, index) => {
    const next = rebased[index];
    if (!next) return snapshot;
    const typedNext = timelineTypedDocumentOf(next);
    const trackIds = new Set(typedNext.tracks.map((track) => track.id));
    const reflowed = reflowGenerated(
      typedNext.clips.filter((clip) => trackIds.has(clip.trackId))
    );
    return {
      ...snapshot,
      tracks: typedNext.tracks,
      trackFolders: typedNext.trackFolders,
      clips: reflowed.clips,
      markers: typedNext.markers,
      mediaTracks: typedNext.mediaTracks,
      transcript: typedNext.transcript,
      scriptEnabled: typedNext.scriptEnabled,
      storyboardMaterializations: typedNext.storyboardMaterializations,
      camera2d: typedNext.camera2d ?? null,
      tempo: typedNext.tempo,
      music: typedNext.music,
      master: typedNext.master,
      setup: typedNext.setup ?? null,
      durationMs: reflowed.durationMs
    } satisfies TimelinePartializedState;
  });
}
