import type { LayerWorkflowBinding } from "@nodetool-ai/image-editor";

import {
  normalizeSketchDocument,
  type HistoryEntry,
  type Point,
  type SketchDocument,
  type SketchTool
} from "../components/types/index.js";
import { isNumber, isObjectLike, isString } from "@nodetool-ai/editor-kit/predicates";

export const DEFAULT_SKETCH_ACTIVE_TOOL: SketchTool = "brush";
export const DEFAULT_SKETCH_ZOOM = 1;
export const DEFAULT_SKETCH_PAN: Point = { x: 0, y: 0 };
export const SKETCH_DOCUMENT_AUTOSAVE_DEBOUNCE_MS = 750;
export const MAX_PERSISTED_IMAGE_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_INLINE_LAYER_BYTES = 2 * 1024 * 1024;

export type PersistedHistoryEntry = Omit<HistoryEntry, "layerCanvasSnapshots">;

export interface PersistedSketchEditorState extends SketchDocument {
  activeTool?: SketchTool;
  viewport?: {
    zoom: number;
    pan: Point;
  };
  history?: PersistedHistoryEntry[];
  historyIndex?: number;
}

export interface SketchPersistenceSnapshot {
  document: SketchDocument;
  activeTool: SketchTool;
  zoom: number;
  pan: Point;
  history: PersistedHistoryEntry[];
  historyIndex: number;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

/**
 * Drop the non-serializable `layerCanvasSnapshots` from each entry. Shallow —
 * the returned entries share all other fields with the store's history, so
 * treat the result as read-only.
 */
export function stripHistoryCanvasSnapshots(
  history: readonly HistoryEntry[]
): PersistedHistoryEntry[] {
  return history.map(({ layerCanvasSnapshots: _ignored, ...entry }) => entry);
}

/**
 * Assemble the persisted shape without deep-cloning. Layer data URLs and
 * history entries can total many MB, so this must stay allocation-light: the
 * result shares `document` and `history` references with the store. Treat it
 * as read-only — mutating paths (`externalizeOversizedBitmaps`) clone first.
 */
export function toPersistedSketchEditorState(
  snapshot: SketchPersistenceSnapshot
): PersistedSketchEditorState {
  return {
    ...snapshot.document,
    activeTool: snapshot.activeTool,
    viewport: {
      zoom: snapshot.zoom,
      pan: { x: snapshot.pan.x, y: snapshot.pan.y }
    },
    history: snapshot.history,
    historyIndex: snapshot.historyIndex
  };
}

export function fromPersistedSketchEditorState(
  value: unknown
): SketchPersistenceSnapshot {
  const persisted =
    value && isObjectLike(value)
      ? (value as Partial<PersistedSketchEditorState>)
      : {};
  const document = normalizeSketchDocument(
    persisted as SketchDocument
  );
  const viewport = persisted.viewport;
  const history = Array.isArray(persisted.history)
    ? cloneValue(persisted.history)
    : [];
  const rawIndex =
    isNumber(persisted.historyIndex) &&
    Number.isFinite(persisted.historyIndex)
      ? Math.trunc(persisted.historyIndex)
      : -1;
  // Clamp to valid range so a corrupted/hand-edited save can't cause
  // undo/redo to walk off the array.
  const historyIndex = Math.max(-1, Math.min(rawIndex, history.length - 1));

  return {
    document,
    activeTool:
      isString(persisted.activeTool)
        ? (persisted.activeTool as SketchTool)
        : DEFAULT_SKETCH_ACTIVE_TOOL,
    zoom:
      isNumber(viewport?.zoom)
        ? viewport.zoom
        : DEFAULT_SKETCH_ZOOM,
    pan:
      viewport &&
      isNumber(viewport.pan?.x) &&
      isNumber(viewport.pan?.y)
        ? cloneValue(viewport.pan)
        : cloneValue(DEFAULT_SKETCH_PAN),
    history,
    historyIndex
  };
}

export function getDataUrlByteLength(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) {
    return dataUrl.length;
  }
  const base64Payload = dataUrl.slice(commaIndex + 1);
  const padding =
    base64Payload.endsWith("==") ? 2 : base64Payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64Payload.length * 3) / 4) - padding);
}

function hashString(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function computeImageDocumentHash(
  sketch: PersistedSketchEditorState,
  layerBindings: LayerWorkflowBinding[]
): string {
  return hashString(JSON.stringify({ sketch, layerBindings }));
}

function serializeImageDocument(
  sketch: PersistedSketchEditorState,
  layerBindings: LayerWorkflowBinding[]
): string {
  return JSON.stringify({ sketch, layerBindings });
}

export function getImageDocumentByteLength(
  sketch: PersistedSketchEditorState,
  layerBindings: LayerWorkflowBinding[]
): number {
  return new TextEncoder().encode(
    serializeImageDocument(sketch, layerBindings)
  ).length;
}

