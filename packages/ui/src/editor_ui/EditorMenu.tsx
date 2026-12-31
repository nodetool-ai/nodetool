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
import { editorUiClasses } from "../editorUiClasses.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { OverlayLayerProvider, useOverlayLayer } from "../ui_primitives/OverlayLayer.js";
import { joinClassNames } from "../ui_primitives/Box.js";
import {
  BaseMenuPresenceContext,
  useIsInsideBaseMenu
} from "../ui_primitives/MenuItemPrimitive.js";
import {
  createPointVirtualAnchor,
  resolveAnchorElement,
  resolveOverlaySideAlign,
  useResolvedOverlayPortalContainer,
  type PopoverPlacement
} from "../ui_primitives/Popover.js";
import { cn } from "./editorUtils.js";

export interface EditorMenuOrigin {
  vertical: "top" | "center" | "bottom" | number;
  horizontal: "left" | "center" | "right" | number;
}

export interface EditorMenuSlotObject extends Record<string, unknown> {
  className?: string;
  style?: CSSProperties;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onExited?: (node: HTMLElement) => void;
}

export interface EditorMenuSlotProps {
  root?: EditorMenuSlotObject;
  paper?: EditorMenuSlotObject;
  list?: EditorMenuSlotObject;
  backdrop?: EditorMenuSlotObject;
  transition?: EditorMenuSlotObject;
}

export type EditorMenuCloseEvent =
  | React.SyntheticEvent
  | Event
  | Record<string, unknown>;

export interface EditorMenuProps {
  open: boolean;
  anchorEl?: Element | (() => Element | null) | null;
  anchorPosition?: { top: number; left: number };
  anchorReference?: "anchorEl" | "anchorPosition" | "none";
  /** Simplified anchor placement; explicit `anchorOrigin`/`transformOrigin` win when passed. */
  placement?: PopoverPlacement;
  anchorOrigin?: EditorMenuOrigin;
  transformOrigin?: EditorMenuOrigin;
  onClose?: (
    event: EditorMenuCloseEvent,
    reason: "backdropClick" | "escapeKeyDown" | "tabKeyDown"
  ) => void;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  onContextMenu?: React.MouseEventHandler<HTMLDivElement>;
  container?: Element | (() => Element | null) | null;
  disablePortal?: boolean;
  disableAutoFocus?: boolean;
  disableAutoFocusItem?: boolean;
  disableEscapeKeyDown?: boolean;
  disableRestoreFocus?: boolean;
  autoFocus?: boolean;
  hideBackdrop?: boolean;
  keepMounted?: boolean;
  marginThreshold?: number | null;
  /** Additional class name for the menu surface (paper) slot. */
  paperClassName?: string;
  /** Additional class name for the menu list slot. */
  listClassName?: string;
  /** Advanced: pass through slotProps (merged with defaults). */
  slotProps?: EditorMenuSlotProps;
  PaperProps?: EditorMenuSlotObject;
  MenuListProps?: EditorMenuSlotObject;
  BackdropProps?: EditorMenuSlotObject;
  className?: string;
  style?: CSSProperties;
  id?: string;
  "aria-label"?: string;
  children?: React.ReactNode;
}

function asSlotObject(slot: unknown): EditorMenuSlotObject | undefined {
  return typeof slot === "object" && slot !== null
    ? (slot as EditorMenuSlotObject)
    : undefined;
}

function omitSlotStyleKeys(
  slot: EditorMenuSlotObject | undefined
): Record<string, unknown> {
  if (!slot) {
    return {};
  }
  const {
    className: _c,
    style: _s,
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
  paperClassName,
  listClassName,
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
          "nt-menu-popup",
          editorUiClasses.menuPaper,
          editorUiClasses.menuList,
          paperClassName,
          listClassName,
          paperSlot?.className,
          listSlot?.className
        )}
        style={{
          ...paperSlot?.style,
          ...listSlot?.style
        }}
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

export interface EditorMenuItemProps extends React.LiHTMLAttributes<HTMLLIElement> {
  /**
   * Keep menu density consistent across editor menus.
   */
  dense?: boolean;
  disabled?: boolean;
  selected?: boolean;
  disableGutters?: boolean;
  divider?: boolean;
  disableRipple?: boolean;
  disableTouchRipple?: boolean;
  focusRipple?: boolean;
}

export const EditorMenuItem = memo(
  React.forwardRef<HTMLLIElement, EditorMenuItemProps>(function EditorMenuItem(
    {
      dense = true,
      disabled = false,
      selected = false,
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
      ...rest
    },
    ref
  ) {
    const inBaseMenu = useIsInsideBaseMenu();
    const itemClassName = cn(
      "nt-menu-item",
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
          render={<li />}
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
        {...rest}
      >
        {children}
      </li>
    );
  })
);
