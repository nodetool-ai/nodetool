/**
 * Popover Component
 *
 * A semantic wrapper around MUI Popover with simplified positioning. Its
 * paper is the menu surface (`menuPaperStyles`), so a popover and a menu
 * look the same. Callers set size and overflow only.
 */

import React, { memo } from "react";
import MuiPopover, {
  PopoverProps as MuiPopoverProps
} from "@mui/material/Popover";
import { useTheme } from "@mui/material/styles";
import { SxProps, Theme } from "@mui/material";
import { menuPaperStyles } from "./menuStyles.js";
import { sxEntries } from "./tokens.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";

export type PopoverPlacement =
  | "bottom-left"
  | "bottom-right"
  | "bottom-center"
  | "top-left"
  | "top-right"
  | "top-center";

export interface PopoverProps extends MuiPopoverProps {
  /**
   * Simplified placement relative to anchor element. Ignored when explicit
   * `anchorOrigin` / `transformOrigin` are provided (those win), so this stays
   * a non-lossy superset of MUI Popover.
   */
  placement?: PopoverPlacement;
  /** Max width of the popover content */
  maxWidth?: number | string;
  /** Max height of the popover content */
  maxHeight?: number | string;
  /** Additional sx for the paper element */
  paperSx?: SxProps<Theme>;
}

const PLACEMENT_MAP = {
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
} satisfies Record<
  PopoverPlacement,
  {
    anchorOrigin: MuiPopoverProps["anchorOrigin"];
    transformOrigin: MuiPopoverProps["transformOrigin"];
  }
>;

/**
 * Popover - Simplified popover with semantic positioning
 *
 * @example
 * // Basic usage
 * <Popover open={open} anchorEl={anchorEl} onClose={handleClose}>
 *   <Box sx={{ p: 2 }}>Content here</Box>
 * </Popover>
 *
 * @example
 * // With placement and size constraints
 * <Popover
 *   open={open}
 *   anchorEl={anchorEl}
 *   onClose={handleClose}
 *   placement="bottom-right"
 *   maxWidth={320}
 *   maxHeight="70vh"
 * >
 *   <ThreadList />
 * </Popover>
 */
const PopoverInternal: React.FC<PopoverProps> = ({
  placement = "bottom-left",
  maxWidth,
  maxHeight,
  paperSx,
  slotProps,
  anchorOrigin,
  transformOrigin,
  onKeyDown,
  style,
  children,
  ...props
}) => {
  const theme = useTheme();
  const placed = PLACEMENT_MAP[placement];
  // Sit one layer above an enclosing overlay so its backdrop cannot swallow
  // clicks meant for this one. Inline, because the theme pins the `MuiPopover`
  // root z-index through a class this has to beat.
  const parentLayer = useOverlayLayer();
  const portalContainer = usePortalContainerTarget();
  const overlay = useOverlayRegistration({
    open: props.open,
    kind: "popover",
    dismissOnEscape: !props.disableEscapeKeyDown && Boolean(props.onClose),
    onDismiss: props.onClose
      ? () => props.onClose?.({}, "escapeKeyDown")
      : undefined
  });
  const fallbackZIndex =
    parentLayer === undefined ? theme.zIndex.popover2 : parentLayer + 1;
  const zIndex = overlay.zIndex ?? fallbackZIndex;
  const rootSlot = slotProps?.root;
  const rootSlotObject =
    typeof rootSlot === "object" && rootSlot !== null ? rootSlot : undefined;
  const transitionSlot = slotProps?.transition;
  const transitionSlotObject =
    typeof transitionSlot === "object" && transitionSlot !== null
      ? transitionSlot
      : undefined;

  // Preserve any sx the caller passed on the paper slot instead of clobbering
  // it. Compose as an array (MUI flattens these) so the primitive's defaults
  // sit underneath both the caller's slot sx and the `paperSx` convenience prop.
  const paperSlot = slotProps?.paper;
  // Only an object slot has props worth carrying; a function or callback slot
  // has nothing to spread.
  const paperSlotObject = typeof paperSlot === "object" ? paperSlot : undefined;
  // `isObjectLike` would narrow to `Record<string, unknown>` and take `sx` down
  // to `unknown` with it; the inline check keeps the slot's own type.
  const callerPaperSx =
    paperSlot && typeof paperSlot === "object" && "sx" in paperSlot
      ? paperSlot.sx
      : undefined;

  return (
    <MuiPopover
      // Explicit origins win; otherwise derive from `placement`. This keeps the
      // primitive a drop-in for raw MUI Popover usages that position manually.
      anchorOrigin={anchorOrigin ?? placed.anchorOrigin}
      transformOrigin={transformOrigin ?? placed.transformOrigin}
      slotProps={{
        ...slotProps,
        root: {
          ...rootSlotObject,
          style: { ...style, ...rootSlotObject?.style, zIndex },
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
          ...paperSlotObject,
          sx: [
            menuPaperStyles(theme),
            {
              maxWidth,
              maxHeight,
              overflow: maxHeight ? "auto" : undefined
            },
            ...sxEntries(callerPaperSx),
            ...sxEntries(paperSx)
          ]
        }
      }}
      {...props}
      container={props.container ?? portalContainer}
      disableEscapeKeyDown={props.disableEscapeKeyDown || overlay.managed}
      disableEnforceFocus={
        props.disableEnforceFocus || (overlay.managed && !overlay.isTopmostModal)
      }
    >
      <OverlayLayerProvider value={zIndex}>{children}</OverlayLayerProvider>
    </MuiPopover>
  );
};

export const Popover = memo(PopoverInternal);
