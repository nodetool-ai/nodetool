/**
 * Collapse Component
 *
 * Expand/collapse animation wrapper built on `@base-ui/react/collapsible` for
 * externally controlled toggles where the trigger lives elsewhere.
 *
 * For the common "clickable title header + collapsible body" pattern, prefer
 * `CollapsibleSection`, which bundles the toggle header with the animation.
 */

import { forwardRef, useCallback, useEffect, useRef } from "react";
import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import { Box as MuiBox, type CollapseProps as MuiCollapseProps } from "@mui/material";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";

export interface CollapseProps extends MuiCollapseProps {
  /** Controlled open state (alias for MUI's `in` prop). */
  open?: boolean;
  /** Uncontrolled initial open state. */
  defaultOpen?: boolean;
  /** Callback when open state changes. */
  onOpenChange?: (open: boolean) => void;
}

function resolveDurationMs(timeout: MuiCollapseProps["timeout"]): number | undefined {
  if (typeof timeout === "number") {
    return timeout;
  }
  if (timeout && typeof timeout === "object") {
    return timeout.enter ?? timeout.exit;
  }
  return undefined;
}

/**
 * Collapse - Expand/collapse animation wrapper
 *
 * @example
 * // Externally controlled toggle, animation only
 * <Collapse in={open} timeout="auto" unmountOnExit>
 *   <DetailContent />
 * </Collapse>
 */
export const Collapse = forwardRef<HTMLDivElement, CollapseProps>(
  (
    {
      in: inProp,
      open: openProp,
      defaultOpen,
      onOpenChange,
      timeout,
      orientation = "vertical",
      unmountOnExit = false,
      mountOnEnter = false,
      collapsedSize: _collapsedSize,
      easing: _easing,
      addEndListener: _addEndListener,
      onEnter: _onEnter,
      onEntering: _onEntering,
      onEntered: _onEntered,
      onExit: _onExit,
      onExiting: _onExiting,
      onExited: _onExited,
      classes: _classes,
      component: _component,
      sx,
      className,
      style,
      children,
      ...rest
    },
    ref
  ) => {
    const resolvedOpen = openProp !== undefined ? openProp : inProp;
    const hasOpenedRef = useRef(Boolean(resolvedOpen ?? defaultOpen));
    if (resolvedOpen) {
      hasOpenedRef.current = true;
    }

    useEffect(() => {
      if (resolvedOpen) {
        hasOpenedRef.current = true;
      }
    }, [resolvedOpen]);

    const handleOpenChange = useCallback(
      (nextOpen: boolean) => {
        if (nextOpen) {
          hasOpenedRef.current = true;
        }
        onOpenChange?.(nextOpen);
      },
      [onOpenChange]
    );

    const durationMs = resolveDurationMs(timeout);
    const panelStyle: CssVarStyle = {
      "--nt-collapse-height": "var(--collapsible-panel-height)",
      "--nt-collapse-width": "var(--collapsible-panel-width)",
      ...(durationMs !== undefined
        ? { "--nt-collapse-duration": `${durationMs}ms` }
        : undefined)
    };

    const keepMounted =
      !unmountOnExit && (!mountOnEnter || hasOpenedRef.current);

    const needsMuiRoot =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>);

    return (
      <BaseCollapsible.Root
        ref={ref}
        open={resolvedOpen}
        defaultOpen={defaultOpen}
        onOpenChange={handleOpenChange}
        className={joinClassNames("nt-collapse", className)}
        style={style}
        render={needsMuiRoot ? <MuiBox sx={sx} /> : undefined}
        {...rest}
      >
        <BaseCollapsible.Panel
          keepMounted={keepMounted}
          className={joinClassNames(
            "nt-collapse__panel",
            orientation === "horizontal" && "nt-collapse__panel--horizontal"
          )}
          style={panelStyle}
        >
          <div className="nt-collapse__content">{children}</div>
        </BaseCollapsible.Panel>
      </BaseCollapsible.Root>
    );
  }
);

Collapse.displayName = "Collapse";
