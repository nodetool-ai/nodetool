/**
 * Sketch Editor – History Types
 *
 * Undo/redo history entries and layer structure snapshots.
 */

import type {
  Layer,
  LayerType,
  BlendMode,
  LayerTransform,
  LayerContentBounds,
  LayerImageReference,
  LayerEffect,
  SketchDocument,
  SketchGuide
} from "./document.js";
import type { Selection } from "./selection.js";

// ─── History ──────────────────────────────────────────────────────────────────

/** Layer metadata snapshot (pixel data excluded — stored separately in layerSnapshots) */
export interface LayerStructureSnapshot {
  id: string;
  name: string;
  type: LayerType;
  visible: boolean;
  opacity: number;
  locked: boolean;
  alphaLock: boolean;
  blendMode: BlendMode;
  transform: LayerTransform;
  contentBounds: LayerContentBounds;
  exposedAsInput?: boolean;
  exposedAsOutput?: boolean;
  imageReference?: LayerImageReference | null;
  parentId?: string | null;
  collapsed?: boolean;
  segmentationMeta?: Layer["segmentationMeta"];
  effects: LayerEffect[];
}

export type HistoryRestoreMode = "full" | "structure-only";

export interface PushHistoryOptions {
  /**
   * `structure-only` means undo/redo should restore document/layer metadata
   * without replaying raster data into runtime canvases.
   */
  restoreMode?: HistoryRestoreMode;
  /**
   * When true, skip all layer data capture and structure snapshotting, for
   * edits that change no layer (selections, guides). Only `selection`,
   * `guides`, `activeLayerId`, `maskLayerId`, and `documentCanvas` are
   * stored. Undo/redo of these entries restores them without touching layer
   * canvases.
   */
  selectionOnly?: boolean;
  /**
   * `before` marks a checkpoint pushed before its edit runs (strokes,
   * transforms, pixel ops): the entry holds the pre-edit state and its
   * `action` names the edit that follows. The default, `after`, means the
   * entry already holds the result of `action`. The History panel uses this
   * to label each state by the edit that produced it.
   */
  timing?: "before" | "after";
}

export interface HistoryEntry {
  /**
   * IDs of layers whose raster data changed in this entry.
   * Only these layers have snapshots in `layerSnapshots`.
   * When absent (legacy entries or full snapshots), all layers in
   * `layerSnapshots` are assumed to be present.
   */
  changedLayerIds?: string[];
  /** Snapshot of layers data (pixel data URLs keyed by layer ID) — only changed layers for delta entries. */
  layerSnapshots: Record<string, string | null>;
  /** Optional in-memory canvas snapshots keyed by layer ID for fast undo/redo. */
  layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>;
  /** Snapshot of layer structure (order + metadata) */
  layerStructure: LayerStructureSnapshot[];
  /** Snapshot of document canvas metadata that affects layer placement. */
  documentCanvas: SketchDocument["canvas"];
  /** Active layer ID at the time of the snapshot */
  activeLayerId: string;
  /** Mask layer ID at the time of the snapshot */
  maskLayerId: string | null;
  /** Selection mask at the time of this entry. Restored by undo/redo. */
  selection?: Selection | null;
  /** Ruler guides at the time of this entry. Restored by undo/redo; absent on entries saved before guides were recorded. */
  guides?: SketchGuide[];
  /** Controls whether undo/redo must replay raster data or only restore structure. */
  restoreMode: HistoryRestoreMode;
  action: string;
  /** Set when the entry was pushed before its edit ran. See {@link PushHistoryOptions.timing}. */
  timing?: "before";
  timestamp: number;
}
