/**
 * ContextMenu Component
 *
 * Built on `@base-ui/react/menu`, wired into `OverlayStackProvider` and
 * `PortalContainerProvider`. Supports both `anchorEl` dropdowns and virtual
 * `position` right-click menus, and consumes outside pointer presses via a
 * full-viewport backdrop so dismissing a menu over canvas/timeline/sketch
 * surfaces never triggers underlying interactions.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from "react";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Box as MuiBox, type MenuProps as MuiMenuProps } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { sxEntries } from "./tokens.js";
import { MENU_MIN_WIDTH } from "./menuStyles.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { OverlayLayerProvider, useOverlayLayer } from "./OverlayLayer.js";
import { BaseMenuPresenceContext } from "./MenuItemPrimitive.js";
import {
  MENU_PAPER_FALLBACK_SX,
  createPointVirtualAnchor,
  resolveAnchorElement,
  resolveOverlaySideAlign,
  useResolvedOverlayPortalContainer,
  type PopoverPlacement
} from "./Popover.js";

export interface ContextMenuProps
  extends Omit<MuiMenuProps, "anchorPosition"> {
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

interface GenericSlotObject extends Record<string, unknown> {
  className?: string;
  style?: CSSProperties;
  sx?: SxProps<Theme>;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onExited?: (node: HTMLElement) => void;
}

function asSlotObject(slot: unknown): GenericSlotObject | undefined {
  return typeof slot === "object" && slot !== null
    ? (slot as GenericSlotObject)
    : undefined;
}

function omitSlotStyleKeys(
  slot: GenericSlotObject | undefined
): Record<string, unknown> {
  if (!slot) {
    return {};
  }
  const {
    className: _c,
    style: _s,
    sx: _sx,
    onKeyDown: _kd,
    elevation: _e,
    square: _sq,
    variant: _v,
    ...rest
  } = slot;
  return rest;
}

const MENU_ITEM_SELECTOR =
  '[role="menuitem"]:not([aria-disabled="true"]):not([data-disabled]), [role="menuitemradio"]:not([aria-disabled="true"]):not([data-disabled]), [role="menuitemcheckbox"]:not([aria-disabled="true"]):not([data-disabled])';

/**
 * ContextMenu - A themed menu for context menus and dropdowns built on Base UI.
 */
const ContextMenuInternal: React.FC<ContextMenuProps> = ({
  open,
  anchorEl,
  position,
  placement,
  maxHeight,
  minWidth = MENU_MIN_WIDTH,
  paperSx,
  slotProps,
  PaperProps,
  MenuListProps,
  BackdropProps,
  anchorOrigin,
  transformOrigin,
  onClose,
  onKeyDown,
  onClick,
  onContextMenu,
  container,
  disablePortal = false,
  disableAutoFocus = false,
  disableAutoFocusItem = false,
  disableEscapeKeyDown = false,
  disableRestoreFocus = false,
  autoFocus = true,
  hideBackdrop = false,
  keepMounted = false,
  marginThreshold = 8,
  className,
  style,
  id,
  children
}) => {
  const parentLayer = useOverlayLayer();
  const inlinePortalRef = useRef<HTMLSpanElement | null>(null);
  const portalContainer = useResolvedOverlayPortalContainer(container);
  const overlay = useOverlayRegistration({
    open,
    kind: "menu",
    dismissOnEscape: !disableEscapeKeyDown && Boolean(onClose),
    onDismiss: onClose ? () => onClose({}, "escapeKeyDown") : undefined
  });

  const fallbackZIndex =
    parentLayer === undefined ? 99990 : parentLayer + 1;
  const zIndex = overlay.zIndex ?? fallbackZIndex;

  const [popupEl, setPopupEl] = useState<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      const active =
        typeof document !== "undefined" ? document.activeElement : null;
      previousFocusRef.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
    }
    wasOpenRef.current = open;
  }, [open]);

  const shouldFocusFirstItem =
    !disableAutoFocus && !disableAutoFocusItem && autoFocus !== false;

  // Preserve MUI MenuList's initial item focus and roving tabIndex="0" on open
  // so ArrowDown and typeahead work immediately without an extra Tab press.
  useLayoutEffect(() => {
    if (!open || !shouldFocusFirstItem || !popupEl) {
      return;
    }
    const firstItem =
      popupEl.querySelector<HTMLElement>(`${MENU_ITEM_SELECTOR}[data-selected]`) ??
      popupEl.querySelector<HTMLElement>(MENU_ITEM_SELECTOR);
    if (firstItem) {
      if (firstItem.getAttribute("tabindex") !== "0") {
        firstItem.setAttribute("tabindex", "0");
      }
      if (document.activeElement !== firstItem) {
        firstItem.focus();
      }
    }
  }, [open, shouldFocusFirstItem, popupEl]);

  const dismissedThisGestureRef = useRef(false);
  useEffect(() => {
    if (open) {
      dismissedThisGestureRef.current = false;
    }
  }, [open]);

  const isPointAnchor = position != null;
  const pointAnchor = useMemo(
    () =>
      isPointAnchor
        ? createPointVirtualAnchor(position.x, position.y)
        : null,
    [isPointAnchor, position?.x, position?.y]
  );

  const resolvedAnchor = isPointAnchor
    ? pointAnchor
    : resolveAnchorElement(anchorEl);

  const { side, align } = resolveOverlaySideAlign(
    placement ?? "bottom-left",
    anchorOrigin,
    transformOrigin,
    isPointAnchor
  );

  const rootSlotObject = asSlotObject(slotProps?.root);
  const transitionSlotObject = asSlotObject(slotProps?.transition);
  const paperSlotObject =
    asSlotObject(slotProps?.paper) ?? asSlotObject(PaperProps);
  const listSlotObject =
    asSlotObject(slotProps?.list) ?? asSlotObject(MenuListProps);
  const backdropSlotObject =
    asSlotObject(slotProps?.backdrop) ?? asSlotObject(BackdropProps);
  const callerPaperSx = paperSlotObject?.sx;
  const callerListSx = listSlotObject?.sx;

  const handleOpenChange = useCallback(
    (
      nextOpen: boolean,
      eventDetails: BaseMenu.Root.ChangeEventDetails
    ) => {
      if (nextOpen) {
        return;
      }
      const reason = eventDetails.reason;
      if (reason === "escape-key") {
        if (disableEscapeKeyDown) {
          eventDetails.cancel();
          return;
        }
        if (overlay.managed) {
          eventDetails.cancel();
          eventDetails.allowPropagation();
          return;
        }
        onClose?.(eventDetails.event ?? {}, "escapeKeyDown");
        return;
      }
      if (reason === "outside-press") {
        dismissedThisGestureRef.current = true;
        onClose?.(eventDetails.event ?? {}, "backdropClick");
        return;
      }
      if (reason === "focus-out" || reason === "item-press") {
        // Callers control whether clicking an item closes the menu inside their
        // item onClick handlers (matching MUI Menu semantics for checkboxes).
        eventDetails.cancel();
        return;
      }
      onClose?.(eventDetails.event ?? {}, "backdropClick");
    },
    [disableEscapeKeyDown, onClose, overlay.managed]
  );

  const handleOpenChangeComplete = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        overlay.onExited();
        if (transitionSlotObject?.onExited && typeof document !== "undefined") {
          transitionSlotObject.onExited(document.body);
        }
      }
    },
    [overlay, transitionSlotObject]
  );

  const handleRootKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      rootSlotObject?.onKeyDown?.(event);
      overlay.onKeyDown(event);
    },
    [onKeyDown, rootSlotObject, overlay]
  );

  const handleFinalFocus = useCallback((): HTMLElement | boolean => {
    if (disableRestoreFocus) {
      return false;
    }
    if (
      resolvedAnchor instanceof HTMLElement &&
      resolvedAnchor !== document.body &&
      resolvedAnchor.isConnected
    ) {
      return resolvedAnchor;
    }
    if (
      previousFocusRef.current &&
      previousFocusRef.current.isConnected
    ) {
      return previousFocusRef.current;
    }
    return true;
  }, [disableRestoreFocus, resolvedAnchor]);

  const needsPaperMuiFallback =
    paperSx !== undefined ||
    callerPaperSx !== undefined ||
    callerListSx !== undefined ||
    hasEmotionClassName(paperSlotObject?.className) ||
    hasEmotionClassName(listSlotObject?.className);

  const resolvedMinWidth =
    typeof minWidth === "number" ? `${minWidth}px` : minWidth;

  const rootRest = omitSlotStyleKeys(rootSlotObject);
  const paperRest = omitSlotStyleKeys(paperSlotObject);
  const listRest = omitSlotStyleKeys(listSlotObject);
  const backdropRest = omitSlotStyleKeys(backdropSlotObject);

  const popupStyle: CSSProperties = {
    minWidth: resolvedMinWidth,
    maxHeight,
    overflowY: maxHeight !== undefined ? "auto" : undefined,
    ...paperSlotObject?.style,
    ...listSlotObject?.style
  };

  const positionerStyle: CSSProperties = {
    ...style,
    ...rootSlotObject?.style,
    zIndex
  };

  const backdropElement = !hideBackdrop ? (
    <BaseMenu.Backdrop
      className={joinClassNames(
        "nt-menu-backdrop",
        backdropSlotObject?.className
      )}
      style={{ ...backdropSlotObject?.style, zIndex }}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (!dismissedThisGestureRef.current && open) {
          dismissedThisGestureRef.current = true;
          onClose?.(event, "backdropClick");
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu?.(event);
      }}
      {...backdropRest}
    />
  ) : null;

  const positionerElement = (
    <BaseMenu.Positioner
      id={id}
      anchor={resolvedAnchor}
      side={side}
      align={align}
      positionMethod="fixed"
      collisionPadding={marginThreshold ?? 8}
      className={joinClassNames(
        "nt-menu-positioner",
        className,
        rootSlotObject?.className
      )}
      style={positionerStyle}
      onClick={onClick}
      onContextMenu={onContextMenu}
      {...rootRest}
    >
      <BaseMenu.Popup
        ref={setPopupEl}
        finalFocus={handleFinalFocus}
        onKeyDown={handleRootKeyDown}
        className={joinClassNames(
          needsPaperMuiFallback ? "nt-menu-popup-sx" : "nt-menu-popup",
          paperSlotObject?.className,
          listSlotObject?.className
        )}
        style={popupStyle}
        render={
          needsPaperMuiFallback ? (
            <MuiBox
              sx={
                [
                  ...sxEntries(MENU_PAPER_FALLBACK_SX),
                  {
                    padding: "var(--nt-space-xs) 0",
                    maxHeight,
                    minWidth,
                    overflowY: maxHeight !== undefined ? "auto" : undefined
                  },
                  ...sxEntries(callerPaperSx),
                  ...sxEntries(paperSx),
                  ...sxEntries(callerListSx)
                ] as SxProps<Theme>
              }
            />
          ) : undefined
        }
        {...paperRest}
        {...listRest}
      >
        {children}
      </BaseMenu.Popup>
    </BaseMenu.Positioner>
  );

  return (
    <OverlayLayerProvider value={zIndex}>
      <BaseMenuPresenceContext.Provider value={true}>
        <BaseMenu.Root
          open={open}
          modal={false}
          loopFocus
          onOpenChange={handleOpenChange}
          onOpenChangeComplete={handleOpenChangeComplete}
        >
          {disablePortal && (
            <span
              ref={inlinePortalRef}
              style={{ display: "contents" }}
            />
          )}
          <BaseMenu.Portal
            container={disablePortal ? inlinePortalRef : portalContainer}
            keepMounted={keepMounted}
          >
            {backdropElement}
            {positionerElement}
          </BaseMenu.Portal>
        </BaseMenu.Root>
      </BaseMenuPresenceContext.Provider>
    </OverlayLayerProvider>
  );
};

export const ContextMenu = memo(ContextMenuInternal);
ContextMenu.displayName = "ContextMenu";
