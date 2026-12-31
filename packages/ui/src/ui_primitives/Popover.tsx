/**
 * Popover Component
 *
 * Built on `@base-ui/react/popover`, wired into `OverlayStackProvider` and
 * `PortalContainerProvider`. Shares the menu surface look (`overlaysPop.css`)
 * and consumes outside pointer presses via a full-viewport backdrop so
 * dismissing a popover over canvas/timeline/sketch surfaces never triggers
 * underlying interactions.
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
import { Popover as BasePopover } from "@base-ui/react/popover";
import { joinClassNames } from "./Box.js";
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

export interface PopoverOrigin {
  vertical: "top" | "center" | "bottom" | number;
  horizontal: "left" | "center" | "right" | number;
}

export interface PopoverPosition {
  top: number;
  left: number;
}

export type PopoverReference = "anchorEl" | "anchorPosition" | "none";

export type PopoverAnchorEl =
  | Element
  | VirtualPointAnchor
  | (() => Element | VirtualPointAnchor | null)
  | null;

export interface PopoverSlotObject extends Record<string, unknown> {
  className?: string;
  style?: CSSProperties;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onExited?: (node: HTMLElement) => void;
}

export interface PopoverSlotProps {
  root?: PopoverSlotObject;
  paper?: PopoverSlotObject;
  backdrop?: PopoverSlotObject;
  transition?: PopoverSlotObject;
}

export type PopoverCloseEvent =
  | React.SyntheticEvent
  | Event
  | Record<string, unknown>;

export interface PopoverProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onClose"> {
  /** Whether the popover is open */
  open: boolean;
  /** Element or virtual element used to anchor the popover */
  anchorEl?: PopoverAnchorEl;
  /** Explicit screen coordinates when `anchorReference="anchorPosition"` */
  anchorPosition?: PopoverPosition;
  /** Determines which anchor prop sets the position */
  anchorReference?: PopoverReference;
  /**
   * Simplified placement relative to anchor element. Ignored when explicit
   * `anchorOrigin` / `transformOrigin` are provided (those win).
   */
  placement?: PopoverPlacement;
  /** Anchor point on the anchor element */
  anchorOrigin?: PopoverOrigin;
  /** Point on the popover that aligns with the anchor origin */
  transformOrigin?: PopoverOrigin;
  /** Max width of the popover content */
  maxWidth?: number | string;
  /** Max height of the popover content */
  maxHeight?: number | string;
  /** Additional className applied to the popover surface (`BasePopover.Popup`) */
  paperClassName?: string;
  /** Inline style overrides applied to the popover surface */
  paperStyle?: CSSProperties;
  /** Callback fired when the popover requests to be closed */
  onClose?: (
    event: PopoverCloseEvent,
    reason: "backdropClick" | "escapeKeyDown"
  ) => void;
  /** Portal container target */
  container?:
    | HTMLElement
    | React.RefObject<HTMLElement | null>
    | (() => HTMLElement | null)
    | null;
  /** Render inline instead of in a portal */
  disablePortal?: boolean;
  /** Disable auto focus on open */
  disableAutoFocus?: boolean;
  /** Disable closing when Escape is pressed */
  disableEscapeKeyDown?: boolean;
  /** Disable restoring focus on close */
  disableRestoreFocus?: boolean;
  /** Retained for prop compatibility */
  disableEnforceFocus?: boolean;
  /** Retained for prop compatibility */
  disableScrollLock?: boolean;
  /** Hide the dismissal backdrop */
  hideBackdrop?: boolean;
  /** Keep the popover mounted in the DOM when closed */
  keepMounted?: boolean;
  /** Minimum margin from viewport edges in px */
  marginThreshold?: number | null;
  /** Retained for prop compatibility */
  elevation?: number;
  /** Retained for prop compatibility */
  transitionDuration?:
    | number
    | "auto"
    | { appear?: number; enter?: number; exit?: number };
  /** Retained for prop compatibility */
  action?: React.Ref<{ updatePosition: () => void }>;
  /** Slot props for root, paper, backdrop, and transition */
  slotProps?: PopoverSlotProps;
  /** Legacy alias for `slotProps.paper` */
  PaperProps?: PopoverSlotObject;
  /** Legacy alias for `slotProps.backdrop` */
  BackdropProps?: PopoverSlotObject;
}

export type BaseOverlaySide = "top" | "bottom" | "left" | "right";
export type BaseOverlayAlign = "start" | "center" | "end";

export interface VirtualPointAnchor {
  getBoundingClientRect(): DOMRect;
  contextElement?: Element;
}

export function createPointVirtualAnchor(
  left: number,
  top: number
): VirtualPointAnchor {
  return {
    contextElement: typeof document !== "undefined" ? document.body : undefined,
    getBoundingClientRect: () =>
      ({
        x: left,
        y: top,
        top,
        left,
        bottom: top,
        right: left,
        width: 0,
        height: 0,
        toJSON: () => ({})
      }) as DOMRect
  };
}

function mapHorizontalAlign(
  horizontal?: "left" | "center" | "right" | number
): BaseOverlayAlign {
  if (horizontal === "right") {
    return "end";
  }
  if (horizontal === "center") {
    return "center";
  }
  return "start";
}

function mapVerticalAlign(
  vertical?: "top" | "center" | "bottom" | number
): BaseOverlayAlign {
  if (vertical === "bottom") {
    return "end";
  }
  if (vertical === "center") {
    return "center";
  }
  return "start";
}

export function resolveOverlaySideAlign(
  placement: PopoverPlacement | undefined,
  anchorOrigin?: PopoverOrigin,
  transformOrigin?: PopoverOrigin,
  isPointAnchor = false
): { side: BaseOverlaySide; align: BaseOverlayAlign } {
  if (anchorOrigin || transformOrigin) {
    if (isPointAnchor) {
      const side: BaseOverlaySide =
        transformOrigin?.vertical === "bottom" ? "top" : "bottom";
      const align = mapHorizontalAlign(transformOrigin?.horizontal);
      return { side, align };
    }
    if (
      anchorOrigin?.horizontal === "right" &&
      transformOrigin?.horizontal === "left"
    ) {
      return {
        side: "right",
        align: mapVerticalAlign(
          transformOrigin?.vertical ?? anchorOrigin?.vertical
        )
      };
    }
    if (
      anchorOrigin?.horizontal === "left" &&
      transformOrigin?.horizontal === "right"
    ) {
      return {
        side: "left",
        align: mapVerticalAlign(
          transformOrigin?.vertical ?? anchorOrigin?.vertical
        )
      };
    }
    if (
      anchorOrigin?.vertical === "top" &&
      transformOrigin?.vertical === "bottom"
    ) {
      return {
        side: "top",
        align: mapHorizontalAlign(
          transformOrigin?.horizontal ?? anchorOrigin?.horizontal
        )
      };
    }
    if (
      anchorOrigin?.vertical === "bottom" &&
      transformOrigin?.vertical === "bottom"
    ) {
      return {
        side: "top",
        align: mapHorizontalAlign(
          transformOrigin?.horizontal ?? anchorOrigin?.horizontal
        )
      };
    }
    return {
      side: "bottom",
      align: mapHorizontalAlign(
        transformOrigin?.horizontal ?? anchorOrigin?.horizontal
      )
    };
  }

  switch (placement) {
    case "bottom-right":
      return { side: "bottom", align: "end" };
    case "bottom-center":
      return { side: "bottom", align: "center" };
    case "top-left":
      return { side: "top", align: "start" };
    case "top-right":
      return { side: "top", align: "end" };
    case "top-center":
      return { side: "top", align: "center" };
    case "bottom-left":
    default:
      return { side: "bottom", align: "start" };
  }
}

export function resolveAnchorElement(
  anchorEl: PopoverAnchorEl | undefined
): Element | VirtualPointAnchor | null {
  if (!anchorEl) {
    return null;
  }
  if (typeof anchorEl === "function") {
    return anchorEl();
  }
  if (typeof Element !== "undefined" && anchorEl instanceof Element) {
    return anchorEl;
  }
  if (
    typeof anchorEl === "object" &&
    "getBoundingClientRect" in anchorEl &&
    typeof anchorEl.getBoundingClientRect === "function"
  ) {
    return anchorEl as VirtualPointAnchor;
  }
  return null;
}

export function useResolvedOverlayPortalContainer(
  callerContainer: unknown
): HTMLElement | undefined {
  const contextTarget = usePortalContainerTarget();
  const raw = callerContainer ?? contextTarget;

  const resolveRaw = useCallback((): HTMLElement | null => {
    if (typeof raw === "function") {
      return (raw as () => HTMLElement | null)();
    }
    if (raw && typeof raw === "object" && "current" in raw) {
      return (raw as React.RefObject<HTMLElement | null>).current;
    }
    return (raw as HTMLElement | null | undefined) ?? null;
  }, [raw]);

  const resolved = resolveRaw();
  const [deferred, setDeferred] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (typeof raw !== "function") {
      setDeferred(null);
      return;
    }
    const next = resolveRaw();
    setDeferred((prev) => (prev === next ? prev : next));
  }, [raw, resolveRaw]);

  const target = resolved ?? deferred;
  if (target) {
    return target;
  }
  return typeof document !== "undefined" ? document.body : undefined;
}

function asSlotObject(slot: unknown): PopoverSlotObject | undefined {
  return typeof slot === "object" && slot !== null
    ? (slot as PopoverSlotObject)
    : undefined;
}

function omitSlotStyleKeys(
  slot: PopoverSlotObject | undefined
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

/**
 * Popover - Simplified popover built on Base UI with semantic positioning.
 */
const PopoverInternal: React.FC<PopoverProps> = ({
  open,
  anchorEl,
  anchorPosition,
  anchorReference = "anchorEl",
  placement = "bottom-left",
  maxWidth,
  maxHeight,
  paperClassName,
  paperStyle,
  slotProps,
  PaperProps,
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
  disableEscapeKeyDown = false,
  disableRestoreFocus = false,
  disableEnforceFocus: _disableEnforceFocus,
  disableScrollLock: _disableScrollLock,
  elevation: _elevation,
  transitionDuration: _transitionDuration,
  action: _action,
  hideBackdrop = false,
  keepMounted = false,
  marginThreshold = 8,
  className,
  style,
  id,
  children,
  ...rest
}) => {
  const parentLayer = useOverlayLayer();
  const inlinePortalRef = useRef<HTMLSpanElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const portalContainer = useResolvedOverlayPortalContainer(container);
  const overlay = useOverlayRegistration({
    open,
    kind: "popover",
    dismissOnEscape: !disableEscapeKeyDown && Boolean(onClose),
    onDismiss: onClose ? () => onClose({}, "escapeKeyDown") : undefined
  });

  const fallbackZIndex =
    parentLayer === undefined ? 99990 : parentLayer + 1;
  const zIndex = overlay.zIndex ?? fallbackZIndex;

  // Track previously focused element so focus restores cleanly even when
  // Popover is opened programmatically via `anchorEl` / `anchorPosition`.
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

  const dismissedThisGestureRef = useRef(false);
  useEffect(() => {
    if (open) {
      dismissedThisGestureRef.current = false;
    }
  }, [open]);

  const isPointAnchor =
    anchorReference === "anchorPosition" && anchorPosition != null;
  const isDetached = anchorReference === "none";

  const pointAnchor = useMemo(
    () =>
      isPointAnchor
        ? createPointVirtualAnchor(anchorPosition.left, anchorPosition.top)
        : null,
    [isPointAnchor, anchorPosition?.left, anchorPosition?.top]
  );

  const resolvedElAnchor = isPointAnchor
    ? pointAnchor
    : isDetached
      ? null
      : resolveAnchorElement(anchorEl);

  const { side, align } = resolveOverlaySideAlign(
    placement,
    anchorOrigin,
    transformOrigin,
    isPointAnchor
  );

  const rootSlotObject = asSlotObject(slotProps?.root);
  const transitionSlotObject = asSlotObject(slotProps?.transition);
  const paperSlotObject =
    asSlotObject(slotProps?.paper) ?? asSlotObject(PaperProps);
  const backdropSlotObject =
    asSlotObject(slotProps?.backdrop) ?? asSlotObject(BackdropProps);

  const handleOpenChange = useCallback(
    (
      nextOpen: boolean,
      eventDetails: BasePopover.Root.ChangeEventDetails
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
      if (reason === "focus-out") {
        // Keep popover open on Tab/blur matching Popover dismissal semantics;
        // explicit backdrop click or Escape dismisses it.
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

  const handleInitialFocus = useCallback(
    (interactionType: string): boolean | HTMLElement | null => {
      const popupEl = popupRef.current;
      const active =
        typeof document !== "undefined" ? document.activeElement : null;
      if (popupEl && active && popupEl.contains(active)) {
        return false;
      }
      return interactionType === "touch" ? popupEl : true;
    },
    []
  );

  const handleFinalFocus = useCallback((): HTMLElement | boolean => {
    if (disableRestoreFocus) {
      return false;
    }
    if (
      resolvedElAnchor instanceof HTMLElement &&
      resolvedElAnchor !== document.body &&
      resolvedElAnchor.isConnected
    ) {
      return resolvedElAnchor;
    }
    if (
      previousFocusRef.current &&
      previousFocusRef.current.isConnected
    ) {
      return previousFocusRef.current;
    }
    return true;
  }, [disableRestoreFocus, resolvedElAnchor]);

  const sizeStyle: CSSProperties = {
    maxWidth,
    maxHeight,
    overflow: maxHeight !== undefined ? "auto" : undefined
  };

  const rootRest = omitSlotStyleKeys(rootSlotObject);
  const paperRest = omitSlotStyleKeys(paperSlotObject);
  const backdropRest = omitSlotStyleKeys(backdropSlotObject);

  const positionerStyle: CSSProperties = {
    ...style,
    ...rootSlotObject?.style,
    zIndex
  };

  const backdropElement = !hideBackdrop ? (
    <BasePopover.Backdrop
      className={joinClassNames(
        "nt-popover-backdrop",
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
    <BasePopover.Positioner
      id={id}
      anchor={resolvedElAnchor}
      side={side}
      align={align}
      positionMethod="fixed"
      collisionPadding={marginThreshold ?? 8}
      className={joinClassNames(
        "nt-popover-positioner",
        isDetached && "nt-popover-positioner--detached",
        className,
        rootSlotObject?.className
      )}
      style={positionerStyle}
      onClick={onClick}
      onContextMenu={onContextMenu}
      {...rest}
      {...rootRest}
    >
      <BasePopover.Popup
        ref={popupRef}
        initialFocus={disableAutoFocus ? false : handleInitialFocus}
        finalFocus={handleFinalFocus}
        onKeyDown={handleRootKeyDown}
        className={joinClassNames(
          "nt-popover-popup",
          paperClassName,
          paperSlotObject?.className
        )}
        style={{
          ...sizeStyle,
          ...paperStyle,
          ...paperSlotObject?.style
        }}
        {...paperRest}
      >
        <OverlayLayerProvider value={zIndex}>{children}</OverlayLayerProvider>
      </BasePopover.Popup>
    </BasePopover.Positioner>
  );

  return (
    <BasePopover.Root
      open={open}
      modal={false}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={handleOpenChangeComplete}
    >
      {disablePortal && (
        <span
          ref={inlinePortalRef}
          style={{ display: "contents" }}
        />
      )}
      <BasePopover.Portal
        container={disablePortal ? inlinePortalRef : portalContainer}
        keepMounted={keepMounted}
      >
        {backdropElement}
        {positionerElement}
      </BasePopover.Portal>
    </BasePopover.Root>
  );
};

export const Popover = memo(PopoverInternal);
