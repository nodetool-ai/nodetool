export { SketchEditor, type SketchEditorHost, type SketchEditorProps } from "./SketchEditor.js";
export { default as SketchSurface, type SketchSurfaceProps, type SketchEditorHandle } from "./components/SketchEditor.js";
export { createSketchInstance, SketchProvider, type SketchInstance, useSketchInstance, useOptionalSketchInstance,
  useSketchStore, useSketchSessionStore, useSketchSessionStoreApi, useSketchCanvasRefStore, useLayerBinding
} from "./stores/SketchInstance.js";
export { attachSketch, type SketchAttachmentOptions, type SketchAttachment, type SketchPayload } from "./attachSketch.js";
export { SketchSlots, type SketchEditorSlots, type SketchEditorMode, type SketchCommand, type SketchSegmentation } from "./slots.js";
export { sketchLocale } from "./i18n.js";
export { createDefaultDocument, createDefaultLayer, type SketchDocument, type Layer, type SketchTool } from "./components/types/index.js";
export { runMagicWandSelectionAsync } from "./components/selection/magicWandAsync.js";
