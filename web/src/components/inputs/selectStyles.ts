import { OVERLAY_STACK_BASE_Z_INDEX } from "@nodetool-ai/ui";

/** Keep custom Select dropdowns above managed dialogs (UI-OPUS-3). */
export const SELECT_DROPDOWN_Z_INDEX = OVERLAY_STACK_BASE_Z_INDEX + 1000;

/**
 * Compatibility helpers for Select styles.
 * Styles are now co-located in Select.css under @layer nt.editors.
 */
export const selectStyles = (_theme?: unknown) => ({
  styles: `.options-list{z-index:${SELECT_DROPDOWN_Z_INDEX};}`
});

export const portalOptionsStyles = (_theme?: unknown) => ({
  styles: `&.options-list{z-index:${SELECT_DROPDOWN_Z_INDEX};}`
});
