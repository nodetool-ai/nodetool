/**
 * Editor Shell Components
 *
 * Connected store-subscriber wrapper components extracted from SketchEditor.tsx.
 * Each component subscribes directly to the store slices it needs, keeping
 * the editor root focused on session orchestration rather than shell/store
 * subscriber wiring.
 *
 * ## Re-exported components
 * - ConnectedEditorActions
 * - ConnectedStatusBar
 * - ConnectedToolbar
 * - ConnectedToolTopBar
 * - ConnectedLayersPanel
 * - ConnectedCanvasSizePanel
 * - ConnectedContextMenu
 * - SketchCanvasPane
 */

export { ConnectedEditorActions } from "./ConnectedEditorActions.js";
export { ConnectedDocumentBar } from "./ConnectedDocumentBar.js";
export { ConnectedStatusBar } from "./ConnectedStatusBar.js";
export { ConnectedToolbar } from "./ConnectedToolbar.js";
export { ConnectedToolTopBar } from "./ConnectedToolTopBar.js";
export type { ConnectedToolTopBarProps } from "./ConnectedToolTopBar.js";
export { ConnectedLayersPanel } from "./ConnectedLayersPanel.js";
export type { ConnectedLayersPanelProps } from "./ConnectedLayersPanel.js";
export { ConnectedCanvasSizePanel } from "./ConnectedCanvasSizePanel.js";
export { ConnectedContextMenu } from "./ConnectedContextMenu.js";
export { SketchCanvasPane } from "./SketchCanvasPane.js";
