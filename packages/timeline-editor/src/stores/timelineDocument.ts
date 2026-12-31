import type {
  MediaTrack,
  TimelineClip,
  TimelineMarker,
  TimelineMasterChannel,
  TimelineMusic,
  TimelineSequence,
  TimelineSetup,
  TimelineTempo,
  TimelineTrack,
  TimelineTrackFolder,
  TranscriptLine
} from "@nodetool-ai/timeline";
import type { TimelineDocumentDelta } from "@nodetool-ai/protocol";
import { isRecord, isString } from "@nodetool-ai/editor-kit/predicates";

// ── Live Timeline Document Shape ────────────────────────────────────────────

/**
 * Canonical timeline document stored inside WASM linear memory by
 * `nodetool_timeline_core`.
 */
export interface TimelineLiveDocument {
  fps: number;
  width: number;
  height: number;
  durationMs: number;
  tracks: TimelineTrack[];
  trackFolders?: TimelineTrackFolder[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  mediaTracks?: MediaTrack[];
  transcript?: TranscriptLine[];
  scriptEnabled?: boolean;
  tempo?: TimelineTempo;
  music?: TimelineMusic;
  master?: TimelineMasterChannel;
  storyboardMaterializations?: TimelineSequence["storyboardMaterializations"];
  camera2d?: TimelineSequence["camera2d"];
  setup?: TimelineSetup | null;
  name?: string;
  [key: string]: unknown;
}

/** Minimal Zustand timeline state slice patched by live deltas and snapshots. */
export interface TimelineStoreDocumentSlice {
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
  tempo?: TimelineTempo;
  music?: TimelineMusic;
  master?: TimelineMasterChannel;
  storyboardMaterializations?: TimelineSequence["storyboardMaterializations"];
  camera2d?: TimelineSequence["camera2d"];
  setup: TimelineSetup | null;
}

// ── Store Slice <-> LiveDocument Conversion ─────────────────────────────────

function computeMaxClipEndMs(clips: readonly TimelineClip[]): number {
  let maxEnd = 0;
  for (const clip of clips) {
    const end = (clip.startMs ?? 0) + (clip.durationMs ?? 0);
    if (end > maxEnd) {
      maxEnd = end;
    }
  }
  return Math.round(maxEnd);
}

/** Convert Zustand `TimelineStore` document fields into a `TimelineLiveDocument`. */
export function timelineStateToLiveDocument(
  state: TimelineStoreDocumentSlice
): TimelineLiveDocument {
  const doc: TimelineLiveDocument = {
    fps: state.fps,
    width: state.width,
    height: state.height,
    durationMs: state.durationMs,
    tracks: state.tracks,
    clips: state.clips,
    markers: state.markers,
    scriptEnabled: state.scriptEnabled
  };
  if (state.trackFolders.length > 0) {
    doc.trackFolders = state.trackFolders;
  }
  if (state.mediaTracks.length > 0) {
    doc.mediaTracks = state.mediaTracks;
  }
  if (state.transcript.length > 0) {
    doc.transcript = state.transcript;
  }
  if (state.tempo !== undefined) {
    doc.tempo = state.tempo;
  }
  if (state.music !== undefined) {
    doc.music = state.music;
  }
  if (state.master !== undefined) {
    doc.master = state.master;
  }
  if (state.storyboardMaterializations !== undefined) {
    doc.storyboardMaterializations = state.storyboardMaterializations;
  }
  if (state.camera2d !== undefined) {
    doc.camera2d = state.camera2d;
  }
  if (state.setup !== null) {
    doc.setup = state.setup;
  }
  return doc;
}

/**
 * Convert a server/WASM `TimelineLiveDocument` (bare or wrapped envelope)
 * into a `TimelineStoreDocumentSlice` patch.
 */
export function liveDocumentToTimelineStatePatch(
  raw: TimelineLiveDocument | Record<string, unknown>,
  current?: Partial<TimelineStoreDocumentSlice>
): TimelineStoreDocumentSlice {
  const isWrapped =
    !Array.isArray(raw["clips"]) && isRecord(raw["document"]);
  const inner = isWrapped
    ? (raw["document"] as Record<string, unknown>)
    : (raw as Record<string, unknown>);

  const tracks = Array.isArray(inner["tracks"])
    ? (inner["tracks"] as TimelineTrack[])
    : (current?.tracks ?? []);
  const trackFolders = Array.isArray(inner["trackFolders"])
    ? (inner["trackFolders"] as TimelineTrackFolder[])
    : [];
  const clips = Array.isArray(inner["clips"])
    ? (inner["clips"] as TimelineClip[])
    : (current?.clips ?? []);
  const markers = Array.isArray(inner["markers"])
    ? (inner["markers"] as TimelineMarker[])
    : (current?.markers ?? []);
  const mediaTracks = Array.isArray(inner["mediaTracks"])
    ? (inner["mediaTracks"] as MediaTrack[])
    : [];
  const transcript = Array.isArray(inner["transcript"])
    ? (inner["transcript"] as TranscriptLine[])
    : [];

  const fps =
    typeof raw["fps"] === "number"
      ? raw["fps"]
      : typeof inner["fps"] === "number"
        ? inner["fps"]
        : (current?.fps ?? 30);
  const width =
    typeof raw["width"] === "number"
      ? raw["width"]
      : typeof inner["width"] === "number"
        ? inner["width"]
        : (current?.width ?? 1920);
  const height =
    typeof raw["height"] === "number"
      ? raw["height"]
      : typeof inner["height"] === "number"
        ? inner["height"]
        : (current?.height ?? 1080);

  const explicitDuration =
    typeof raw["durationMs"] === "number"
      ? raw["durationMs"]
      : typeof inner["durationMs"] === "number"
        ? inner["durationMs"]
        : undefined;
  const clipEnd = computeMaxClipEndMs(clips);
  const durationMs =
    explicitDuration !== undefined
      ? Math.max(explicitDuration, clipEnd)
      : Math.max(current?.durationMs ?? 0, clipEnd);

  return {
    fps,
    width,
    height,
    durationMs,
    tracks,
    trackFolders,
    clips,
    markers,
    mediaTracks,
    transcript,
    scriptEnabled:
      typeof inner["scriptEnabled"] === "boolean"
        ? inner["scriptEnabled"]
        : (current?.scriptEnabled ?? false),
    tempo: isRecord(inner["tempo"])
      ? (inner["tempo"] as unknown as TimelineTempo)
      : undefined,
    music: isRecord(inner["music"])
      ? (inner["music"] as unknown as TimelineMusic)
      : undefined,
    master: isRecord(inner["master"])
      ? (inner["master"] as unknown as TimelineMasterChannel)
      : undefined,
    storyboardMaterializations: Array.isArray(
      inner["storyboardMaterializations"]
    )
      ? (inner[
          "storyboardMaterializations"
        ] as TimelineSequence["storyboardMaterializations"])
      : undefined,
    camera2d: isRecord(inner["camera2d"])
      ? (inner["camera2d"] as unknown as TimelineSequence["camera2d"])
      : undefined,
    setup: isRecord(inner["setup"])
      ? (inner["setup"] as unknown as TimelineSetup)
      : null
  };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

interface IndexedDiffResult<K extends string> {
  removed: string[];
  inserted: Array<{ index: number } & Record<K, Record<string, unknown>>>;
  order?: string[];
}

function diffIndexedArray<K extends string>(
  beforeRows: ReadonlyArray<Record<string, unknown>>,
  afterRows: ReadonlyArray<Record<string, unknown>>,
  itemKey: K
): IndexedDiffResult<K> | undefined {
  const beforeMap = new Map<string, string>();
  const beforeIds: string[] = [];
  for (const row of beforeRows) {
    if (isString(row["id"])) {
      beforeIds.push(row["id"]);
      beforeMap.set(row["id"], stableJson(row));
    }
  }

  const afterIds: string[] = [];
  const afterMap = new Map<string, string>();
  const removed: string[] = [];
  const inserted: Array<{ index: number } & Record<K, Record<string, unknown>>> =
    [];

  for (let i = 0; i < afterRows.length; i += 1) {
    const row = afterRows[i];
    if (!isString(row["id"])) continue;
    const id = row["id"];
    const serialized = stableJson(row);
    afterIds.push(id);
    afterMap.set(id, serialized);
    const prevSerialized = beforeMap.get(id);
    if (prevSerialized === undefined) {
      inserted.push({
        index: i,
        [itemKey]: row
      } as { index: number } & Record<K, Record<string, unknown>>);
    } else if (prevSerialized !== serialized) {
      removed.push(id);
      inserted.push({
        index: i,
        [itemKey]: row
      } as { index: number } & Record<K, Record<string, unknown>>);
    }
  }

  for (const id of beforeIds) {
    if (!afterMap.has(id)) {
      removed.push(id);
    }
  }

  const orderChanged =
    beforeIds.length !== afterIds.length ||
    beforeIds.some((id, idx) => id !== afterIds[idx]);

  if (removed.length === 0 && inserted.length === 0 && !orderChanged) {
    return undefined;
  }

  return {
    removed,
    inserted,
    ...(orderChanged && { order: afterIds })
  };
}

/**
 * Computes a minimal `TimelineDocumentDelta` between two `TimelineLiveDocument`
 * snapshots. Used by `finishReplay()` after a remote rebase or conflict drop.
 */
export function diffTimelineLiveDocuments(
  prevDoc: TimelineLiveDocument,
  nextDoc: TimelineLiveDocument
): TimelineDocumentDelta | undefined {
  const prevClips = Array.isArray(prevDoc.clips) ? prevDoc.clips : [];
  const nextClips = Array.isArray(nextDoc.clips) ? nextDoc.clips : [];
  const clipsDiff = diffIndexedArray(
    prevClips as unknown as Record<string, unknown>[],
    nextClips as unknown as Record<string, unknown>[],
    "clip"
  );

  const prevTracks = Array.isArray(prevDoc.tracks) ? prevDoc.tracks : [];
  const nextTracks = Array.isArray(nextDoc.tracks) ? nextDoc.tracks : [];
  const tracksDiff = diffIndexedArray(
    prevTracks as unknown as Record<string, unknown>[],
    nextTracks as unknown as Record<string, unknown>[],
    "track"
  );

  const prevMarkers = Array.isArray(prevDoc.markers) ? prevDoc.markers : [];
  const nextMarkers = Array.isArray(nextDoc.markers) ? nextDoc.markers : [];
  const markersDiff = diffIndexedArray(
    prevMarkers as unknown as Record<string, unknown>[],
    nextMarkers as unknown as Record<string, unknown>[],
    "marker"
  );

  const prevMediaTracks = Array.isArray(prevDoc.mediaTracks)
    ? prevDoc.mediaTracks
    : [];
  const nextMediaTracks = Array.isArray(nextDoc.mediaTracks)
    ? nextDoc.mediaTracks
    : [];
  const mediaTracksDiff = diffIndexedArray(
    prevMediaTracks as unknown as Record<string, unknown>[],
    nextMediaTracks as unknown as Record<string, unknown>[],
    "mediaTrack"
  );

  const skipKeys = new Set(["clips", "tracks", "markers", "mediaTracks"]);
  const metaSet: Record<string, unknown> = {};
  const metaUnset: string[] = [];
  for (const [key, value] of Object.entries(nextDoc)) {
    if (skipKeys.has(key) || value === undefined) continue;
    if (!(key in prevDoc) || stableJson(prevDoc[key]) !== stableJson(value)) {
      metaSet[key] = value;
    }
  }
  for (const key of Object.keys(prevDoc)) {
    if (skipKeys.has(key)) continue;
    if (!(key in nextDoc) || nextDoc[key] === undefined) {
      metaUnset.push(key);
    }
  }
  const metadata =
    Object.keys(metaSet).length > 0 || metaUnset.length > 0
      ? { set: metaSet, unset: metaUnset }
      : undefined;

  if (
    !clipsDiff &&
    !tracksDiff &&
    !markersDiff &&
    !mediaTracksDiff &&
    !metadata
  ) {
    return undefined;
  }

  const delta: TimelineDocumentDelta = { kind: "timeline" };
  if (clipsDiff?.removed.length) {
    delta.removed = clipsDiff.removed;
  }
  if (clipsDiff?.inserted.length) {
    delta.inserted = clipsDiff.inserted;
  }
  if (clipsDiff?.order) {
    delta.clipOrder = clipsDiff.order;
  }
  if (tracksDiff) {
    delta.tracks = tracksDiff;
  }
  if (markersDiff) {
    delta.markers = markersDiff;
  }
  if (mediaTracksDiff) {
    delta.mediaTracks = mediaTracksDiff;
  }
  if (metadata) {
    delta.metadata = metadata;
  }
  return delta;
}

function applyIndexedDelta<T extends { id: string }>(
  existing: readonly T[],
  removed: readonly string[] | undefined,
  inserted:
    | ReadonlyArray<{ index: number } & Record<string, unknown>>
    | undefined,
  order: readonly string[] | undefined,
  itemKey: "clip" | "track" | "marker" | "mediaTrack"
): T[] {
  const removedSet = new Set(removed ?? []);
  let items: T[] =
    removedSet.size > 0
      ? existing.filter((item) => !removedSet.has(item.id))
      : [...existing];

  if (inserted && inserted.length > 0) {
    const sorted = [...inserted].sort((a, b) => a.index - b.index);
    for (const entry of sorted) {
      const rawItem = entry[itemKey];
      if (!isRecord(rawItem) || !isString(rawItem["id"])) continue;
      const typedItem = rawItem as unknown as T;
      const existingIdx = items.findIndex((x) => x.id === typedItem.id);
      if (existingIdx >= 0) {
        items[existingIdx] = typedItem;
      } else {
        const at = Math.max(0, Math.min(entry.index, items.length));
        items.splice(at, 0, typedItem);
      }
    }
  }

  if (order && order.length > 0) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const ordered: T[] = [];
    for (const id of order) {
      const item = byId.get(id);
      if (item) {
        ordered.push(item);
        byId.delete(id);
      }
    }
    for (const remaining of byId.values()) {
      ordered.push(remaining);
    }
    items = ordered;
  }

  return items;
}

/**
 * Patches a `TimelineStoreDocumentSlice` in place from an incremental
 * `TimelineDocumentDelta`, keeping transient editor UI state untouched.
 */
export function applyTimelineDeltaToState(
  current: TimelineStoreDocumentSlice,
  delta: TimelineDocumentDelta
): Partial<TimelineStoreDocumentSlice> {
  const patch: Partial<TimelineStoreDocumentSlice> = {};
  let clipsChanged = false;

  if (
    delta.clipsPresent === false ||
    (delta.removed && delta.removed.length > 0) ||
    (delta.inserted && delta.inserted.length > 0) ||
    (delta.clipOrder && delta.clipOrder.length > 0)
  ) {
    patch.clips =
      delta.clipsPresent === false
        ? []
        : applyIndexedDelta(
            current.clips,
            delta.removed,
            delta.inserted,
            delta.clipOrder,
            "clip"
          );
    clipsChanged = true;
  }

  if (delta.tracks) {
    patch.tracks =
      delta.tracks.present === false
        ? []
        : applyIndexedDelta(
            current.tracks,
            delta.tracks.removed,
            delta.tracks.inserted,
            delta.tracks.order,
            "track"
          );
  }

  if (delta.markers) {
    patch.markers =
      delta.markers.present === false
        ? []
        : applyIndexedDelta(
            current.markers,
            delta.markers.removed,
            delta.markers.inserted,
            delta.markers.order,
            "marker"
          );
  }

  if (delta.mediaTracks) {
    patch.mediaTracks =
      delta.mediaTracks.present === false
        ? []
        : applyIndexedDelta(
            current.mediaTracks,
            delta.mediaTracks.removed,
            delta.mediaTracks.inserted,
            delta.mediaTracks.order,
            "mediaTrack"
          );
  }

  let explicitDuration = false;
  if (delta.metadata) {
    for (const [key, value] of Object.entries(delta.metadata.set)) {
      switch (key) {
        case "fps":
          if (typeof value === "number") patch.fps = value;
          break;
        case "width":
          if (typeof value === "number") patch.width = value;
          break;
        case "height":
          if (typeof value === "number") patch.height = value;
          break;
        case "durationMs":
          if (typeof value === "number") {
            patch.durationMs = value;
            explicitDuration = true;
          }
          break;
        case "trackFolders":
          if (Array.isArray(value)) {
            patch.trackFolders = value as TimelineTrackFolder[];
          }
          break;
        case "transcript":
          if (Array.isArray(value)) {
            patch.transcript = value as TranscriptLine[];
          }
          break;
        case "scriptEnabled":
          if (typeof value === "boolean") patch.scriptEnabled = value;
          break;
        case "tempo":
          patch.tempo = isRecord(value)
            ? (value as unknown as TimelineTempo)
            : undefined;
          break;
        case "music":
          patch.music = isRecord(value)
            ? (value as unknown as TimelineMusic)
            : undefined;
          break;
        case "master":
          patch.master = isRecord(value)
            ? (value as unknown as TimelineMasterChannel)
            : undefined;
          break;
        case "storyboardMaterializations":
          patch.storyboardMaterializations = Array.isArray(value)
            ? (value as TimelineSequence["storyboardMaterializations"])
            : undefined;
          break;
        case "camera2d":
          patch.camera2d = isRecord(value)
            ? (value as unknown as TimelineSequence["camera2d"])
            : undefined;
          break;
        case "setup":
          patch.setup = isRecord(value)
            ? (value as unknown as TimelineSetup)
            : null;
          break;
        default:
          break;
      }
    }
    for (const key of delta.metadata.unset) {
      switch (key) {
        case "trackFolders":
          patch.trackFolders = [];
          break;
        case "transcript":
          patch.transcript = [];
          break;
        case "scriptEnabled":
          patch.scriptEnabled = false;
          break;
        case "tempo":
          patch.tempo = undefined;
          break;
        case "music":
          patch.music = undefined;
          break;
        case "master":
          patch.master = undefined;
          break;
        case "storyboardMaterializations":
          patch.storyboardMaterializations = undefined;
          break;
        case "camera2d":
          patch.camera2d = undefined;
          break;
        case "setup":
          patch.setup = null;
          break;
        default:
          break;
      }
    }
  }

  if (clipsChanged && !explicitDuration && patch.clips !== undefined) {
    patch.durationMs = computeMaxClipEndMs(patch.clips);
  }

  return patch;
}
