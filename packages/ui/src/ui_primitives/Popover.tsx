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
import { Box as MuiBox } from "@mui/material";
import type { PopoverProps as MuiPopoverProps } from "@mui/material/Popover";
import type { SxProps, Theme } from "@mui/material/styles";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { BORDER_RADIUS, SHADOW, sxEntries } from "./tokens.js";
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
  anchorOrigin?: MuiPopoverProps["anchorOrigin"],
  transformOrigin?: MuiPopoverProps["transformOrigin"],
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
  anchorEl: MuiPopoverProps["anchorEl"]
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

export const MENU_PAPER_FALLBACK_SX: SxProps<Theme> = (theme) => {
  const varsPalette = (
    theme as Theme & {
      vars?: { palette?: Theme["palette"] & { Paper?: { overlay?: string } } };
    }
  )?.vars?.palette;
  const palette = varsPalette ?? theme?.palette;
  return {
    backgroundColor:
      varsPalette?.Paper?.overlay ?? "var(--nt-color-surface-overlay)",
    backgroundImage: "none",
    border: `1px solid ${palette?.divider ?? "var(--nt-color-divider)"}`,
    borderRadius: BORDER_RADIUS.lg,
    boxShadow: theme?.palette ? SHADOW(theme).lg : "var(--nt-shadow-lg)",
    color: palette?.text?.primary ?? "var(--nt-color-text)",
    outline: "none",
    "&:focus, &:focus-visible": {
      outline: "none"
    }
  };
};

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
  paperSx,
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
  const callerPaperSx = paperSlotObject?.sx;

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
        // Keep popover open on Tab/blur matching MUI Popover semantics;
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

  const needsPaperMuiFallback =
    paperSx !== undefined ||
    callerPaperSx !== undefined ||
    hasEmotionClassName(paperSlotObject?.className);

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
      {...rootRest}
    >
      <BasePopover.Popup
        initialFocus={disableAutoFocus ? false : undefined}
        finalFocus={handleFinalFocus}
        onKeyDown={handleRootKeyDown}
        className={joinClassNames(
          needsPaperMuiFallback
            ? "nt-popover-popup-sx"
            : "nt-popover-popup",
          paperSlotObject?.className
        )}
        style={{
          ...sizeStyle,
          ...paperSlotObject?.style
        }}
        render={
          needsPaperMuiFallback ? (
            <MuiBox
              sx={
                [
                  ...sxEntries(MENU_PAPER_FALLBACK_SX),
                  {
                    maxWidth,
                    maxHeight,
                    overflow: maxHeight ? "auto" : undefined
                  },
                  ...sxEntries(callerPaperSx),
                  ...sxEntries(paperSx)
                ] as SxProps<Theme>
              }
            />
          ) : undefined
        }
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
