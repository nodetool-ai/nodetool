/**
 * ScrollArea Component
 *
 * A scrollable container built on `@base-ui/react/scroll-area` with consistent
 * theme-aware scrollbar styling, ref forwarding to the scrollable viewport,
 * and `onScroll` / `maxHeight` / `orientation` support.
 */

import React, { forwardRef } from "react";
import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames,
  resolveSpacingModifier
} from "./Box.js";

export type ScrollAreaDirection = "vertical" | "horizontal" | "both";

export interface ScrollAreaProps extends BoxProps {
  /** Scroll direction */
  direction?: ScrollAreaDirection;
  /** Alias for `direction` */
  orientation?: ScrollAreaDirection;
  /** Use thin/minimal scrollbar styling */
  thin?: boolean;
  /** Hide scrollbar until hover or scroll */
  autoHide?: boolean;
  /** Max height constraint */
  maxHeight?: string | number;
  /** Max width constraint */
  maxWidth?: string | number;
  /** Take full height of parent */
  fullHeight?: boolean;
  /** Padding inside the scroll area (theme spacing units) */
  padding?: number;
}

/**
 * ScrollArea - A scrollable container with theme-aware styling
 *
 * @example
 * // Basic vertical scroll
 * <ScrollArea maxHeight={400}>
 *   <LongContent />
 * </ScrollArea>
 *
 * @example
 * // Horizontal scroll with thin scrollbar
 * <ScrollArea direction="horizontal" thin>
 *   <WideContent />
 * </ScrollArea>
 *
 * @example
 * // Full height scroll area with auto-hiding scrollbar
 * <ScrollArea fullHeight autoHide>
 *   <Content />
 * </ScrollArea>
 */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(
  (
    {
      direction,
      orientation,
      thin = false,
      autoHide = false,
      maxHeight,
      maxWidth,
      fullHeight = false,
      padding,
      onScroll,
      role,
      tabIndex,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      "aria-describedby": ariaDescribedBy,
      className,
      style,
      sx,
      component: _component,
      children,
      ...rest
    },
    ref
  ) => {
    const resolvedDirection: ScrollAreaDirection =
      direction ?? orientation ?? "vertical";
    const showVertical =
      resolvedDirection === "vertical" || resolvedDirection === "both";
    const showHorizontal =
      resolvedDirection === "horizontal" || resolvedDirection === "both";

    const pad = resolveSpacingModifier(padding);
    const padClass = pad.token
      ? `nt-scroll-area__viewport--pad-${pad.token}`
      : pad.custom !== undefined
        ? "nt-scroll-area__viewport--pad-custom"
        : undefined;

    const rootStyle: React.CSSProperties | undefined =
      maxHeight !== undefined || maxWidth !== undefined || style
        ? {
            ...(maxHeight !== undefined ? { maxHeight } : undefined),
            ...(maxWidth !== undefined ? { maxWidth } : undefined),
            ...style
          }
        : undefined;

    const viewportStyle: CssVarStyle | undefined =
      pad.custom !== undefined ? { "--nt-scroll-pad": pad.custom } : undefined;

    const needsMuiRoot =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>);

    return (
      <BaseScrollArea.Root
        className={joinClassNames(
          "nt-scroll-area",
          fullHeight && "nt-scroll-area--full-height",
          thin && "nt-scroll-area--thin",
          autoHide && "nt-scroll-area--auto-hide",
          className
        )}
        style={rootStyle}
        render={needsMuiRoot ? <MuiBox sx={sx} /> : undefined}
        {...rest}
      >
        <BaseScrollArea.Viewport
          ref={ref}
          onScroll={onScroll}
          role={role}
          tabIndex={tabIndex}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          className={joinClassNames(
            "nt-scroll-area__viewport",
            `nt-scroll-area__viewport--${resolvedDirection}`,
            padClass
          )}
          style={viewportStyle}
        >
          {children}
        </BaseScrollArea.Viewport>
        {showVertical && (
          <BaseScrollArea.Scrollbar
            orientation="vertical"
            className="nt-scroll-area__scrollbar nt-scroll-area__scrollbar--vertical"
          >
            <BaseScrollArea.Thumb className="nt-scroll-area__thumb" />
          </BaseScrollArea.Scrollbar>
        )}
        {showHorizontal && (
          <BaseScrollArea.Scrollbar
            orientation="horizontal"
            className="nt-scroll-area__scrollbar nt-scroll-area__scrollbar--horizontal"
          >
            <BaseScrollArea.Thumb className="nt-scroll-area__thumb" />
          </BaseScrollArea.Scrollbar>
        )}
        {resolvedDirection === "both" && (
          <BaseScrollArea.Corner className="nt-scroll-area__corner" />
        )}
      </BaseScrollArea.Root>
    );
  }
);

ScrollArea.displayName = "ScrollArea";
