import { createSketchInstance } from "../src/stores/SketchInstance.js";
import type { LayerTransformPreview } from "../src/components/activeLayerTransform.js";
import { jumpToHistoryIndex as jump } from "../src/components/history/jumpToHistoryIndex.js";

export { createSketchInstance, SketchProvider, type SketchInstance } from "../src/stores/SketchInstance.js";
export { createSketchStore, SKETCH_ZOOM_MIN, SKETCH_ZOOM_MAX } from "../src/components/state/useSketchStore.js";
export type { LayerWorkflowBinding } from "../src/stores/SketchSessionStore.js";
export type { ToolHandler, ToolContext, ToolPointerEvent } from "../src/components/tools/index.js";
export * from "../src/components/activeLayerTransform.js";

// Vitest isolates each file. A tool and its test renderer address the same
// stores, exactly as they do under one mounted sketch provider.
export const testSketch = createSketchInstance();
export const { editor: useSketchStore, session: useSketchSessionStore,
  canvasRef: useSketchCanvasRefStore, getToolHandler } = testSketch;
export const { get: getLazyLeash, set: setLazyLeash, clear: clearLazyLeash } = testSketch.leash;
export function setActiveLayerTransformPreview(preview: LayerTransformPreview): void {
  testSketch.editor.setState({ activeLayerTransformPreview: preview });
}
export function clearActiveLayerTransformPreview(): void {
  testSketch.editor.setState({ activeLayerTransformPreview: null });
}
export function jumpToHistoryIndex(index: number, undo: () => void, redo: () => void): void {
  jump(testSketch.editor, index, undo, redo);
}
