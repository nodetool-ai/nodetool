/**
 * Headless React infinite canvas stage contracts.
 * See docs/plans/shared-canvas-stage-design.md.
 */

import type {
  ClipboardEvent,
  DragEvent,
  FocusEventHandler,
  KeyboardEventHandler,
  PointerEvent,
  ReactNode,
  Ref,
  RefObject
} from "react";
import type { Camera, Size } from "@nodetool-ai/canvas-core/camera";
import type { CanvasPoint, StrokePoint } from "@nodetool-ai/canvas-core/gestures";
import type { Rect } from "@nodetool-ai/canvas-core/layout";

export type { Camera, Size, CanvasPoint, StrokePoint, Rect };

export type BuiltinStageToolId = "select" | "pan" | "ink" | "arrow";
export type StageToolId = BuiltinStageToolId | (string & {});

export type CommitResult = "applied" | "rejected" | "consumed";

export interface StageLimits {
  readonly minCoordinate?: number;
  readonly maxCoordinate?: number;
  readonly minExtent?: number;
  readonly maxExtent?: number;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  /** Manual zoom-out floor so overview fitView does not jump during zoomAt. */
  readonly interactiveMinZoom?: number;
  /** Max recorded points per ink stroke (Pi: 2_048). */
  readonly maxStrokePoints?: number;
  /** Max items mutated in one commit (Pi: 64). */
  readonly maxCommitItems?: number;
}

export interface StageItem<TData = unknown> {
  readonly id: string;
  readonly type: string;
  /** Parent-local x and y (board-absolute when parentId is omitted). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** Positive height (fallback estimate for autoHeight items until measured). */
  readonly height: number;
  readonly parentId?: string;
  /** Paint band, defaulting to 0. */
  readonly z?: number;
  /** Optional host CAS version (Pi Card.version). */
  readonly version?: number;
  readonly locked?: boolean;
  readonly hidden?: boolean;
  readonly data: TData;
}

export type ResizeHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

export interface ItemResizeConfig {
  readonly handles: readonly ResizeHandle[];
  /** Lock aspect ratio always or while Shift is held. */
  readonly keepAspect?: boolean | "shift";
  /** Restrict resize axis (for example "x" for autoHeight text). Default: "both". */
  readonly axis?: "both" | "x" | "y";
  readonly min?: { readonly width?: number; readonly height?: number };
  readonly max?: { readonly width?: number; readonly height?: number };
}

export interface ItemCullState {
  readonly selected: boolean;
  readonly focused: boolean;
  readonly editing: boolean;
  readonly isPreviewing: boolean;
  /** True when this item is the current roving keyboard tabStop. */
  readonly isTabStop: boolean;
}

export interface StageLabels {
  readonly viewport: string;
  readonly viewportDescription?: string;
  readonly selected: string;
  readonly resize: string;
  readonly loadImageError: string;
  readonly retry: string;
  readonly itemKinds: Readonly<Record<string, string>>;
}

export interface ItemRenderContext<TData = unknown> {
  /** Resolved item with active drag, resize, or settling preview overlaid. */
  readonly item: StageItem<TData>;
  /** Resolved board-absolute rectangle. */
  readonly absoluteRect: Rect;
  readonly selected: boolean;
  readonly focused: boolean;
  readonly editable: boolean;
  readonly isPreviewing: boolean;
  readonly zoom: number;
}

export interface ItemSpec<TData = unknown> {
  readonly type: string;
  /** Omitted or returning null disables resize handles. */
  readonly resize?: ItemResizeConfig | ((item: StageItem<TData>) => ItemResizeConfig | null);
  /** True when DOM content drives height (web text, note, take). Triggers onMeasure. */
  readonly autoHeight?: boolean;
  /** Fixed minimum height in canvas px for autoHeight items (never item.height). */
  readonly minHeight?: number;
  /** Per-item culling predicate. Defaults to false for host specs. */
  canCull?(item: StageItem<TData>, state: ItemCullState): boolean;
  /** True when dragging this item geometrically carries top-level items centered inside it. */
  readonly carriesContained?: boolean;
  /**
   * Optional geometric hit test against board-absolute point and resolved absoluteRect
   * (such as ink and arrow stroke distance). Returning false falls through in reverse paint order.
   */
  hitTest?(
    item: StageItem<TData>,
    point: CanvasPoint,
    absoluteRect: Rect,
    zoom: number
  ): boolean;
  /** Optional accessible label for the item tile (aria-label). */
  getAccessibleLabel?(item: StageItem<TData>, labels: StageLabels): string;
  render(ctx: ItemRenderContext<TData>): ReactNode;
}

export interface StrokeStyle {
  /** CSS color or custom property (for example "var(--nt-canvas-accent)"). */
  readonly color: string;
  /** Optional host semantic color token echoed on commit (Pi Palette or web InkColor). */
  readonly colorToken?: string;
  readonly width: number;
  readonly dashArray?: string;
}

export interface ItemMove {
  /** Snapshot captured at pointer-down or keyboard-step start (preserves version and origin). */
  readonly base: StageItem;
  /** New parent-local x and y. */
  readonly x: number;
  readonly y: number;
  readonly parentId?: string;
}

export interface MoveCommit {
  readonly moves: readonly ItemMove[];
  /** Board-absolute pointer position at drop (omitted for keyboard nudges). */
  readonly pointer?: CanvasPoint;
  readonly source: "pointer" | "keyboard";
}

export interface ItemResize {
  /** Snapshot captured at gesture start (preserves version and origin). */
  readonly base: StageItem;
  /** Full new parent-local rectangle (x and y shift on n, nw, ne, w, and sw handles). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly source: "pointer" | "keyboard";
}

export interface StrokeCommit {
  /** Board-absolute stroke points. */
  readonly points: readonly StrokePoint[];
  readonly pointerType: string;
  readonly style: StrokeStyle;
  /** Optional item returned by pickTarget for drawing attachment. */
  readonly targetItem?: StageItem;
  /** Maps any board-absolute point to client coordinates (used by web strokeOnTake). */
  canvasToScreen(point: CanvasPoint): CanvasPoint;
}

export interface ArrowCommit {
  readonly start: CanvasPoint;
  readonly end: CanvasPoint;
  readonly pointerType: string;
  readonly style: StrokeStyle;
  readonly sourceItem?: StageItem;
  readonly targetItem?: StageItem;
}

export interface DragUpdate {
  readonly phase: "start" | "move" | "end" | "cancel";
  readonly ids: readonly string[];
  /** Board-absolute pointer position (used by web shotAtPoint). */
  readonly pointer: CanvasPoint;
  /** Preview parent-local positions keyed by item id. */
  readonly positions: Readonly<Record<string, CanvasPoint>>;
  /** Resolved items with preview positions overlaid. */
  readonly items: readonly StageItem[];
}

export interface PointerModifiers {
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly ctrl: boolean;
}

export type PointerIntentKind =
  | "click"
  | "doubleClick"
  | "tap"
  | "hoverEnter"
  | "hoverLeave";

export interface PointerIntent {
  readonly kind: PointerIntentKind;
  /** Hit item id, or null for empty canvas space. */
  readonly itemId: string | null;
  /** Board-absolute canvas coordinates. */
  readonly at: CanvasPoint;
  /** Client coordinates. */
  readonly client: CanvasPoint;
  readonly pointerType: string;
  readonly modifiers: PointerModifiers;
}

export interface CameraChangeMeta {
  readonly source: "user" | "api" | "init";
  readonly phase: "start" | "move" | "end";
}

export interface StagePort {
  readonly items: readonly StageItem[];
  readonly camera: Camera | null;
  readonly selectedIds: readonly string[];
  readonly editingId?: string | null;
  readonly tool: StageToolId;
  readonly editable: boolean;
  readonly busy?: boolean;
  readonly limits?: StageLimits;
  readonly strokeStyle?: StrokeStyle;
  readonly labels: StageLabels;

  onCameraChange?(camera: Camera, meta: CameraChangeMeta): void;
  onSelectionChange(ids: string[]): void;
  onToolChange?(tool: StageToolId): void;

  /** Live drag notifications for host drop targets (such as web drag-to-shot highlight). */
  onDragUpdate?(update: DragUpdate): void;

  /** Atomic gesture commits carrying gesture-start base snapshots. */
  onCommitMove?(commit: MoveCommit): CommitResult | Promise<CommitResult>;
  onCommitResize?(resize: ItemResize): CommitResult | Promise<CommitResult>;
  onCommitStroke?(stroke: StrokeCommit): CommitResult | Promise<CommitResult>;
  onCommitArrow?(arrow: ArrowCommit): CommitResult | Promise<CommitResult>;
  onCommitError?(error: unknown): void;

  /**
   * Syncs DOM-measured height for autoHeight items (unscaled canvas px).
   * Host must never record an undo step or bump a document revision in response.
   */
  onMeasure?(id: string, height: number): void;

  /** Unified pointer intent for empty/item click, doubleClick, read-only tap, and hover. */
  onPointerIntent?(intent: PointerIntent): void;

  /** Raw DataTransfer so hosts handle files, plain text, and custom payloads. */
  onDrop?(dataTransfer: DataTransfer, at: CanvasPoint, event: DragEvent): void;
  onPaste?(clipboardData: DataTransfer, at: CanvasPoint, event: ClipboardEvent): void;

  /**
   * Optional drawing-tool target picker.
   * For arrow, called at start and end points. For ink, called at commit with the stroke bounds
   * and its center point (matching canvas-core gestures). Web wires hitTestCanvas; Pi omits.
   */
  pickTarget?(
    target: { readonly point: CanvasPoint; readonly bounds?: Rect },
    tool: "ink" | "arrow",
    items: readonly StageItem[],
    absoluteRects: ReadonlyMap<string, Rect>
  ): StageItem | undefined;
}

export interface StageToolContext {
  readonly camera: Camera;
  readonly size: Size;
  readonly items: readonly StageItem[];
  readonly absoluteRects: ReadonlyMap<string, Rect>;
  readonly selectedIds: readonly string[];
  readonly editable: boolean;
  screenToCanvas(clientPoint: CanvasPoint): CanvasPoint;
  canvasToScreen(canvasPoint: CanvasPoint): CanvasPoint;
  hitTestItem(clientTarget: EventTarget | null, canvasPoint: CanvasPoint): StageItem | undefined;
}

export interface StageToolHandler {
  readonly id: string;
  readonly cursor?: string;
  onPointerDown?(event: PointerEvent, ctx: StageToolContext): void;
  onPointerMove?(event: PointerEvent, ctx: StageToolContext): void;
  onPointerUp?(event: PointerEvent, ctx: StageToolContext): void;
  onCancel?(ctx: StageToolContext): void;
}

export interface StageInteractionOptions {
  /** Primary drag on empty space in select tool for mouse/pen. Default: "marquee" (Pi: "pan"). */
  readonly emptyDrag?: "pan" | "marquee";
  /** Single-finger drag on empty space in select tool for touch. Default: "pan". */
  readonly touchEmptyDrag?: "pan" | "marquee";
  /** Mouse button codes that pan from any tool. Default: [1] (middle); web sets [1, 2] (middle + right). */
  readonly panButtons?: readonly number[];
  /** Temporary Space-hold pan when no item has focus. Default: true. */
  readonly spacePan?: boolean;
  /** Movement threshold in screen px before capture. Default: { pointer: 3, touch: 5 }. */
  readonly dragThreshold?: { readonly pointer?: number; readonly touch?: number };
}

export interface CameraTransitionOptions {
  /** Animation duration in ms (0 or omitted is instant, skipped under prefers-reduced-motion). */
  readonly duration?: number;
}

export interface FitViewOptions extends CameraTransitionOptions {
  /** Subset of item IDs to frame, defaulting to all visible items. */
  readonly ids?: readonly string[];
  /** Fractional padding (0 to 0.45) forwarded to placeCamera paddingRatio. */
  readonly padding?: number;
  /** Pixel margin forwarded to placeCamera marginPx when padding is omitted. */
  readonly marginPx?: number;
  readonly maxZoom?: number;
}

export interface StageHandle {
  getCamera(): Camera;
  getSize(): Size;
  setCamera(camera: Camera, options?: CameraTransitionOptions): void;
  fitView(options?: FitViewOptions): void;
  screenToCanvas(clientPoint: CanvasPoint): CanvasPoint;
  canvasToScreen(canvasPoint: CanvasPoint): CanvasPoint;
  /** Mount if culled, reveal, and focus an item tile, or focus viewport when null. */
  focusItem(id: string | null): void;
  /** Cancel any active pointer, touch, drawing, or marquee gesture. Returns true if one was cancelled. */
  cancelGesture(): boolean;
  /** True while a pointer, touch, drawing, marquee, or pinch gesture is active. */
  isGestureActive(): boolean;
  /** Return the current item specs registered on the stage. */
  getSpecs(): ReadonlyMap<string, ItemSpec<never>>;
}

export interface StageSlotContext {
  readonly items: readonly StageItem[];
  readonly itemsById: ReadonlyMap<string, StageItem>;
  readonly absoluteRects: ReadonlyMap<string, Rect>;
  readonly camera: Camera;
  readonly size: Size;
  readonly selectedIds: readonly string[];
  readonly isInteracting: boolean;
}

export interface CanvasStageProps {
  readonly ref?: Ref<StageHandle>;
  readonly port: StagePort;
  readonly specs: ReadonlyMap<string, ItemSpec<never>>;
  readonly tools?: ReadonlyMap<string, StageToolHandler>;
  readonly interaction?: StageInteractionOptions;
  readonly background?: "dots" | "none";
  readonly tabStop?: string;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
  readonly onFocus?: FocusEventHandler<HTMLElement>;
  readonly underlay?: (ctx: StageSlotContext) => ReactNode;
  readonly edges?: (ctx: StageSlotContext) => ReactNode;
  readonly overlay?: (ctx: StageSlotContext) => ReactNode;
  readonly screenOverlay?: (ctx: StageSlotContext) => ReactNode;
  readonly emptyState?: ReactNode;
}

export interface StageKeyboardBindings {
  readonly focusNavigation?: boolean;
  readonly toggleSelection?: boolean;
  readonly nudgeAndResize?: boolean;
  readonly activate?: boolean;
  readonly deleteSelection?: boolean;
  readonly history?: boolean;
  readonly escape?: boolean;
}

export interface StageKeyboardOptions {
  readonly port: StagePort;
  readonly stage: RefObject<StageHandle | null>;
  readonly specs?: ReadonlyMap<string, ItemSpec<never>>;
  readonly bindings: StageKeyboardBindings;
  readonly onDeleteSelection?: () => void;
  readonly onHistory?: (direction: "undo" | "redo") => void;
  readonly onEscapeIdle?: () => void;
  readonly onActivateItem?: (id: string) => void;
}

export interface CoreNoteData {
  readonly text: string;
  readonly color?: string;
}

export interface CoreTextData {
  readonly text: string;
  readonly color?: string;
}

export interface CoreFrameData {
  readonly title: string;
  readonly color?: string;
}

export interface CoreImageData {
  readonly mediaId: string;
  readonly alt: string;
  readonly color?: string;
}

export interface CoreInkData {
  readonly points: readonly CanvasPoint[];
  /** "normalized" (0..1, Pi) or "local" (item-local px, web). Default: "normalized". */
  readonly coordinateSpace?: "normalized" | "local";
  readonly strokeWidth: number;
  readonly color?: string;
}

export interface CoreArrowData {
  readonly from: CanvasPoint;
  readonly to: CanvasPoint;
  readonly coordinateSpace?: "normalized" | "local";
  readonly strokeWidth: number;
  readonly color?: string;
}

export interface CoreItemSpecsOptions {
  /** Host-injected image renderer (Pi wraps readImage + retry, web wraps ResponsiveImage). */
  renderImage(ctx: ItemRenderContext<CoreImageData>, labels: StageLabels): ReactNode;
  readonly labels: StageLabels;
  readonly resize?: Partial<
    Record<"note" | "text" | "frame" | "image" | "ink" | "arrow", ItemResizeConfig | null>
  >;
}
