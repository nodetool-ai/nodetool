/**
 * Collapse Component
 *
 * Expand/collapse animation wrapper built on `@base-ui/react/collapsible` for
 * externally controlled toggles where the trigger lives elsewhere.
 *
 * For the common "clickable title header + collapsible body" pattern, prefer
 * `CollapsibleSection`, which bundles the toggle header with the animation.
 */

import React, { forwardRef, useCallback, useEffect, useRef } from "react";
import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import { type CssVarStyle, joinClassNames } from "./Box.js";

export type CollapseTimeout =
  | "auto"
  | number
  | { appear?: number; enter?: number; exit?: number };

export interface CollapseProps
  extends React.HTMLAttributes<HTMLDivElement> {
  /** Controlled open state (MUI-compatible alias for `open`). */
  in?: boolean;
  /** Controlled open state (alias for `in`). */
  open?: boolean;
  /** Uncontrolled initial open state. */
  defaultOpen?: boolean;
  /** Callback when open state changes. */
  onOpenChange?: (open: boolean) => void;
  /** Animation duration in ms, `"auto"`, or `{ enter, exit }`. */
  timeout?: CollapseTimeout;
  /** Collapse direction. */
  orientation?: "vertical" | "horizontal";
  /** Unmount content when collapsed. */
  unmountOnExit?: boolean;
  /** Delay mounting content until first opened. */
  mountOnEnter?: boolean;
  /** Legacy compatibility props stripped before DOM. */
  collapsedSize?: string | number;
  easing?: string | { enter?: string; exit?: string };
  addEndListener?: (node: HTMLElement, done: () => void) => void;
  onEnter?: (node: HTMLElement, isAppearing: boolean) => void;
  onEntering?: (node: HTMLElement, isAppearing: boolean) => void;
  onEntered?: (node: HTMLElement, isAppearing: boolean) => void;
  onExit?: (node: HTMLElement) => void;
  onExiting?: (node: HTMLElement) => void;
  onExited?: (node: HTMLElement) => void;
  component?: React.ElementType;
}

function resolveDurationMs(timeout: CollapseTimeout | undefined): number | undefined {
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
      component: _component,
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

    return (
      <BaseCollapsible.Root
        ref={ref}
        open={resolvedOpen}
        defaultOpen={defaultOpen}
        onOpenChange={handleOpenChange}
        className={joinClassNames("nt-collapse", className)}
        style={style}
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
