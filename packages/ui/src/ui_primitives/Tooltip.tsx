/**
 * Tooltip Component
 *
 * Built on `@base-ui/react/tooltip`, wired into `OverlayStackProvider`,
 * `PortalContainerProvider`, and `tooltipPointerGate`.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties
} from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { Box as MuiBox } from "@mui/material";
import type { TooltipProps as MuiTooltipProps } from "@mui/material/Tooltip";
import type { SxProps, Theme } from "@mui/material/styles";
import { FlexColumn } from "./FlexColumn.js";
import { ShortcutHint } from "./ShortcutHint.js";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { BORDER_RADIUS, SHADOW, sxEntries } from "./tokens.js";
import {
  canOpenTooltip,
  closeTooltipOnPointerDown
} from "./tooltipPointerGate.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";

/**
 * A tooltip label with its keyboard shortcut drawn as a key hint below it,
 * instead of "Undo (Ctrl+Z)" in the text.
 */
export const tooltipWithShortcut = (
  title: React.ReactNode,
  shortcut?: string[]
): React.ReactNode =>
  shortcut && shortcut.length > 0 ? (
    <FlexColumn align="center" gap={0.5}>
      <span>{title}</span>
      <ShortcutHint shortcut={shortcut} size="small" />
    </FlexColumn>
  ) : (
    title
  );

export interface TooltipProps
  extends Omit<MuiTooltipProps, "enterDelay" | "enterNextDelay"> {
  /** Delay before showing (ms). Defaults to TOOLTIP_ENTER_DELAY. Pass one only to wait longer. */
  delay?: number;
  /** Delay before showing when another tooltip was recently open (ms) */
  nextDelay?: number;
  /** MUI-compatible alias for `delay` */
  enterDelay?: number;
  /** MUI-compatible alias for `nextDelay` */
  enterNextDelay?: number;
  /** Shorthand: show an arrow pointer */
  arrow?: boolean;
  /** Disable the tooltip entirely (useful for conditional tooltips) */
  disabled?: boolean;
  /** Keyboard shortcut shown as a key hint below the title, e.g. ["Ctrl", "Z"] */
  shortcut?: string[];
}

type BaseSide = "top" | "bottom" | "left" | "right";
type BaseAlign = "start" | "center" | "end";

function mapTooltipPlacement(
  placement: MuiTooltipProps["placement"] = "bottom"
): { side: BaseSide; align: BaseAlign } {
  switch (placement) {
    case "top":
      return { side: "top", align: "center" };
    case "top-start":
      return { side: "top", align: "start" };
    case "top-end":
      return { side: "top", align: "end" };
    case "bottom-start":
      return { side: "bottom", align: "start" };
    case "bottom-end":
      return { side: "bottom", align: "end" };
    case "left":
      return { side: "left", align: "center" };
    case "left-start":
      return { side: "left", align: "start" };
    case "left-end":
      return { side: "left", align: "end" };
    case "right":
      return { side: "right", align: "center" };
    case "right-start":
      return { side: "right", align: "start" };
    case "right-end":
      return { side: "right", align: "end" };
    case "bottom":
    default:
      return { side: "bottom", align: "center" };
  }
}

function resolveContainerValue(
  raw: unknown
): HTMLElement | null | undefined {
  if (typeof raw === "function") {
    return (raw as () => HTMLElement | null)();
  }
  if (raw && typeof raw === "object" && "current" in raw) {
    return (raw as React.RefObject<HTMLElement | null>).current;
  }
  return raw as HTMLElement | null | undefined;
}

function useTooltipPortalContainer(
  callerContainer: unknown
): HTMLElement | undefined {
  const contextTarget = usePortalContainerTarget();
  const raw = callerContainer ?? contextTarget;
  const resolved = resolveContainerValue(raw);
  const [deferred, setDeferred] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (typeof raw !== "function") {
      setDeferred(null);
      return;
    }
    const next = resolveContainerValue(raw) ?? null;
    setDeferred((prev) => (prev === next ? prev : next));
  }, [raw]);

  const target = resolved ?? deferred;
  if (target) {
    return target;
  }
  return typeof document !== "undefined" ? document.body : undefined;
}

const TOOLTIP_FALLBACK_BASE_SX: SxProps<Theme> = (theme) => {
  const varsPalette = (
    theme as Theme & { vars?: { palette?: Theme["palette"] } }
  )?.vars?.palette;
  const palette = varsPalette ?? theme?.palette;
  return {
    backgroundColor: "var(--nt-color-scrim-strong)",
    backdropFilter: "blur(8px)",
    border: `1px solid ${palette?.divider ?? "var(--nt-color-divider)"}`,
    color: palette?.text?.primary ?? "var(--nt-color-text)",
    maxWidth: 300,
    fontFamily: "var(--nt-font-sans)",
    fontSize: "var(--nt-font-size-label)",
    fontWeight: 500,
    lineHeight: 1.4,
    borderRadius: BORDER_RADIUS.md,
    padding: "var(--nt-space-sm) var(--nt-space-md)",
    boxShadow: theme?.palette ? SHADOW(theme).lg : "var(--nt-shadow-lg)",
    ".light &": {
      backgroundColor:
        palette?.background?.paper ?? "var(--nt-color-surface)"
    }
  };
};

interface SlotObject extends Record<string, unknown> {
  className?: string;
  style?: CSSProperties;
  sx?: SxProps<Theme>;
  ref?: React.Ref<HTMLDivElement>;
  container?: HTMLElement | (() => HTMLElement | null) | null;
  disablePortal?: boolean;
}

function asSlotObject(slot: unknown): SlotObject | undefined {
  return typeof slot === "object" && slot !== null
    ? (slot as SlotObject)
    : undefined;
}

function stripSlotInternals(
  slot: SlotObject | undefined
): Record<string, unknown> {
  if (!slot) {
    return {};
  }
  const {
    className: _c,
    style: _s,
    sx: _sx,
    ref: _r,
    container: _container,
    disablePortal: _dp,
    modifiers: _modifiers,
    popperRef: _popperRef,
    keepMounted: _km,
    ...rest
  } = slot;
  return rest;
}

/**
 * Tooltip - Consistent tooltip wrapper built on Base UI.
 */
const TooltipInternal: React.FC<TooltipProps> = ({
  delay,
  nextDelay,
  enterDelay,
  enterNextDelay,
  leaveDelay = 0,
  arrow = false,
  disabled = false,
  shortcut,
  title,
  children,
  placement = "bottom",
  open: openProp,
  onOpen,
  onClose,
  describeChild = false,
  disableInteractive = false,
  disableHoverListener = false,
  disableFocusListener = false,
  disableTouchListener = false,
  followCursor = false,
  slotProps,
  PopperProps,
  className,
  style,
  id
}) => {
  const resolvedDelay = delay ?? enterDelay ?? TOOLTIP_ENTER_DELAY;
  const resolvedNextDelay =
    nextDelay ?? enterNextDelay ?? TOOLTIP_ENTER_NEXT_DELAY;
  const [openState, setOpenState] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : openState;

  const callerPopperObject =
    asSlotObject(slotProps?.popper) ?? asSlotObject(PopperProps);
  const callerTooltipObject = asSlotObject(slotProps?.tooltip);
  const callerArrowObject = asSlotObject(slotProps?.arrow);

  const disablePortal = Boolean(callerPopperObject?.disablePortal);
  const inlinePortalRef = useRef<HTMLSpanElement | null>(null);
  const portalContainer = useTooltipPortalContainer(
    callerPopperObject?.container
  );

  const hasTitle = Boolean(title) || title === 0;
  const isVisible = !disabled && hasTitle && Boolean(open);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const canDismiss = !controlled || Boolean(onClose);

  // Fallback hover timer for jsdom `fireEvent.mouseOver` tests where native
  // `mouseenter` listeners attached by Base UI do not fire.
  const hoverFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const clearHoverFallbackTimer = useCallback(() => {
    if (hoverFallbackTimerRef.current !== null) {
      clearTimeout(hoverFallbackTimerRef.current);
      hoverFallbackTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearHoverFallbackTimer, [clearHoverFallbackTimer]);

  const { zIndex: overlayZIndex, onExited: overlayOnExited, managed } =
    useOverlayRegistration({
      open: isVisible,
      kind: "tooltip",
      dismissOnEscape: isVisible && canDismiss,
      onDismiss: canDismiss
        ? () => {
            clearHoverFallbackTimer();
            setOpenState(false);
            onClose?.(new Event("keydown"));
          }
        : undefined
    });

  const callerTooltipRef = callerTooltipObject?.ref;
  const handleTooltipRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (typeof callerTooltipRef === "function") {
        callerTooltipRef(node);
      } else if (callerTooltipRef && typeof callerTooltipRef === "object") {
        (
          callerTooltipRef as React.MutableRefObject<HTMLDivElement | null>
        ).current = node;
      }
      if (node === null && !isVisibleRef.current) {
        overlayOnExited();
      }
    },
    [callerTooltipRef, overlayOnExited]
  );

  // A press anywhere closes a hover tooltip, so it cannot outlive a click on
  // its trigger, a closing menu or a hidden panel row.
  useEffect(() => {
    if (controlled || !openState) {
      return undefined;
    }
    return closeTooltipOnPointerDown(() => {
      clearHoverFallbackTimer();
      setOpenState(false);
    });
  }, [controlled, openState, clearHoverFallbackTimer]);

  const handleOpenChange = useCallback(
    (
      nextOpen: boolean,
      eventDetails: BaseTooltip.Root.ChangeEventDetails
    ) => {
      const reason = eventDetails.reason;
      const rawEvent = eventDetails.event;
      if (nextOpen) {
        clearHoverFallbackTimer();
        if (disabled || !hasTitle) {
          eventDetails.cancel();
          return;
        }
        if (disableHoverListener && reason === "trigger-hover") {
          eventDetails.cancel();
          return;
        }
        if (disableFocusListener && reason === "trigger-focus") {
          eventDetails.cancel();
          return;
        }
        if (
          disableTouchListener &&
          rawEvent &&
          "pointerType" in rawEvent &&
          (rawEvent as PointerEvent).pointerType === "touch"
        ) {
          eventDetails.cancel();
          return;
        }
        const gateEvent =
          reason === "trigger-focus"
            ? { type: "focus" }
            : rawEvent &&
                typeof rawEvent.type === "string" &&
                rawEvent.type.startsWith("touch")
              ? { type: rawEvent.type }
              : { type: "mouseover" };
        if (!controlled && !canOpenTooltip(gateEvent)) {
          eventDetails.cancel();
          return;
        }
        if (!controlled) {
          setOpenState(true);
        }
        onOpen?.(rawEvent as unknown as React.SyntheticEvent);
      } else {
        if (reason === "escape-key" && managed) {
          // OverlayStackProvider coordinates topmost-only Escape dismissal.
          eventDetails.cancel();
          eventDetails.allowPropagation();
          return;
        }
        clearHoverFallbackTimer();
        if (!controlled) {
          setOpenState(false);
        }
        onClose?.((rawEvent ?? new Event("close")) as Event);
      }
    },
    [
      clearHoverFallbackTimer,
      controlled,
      disabled,
      disableFocusListener,
      disableHoverListener,
      disableTouchListener,
      hasTitle,
      managed,
      onClose,
      onOpen
    ]
  );

  const handleOpenChangeComplete = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        overlayOnExited();
      }
    },
    [overlayOnExited]
  );

  if (disabled) {
    return <>{children}</>;
  }

  const { side, align } = mapTooltipPlacement(placement);
  const content = tooltipWithShortcut(title, shortcut);

  // Match MUI Tooltip accessible naming: when `describeChild` is false and
  // `title` is a plain string, supply `aria-label` only if the child doesn't
  // already have an accessible label.
  const childProps = React.isValidElement(children)
    ? (children.props as Record<string, unknown>)
    : undefined;
  const fallbackAriaLabel =
    !describeChild &&
    typeof title === "string" &&
    title.length > 0 &&
    childProps?.["aria-label"] === undefined &&
    childProps?.["aria-labelledby"] === undefined
      ? title
      : undefined;

  const triggerProps: Record<string, unknown> = {
    delay: resolvedDelay,
    closeDelay: leaveDelay
  };
  if (fallbackAriaLabel !== undefined) {
    triggerProps["aria-label"] = fallbackAriaLabel;
  }
  if (!controlled && !disableHoverListener && hasTitle) {
    triggerProps.onMouseEnter = (event: React.MouseEvent) => {
      if (isVisibleRef.current || !canOpenTooltip({ type: "mouseover" })) {
        return;
      }
      clearHoverFallbackTimer();
      hoverFallbackTimerRef.current = setTimeout(() => {
        hoverFallbackTimerRef.current = null;
        if (!isVisibleRef.current && canOpenTooltip({ type: "mouseover" })) {
          setOpenState(true);
          onOpen?.(event);
        }
      }, resolvedDelay);
    };
    triggerProps.onMouseLeave = () => {
      clearHoverFallbackTimer();
    };
    triggerProps.onPointerDown = () => {
      clearHoverFallbackTimer();
    };
  }

  const popperRest = stripSlotInternals(callerPopperObject);
  const tooltipRest = stripSlotInternals(callerTooltipObject);
  const arrowRest = stripSlotInternals(callerArrowObject);

  const callerPopperSx = callerPopperObject?.sx;
  const callerTooltipSx = callerTooltipObject?.sx;
  const needsTooltipMuiFallback =
    callerTooltipSx !== undefined ||
    hasEmotionClassName(callerTooltipObject?.className) ||
    hasEmotionClassName(className);
  const needsPopperMuiFallback =
    callerPopperSx !== undefined ||
    hasEmotionClassName(callerPopperObject?.className);

  const positionerStyle: CSSProperties | undefined =
    overlayZIndex !== undefined
      ? { ...callerPopperObject?.style, zIndex: overlayZIndex }
      : callerPopperObject?.style;

  const positionerElement = (
    <BaseTooltip.Positioner
      side={side}
      align={align}
      sideOffset={arrow ? 8 : 6}
      collisionPadding={8}
      // Keep `MuiTooltip-popper` alongside `.nt-tooltip-positioner` so
      // `tooltipPointerGate.ts`'s `closest(".MuiTooltip-popper")` guard keeps
      // clicks inside interactive tooltips from closing them.
      className={joinClassNames(
        "nt-tooltip-positioner",
        "MuiTooltip-popper",
        callerPopperObject?.className
      )}
      style={positionerStyle}
      render={
        needsPopperMuiFallback ? (
          <MuiBox sx={callerPopperSx} />
        ) : undefined
      }
      {...popperRest}
    >
      <BaseTooltip.Popup
        ref={handleTooltipRef}
        id={id}
        role="tooltip"
        className={joinClassNames(
          needsTooltipMuiFallback
            ? "nt-tooltip-popup-sx"
            : "nt-tooltip-popup",
          callerTooltipObject?.className,
          className
        )}
        style={{ ...style, ...callerTooltipObject?.style }}
        render={
          needsTooltipMuiFallback ? (
            <MuiBox
              sx={
                [
                  ...sxEntries(TOOLTIP_FALLBACK_BASE_SX),
                  ...sxEntries(callerTooltipSx)
                ] as SxProps<Theme>
              }
            />
          ) : undefined
        }
        {...tooltipRest}
      >
        {content}
        {arrow && (
          <BaseTooltip.Arrow
            className={joinClassNames(
              "nt-tooltip-arrow",
              callerArrowObject?.className
            )}
            style={callerArrowObject?.style}
            {...arrowRest}
          />
        )}
      </BaseTooltip.Popup>
    </BaseTooltip.Positioner>
  );

  const triggerNode = React.isValidElement(children) ? (
    <BaseTooltip.Trigger render={children} {...triggerProps} />
  ) : (
    <BaseTooltip.Trigger render={<span />} {...triggerProps}>
      {children}
    </BaseTooltip.Trigger>
  );

  return (
    <BaseTooltip.Provider
      delay={resolvedDelay}
      closeDelay={leaveDelay}
      timeout={resolvedNextDelay}
    >
      <BaseTooltip.Root
        open={isVisible}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
        disabled={disabled || !hasTitle}
        disableHoverablePopup={disableInteractive}
        trackCursorAxis={followCursor ? "both" : "none"}
      >
        {triggerNode}
        {disablePortal && (
          <span
            ref={inlinePortalRef}
            style={{ display: "contents" }}
          />
        )}
        <BaseTooltip.Portal
          container={disablePortal ? inlinePortalRef : portalContainer}
        >
          {positionerElement}
        </BaseTooltip.Portal>
      </BaseTooltip.Root>
    </BaseTooltip.Provider>
  );
};

export const Tooltip = memo(TooltipInternal);
