/**
 * EditorMenu & EditorMenuItem
 *
 * Built on `@base-ui/react/menu`, wired into `OverlayStackProvider` and
 * `PortalContainerProvider`. Tags the menu slots with `editorUiClasses` and
 * shares the menu surface and row styling from `overlaysPop.css`.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from "react";
import { useTranslation } from "react-i18next";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import {
  Box as MuiBox,
  type MenuItemProps,
  type MenuProps
} from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { editorUiClasses } from "../editorUiClasses.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { OverlayLayerProvider, useOverlayLayer } from "../ui_primitives/OverlayLayer.js";
import { hasEmotionClassName, joinClassNames } from "../ui_primitives/Box.js";
import { sxEntries } from "../ui_primitives/tokens.js";
import {
  BaseMenuPresenceContext,
  useIsInsideBaseMenu
} from "../ui_primitives/MenuItemPrimitive.js";
import {
  MENU_PAPER_FALLBACK_SX,
  createPointVirtualAnchor,
  resolveAnchorElement,
  resolveOverlaySideAlign,
  useResolvedOverlayPortalContainer,
  type PopoverPlacement
} from "../ui_primitives/Popover.js";
import { cn } from "./editorUtils.js";

/** The subset of a MUI slot's props this menu reads back before merging. */
interface SlotPropsWithSx extends Record<string, unknown> {
  sx?: SxProps<Theme>;
  className?: string;
  style?: CSSProperties;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onExited?: (node: HTMLElement) => void;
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

function asSlotObject(slot: unknown): SlotPropsWithSx | undefined {
  return typeof slot === "object" && slot !== null
    ? (slot as SlotPropsWithSx)
    : undefined;
}

function omitSlotStyleKeys(
  slot: SlotPropsWithSx | undefined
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

export const EditorMenu = memo(function EditorMenu({
  open,
  anchorEl,
  anchorPosition,
  anchorReference = "anchorEl",
  placement,
  paperSx,
  listSx,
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
  "aria-label": ariaLabelProp,
  children
}: EditorMenuProps) {
  const { t } = useTranslation();
  const paperSlot = asSlotObject(slotProps?.paper) ?? asSlotObject(PaperProps);
  const listSlot =
    asSlotObject(slotProps?.list) ?? asSlotObject(MenuListProps);
  const rootSlotObject = asSlotObject(slotProps?.root);
  const transitionSlotObject = asSlotObject(slotProps?.transition);
  const backdropSlotObject =
    asSlotObject(slotProps?.backdrop) ?? asSlotObject(BackdropProps);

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

  const isPointAnchor =
    anchorReference === "anchorPosition" && anchorPosition != null;
  const pointAnchor = useMemo(
    () =>
      isPointAnchor
        ? createPointVirtualAnchor(anchorPosition.left, anchorPosition.top)
        : null,
    [isPointAnchor, anchorPosition?.left, anchorPosition?.top]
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
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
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
    listSx !== undefined ||
    paperSlot?.sx !== undefined ||
    listSlot?.sx !== undefined ||
    hasEmotionClassName(paperSlot?.className) ||
    hasEmotionClassName(listSlot?.className);

  const rootRest = omitSlotStyleKeys(rootSlotObject);
  const paperRest = omitSlotStyleKeys(paperSlot);
  const listRest = omitSlotStyleKeys(listSlot);
  const backdropRest = omitSlotStyleKeys(backdropSlotObject);

  const resolvedAriaLabel =
    ariaLabelProp ??
    (listSlot?.["aria-label"] as string | undefined) ??
    t("i18n-next60.editorUi.menu.editorMenu");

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
        aria-label={resolvedAriaLabel}
        className={cn(
          needsPaperMuiFallback ? "nt-menu-popup-sx" : "nt-menu-popup",
          editorUiClasses.menuPaper,
          editorUiClasses.menuList,
          paperSlot?.className,
          listSlot?.className
        )}
        style={{
          ...paperSlot?.style,
          ...listSlot?.style
        }}
        render={
          needsPaperMuiFallback ? (
            <MuiBox
              sx={
                [
                  ...sxEntries(MENU_PAPER_FALLBACK_SX),
                  { padding: "var(--nt-space-xs) 0" },
                  ...sxEntries(paperSx),
                  ...sxEntries(paperSlot?.sx),
                  ...sxEntries(listSx),
                  ...sxEntries(listSlot?.sx)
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
});

export interface EditorMenuItemProps extends Omit<MenuItemProps, "dense"> {
  /**
   * Keep menu density consistent across editor menus.
   */
  dense?: boolean;
}

const EDITOR_MENU_ITEM_FALLBACK_SX: SxProps<Theme> = {
  display: "flex",
  alignItems: "center",
  listStyle: "none",
  fontFamily: "var(--nt-font-sans)",
  fontSize: "var(--nt-font-size-label)",
  color: "var(--nt-color-text)",
  minHeight: "var(--nt-control-height-sm)",
  margin: "0 var(--nt-space-xs)",
  padding: "var(--nt-space-xs) var(--nt-space-md)",
  gap: "var(--nt-space-md)",
  borderRadius: "var(--nt-radius-sm)",
  cursor: "pointer",
  userSelect: "none",
  outline: "none",
  "&:hover:not([data-disabled]), &[data-highlighted]:not([data-disabled])": {
    backgroundColor: "var(--nt-color-action-hover)"
  },
  "&[data-selected]": {
    backgroundColor: "var(--nt-color-action-selected)"
  }
};

export const EditorMenuItem = memo(
  React.forwardRef<HTMLLIElement, EditorMenuItemProps>(function EditorMenuItem(
    {
      dense = true,
      disabled = false,
      selected = false,
      sx,
      className,
      style,
      onClick,
      onKeyDown,
      children,
      disableGutters: _dg,
      divider: _div,
      disableRipple: _dr,
      disableTouchRipple: _dtr,
      focusRipple: _fr,
      TouchRippleProps: _trp,
      touchRippleRef: _trr,
      centerRipple: _cr,
      focusVisibleClassName: _fvcn,
      action: _action,
      LinkComponent: _lc,
      classes: _classes,
      ...rest
    },
    ref
  ) {
    const inBaseMenu = useIsInsideBaseMenu();
    const needsMuiFallback = sx !== undefined || hasEmotionClassName(className);
    const itemClassName = cn(
      needsMuiFallback ? "nt-menu-item-sx" : "nt-menu-item",
      dense && "nt-menu-item--dense",
      selected && "nt-menu-item--selected",
      editorUiClasses.menuItem,
      className
    );

    const handleClick = (event: React.MouseEvent<HTMLElement>) => {
      if (disabled) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onClick?.(event as React.MouseEvent<HTMLLIElement>);
    };

    const handleBaseKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
      onKeyDown?.(event as ReactKeyboardEvent<HTMLLIElement>);
    };

    const handleStandaloneKeyDown = (
      event: ReactKeyboardEvent<HTMLLIElement>
    ) => {
      onKeyDown?.(event);
      if (disabled || event.defaultPrevented) {
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.currentTarget.click();
      }
    };

    if (inBaseMenu) {
      return (
        <BaseMenu.Item
          ref={ref as React.Ref<HTMLElement>}
          render={
            needsMuiFallback ? (
              <MuiBox
                component="li"
                sx={
                  [
                    ...sxEntries(EDITOR_MENU_ITEM_FALLBACK_SX),
                    ...sxEntries(sx)
                  ] as SxProps<Theme>
                }
              />
            ) : (
              <li />
            )
          }
          disabled={disabled}
          closeOnClick={false}
          aria-disabled={disabled ? true : undefined}
          data-selected={selected ? "" : undefined}
          data-disabled={disabled ? "" : undefined}
          className={itemClassName}
          style={style}
          onClick={handleClick}
          onKeyDown={onKeyDown ? handleBaseKeyDown : undefined}
          {...(rest as Record<string, unknown>)}
        >
          {children}
        </BaseMenu.Item>
      );
    }

    if (needsMuiFallback) {
      return (
        <MuiBox
          ref={ref}
          component="li"
          role="menuitem"
          tabIndex={disabled ? undefined : -1}
          aria-disabled={disabled ? true : undefined}
          data-selected={selected ? "" : undefined}
          data-disabled={disabled ? "" : undefined}
          className={itemClassName}
          style={style}
          sx={
            [
              ...sxEntries(EDITOR_MENU_ITEM_FALLBACK_SX),
              ...sxEntries(sx)
            ] as SxProps<Theme>
          }
          onClick={handleClick}
          onKeyDown={handleStandaloneKeyDown}
          {...(rest as Record<string, unknown>)}
        >
          {children}
        </MuiBox>
      );
    }

    return (
      <li
        ref={ref}
        role="menuitem"
        tabIndex={disabled ? undefined : -1}
        aria-disabled={disabled ? true : undefined}
        data-selected={selected ? "" : undefined}
        data-disabled={disabled ? "" : undefined}
        className={itemClassName}
        style={style}
        onClick={handleClick}
        onKeyDown={handleStandaloneKeyDown}
        {...(rest as React.LiHTMLAttributes<HTMLLIElement>)}
      >
        {children}
      </li>
    );
  })
);
