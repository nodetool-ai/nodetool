/**
 * Editor UI Primitives
 *
 * This module exports editor-specific UI components and utilities.
 * These components are designed for use in node properties, the inspector,
 * and other editor contexts.
 *
 * Usage:
 * - Wrap your editor context with EditorUiProvider to set the scope
 * - Use NodeTextField, NodeSwitch, NodeSelect instead of raw MUI components
 * - Use editorClassNames.nodrag and other utilities for ReactFlow compatibility
 *
 * @example
 * import {
 *   EditorUiProvider,
 *   NodeTextField,
 *   NodeSwitch,
 *   NodeSelect,
 *   NodeMenuItem
 * } from "../editor_ui/index.js";
 *
 * // In Inspector
 * <EditorUiProvider scope="inspector">
 *   <NodeTextField value={value} onChange={onChange} />
 * </EditorUiProvider>
 *
 * // In Node Editor (default scope)
 * <EditorUiProvider>
 *   <NodeSwitch checked={checked} onChange={onChange} />
 * </EditorUiProvider>
 */

// Context and hooks
export {
  EditorUiProvider,
  useEditorScope
} from "./EditorUiContext.js";

export type { EditorUiScope } from "./EditorUiContext.js";

// Primitives
export { NodeTextField } from "./NodeTextField.js";
export type { NodeTextFieldProps } from "./NodeTextField.js";

export { NodeTextPreview } from "./NodeTextPreview.js";
export type { NodeTextPreviewProps } from "./NodeTextPreview.js";

export { EditorActivationCover } from "./EditorActivationCover.js";
export type { EditorActivationCoverProps } from "./EditorActivationCover.js";

export { NodeSwitch } from "./NodeSwitch.js";
export type { NodeSwitchProps } from "./NodeSwitch.js";

export { NodeSelect, NodeMenuItem } from "./NodeSelect.js";
export type { NodeSelectProps, NodeMenuItemProps } from "./NodeSelect.js";

export { EditorButton } from "./EditorButton.js";
export type { EditorButtonProps } from "./EditorButton.js";

export { EditorMenu, EditorMenuItem } from "./EditorMenu.js";
export type { EditorMenuProps, EditorMenuItemProps } from "./EditorMenu.js";

// Utilities
export {
  editorClassNames,
  reactFlowClasses,
  editorUiClasses,
  cn,
  textFieldNodragSlotProps,
  stopPropagationHandlers
} from "./editorUtils.js";
