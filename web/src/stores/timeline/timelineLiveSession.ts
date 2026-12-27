/**
 * Live optimistic timeline session for the Web UI (`TimelineStore.ts`).
 *
 * Wraps lazy-loaded `@nodetool-ai/document-cores-wasm` (`timeline.wasm`) inside
 * an `OptimisticDocumentHandle<TimelineLiveDocument>` paired with
 * `OptimisticDocumentSession` (`@nodetool-ai/document-services/optimistic`),
 * connected to `documents.live.*` tRPC endpoints and WebSocket
 * `ResourceChangeBus` events.
 *
 * Initial page load stays code-split: `@nodetool-ai/document-cores-wasm` is only
 * loaded via dynamic `import()` when a server-backed timeline session starts.
 */
import type {
  TimelineCoreModule,
  TimelineDocumentHandle
} from "@nodetool-ai/document-cores-wasm";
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
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  documentConflictCodeSchema,
  documentTransitionTypeSchema,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type DocumentUiHintType,
  type TimelineDocumentDelta,
  type TimelineOperation
} from "@nodetool-ai/protocol";
import {
  OptimisticDocumentSession,
  type CrossUserUndoPrompt,
  type OptimisticApplyResult,
  type OptimisticConflictNotice,
  type OptimisticConfirmedDeltaResult,
  type OptimisticDocumentHandle,
  type OptimisticHandleApplyResult,
  type OptimisticInFlightSpec,
  type OptimisticSessionStateSnapshot,
  type OptimisticUndoRedoResult
} from "@nodetool-ai/document-services/optimistic";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import type { ResourceChangeUpdate } from "../ApiTypes";
import {
  createTrpcDocumentBackend,
  type DocumentsLiveTrpcClient,
  type TrpcErrorMapper
} from "../workflowLiveSession";
import { isRecord, isString } from "../../utils/typePredicates";

const NT_DOC_STATUS_OK = 0;
const NT_DOC_STATUS_OUT_OF_MEMORY = 2;

const timelineEditingInstances = new Map<string, string>();

function timelineEditingInstanceFor(sequenceId: string): string {
  let instance = timelineEditingInstances.get(sequenceId);
  if (instance === undefined) {
    instance = crypto.randomUUID().replace(/-/g, "");
    timelineEditingInstances.set(sequenceId, instance);
  }
  return instance;
}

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

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedTimelineWasmPromise: Promise<TimelineCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm` and instantiates the
 * code-split `timeline.wasm` module once per page.
 */
export async function loadTimelineWasmModule(): Promise<TimelineCoreModule> {
  if (!cachedTimelineWasmPromise) {
    const pending = import("@nodetool-ai/document-cores-wasm")
      .then((mod) => mod.loadTimelineWasmCore())
      .catch((error) => {
        if (cachedTimelineWasmPromise === pending) {
          cachedTimelineWasmPromise = null;
        }
        throw error;
      });
    cachedTimelineWasmPromise = pending;
  }
  return cachedTimelineWasmPromise;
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

// ── Incremental Delta Diff & Patch Helpers ──────────────────────────────────

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractIdMap(
  raw: unknown
): Readonly<Record<string, string>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (isString(value)) {
      out[key] = value;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseCoreError(
  status: number,
  envelope: Record<string, unknown> | null
): Extract<OptimisticHandleApplyResult, { ok: false }> {
  const errObj =
    envelope && isRecord(envelope["error"]) ? envelope["error"] : null;
  const rawCode =
    errObj && isString(errObj["code"]) && errObj["code"].length > 0
      ? errObj["code"]
      : status === NT_DOC_STATUS_OUT_OF_MEMORY
        ? "out_of_memory"
        : "validation";
  const message =
    errObj && isString(errObj["message"]) && errObj["message"].length > 0
      ? errObj["message"]
      : `Timeline core call failed with status ${status} (${rawCode})`;
  const failedIndex =
    errObj &&
    typeof errObj["failedIndex"] === "number" &&
    Number.isInteger(errObj["failedIndex"])
      ? errObj["failedIndex"]
      : undefined;
  const parsedConflict = documentConflictCodeSchema.safeParse(rawCode);
  return {
    ok: false,
    code: parsedConflict.success ? parsedConflict.data : "validation",
    message,
    ...(failedIndex !== undefined && { failedIndex })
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

// ── WASM OptimisticDocumentHandle Adapter ───────────────────────────────────

/**
 * `OptimisticDocumentHandle<TimelineLiveDocument>` backed by two
 * `TimelineDocumentHandle` instances in WASM linear memory (`confirmedHandle`
 * and `optimisticHandle`).
 */
export class WasmTimelineOptimisticHandle
  implements OptimisticDocumentHandle<TimelineLiveDocument>
{
  private readonly core: TimelineCoreModule;
  private confirmedHandle: TimelineDocumentHandle;
  private optimisticHandle: TimelineDocumentHandle;
  private replayPrevDoc: TimelineLiveDocument | null = null;
  private pendingResetPrevDoc: TimelineLiveDocument | null = null;
  private postInFlightSnapshotJson: string | null = null;
  private _disposed = false;

  constructor(
    core: TimelineCoreModule,
    initialDocument: TimelineLiveDocument
  ) {
    this.core = core;
    const initialJson = JSON.stringify(initialDocument);
    this.confirmedHandle = core.createTimelineHandle(initialJson);
    try {
      this.optimisticHandle = core.createTimelineHandle(initialJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(handle: TimelineDocumentHandle): TimelineLiveDocument {
    const res = handle.getSnapshot(0);
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(
        `Failed to read timeline snapshot from WASM: ${res.json}`
      );
    }
    if (isString(envelope["snapshot"])) {
      const parsed = parseJsonRecord(envelope["snapshot"]);
      if (parsed) {
        return parsed as unknown as TimelineLiveDocument;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"] as unknown as TimelineLiveDocument;
    }
    throw new Error(`Failed to read timeline snapshot from WASM: ${res.json}`);
  }

  getConfirmedDoc(): TimelineLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.confirmedHandle);
  }

  getOptimisticDoc(): TimelineLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.optimisticHandle);
  }

  resetConfirmed(doc: TimelineLiveDocument): void {
    this.assertNotDisposed();
    const json = JSON.stringify(doc);
    const nextConfirmed = this.core.createTimelineHandle(json);
    let nextOptimistic: TimelineDocumentHandle;
    try {
      nextOptimistic = this.core.createTimelineHandle(json);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
    }
    // Preserve the pre-recovery optimistic document until replay finishes so
    // `finishReplay()` diffs the replacement snapshot against what the UI
    // currently displays instead of diffing the replacement against itself.
    if (this.pendingResetPrevDoc === null) {
      this.pendingResetPrevDoc = this.readSnapshot(this.optimisticHandle);
    }
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
    this.confirmedHandle = nextConfirmed;
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  applyConfirmedDelta(delta: DocumentDelta): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();
    const res = this.confirmedHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(`Failed to apply confirmed timeline delta: ${res.json}`);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return { ...(inverseDelta !== undefined && { inverseDelta }) };
  }

  promotePostInFlightToConfirmed(
    spec: OptimisticInFlightSpec
  ): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();

    if (spec.deltas && spec.deltas.length > 0) {
      let lastInverse: DocumentDelta | undefined;
      for (const delta of spec.deltas) {
        const res = this.applyConfirmedDelta(delta);
        if (res.inverseDelta) {
          lastInverse = res.inverseDelta;
        }
      }
      this.postInFlightSnapshotJson = null;
      return { ...(lastInverse !== undefined && { inverseDelta: lastInverse }) };
    }

    if (spec.kind === "op" && spec.op && spec.idSeed) {
      const res = this.confirmedHandle.applyOp(
        JSON.stringify(spec.op),
        spec.idSeed,
        0
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    } else if (spec.kind === "batch" && spec.ops && spec.idSeed) {
      const res = this.confirmedHandle.applyBatch(
        JSON.stringify(spec.ops),
        spec.idSeed
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    }

    if (this.postInFlightSnapshotJson !== null) {
      const nextConfirmed = this.core.createTimelineHandle(
        this.postInFlightSnapshotJson
      );
      this.confirmedHandle.dispose();
      this.confirmedHandle = nextConfirmed;
      this.postInFlightSnapshotJson = null;
    }
    return {};
  }

  applyOptimisticMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: readonly DocumentOperation[];
    readonly idSeed: string;
  }): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const res =
      args.kind === "op"
        ? this.optimisticHandle.applyOp(JSON.stringify(args.op), args.idSeed, 0)
        : this.optimisticHandle.applyBatch(
            JSON.stringify(args.ops ?? []),
            args.idSeed
          );
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
    }
    const delta = isRecord(envelope["delta"])
      ? (envelope["delta"] as DocumentDelta)
      : undefined;
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    const idMap = extractIdMap(envelope["idMap"]);
    return {
      ok: true,
      changed: envelope["changed"] === true,
      ...(delta !== undefined && { delta }),
      ...(inverseDelta !== undefined && { inverseDelta }),
      ...(idMap !== undefined && { idMap })
    };
  }

  applyOptimisticDelta(delta: DocumentDelta): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const res = this.optimisticHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return {
      ok: true,
      changed: envelope["changed"] === true,
      delta,
      ...(inverseDelta !== undefined && { inverseDelta })
    };
  }

  beginReplayFromConfirmed(): void {
    this.assertNotDisposed();
    this.replayPrevDoc =
      this.pendingResetPrevDoc ?? this.readSnapshot(this.optimisticHandle);
    this.pendingResetPrevDoc = null;
    const confirmedDoc = this.readSnapshot(this.confirmedHandle);
    const nextOptimistic = this.core.createTimelineHandle(
      JSON.stringify(confirmedDoc)
    );
    this.optimisticHandle.dispose();
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  markPostInFlightRoot(): void {
    this.postInFlightSnapshotJson = null;
  }

  finishReplay(): DocumentDelta | undefined {
    this.assertNotDisposed();
    const prevDoc = this.replayPrevDoc;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    if (!prevDoc) {
      return undefined;
    }
    const nextDoc = this.readSnapshot(this.optimisticHandle);
    return diffTimelineLiveDocuments(prevDoc, nextDoc);
  }

  /** Idempotent disposal (safe across React StrictMode double-unmount). */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    this.postInFlightSnapshotJson = null;
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
  }

  private assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error("WasmTimelineOptimisticHandle has been disposed");
    }
  }
}

// ── ResourceChangeUpdate -> DocumentChangeEvent Translation ─────────────────

/**
 * Translates a WebSocket `resource_change` timeline frame into the canonical
 * `DocumentChangeEvent` expected by `OptimisticDocumentSession.handleChangeEvent`.
 */
export function resourceChangeToTimelineChangeEvent(
  update: ResourceChangeUpdate
): DocumentChangeEvent | null {
  if (
    (update.resource_type !== "timelinesequence" &&
      update.resource_type !== "timeline") ||
    !isString(update.resource?.id)
  ) {
    return null;
  }
  if (update.event !== "updated" && update.event !== "ui_hint") {
    return null;
  }

  const hasLiveFields =
    typeof update.revision === "number" ||
    typeof update.base_revision === "number" ||
    isString(update.mutation_id) ||
    update.delta !== undefined ||
    update.delta_omitted === true ||
    update.history !== undefined ||
    update.ui_hint !== undefined;

  if (!hasLiveFields) {
    return null;
  }

  const revision = typeof update.revision === "number" ? update.revision : 0;
  const baseRevision =
    typeof update.base_revision === "number"
      ? update.base_revision
      : Math.max(0, revision - 1);
  const parsedTransition = documentTransitionTypeSchema.safeParse(
    update.transition_type
  );

  return {
    kind: "timeline",
    id: update.resource.id,
    revision,
    baseRevision,
    ...(parsedTransition.success && {
      transitionType: parsedTransition.data
    }),
    ...(isString(update.mutation_id) && { mutationId: update.mutation_id }),
    ...(isString(update.writer_instance) && {
      writerInstance: update.writer_instance
    }),
    ...(update.delta !== undefined && {
      delta: update.delta as DocumentDelta
    }),
    ...(update.delta_omitted === true && { deltaOmitted: true }),
    ...(update.history !== undefined && { history: update.history }),
    ...(update.ui_hint !== undefined && { uiHint: update.ui_hint })
  };
}

// ── TimelineLiveSession Controller ──────────────────────────────────────────

export interface TimelineLiveOpOptions {
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
}

export interface TimelineLiveSessionOptions {
  readonly sequenceId: string;
  readonly initialDocument: TimelineLiveDocument;
  readonly initialRevision?: number;
  readonly initialHistory?: DocumentHistorySummary;
  readonly userId?: string;
  readonly editingInstance?: string;
  readonly backend?: DocumentBackend;
  readonly trpcLiveClient?: DocumentsLiveTrpcClient;
  readonly mapTrpcError?: TrpcErrorMapper;
  readonly loadTimelineCore?: () => Promise<TimelineCoreModule>;
  readonly fetchInitialSnapshot?: boolean;
  readonly now?: () => number;
  readonly onDelta?: (delta: TimelineDocumentDelta) => void;
  readonly onSnapshotReset?: (
    doc: TimelineLiveDocument,
    revision: number
  ) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange?: (revision: number) => void;
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  readonly onInitError?: (error: unknown) => void;
}

type BufferedAction =
  | {
      readonly kind: "op";
      readonly op: TimelineOperation;
      readonly options?: TimelineLiveOpOptions;
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly TimelineOperation[];
      readonly options?: TimelineLiveOpOptions;
    }
  | {
      readonly kind: "undo";
      readonly allowCrossUserUndo?: boolean;
    }
  | {
      readonly kind: "redo";
    }
  | {
      readonly kind: "remote";
      readonly event: DocumentChangeEvent;
    };

export class TimelineLiveSession {
  readonly sequenceId: string;
  readonly editingInstance: string;
  readonly ready: Promise<void>;

  private readonly userId: string;
  private readonly backend: DocumentBackend;
  private readonly now?: () => number;
  private readonly onDelta?: (delta: TimelineDocumentDelta) => void;
  private readonly onSnapshotReset?: (
    doc: TimelineLiveDocument,
    revision: number
  ) => void;
  private readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  private readonly onRevisionChange?: (revision: number) => void;
  private readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (
    prompt: CrossUserUndoPrompt
  ) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  private readonly onInitError?: (error: unknown) => void;

  private handle: WasmTimelineOptimisticHandle | null = null;
  private session: OptimisticDocumentSession<TimelineLiveDocument> | null =
    null;
  private bufferedActions: BufferedAction[] = [];
  private latestHistory: DocumentHistorySummary;
  private latestRevision: number;
  private unregisterRegistry: (() => void) | null = null;
  private initFailed = false;
  private disposed = false;

  constructor(options: TimelineLiveSessionOptions) {
    this.sequenceId = options.sequenceId;
    this.userId = options.userId ?? "current";
    this.editingInstance =
      options.editingInstance ?? timelineEditingInstanceFor(options.sequenceId);
    this.backend =
      options.backend ??
      createTrpcDocumentBackend(options.trpcLiveClient, options.mapTrpcError);
    this.now = options.now;
    this.onDelta = options.onDelta;
    this.onSnapshotReset = options.onSnapshotReset;
    this.onHistoryChange = options.onHistoryChange;
    this.onRevisionChange = options.onRevisionChange;
    this.onConflict = options.onConflict;
    this.onCrossUserUndoRequired = options.onCrossUserUndoRequired;
    this.onUiHint = options.onUiHint;
    this.onInitError = options.onInitError;

    this.latestRevision = options.initialRevision ?? 0;
    this.latestHistory = options.initialHistory
      ? { ...options.initialHistory }
      : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };

    this.unregisterRegistry = registerTimelineLiveSession(
      this.sequenceId,
      this
    );

    const loadCore = options.loadTimelineCore ?? loadTimelineWasmModule;
    this.ready = this.initialize(
      loadCore,
      options.initialDocument,
      options.fetchInitialSnapshot ?? false
    ).catch((error) => {
      if (!this.disposed) {
        this.initFailed = true;
        this.dispose();
        try {
          this.onInitError?.(error);
        } catch {
          // Never mask the original initialization failure.
        }
      }
      throw error;
    });
  }

  private async initialize(
    loadCore: () => Promise<TimelineCoreModule>,
    initialDocument: TimelineLiveDocument,
    fetchInitialSnapshot: boolean
  ): Promise<void> {
    let baseDoc = initialDocument;
    let baseRevision = this.latestRevision;
    let baseHistory = this.latestHistory;

    const [core, snapshot] = await Promise.all([
      loadCore(),
      fetchInitialSnapshot
        ? this.backend
            .getSnapshot<TimelineLiveDocument>({
              userId: this.userId,
              kind: "timeline",
              id: this.sequenceId
            })
            .catch(() => null)
        : Promise.resolve(null)
    ]);

    if (this.disposed) {
      return;
    }

    if (
      snapshot &&
      isRecord(snapshot.document) &&
      typeof snapshot.revision === "number"
    ) {
      baseDoc = snapshot.document;
      baseRevision = snapshot.revision;
      baseHistory = snapshot.history
        ? { ...snapshot.history }
        : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
      this.latestRevision = baseRevision;
      this.latestHistory = baseHistory;
      this.onSnapshotReset?.(baseDoc, baseRevision);
      this.onRevisionChange?.(baseRevision);
      this.onHistoryChange?.(baseHistory);
    }

    const handle = new WasmTimelineOptimisticHandle(core, baseDoc);
    if (this.disposed) {
      handle.dispose();
      return;
    }

    const session = new OptimisticDocumentSession<TimelineLiveDocument>({
      backend: this.backend,
      handle,
      kind: "timeline",
      id: this.sequenceId,
      userId: this.userId,
      editingInstance: this.editingInstance,
      initialRevision: baseRevision,
      initialHistory: baseHistory,
      ...(this.now !== undefined && { now: this.now }),
      onDelta: (delta) => {
        if (this.disposed) return;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        if (delta.kind === "timeline") {
          this.onDelta?.(delta as TimelineDocumentDelta);
        }
      },
      onHistoryChange: (history) => {
        if (this.disposed) return;
        this.latestHistory = history;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        this.onHistoryChange?.(history);
      },
      onConflict: (notice) => {
        if (!this.disposed) {
          this.onConflict?.(notice);
        }
      },
      onCrossUserUndoRequired: (prompt) => {
        if (!this.disposed) {
          this.onCrossUserUndoRequired?.(prompt);
        }
      },
      onUiHint: (hint) => {
        if (!this.disposed) {
          this.onUiHint?.(hint);
        }
      }
    });

    this.handle = handle;
    this.session = session;

    const queued = this.bufferedActions.splice(0, this.bufferedActions.length);
    for (const action of queued) {
      if (this.disposed) break;
      switch (action.kind) {
        case "op":
          this.applyOp(action.op, action.options);
          break;
        case "batch":
          this.applyBatch(action.ops, action.options);
          break;
        case "undo":
          this.undo({ allowCrossUserUndo: action.allowCrossUserUndo });
          break;
        case "redo":
          this.redo();
          break;
        case "remote":
          this.onRemoteEvent(action.event);
          break;
      }
    }
  }

  isReady(): boolean {
    return this.session !== null && !this.disposed;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  hasInitFailed(): boolean {
    return this.initFailed;
  }

  hasPendingMutations(): boolean {
    if (this.disposed) {
      return false;
    }
    if (!this.session) {
      return this.bufferedActions.some(
        (action) =>
          action.kind === "op" ||
          action.kind === "batch" ||
          action.kind === "undo" ||
          action.kind === "redo"
      );
    }
    const snap = this.session.getStateSnapshot();
    return snap.hasInFlight || snap.pendingCount > 0;
  }

  getConfirmedRevision(): number {
    return this.session?.getConfirmedRevision() ?? this.latestRevision;
  }

  getHistorySummary(): DocumentHistorySummary {
    return this.session?.getHistorySummary() ?? this.latestHistory;
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot | null {
    return this.session?.getStateSnapshot() ?? null;
  }

  getOptimisticDoc(): TimelineLiveDocument | null {
    return this.session ? this.session.getOptimisticDoc() : null;
  }

  getConfirmedDoc(): TimelineLiveDocument | null {
    return this.session ? this.session.getConfirmedDoc() : null;
  }

  /** Apply a single canonical timeline op optimistically in 0 ms. */
  applyOp(
    op: TimelineOperation,
    options?: TimelineLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "op", op, options });
      return null;
    }
    return this.session.applyOp({
      op,
      label: options?.label,
      groupId: options?.groupId,
      allowIndependent: options?.allowIndependent,
      requiresMutationId: options?.requiresMutationId
    });
  }

  /** Apply an atomic batch of canonical timeline ops optimistically in 0 ms. */
  applyBatch(
    ops: readonly TimelineOperation[],
    options?: TimelineLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.disposed || ops.length === 0) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "batch", ops: [...ops], options });
      return null;
    }
    return this.session.applyBatch({
      ops,
      label: options?.label,
      groupId: options?.groupId
    });
  }

  /** Optimistic Cmd+Z undo routed through `OptimisticDocumentSession`. */
  undo(
    options: { readonly allowCrossUserUndo?: boolean } = {}
  ): OptimisticUndoRedoResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({
        kind: "undo",
        allowCrossUserUndo: options.allowCrossUserUndo
      });
      return null;
    }
    return this.session.undo(options);
  }

  /** Optimistic Cmd+Shift+Z redo routed through `OptimisticDocumentSession`. */
  redo(): OptimisticUndoRedoResult | null {
    if (this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "redo" });
      return null;
    }
    return this.session.redo();
  }

  /** Route a remote `DocumentChangeEvent` into `OptimisticDocumentSession`. */
  onRemoteEvent(event: DocumentChangeEvent): void {
    if (this.disposed) {
      return;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "remote", event });
      return;
    }
    this.session.handleChangeEvent(event);
    const rev = this.session.getConfirmedRevision();
    if (rev !== this.latestRevision) {
      this.latestRevision = rev;
      this.onRevisionChange?.(rev);
    }
  }

  /** Route a WebSocket `ResourceChangeUpdate` into `onRemoteEvent`. */
  handleResourceChange(update: ResourceChangeUpdate): boolean {
    const event = resourceChangeToTimelineChangeEvent(update);
    if (!event || event.id !== this.sequenceId) {
      return false;
    }
    this.onRemoteEvent(event);
    return true;
  }

  /** Flush queued edits and create a server checkpoint via `documents.live.checkpoint`. */
  async checkpoint(
    options: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    } = {}
  ): Promise<DocumentCheckpointOutcome> {
    await this.ready;
    if (this.disposed) {
      throw new Error("TimelineLiveSession has been disposed");
    }
    await this.flush();
    return this.backend.checkpoint({
      userId: this.userId,
      kind: "timeline",
      id: this.sequenceId,
      expectedRevision: this.getConfirmedRevision(),
      name: options.name,
      saveType: options.saveType
    });
  }

  /** Emit an ephemeral advisory `uiHint` (never persisted or buffered in Feed). */
  async emitUiHint(
    hintType: DocumentUiHintType,
    payload: Readonly<Record<string, unknown>>
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.backend.emitUiHint({
      userId: this.userId,
      kind: "timeline",
      id: this.sequenceId,
      hintType,
      payload,
      editingInstance: this.editingInstance
    });
  }

  /**
   * Reconcile this session against the backend after reconnect or an
   * unversioned resource update. Fetches deltas from `confirmedRevision` and
   * falls back to authoritative snapshot recovery when a full reload or
   * omitted delta is required.
   */
  async reconcile(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    const confirmedRev = this.session.getConfirmedRevision();
    let since;
    try {
      since = await this.backend.getDeltasSince({
        userId: this.userId,
        kind: "timeline",
        id: this.sequenceId,
        fromRevision: confirmedRev
      });
    } catch {
      return;
    }
    if (this.disposed || !this.session) {
      return;
    }
    if (since.fullReloadRequired) {
      this.session.handleChangeEvent({
        kind: "timeline",
        id: this.sequenceId,
        revision: Math.max(since.currentRevision, confirmedRev + 1),
        baseRevision: confirmedRev,
        deltaOmitted: true
      });
      await this.session.flush();
      return;
    }
    for (const entry of since.deltas) {
      if (this.disposed || !this.session) {
        return;
      }
      if (entry.revision <= this.session.getConfirmedRevision()) {
        continue;
      }
      this.session.handleChangeEvent({
        kind: "timeline",
        id: this.sequenceId,
        revision: entry.revision,
        baseRevision: entry.baseRevision,
        transitionType: entry.transitionType,
        writerInstance: entry.actorInstance,
        ...(entry.mutationId !== undefined && { mutationId: entry.mutationId }),
        ...(entry.delta !== undefined && { delta: entry.delta }),
        ...(entry.deltaOmitted === true && { deltaOmitted: true })
      });
    }
    const nextRev = this.session.getConfirmedRevision();
    if (nextRev !== this.latestRevision) {
      this.latestRevision = nextRev;
      this.onRevisionChange?.(nextRev);
    }
    await this.session.flush();
  }

  /** Wait until initialization and all queued RPCs / catch-up requests settle. */
  async flush(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    await this.session.flush();
  }

  /** Idempotent disposal safe across React StrictMode mount/unmount cycles. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.bufferedActions.length = 0;
    this.unregisterRegistry?.();
    this.unregisterRegistry = null;
    this.session?.dispose();
    this.session = null;
    this.handle?.dispose();
    this.handle = null;
  }
}

export function createTimelineLiveSession(
  options: TimelineLiveSessionOptions
): TimelineLiveSession {
  return new TimelineLiveSession(options);
}

// ── Active Live Timeline Session Registry (for ResourceChangeBus WS routing) ─

const activeTimelineLiveSessions = new Map<string, TimelineLiveSession>();

export function registerTimelineLiveSession(
  sequenceId: string,
  session: TimelineLiveSession
): () => void {
  activeTimelineLiveSessions.set(sequenceId, session);
  return () => {
    if (activeTimelineLiveSessions.get(sequenceId) === session) {
      activeTimelineLiveSessions.delete(sequenceId);
    }
  };
}

export function getTimelineLiveSession(
  sequenceId: string
): TimelineLiveSession | undefined {
  return activeTimelineLiveSessions.get(sequenceId);
}

/**
 * Routes an incoming WebSocket `resource_change` event to an active
 * `TimelineLiveSession`, returning `true` when the live session handled it.
 */
export function dispatchTimelineLiveResourceChange(
  update: ResourceChangeUpdate
): boolean {
  if (
    (update.resource_type !== "timelinesequence" &&
      update.resource_type !== "timeline") ||
    !isString(update.resource?.id)
  ) {
    return false;
  }
  const session = activeTimelineLiveSessions.get(update.resource.id);
  if (!session || session.isDisposed()) {
    return false;
  }
  return session.handleResourceChange(update);
}

/**
 * Reconciles a single active `TimelineLiveSession` by `sequenceId`.
 * Returns `true` when an active non-disposed session was found and reconciled.
 */
export async function reconcileTimelineLiveSession(
  sequenceId: string
): Promise<boolean> {
  const session = activeTimelineLiveSessions.get(sequenceId);
  if (!session || session.isDisposed()) {
    return false;
  }
  await session.reconcile();
  return true;
}

/**
 * Reconciles every active non-disposed `TimelineLiveSession` after a reconnect
 * or broad resource invalidation.
 */
export async function reconcileAllTimelineLiveSessions(): Promise<void> {
  const sessions = [...activeTimelineLiveSessions.values()].filter(
    (s) => !s.isDisposed()
  );
  if (sessions.length === 0) {
    return;
  }
  await Promise.allSettled(sessions.map((session) => session.reconcile()));
}
