/** @jsxImportSource @emotion/react */
/**
 * EditorMenu
 *
 * A Menu for editor/node UI. The theme styles every MUI menu surface and row
 * (see `menuStyles.ts`), so this only tags the slots with the editor classes.
 */

import { memo, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { SxProps, Theme } from "@mui/material/styles";
import { Menu, MenuItem, type MenuItemProps, type MenuProps } from "@mui/material";
import { editorUiClasses } from "../editorUiClasses.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { OverlayLayerProvider, useOverlayLayer } from "../ui_primitives/OverlayLayer.js";
import type { PopoverPlacement } from "../ui_primitives/Popover.js";
import { cn } from "./editorUtils.js";

const MENU_PLACEMENT_MAP: Record<
  PopoverPlacement,
  {
    anchorOrigin: MenuProps["anchorOrigin"];
    transformOrigin: MenuProps["transformOrigin"];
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

/** The subset of a MUI slot's props this menu reads back before merging. */
interface SlotPropsWithSx {
  sx?: SxProps<Theme>;
  className?: string;
}

export interface EditorMenuProps extends Omit<MenuProps, "slotProps"> {
  /** Simplified anchor placement; explicit `anchorOrigin`/`transformOrigin` win when passed. */
  placement?: PopoverPlacement;
  /**
   * Optional sx for the Paper slot.
   * Prefer this over global CSS for portal-safe styling.
   */
  paperSx?: SxProps<Theme>;
  /**
   * Optional sx for the List slot.
   */
  listSx?: SxProps<Theme>;
  /**
   * Advanced: pass through slotProps (merged with defaults).
   */
  slotProps?: MenuProps["slotProps"];
}

export const EditorMenu = memo(function EditorMenu({
  placement,
  paperSx,
  listSx,
  slotProps,
  anchorOrigin,
  transformOrigin,
  onKeyDown,
  style,
  children,
  ...props
}: EditorMenuProps) {
  const placed = placement ? MENU_PLACEMENT_MAP[placement] : undefined;
  const { t } = useTranslation();
  const paperSlot = (slotProps?.paper ?? {}) as SlotPropsWithSx;
  const listSlot = (slotProps?.list ?? {}) as SlotPropsWithSx;
  const rootSlot = slotProps?.root;
  const rootSlotObject =
    typeof rootSlot === "object" && rootSlot !== null ? rootSlot : undefined;
  const transitionSlot = slotProps?.transition;
  const transitionSlotObject =
    typeof transitionSlot === "object" && transitionSlot !== null
      ? transitionSlot
      : undefined;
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
  const rootStyle =
    zIndex !== undefined
      ? { ...style, ...rootSlotObject?.style, zIndex }
      : style || rootSlotObject?.style
        ? { ...style, ...rootSlotObject?.style }
        : undefined;

  // OverlayLayerProvider wraps Menu (never MenuList children) so MenuList keeps
  // direct MenuItem children for keyboard navigation (UI-OPUS-2).
  return (
    <OverlayLayerProvider value={zIndex}>
      <Menu
        anchorOrigin={anchorOrigin ?? placed?.anchorOrigin}
        transformOrigin={transformOrigin ?? placed?.transformOrigin}
        {...props}
        container={props.container ?? portalContainer}
        disableEscapeKeyDown={props.disableEscapeKeyDown || overlay.managed}
        disableEnforceFocus={
          props.disableEnforceFocus || (overlay.managed && !overlay.isTopmostModal)
        }
        aria-label={
          props["aria-label"] ?? t("i18n-next60.editorUi.menu.editorMenu")
        }
        slotProps={{
          ...slotProps,
          root: {
            ...rootSlotObject,
            style: rootStyle,
            onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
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
            ...paperSlot,
            className: cn(
              editorUiClasses.menuPaper,
              paperSlot.className
            ),
            sx: {
              ...paperSx,
              ...(paperSlot.sx as object | undefined)
            }
          },
          list: {
            ...listSlot,
            className: cn(
              editorUiClasses.menuList,
              listSlot.className
            ),
            sx: {
              ...(listSx as object | undefined),
              ...(listSlot.sx as object | undefined)
            }
          }
        }}
      >
        {children}
      </Menu>
    </OverlayLayerProvider>
  );
});

export interface EditorMenuItemProps extends Omit<MenuItemProps, "dense"> {
  /**
   * Keep menu density consistent across editor menus.
   */
  dense?: boolean;
}

export const EditorMenuItem = memo(function EditorMenuItem({
  dense = true,
  ...props
}: EditorMenuItemProps) {
  return (
    <MenuItem
      dense={dense}
      {...props}
      className={cn(editorUiClasses.menuItem, props.className)}
    />
  );
});


