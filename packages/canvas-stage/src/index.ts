/**
 * Headless React infinite canvas stage package.
 */

export { CanvasStage } from "./CanvasStage.js";
export { useStageCamera, useStageItems } from "./context.js";
export type { StageCameraContextValue, StageItemsContextValue } from "./context.js";
export { StageLimitError } from "./geometry.js";
export { useStageKeyboard } from "./useStageKeyboard.js";
export { createCoreItemSpecs } from "./items.js";
export type {
  ArrowCommit,
  BuiltinStageToolId,
  Camera,
  CameraChangeMeta,
  CameraTransitionOptions,
  CanvasPoint,
  CanvasStageProps,
  CommitResult,
  CoreArrowData,
  CoreFrameData,
  CoreImageData,
  CoreInkData,
  CoreItemSpecsOptions,
  CoreNoteData,
  CoreTextData,
  DragUpdate,
  FitViewOptions,
  ItemCullState,
  ItemMove,
  ItemRenderContext,
  ItemResize,
  ItemResizeConfig,
  ItemSpec,
  MoveCommit,
  PointerIntent,
  PointerIntentKind,
  PointerModifiers,
  Rect,
  ResizeHandle,
  Size,
  StageHandle,
  StageInteractionOptions,
  StageItem,
  StageKeyboardBindings,
  StageKeyboardOptions,
  StageLabels,
  StageLimits,
  StagePort,
  StageSlotContext,
  StageToolContext,
  StageToolHandler,
  StageToolId,
  StrokeCommit,
  StrokePoint,
  StrokeStyle
} from "./types.js";
