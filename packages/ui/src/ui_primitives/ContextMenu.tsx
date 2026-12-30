/**
 * ContextMenu Component
 *
 * A semantic wrapper around MUI Menu for context menus and dropdown menus.
 * Adds right-click positioning. The theme gives every MUI Menu the shared menu
 * surface and row style (`menuStyles.ts`); fill it with `MenuItemPrimitive`.
 */

import React, { memo } from "react";
import {
  Menu as MuiMenu,
  MenuProps as MuiMenuProps,
} from "@mui/material";
import { SxProps, Theme } from "@mui/material";
import { sxEntries } from "./tokens.js";
import { MENU_MIN_WIDTH } from "./menuStyles.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";
import type { PopoverPlacement } from "./Popover.js";

const MENU_PLACEMENT_MAP: Record<
  PopoverPlacement,
  {
    anchorOrigin: MuiMenuProps["anchorOrigin"];
    transformOrigin: MuiMenuProps["transformOrigin"];
  }
> = {
  "bottom-left": {
    anchorOrigin: { vertical: "bottom", horizontal: "left" },
    transformOrigin: { vertical: "top", horizontal: "left" }
  },
  "bottom-right": {
    anchorOrigin: { vertical: "bottom", horizontal: "right" },
    transformOrigin: { vertical: "top", horizontal: "right" }
  },
  "bottom-center": {
    anchorOrigin: { vertical: "bottom", horizontal: "center" },
    transformOrigin: { vertical: "top", horizontal: "center" }
  },
  "top-left": {
    anchorOrigin: { vertical: "top", horizontal: "left" },
    transformOrigin: { vertical: "bottom", horizontal: "left" }
  },
  "top-right": {
    anchorOrigin: { vertical: "top", horizontal: "right" },
    transformOrigin: { vertical: "bottom", horizontal: "right" }
  },
  "top-center": {
    anchorOrigin: { vertical: "top", horizontal: "center" },
    transformOrigin: { vertical: "bottom", horizontal: "center" }
  }
};

export interface ContextMenuProps extends Omit<MuiMenuProps, "anchorPosition"> {
  /** Position for right-click context menus */
  position?: { x: number; y: number } | null;
  /** Simplified anchor placement; explicit `anchorOrigin`/`transformOrigin` win when passed. */
  placement?: PopoverPlacement;
  /** Max height of the menu */
  maxHeight?: number | string;
  /** Min width of the menu. Defaults to `MENU_MIN_WIDTH` (180px) */
  minWidth?: number | string;
  /** Additional sx for the paper element, for layout only (size, overflow) */
  paperSx?: SxProps<Theme>;
}

/**
 * ContextMenu - A themed menu for context menus and dropdowns
 *
 * @example
 * // Anchor-based dropdown menu
 * <ContextMenu open={open} anchorEl={anchorEl} onClose={handleClose}>
 *   <MenuItemPrimitive label="Edit" onClick={handleEdit} />
 *   <MenuItemPrimitive label="Delete" color="error" onClick={handleDelete} />
 * </ContextMenu>
 *
 * @example
 * // Right-click context menu with position
 * <ContextMenu
 *   open={open}
 *   position={mousePosition}
 *   onClose={handleClose}
 * >
 *   <MenuItemPrimitive label="Copy" shortcut="⌘C" />
 *   <MenuItemPrimitive label="Paste" shortcut="⌘V" />
 * </ContextMenu>
 *
 * @example
 * // With size constraints
 * <ContextMenu open={open} anchorEl={ref} onClose={close} maxHeight={300} minWidth={200}>
 *   {items.map(item => <MenuItemPrimitive key={item.id} label={item.label} />)}
 * </ContextMenu>
 */
const ContextMenuInternal: React.FC<ContextMenuProps> = ({
  position,
  placement,
  maxHeight,
  minWidth = MENU_MIN_WIDTH,
  paperSx,
  slotProps,
  anchorOrigin,
  transformOrigin,
  onKeyDown,
  style,
  children,
  ...props
}) => {
  const placed = placement ? MENU_PLACEMENT_MAP[placement] : undefined;
  const anchorPosition = position
    ? { top: position.y, left: position.x }
    : undefined;

  const anchorReference = position ? "anchorPosition" as const : undefined;
  const parentLayer = useOverlayLayer();
  const portalContainer = usePortalContainerTarget();
  const overlay = useOverlayRegistration({
    open: props.open,
    kind: "menu",
    dismissOnEscape: !props.disableEscapeKeyDown && Boolean(props.onClose),
    onDismiss: props.onClose
      ? () => props.onClose?.({}, "escapeKeyDown")
      : undefined
  });
  const fallbackZIndex =
    parentLayer === undefined ? undefined : parentLayer + 1;
  const zIndex = overlay.zIndex ?? fallbackZIndex;
  const rootSlot = slotProps?.root;
  const rootSlotObject =
    typeof rootSlot === "object" && rootSlot !== null ? rootSlot : undefined;
  const transitionSlot = slotProps?.transition;
  const transitionSlotObject =
    typeof transitionSlot === "object" && transitionSlot !== null
      ? transitionSlot
      : undefined;
  const rootStyle =
    zIndex !== undefined
      ? { ...style, ...rootSlotObject?.style, zIndex }
      : style || rootSlotObject?.style
        ? { ...style, ...rootSlotObject?.style }
        : undefined;

  // OverlayLayerProvider wraps MuiMenu (never MenuList children) so MenuList
  // keeps direct MenuItem children for autoFocus, tabIndex, ArrowDown, and
  // typeahead (UI-OPUS-2). React context flows across the portal boundary.
  return (
    <OverlayLayerProvider value={zIndex}>
      <MuiMenu
        anchorOrigin={anchorOrigin ?? placed?.anchorOrigin}
        transformOrigin={transformOrigin ?? placed?.transformOrigin}
        anchorPosition={anchorPosition}
        anchorReference={anchorReference}
        slotProps={{
          ...slotProps,
          root: {
            ...rootSlotObject,
            style: rootStyle,
            onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
              onKeyDown?.(event);
              rootSlotObject?.onKeyDown?.(event);
              overlay.onKeyDown(event);
            }
          },
          transition: {
            ...transitionSlotObject,
            onExited: (node: HTMLElement) => {
              transitionSlotObject?.onExited?.(node);
              overlay.onExited();
            }
          },
          paper: {
            ...slotProps?.paper,
            sx: [
              { maxHeight, minWidth },
              ...sxEntries(paperSx),
            ],
          },
        }}
        {...props}
        container={props.container ?? portalContainer}
        disableEscapeKeyDown={props.disableEscapeKeyDown || overlay.managed}
        disableEnforceFocus={
          props.disableEnforceFocus || (overlay.managed && !overlay.isTopmostModal)
        }
      >
        {children}
      </MuiMenu>
    </OverlayLayerProvider>
  );
};

export const ContextMenu = memo(ContextMenuInternal);
ContextMenu.displayName = "ContextMenu";
