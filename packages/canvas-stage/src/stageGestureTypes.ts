/**
 * Internal gesture state types, constants, and pure helpers shared across CanvasStage modules.
 */

import type { CSSProperties, MutableRefObject } from "react";
import type { Camera, Size, ZoomLimits } from "@nodetool-ai/canvas-core/camera";
import type {
  CanvasDrag,
  CanvasPoint,
  CanvasPositions,
  StrokePoint
} from "@nodetool-ai/canvas-core/gestures";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import type {
  ItemResizeConfig,
  ItemSpec,
  PointerModifiers,
  ResizeHandle,
  StageInteractionOptions,
  StageItem,
  StageLimits,
  StagePort,
  StageToolHandler,
  StrokeStyle
} from "./types.js";

export const DEFAULT_PAN_BUTTONS: readonly number[] = [1];
export const DEFAULT_STROKE_STYLE: StrokeStyle = {
  color: "var(--nt-canvas-accent, currentColor)",
  width: 3
};
export const READ_ONLY_TAP_THRESHOLD = 5;
export const WHEEL_END_DEBOUNCE_MS = 160;
export const WIDTH_MATCH_EPSILON = 1e-3;

export interface PreviewState {
  readonly phase: "idle" | "active" | "settling";
  readonly token: number;
  readonly moves?: Readonly<Record<string, CanvasPoint>>;
  readonly resize?: { readonly id: string; readonly rect: Rect };
}

export const IDLE_PREVIEW: PreviewState = { phase: "idle", token: 0 };

export type ActiveGesture =
  | {
      readonly kind: "pointing";
      readonly pointerId: number;
      readonly pointerType: string;
      readonly startClient: CanvasPoint;
      readonly startCanvas: CanvasPoint;
      readonly itemId: string | null;
      readonly dragOptOut: boolean;
      readonly canDrag: boolean;
      readonly narrowOnClick: boolean;
      readonly nextSelectedIds: readonly string[];
      readonly baseItems: readonly StageItem[];
      readonly modifiers: PointerModifiers;
      readonly hadButtons: boolean;
      readonly cameraStarted: boolean;
    }
  | {
      readonly kind: "readonly-pan";
      readonly pointerId: number;
      readonly pointerType: string;
      readonly startClient: CanvasPoint;
      readonly startCanvas: CanvasPoint;
      readonly startCamera: Camera;
      tapItemId: string | null;
      panned: boolean;
      readonly modifiers: PointerModifiers;
      readonly hadButtons: boolean;
      readonly cameraStarted: boolean;
    }
  | {
      readonly kind: "dragging";
      readonly pointerId: number;
      readonly startClient: CanvasPoint;
      readonly startCanvas: CanvasPoint;
      readonly drag: CanvasDrag;
      readonly bases: ReadonlyMap<string, StageItem>;
      readonly movingIds: readonly string[];
      lastPositions: CanvasPositions;
    }
  | {
      readonly kind: "resizing";
      readonly pointerId: number;
      readonly handle: ResizeHandle;
      readonly base: StageItem;
      readonly config: ItemResizeConfig;
      readonly autoHeight: boolean;
      readonly startCanvas: CanvasPoint;
      renderedRect?: Rect;
      renderedMeasuredWidth?: number;
      renderedMeasuredHeight?: number;
      lastRect: Rect;
    }
  | {
      readonly kind: "marquee";
      readonly pointerId: number;
      readonly startClient: CanvasPoint;
      readonly startCanvas: CanvasPoint;
      readonly preMarqueeSelection: readonly string[];
      readonly baseSelectedIds: readonly string[];
      lastEmittedSelection: readonly string[];
      lastSelectedKey: string;
    }
  | {
      readonly kind: "panning";
      readonly pointerId: number;
      readonly startClient: CanvasPoint;
      readonly startCamera: Camera;
    }
  | {
      readonly kind: "drawing-ink";
      readonly pointerId: number;
      readonly pointerType: string;
      readonly style: StrokeStyle;
      readonly points: StrokePoint[];
    }
  | {
      readonly kind: "drawing-arrow";
      readonly pointerId: number;
      readonly pointerType: string;
      readonly style: StrokeStyle;
      readonly start: CanvasPoint;
      end: CanvasPoint;
      readonly sourceItem?: StageItem;
    }
  | {
      readonly kind: "custom";
      readonly pointerId: number;
      readonly handler: StageToolHandler;
      cancelling?: boolean;
    };

export interface PinchState {
  readonly camera: Camera;
  readonly center: CanvasPoint;
  readonly distance: number;
}

export interface CameraAnimation {
  readonly rafId: number;
  readonly from: Camera;
  readonly to: Camera;
  readonly startTime: number;
  readonly duration: number;
}

export interface StageMutableRefs {
  readonly viewportRef: MutableRefObject<HTMLDivElement | null>;
  readonly mountedRef: MutableRefObject<boolean>;
  readonly portRef: MutableRefObject<StagePort>;
  readonly specsRef: MutableRefObject<ReadonlyMap<string, ItemSpec<never>>>;
  readonly toolsRef: MutableRefObject<ReadonlyMap<string, StageToolHandler> | undefined>;
  readonly interactionRef: MutableRefObject<StageInteractionOptions | undefined>;
  readonly zoomLimitsRef: MutableRefObject<ZoomLimits>;
  readonly visibleBaseItemsByIdRef: MutableRefObject<Map<string, StageItem>>;
  readonly previewRef: MutableRefObject<PreviewState>;
  readonly paintOrderRef: MutableRefObject<StageItem[]>;
  readonly resolvedItemsRef: MutableRefObject<StageItem[]>;
  readonly resolvedAbsRectsRef: MutableRefObject<Map<string, Rect>>;
  readonly resolvedItemsByIdRef: MutableRefObject<Map<string, StageItem>>;
  readonly gestureTokenRef: MutableRefObject<number>;
  readonly gestureRef: MutableRefObject<ActiveGesture | null>;
  readonly contactsRef: MutableRefObject<Map<number, CanvasPoint>>;
  readonly capturedPointersRef: MutableRefObject<Set<number>>;
  readonly pinchRef: MutableRefObject<PinchState | null>;
  readonly hoveredIdRef: MutableRefObject<string | null>;
  readonly lastPointerTypeRef: MutableRefObject<string>;
}

export interface StageCameraRefs {
  readonly sizeRef: MutableRefObject<Size>;
  readonly cameraRef: MutableRefObject<Camera>;
}

export function getZoomLimits(limits?: StageLimits): ZoomLimits {
  const minZoom =
    limits?.minZoom !== undefined && Number.isFinite(limits.minZoom) && limits.minZoom > 0
      ? limits.minZoom
      : 0.1;
  const maxZoom =
    limits?.maxZoom !== undefined && Number.isFinite(limits.maxZoom) && limits.maxZoom > 0
      ? Math.max(minZoom, limits.maxZoom)
      : Math.max(minZoom, 4);
  const interactiveMinZoom =
    limits?.interactiveMinZoom !== undefined && Number.isFinite(limits.interactiveMinZoom)
      ? Math.max(minZoom, Math.min(maxZoom, limits.interactiveMinZoom))
      : Math.min(maxZoom, Math.max(minZoom, 0.1));
  return { minZoom, maxZoom, interactiveMinZoom };
}

export function camerasEqual(a: Camera | null, b: Camera | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

export function readModifiers(e: {
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
}): PointerModifiers {
  return {
    shift: e.shiftKey,
    alt: e.altKey,
    meta: e.metaKey,
    ctrl: e.ctrlKey
  };
}

export function contactPair(contacts: Map<number, CanvasPoint>): {
  center: CanvasPoint;
  distance: number;
} {
  const values = Array.from(contacts.values());
  const a = values[0];
  const b = values[1];
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  };
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function extractDataColor(data: unknown): string | undefined {
  if (data && typeof data === "object" && "color" in data) {
    const value = (data as { color?: unknown }).color;
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export function applyPreviewToItems(
  visibleBaseItems: StageItem[],
  preview: PreviewState
): StageItem[] {
  if (preview.phase === "idle" || (!preview.moves && !preview.resize)) {
    return visibleBaseItems;
  }
  return visibleBaseItems.map((item) => {
    if (preview.resize && preview.resize.id === item.id) {
      const r = preview.resize.rect;
      return { ...item, x: r.x, y: r.y, width: r.width, height: r.height };
    }
    if (preview.moves && Object.hasOwn(preview.moves, item.id)) {
      const pos = preview.moves[item.id];
      return { ...item, x: pos.x, y: pos.y };
    }
    return item;
  });
}

export function collectPreviewingIds(preview: PreviewState): Set<string> {
  const ids = new Set<string>();
  if (preview.phase !== "idle") {
    if (preview.moves) {
      for (const id of Object.keys(preview.moves)) {
        ids.add(id);
      }
    }
    if (preview.resize) {
      ids.add(preview.resize.id);
    }
  }
  return ids;
}

export function buildViewportStyle(
  camera: Camera,
  background: "dots" | "none",
  customCursor: string | undefined,
  spacePanActive: boolean,
  isPanning: boolean
): CSSProperties {
  const safeZoom = Number.isFinite(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1;
  const grid =
    safeZoom * 24 * 2 ** Math.max(0, Math.ceil(Math.log2(0.5 / Math.max(safeZoom, 1e-6))));
  const style: CSSProperties = {};
  if (background === "dots") {
    style.backgroundSize = `${grid}px ${grid}px`;
    style.backgroundPosition = `${camera.x}px ${camera.y}px`;
  }
  if (customCursor && !spacePanActive && !isPanning) {
    style.cursor = customCursor;
  }
  return style;
}
