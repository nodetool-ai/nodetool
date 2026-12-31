import type {
  StoryboardCoreModule,
  StoryboardDocumentHandle
} from "@nodetool-ai/document-cores-wasm/storyboard";
import { documentConflictCodeSchema, type CreativeContext, type DocumentDelta, type DocumentOperation, type OneTakeDirection, type Scene, type SceneClipDirection, type Screenplay, type Shot, type StoryboardBeat, type StoryboardDocumentDelta, type StoryboardObjectDelta, type StoryboardOperation, type StoryboardRowCollectionDelta, type StoryboardShotsDelta } from "@nodetool-ai/protocol";
import type {
  StoryboardImportSource,
  StoryboardSetupStage
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { type OptimisticConfirmedDeltaResult, type OptimisticDocumentHandle, type OptimisticHandleApplyResult, type OptimisticInFlightSpec } from "@nodetool-ai/document-client";
import type {
  ImageModelValue,
  LanguageModelValue,
  VideoModelValue
} from "./modelTypes.js";
import { LiveSession, type LiveSessionOptions, type LiveOpOptions, type BufferedAction } from "@nodetool-ai/editor-kit/liveSession";
import type { DocumentsPort } from "@nodetool-ai/editor-kit/ports";
import { isRecord, isString } from "@nodetool-ai/editor-kit/predicates";

import type { StoryboardBoard } from "./storyboardTypes.js";

const NT_DOC_STATUS_OK = 0;
const NT_DOC_STATUS_OUT_OF_MEMORY = 2;

// ── Live Storyboard Document Shape ──────────────────────────────────────────

/**
 * Bare or wrapped storyboard document stored inside WASM linear memory by
 * `nodetool_storyboard_core`.
 */
export interface StoryboardLiveDocument {
  screenplay: Screenplay | null;
  shots: Shot[];
  brief: string;
  style: string;
  creative_context?: CreativeContext;
  entityIds: string[];
  look_preset_ids?: string[];
  aspectRatio: string;
  setupStage: StoryboardSetupStage;
  genre: string;
  directorModel: LanguageModelValue | null;
  imageModel: ImageModelValue | null;
  videoModel: VideoModelValue | null;
  importSource?: StoryboardImportSource | null;
  setupShotCount?: number;
  setupDirectedFrom?: string | null;
  beats?: StoryboardBeat[];
  one_take?: OneTakeDirection;
  scene_clips?: SceneClipDirection[];
  name?: string;
  timelineId?: string | null;
  [key: string]: unknown;
}

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedStoryboardWasmPromise: Promise<StoryboardCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm/storyboard` and instantiates the
 * code-split `storyboard.wasm` module once per page.
 */
export async function loadStoryboardWasmModule(): Promise<StoryboardCoreModule> {
  if (!cachedStoryboardWasmPromise) {
    const promise = import("@nodetool-ai/document-cores-wasm/storyboard").then((mod) =>
      mod.loadStoryboardWasmCore()
    );
    promise.catch(() => {
      if (cachedStoryboardWasmPromise === promise) {
        cachedStoryboardWasmPromise = null;
      }
    });
    cachedStoryboardWasmPromise = promise;
  }
  return cachedStoryboardWasmPromise;
}

// ── Board <-> LiveDocument Conversion ───────────────────────────────────────

/** Convert a Zustand `StoryboardBoard` into the canonical `StoryboardLiveDocument`. */
export function storyboardBoardToLiveDocument(
  board: StoryboardBoard
): StoryboardLiveDocument {
  const doc: StoryboardLiveDocument = {
    screenplay: board.screenplay,
    shots: board.shots,
    brief: board.brief,
    style: board.style,
    entityIds: board.entityIds,
    aspectRatio: board.aspectRatio,
    setupStage: board.setupStage,
    genre: board.genre,
    directorModel: board.directorModel,
    imageModel: board.imageModel,
    videoModel: board.videoModel
  };
  if (board.look_preset_ids !== undefined) {
    doc.look_preset_ids = board.look_preset_ids;
  }
  if (board.creativeContext !== undefined) {
    doc.creative_context = board.creativeContext;
  }
  if (board.importSource !== undefined) {
    doc.importSource = board.importSource;
  }
  if (board.setupShotCount !== undefined) {
    doc.setupShotCount = board.setupShotCount;
  }
  if (board.setupDirectedFrom !== undefined) {
    doc.setupDirectedFrom = board.setupDirectedFrom;
  }
  if (board.beats !== undefined) {
    doc.beats = board.beats;
  }
  if (board.oneTake !== undefined) {
    doc.one_take = board.oneTake;
  }
  if (board.sceneClips !== undefined) {
    doc.scene_clips = board.sceneClips;
  }
  if (board.title.length > 0) {
    doc.name = board.title;
  }
  if (board.timelineId !== null) {
    doc.timelineId = board.timelineId;
  }
  return doc;
}

/**
 * Convert a server/WASM `StoryboardLiveDocument` (bare or wrapped envelope)
 * into a `StoryboardBoard`, preserving transient UI selection (`activeShotId`).
 */
export function liveDocumentToStoryboardBoard(
  id: string,
  raw: StoryboardLiveDocument | Record<string, unknown>,
  current?: StoryboardBoard
): StoryboardBoard {
  const isWrapped =
    !Array.isArray(raw["shots"]) && isRecord(raw["document"]);
  const inner = isWrapped
    ? (raw["document"] as Record<string, unknown>)
    : (raw as Record<string, unknown>);

  const rawName = isString(raw["name"])
    ? raw["name"]
    : isString(inner["name"])
      ? inner["name"]
      : undefined;
  const title =
    rawName !== undefined
      ? rawName === "Untitled storyboard"
        ? ""
        : rawName
      : (current?.title ?? "");

  const rawTimeline =
    "timelineId" in raw
      ? raw["timelineId"]
      : "timelineId" in inner
        ? inner["timelineId"]
        : undefined;
  const timelineId =
    rawTimeline === null || isString(rawTimeline)
      ? rawTimeline
      : (current?.timelineId ?? null);

  const shots = Array.isArray(inner["shots"]) ? (inner["shots"] as Shot[]) : [];
  const screenplay = isRecord(inner["screenplay"])
    ? (inner["screenplay"] as unknown as Screenplay)
    : null;
  const prevActive = current?.activeShotId ?? null;
  const activeShotId =
    prevActive !== null && shots.some((s) => s.id === prevActive)
      ? prevActive
      : null;

  const board: StoryboardBoard = {
    id,
    screenplay,
    shots,
    title,
    brief: isString(inner["brief"]) ? inner["brief"] : "",
    style: isString(inner["style"]) ? inner["style"] : "",
    entityIds: Array.isArray(inner["entityIds"])
      ? (inner["entityIds"].filter(isString) as string[])
      : [],
    look_preset_ids: Array.isArray(inner["look_preset_ids"])
      ? (inner["look_preset_ids"].filter(isString) as string[])
      : [],
    aspectRatio: isString(inner["aspectRatio"])
      ? inner["aspectRatio"]
      : "16:9",
    setupStage: isString(inner["setupStage"])
      ? (inner["setupStage"] as StoryboardSetupStage)
      : "done",
    genre: isString(inner["genre"]) ? inner["genre"] : "",
    directorModel: isRecord(inner["directorModel"])
      ? (inner["directorModel"] as unknown as LanguageModelValue)
      : null,
    imageModel: isRecord(inner["imageModel"])
      ? (inner["imageModel"] as unknown as ImageModelValue)
      : null,
    videoModel: isRecord(inner["videoModel"])
      ? (inner["videoModel"] as unknown as VideoModelValue)
      : null,
    activeShotId,
    timelineId,
    updatedAt: Date.now()
  };

  if (isRecord(inner["creative_context"])) {
    board.creativeContext = inner["creative_context"] as CreativeContext;
  }
  if (isRecord(inner["importSource"]) || inner["importSource"] === null) {
    board.importSource = inner["importSource"] as StoryboardImportSource | null;
  }
  if (typeof inner["setupShotCount"] === "number") {
    board.setupShotCount = inner["setupShotCount"];
  }
  if (
    isString(inner["setupDirectedFrom"]) ||
    inner["setupDirectedFrom"] === null
  ) {
    board.setupDirectedFrom = inner["setupDirectedFrom"];
  }
  if (Array.isArray(inner["beats"])) {
    board.beats = inner["beats"] as StoryboardBeat[];
  }
  if (isRecord(inner["one_take"])) {
    board.oneTake = inner["one_take"] as unknown as OneTakeDirection;
  }
  if (Array.isArray(inner["scene_clips"])) {
    board.sceneClips = inner["scene_clips"] as SceneClipDirection[];
  }
  return board;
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
      : `Storyboard core call failed with status ${status} (${rawCode})`;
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

function diffRowCollection(
  beforeRows: ReadonlyArray<Record<string, unknown>>,
  afterRows: ReadonlyArray<Record<string, unknown>>,
  ordered: boolean
): StoryboardRowCollectionDelta | undefined {
  const stripRow = (row: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (k !== "id" && v !== undefined) {
        out[k] = v;
      }
    }
    return out;
  };

  const beforeIds: string[] = [];
  const beforeMap = new Map<string, Record<string, unknown>>();
  for (const row of beforeRows) {
    if (isString(row["id"])) {
      beforeIds.push(row["id"]);
      beforeMap.set(row["id"], stripRow(row));
    }
  }

  const afterIds: string[] = [];
  const afterMap = new Map<string, Record<string, unknown>>();
  for (const row of afterRows) {
    if (isString(row["id"])) {
      afterIds.push(row["id"]);
      afterMap.set(row["id"], stripRow(row));
    }
  }

  const removed = beforeIds.filter((id) => !afterMap.has(id));
  const fields: Array<{
    id: string;
    set: Record<string, unknown>;
    unset: string[];
  }> = [];

  for (const id of afterIds) {
    const afterRow = afterMap.get(id)!;
    const prevRow = beforeMap.get(id);
    if (!prevRow) {
      fields.push({ id, set: afterRow, unset: [] });
      continue;
    }
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const [k, v] of Object.entries(afterRow)) {
      if (!(k in prevRow) || stableJson(prevRow[k]) !== stableJson(v)) {
        set[k] = v;
      }
    }
    for (const k of Object.keys(prevRow)) {
      if (!(k in afterRow)) {
        unset.push(k);
      }
    }
    if (Object.keys(set).length > 0 || unset.length > 0) {
      fields.push({ id, set, unset });
    }
  }

  const orderChanged =
    ordered &&
    (beforeIds.length !== afterIds.length ||
      beforeIds.some((id, i) => id !== afterIds[i]));

  if (removed.length === 0 && fields.length === 0 && !orderChanged) {
    return undefined;
  }
  return {
    ...(removed.length > 0 && { removed }),
    ...(fields.length > 0 && { fields }),
    ...(orderChanged && { order: afterIds })
  };
}

/**
 * Computes a minimal `StoryboardDocumentDelta` between two
 * `StoryboardLiveDocument` snapshots (used by `finishReplay()`).
 */
export function diffStoryboardLiveDocuments(
  prevDoc: StoryboardLiveDocument,
  nextDoc: StoryboardLiveDocument
): StoryboardDocumentDelta | undefined {
  const prevShots = Array.isArray(prevDoc.shots) ? prevDoc.shots : [];
  const nextShots = Array.isArray(nextDoc.shots) ? nextDoc.shots : [];
  const rawShotsDelta = diffRowCollection(
    prevShots as unknown as Record<string, unknown>[],
    nextShots as unknown as Record<string, unknown>[],
    true
  );
  let shotsDelta: StoryboardShotsDelta | undefined;
  if (rawShotsDelta) {
    shotsDelta = {
      ...(rawShotsDelta.removed && { removed: rawShotsDelta.removed }),
      ...(rawShotsDelta.fields && { fields: rawShotsDelta.fields }),
      ...(rawShotsDelta.order && { orderIds: rawShotsDelta.order })
    };
  }

  const prevSpObj = isRecord(prevDoc.screenplay)
    ? (prevDoc.screenplay as unknown as Record<string, unknown>)
    : null;
  const nextSpObj = isRecord(nextDoc.screenplay)
    ? (nextDoc.screenplay as unknown as Record<string, unknown>)
    : null;

  let screenplayDelta: StoryboardObjectDelta | undefined;
  let scenesDelta: StoryboardRowCollectionDelta | undefined;

  if (prevSpObj || nextSpObj) {
    const spSet: Record<string, unknown> = {};
    const spUnset: string[] = [];
    if (nextSpObj) {
      for (const [k, v] of Object.entries(nextSpObj)) {
        if (k === "scenes" || v === undefined) continue;
        if (!prevSpObj || !(k in prevSpObj) || stableJson(prevSpObj[k]) !== stableJson(v)) {
          spSet[k] = v;
        }
      }
      if (prevSpObj) {
        for (const k of Object.keys(prevSpObj)) {
          if (k !== "scenes" && !(k in nextSpObj)) {
            spUnset.push(k);
          }
        }
      }
    }
    const spPresenceChanged = Boolean(prevSpObj) !== Boolean(nextSpObj);
    if (spPresenceChanged || Object.keys(spSet).length > 0 || spUnset.length > 0) {
      screenplayDelta = {
        set: spSet,
        unset: spUnset,
        ...(spPresenceChanged && { present: Boolean(nextSpObj) })
      };
    }

    const prevHasScenes = Boolean(prevSpObj && Array.isArray(prevSpObj["scenes"]));
    const nextHasScenes = Boolean(nextSpObj && Array.isArray(nextSpObj["scenes"]));
    if (prevHasScenes || nextHasScenes) {
      scenesDelta = diffRowCollection(
        (prevHasScenes ? prevSpObj!["scenes"] : []) as Record<string, unknown>[],
        (nextHasScenes ? nextSpObj!["scenes"] : []) as Record<string, unknown>[],
        true
      );
      if (prevHasScenes !== nextHasScenes && nextSpObj) {
        scenesDelta = { ...(scenesDelta ?? {}), present: nextHasScenes };
      }
    }
  }

  const prevHasBeats = Array.isArray(prevDoc.beats);
  const nextHasBeats = Array.isArray(nextDoc.beats);
  let beatsDelta =
    prevHasBeats || nextHasBeats
      ? diffRowCollection(
          (prevHasBeats ? prevDoc.beats : []) as unknown as Record<string, unknown>[],
          (nextHasBeats ? nextDoc.beats : []) as unknown as Record<string, unknown>[],
          true
        )
      : undefined;
  if (prevHasBeats !== nextHasBeats) {
    beatsDelta = { ...(beatsDelta ?? {}), present: nextHasBeats };
  }

  const prevHasClips = Array.isArray(prevDoc.scene_clips);
  const nextHasClips = Array.isArray(nextDoc.scene_clips);
  let sceneClipsDelta =
    prevHasClips || nextHasClips
      ? diffRowCollection(
          (prevHasClips ? prevDoc.scene_clips : []) as unknown as Record<
            string,
            unknown
          >[],
          (nextHasClips ? nextDoc.scene_clips : []) as unknown as Record<
            string,
            unknown
          >[],
          true
        )
      : undefined;
  if (prevHasClips !== nextHasClips) {
    sceneClipsDelta = { ...(sceneClipsDelta ?? {}), present: nextHasClips };
  }

  const metaSet: Record<string, unknown> = {};
  const metaUnset: string[] = [];
  const skipMeta = new Set(["shots", "screenplay", "beats", "scene_clips"]);
  for (const [k, v] of Object.entries(nextDoc)) {
    if (skipMeta.has(k) || v === undefined) continue;
    if (!(k in prevDoc) || stableJson(prevDoc[k]) !== stableJson(v)) {
      metaSet[k] = v;
    }
  }
  for (const k of Object.keys(prevDoc)) {
    if (skipMeta.has(k)) continue;
    if (!(k in nextDoc) || nextDoc[k] === undefined) {
      metaUnset.push(k);
    }
  }
  const metaDelta =
    Object.keys(metaSet).length > 0 || metaUnset.length > 0
      ? { set: metaSet, unset: metaUnset }
      : undefined;

  if (
    !shotsDelta &&
    !scenesDelta &&
    !beatsDelta &&
    !sceneClipsDelta &&
    !screenplayDelta &&
    !metaDelta
  ) {
    return undefined;
  }

  return {
    kind: "storyboard",
    ...(shotsDelta && { shots: shotsDelta }),
    ...(scenesDelta && { scenes: scenesDelta }),
    ...(beatsDelta && { beats: beatsDelta }),
    ...(sceneClipsDelta && { sceneClips: sceneClipsDelta }),
    ...(screenplayDelta && { screenplay: screenplayDelta }),
    ...(metaDelta && { meta: metaDelta })
  };
}

function applyRowCollectionPatch<T extends { id: string }>(
  existingRows: readonly T[],
  delta: StoryboardRowCollectionDelta
): T[] {
  const byId = new Map<string, Record<string, unknown>>();
  const ids: string[] = [];
  for (const row of existingRows) {
    ids.push(row.id);
    byId.set(row.id, { ...(row as unknown as Record<string, unknown>) });
  }

  let keptIds = ids;
  if (delta.removed && delta.removed.length > 0) {
    const remSet = new Set(delta.removed);
    for (const id of remSet) {
      byId.delete(id);
    }
    keptIds = keptIds.filter((id) => !remSet.has(id));
  }

  if (delta.fields) {
    for (const entry of delta.fields) {
      let row = byId.get(entry.id);
      if (!row) {
        row = { id: entry.id };
        byId.set(entry.id, row);
        keptIds.push(entry.id);
      }
      for (const [k, v] of Object.entries(entry.set)) {
        row[k] = v;
      }
      for (const k of entry.unset) {
        delete row[k];
      }
    }
  }

  const finalOrder = delta.order ?? keptIds;
  const result: T[] = [];
  for (const id of finalOrder) {
    const row = byId.get(id);
    if (row) {
      result.push(row as unknown as T);
    }
  }
  return result;
}

/**
 * Patches a `StoryboardBoard` in place from an incremental
 * `StoryboardDocumentDelta`, preserving transient UI selection (`activeShotId`)
 * whenever the selected shot survives.
 */
export function applyStoryboardDeltaToBoard(
  board: StoryboardBoard,
  delta: StoryboardDocumentDelta
): StoryboardBoard {
  let nextShots = board.shots;
  if (delta.shots) {
    const byId = new Map<string, Record<string, unknown>>();
    const ids: string[] = [];
    for (const shot of board.shots) {
      ids.push(shot.id);
      byId.set(shot.id, { ...(shot as unknown as Record<string, unknown>) });
    }

    let keptIds = ids;
    if (delta.shots.removed && delta.shots.removed.length > 0) {
      const remSet = new Set(delta.shots.removed);
      for (const id of remSet) {
        byId.delete(id);
      }
      keptIds = keptIds.filter((id) => !remSet.has(id));
    }

    if (delta.shots.fields) {
      for (const entry of delta.shots.fields) {
        let row = byId.get(entry.id);
        if (!row) {
          row = { id: entry.id };
          byId.set(entry.id, row);
          keptIds.push(entry.id);
        }
        for (const [k, v] of Object.entries(entry.set)) {
          row[k] = v;
        }
        for (const k of entry.unset) {
          delete row[k];
        }
      }
    }

    let finalOrder = delta.shots.orderIds ?? keptIds;
    if (!delta.shots.orderIds && delta.shots.order && delta.shots.order.length > 0) {
      const displaced = [...keptIds];
      for (const entry of delta.shots.order) {
        if (entry.at >= 0 && entry.at < displaced.length) {
          displaced[entry.at] = entry.id;
        }
      }
      finalOrder = displaced;
    }

    const rebuilt: Shot[] = [];
    for (const id of finalOrder) {
      const row = byId.get(id);
      if (row) {
        rebuilt.push(row as unknown as Shot);
      }
    }
    nextShots = rebuilt;
  }

  let nextScreenplay = board.screenplay;
  if (delta.screenplay) {
    if (delta.screenplay.present === false) {
      nextScreenplay = null;
    } else {
      const base: Record<string, unknown> = nextScreenplay
        ? { ...(nextScreenplay as unknown as Record<string, unknown>) }
        : {};
      for (const [k, v] of Object.entries(delta.screenplay.set)) {
        base[k] = v;
      }
      for (const k of delta.screenplay.unset) {
        delete base[k];
      }
      nextScreenplay = base as unknown as Screenplay;
    }
  }

  if (delta.scenes && nextScreenplay) {
    if (delta.scenes.present === false) {
      const copy = { ...(nextScreenplay as unknown as Record<string, unknown>) };
      delete copy["scenes"];
      nextScreenplay = copy as unknown as Screenplay;
    } else {
      const nextScenes = applyRowCollectionPatch<Scene>(
        nextScreenplay.scenes ?? [],
        delta.scenes
      );
      nextScreenplay = { ...nextScreenplay, scenes: nextScenes };
    }
  }

  let nextBeats = board.beats;
  if (delta.beats) {
    nextBeats =
      delta.beats.present === false
        ? undefined
        : applyRowCollectionPatch<StoryboardBeat>(board.beats ?? [], delta.beats);
  }

  let nextSceneClips = board.sceneClips;
  if (delta.sceneClips) {
    nextSceneClips =
      delta.sceneClips.present === false
        ? undefined
        : applyRowCollectionPatch<SceneClipDirection>(
            board.sceneClips ?? [],
            delta.sceneClips
          );
  }

  const nextBoard: StoryboardBoard = {
    ...board,
    screenplay: nextScreenplay,
    shots: nextShots,
    activeShotId:
      board.activeShotId !== null &&
      nextShots.some((s) => s.id === board.activeShotId)
        ? board.activeShotId
        : null,
    updatedAt: Date.now()
  };

  if (nextBeats !== undefined) {
    nextBoard.beats = nextBeats;
  } else if ("beats" in nextBoard) {
    delete nextBoard.beats;
  }

  if (nextSceneClips !== undefined) {
    nextBoard.sceneClips = nextSceneClips;
  } else if ("sceneClips" in nextBoard) {
    delete nextBoard.sceneClips;
  }

  if (delta.meta) {
    for (const [k, v] of Object.entries(delta.meta.set)) {
      switch (k) {
        case "name":
          if (isString(v)) {
            nextBoard.title = v === "Untitled storyboard" ? "" : v;
          }
          break;
        case "timelineId":
          if (v === null || isString(v)) nextBoard.timelineId = v;
          break;
        case "brief":
          if (isString(v)) nextBoard.brief = v;
          break;
        case "style":
          if (isString(v)) nextBoard.style = v;
          break;
        case "aspectRatio":
          if (isString(v)) nextBoard.aspectRatio = v;
          break;
        case "genre":
          if (isString(v)) nextBoard.genre = v;
          break;
        case "look_preset_ids":
          if (Array.isArray(v)) {
            nextBoard.look_preset_ids = v.filter(isString);
          }
          break;
        case "creative_context":
          if (isRecord(v)) {
            nextBoard.creativeContext = v as CreativeContext;
          } else {
            delete nextBoard.creativeContext;
          }
          break;
        case "entityIds":
          if (Array.isArray(v)) {
            nextBoard.entityIds = v.filter(isString);
          }
          break;
        case "setupStage":
          if (isString(v)) {
            nextBoard.setupStage = v as StoryboardSetupStage;
          }
          break;
        case "directorModel":
          nextBoard.directorModel = isRecord(v)
            ? (v as unknown as LanguageModelValue)
            : null;
          break;
        case "imageModel":
          nextBoard.imageModel = isRecord(v)
            ? (v as unknown as ImageModelValue)
            : null;
          break;
        case "videoModel":
          nextBoard.videoModel = isRecord(v)
            ? (v as unknown as VideoModelValue)
            : null;
          break;
        case "importSource":
          nextBoard.importSource = isRecord(v)
            ? (v as unknown as StoryboardImportSource)
            : null;
          break;
        case "setupShotCount":
          if (typeof v === "number") {
            nextBoard.setupShotCount = v;
          } else {
            delete nextBoard.setupShotCount;
          }
          break;
        case "setupDirectedFrom":
          nextBoard.setupDirectedFrom = isString(v) ? v : null;
          break;
        case "one_take":
          if (isRecord(v)) {
            nextBoard.oneTake = v as unknown as OneTakeDirection;
          } else {
            delete nextBoard.oneTake;
          }
          break;
        case "screenplay":
          if (v === null) {
            nextBoard.screenplay = null;
          }
          break;
        default:
          break;
      }
    }
    for (const k of delta.meta.unset) {
      switch (k) {
        case "name":
          nextBoard.title = "";
          break;
        case "timelineId":
          nextBoard.timelineId = null;
          break;
        case "brief":
          nextBoard.brief = "";
          break;
        case "style":
          nextBoard.style = "";
          break;
        case "aspectRatio":
          nextBoard.aspectRatio = "16:9";
          break;
        case "genre":
          nextBoard.genre = "";
          break;
        case "entityIds":
          nextBoard.entityIds = [];
          break;
        case "setupStage":
          nextBoard.setupStage = "done";
          break;
        case "directorModel":
          nextBoard.directorModel = null;
          break;
        case "imageModel":
          nextBoard.imageModel = null;
          break;
        case "videoModel":
          nextBoard.videoModel = null;
          break;
        case "creative_context":
          delete nextBoard.creativeContext;
          break;
        case "look_preset_ids":
          nextBoard.look_preset_ids = [];
          break;
        case "importSource":
          nextBoard.importSource = null;
          break;
        case "setupShotCount":
          delete nextBoard.setupShotCount;
          break;
        case "setupDirectedFrom":
          nextBoard.setupDirectedFrom = null;
          break;
        case "one_take":
          delete nextBoard.oneTake;
          break;
        case "screenplay":
          nextBoard.screenplay = null;
          break;
        default:
          break;
      }
    }
  }

  return nextBoard;
}

// ── WASM OptimisticDocumentHandle Adapter ───────────────────────────────────

/**
 * `OptimisticDocumentHandle<StoryboardLiveDocument>` backed by two
 * `StoryboardDocumentHandle` instances in WASM linear memory (`confirmedHandle`
 * and `optimisticHandle`).
 */
export class WasmStoryboardOptimisticHandle
  implements OptimisticDocumentHandle<StoryboardLiveDocument>
{
  private readonly core: StoryboardCoreModule;
  private confirmedHandle: StoryboardDocumentHandle;
  private optimisticHandle: StoryboardDocumentHandle;
  private replayPrevDoc: StoryboardLiveDocument | null = null;
  private pendingResetPrevDoc: StoryboardLiveDocument | null = null;
  private postInFlightSnapshotJson: string | null = null;
  private _disposed = false;

  constructor(
    core: StoryboardCoreModule,
    initialDocument: StoryboardLiveDocument
  ) {
    this.core = core;
    const initialJson = JSON.stringify(initialDocument);
    this.confirmedHandle = core.createStoryboardHandle(initialJson);
    try {
      this.optimisticHandle = core.createStoryboardHandle(initialJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(handle: StoryboardDocumentHandle): StoryboardLiveDocument {
    const res = handle.getSnapshot(0);
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(
        `Failed to read storyboard snapshot from WASM: ${res.json}`
      );
    }
    if (isString(envelope["snapshot"])) {
      const parsed = parseJsonRecord(envelope["snapshot"]);
      if (parsed) {
        return parsed as unknown as StoryboardLiveDocument;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"] as unknown as StoryboardLiveDocument;
    }
    throw new Error(`Failed to read storyboard snapshot from WASM: ${res.json}`);
  }

  getConfirmedDoc(): StoryboardLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.confirmedHandle);
  }

  getOptimisticDoc(): StoryboardLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.optimisticHandle);
  }

  resetConfirmed(doc: StoryboardLiveDocument): void {
    this.assertNotDisposed();
    if (this.pendingResetPrevDoc === null) {
      this.pendingResetPrevDoc = this.readSnapshot(this.optimisticHandle);
    }
    const prevDoc = this.readSnapshot(this.confirmedHandle);
    const mergedDoc: StoryboardLiveDocument = { ...doc };
    if (!("name" in mergedDoc) && isString(prevDoc["name"]) && prevDoc["name"].length > 0) {
      mergedDoc.name = prevDoc["name"];
    }
    if (!("timelineId" in mergedDoc) && "timelineId" in prevDoc) {
      mergedDoc.timelineId = prevDoc["timelineId"];
    }
    const json = JSON.stringify(mergedDoc);
    const nextConfirmed = this.core.createStoryboardHandle(json);
    let nextOptimistic: StoryboardDocumentHandle;
    try {
      nextOptimistic = this.core.createStoryboardHandle(json);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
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
      throw new Error(
        `Failed to apply confirmed storyboard delta: ${res.json}`
      );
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
      const nextConfirmed = this.core.createStoryboardHandle(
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
    const nextOptimistic = this.core.createStoryboardHandle(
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
    return diffStoryboardLiveDocuments(prevDoc, nextDoc);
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
      throw new Error("WasmStoryboardOptimisticHandle has been disposed");
    }
  }
}

export type StoryboardLiveOpOptions = LiveOpOptions;
export type StoryboardBufferedAction = BufferedAction<StoryboardOperation>;

export interface StoryboardLiveSessionOptions
  extends LiveSessionOptions<StoryboardLiveDocument, StoryboardOperation, StoryboardDocumentDelta> {
  readonly documents: DocumentsPort;
  readonly storyboardId: string;
  readonly loadStoryboardCore?: () => Promise<StoryboardCoreModule>;
}

export class StoryboardLiveSession extends LiveSession<StoryboardLiveDocument, StoryboardOperation, StoryboardDocumentDelta> {
  readonly storyboardId: string;

  constructor(options: StoryboardLiveSessionOptions) {
    super({
      ...options,
      kind: "storyboard",
      id: options.storyboardId,
      mergeSnapshot: (snapshot, initial) => ({
        ...(!("name" in snapshot) && initial.name && { name: initial.name }),
        ...(!("timelineId" in snapshot) && "timelineId" in initial && { timelineId: initial.timelineId }),
        ...snapshot
      }),
      loadHandle: async () => {
        const core = await (options.loadStoryboardCore ?? loadStoryboardWasmModule)();
        return (doc) => new WasmStoryboardOptimisticHandle(core, doc);
      }
    });
    this.storyboardId = options.storyboardId;
  }
}

export function createStoryboardLiveSession(options: StoryboardLiveSessionOptions): StoryboardLiveSession {
  return new StoryboardLiveSession(options);
}
