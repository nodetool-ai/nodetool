/**
 * HoverActionGroup Component
 *
 * A container whose children fade in on hover of a configurable ancestor.
 * Replaces the inline `<style>{...}</style>` + `opacity: 0 → 1` transition
 * recipe used in list items, cards, and row-level action toolbars.
 *
 * Fast path renders a semantic `<div>` styled via `@layer nt.components` when
 * revealing on the immediate parent's `:hover` without `sx` or MUI system
 * props. Falls back to MUI `Box` when `triggerSelector`, `sx`, an Emotion
 * `css-*` className, or MUI system props are passed.
 */

import React, { memo } from "react";
import { Box, BoxProps } from "@mui/material";
import { cn } from "../editor_ui/editorUtils.js";
import { getSpacingPx } from "./spacing.js";
import {
  hasEmotionClassName,
  hasMuiSystemProps,
  type CssVarStyle
} from "./Box.js";

export interface HoverActionGroupProps extends Omit<BoxProps, "component"> {
  /**
   * Selector for the ancestor whose `:hover` reveals the group, e.g.
   * ".version-list-item:hover". When omitted, reveal triggers on the
   * immediate parent's `:hover`.
   */
  triggerSelector?: string;
  /** Gap between action items (theme spacing units). Default: 0.5 */
  gap?: number;
  /** Transition duration in ms. Default: 150 */
  transitionMs?: number;
  /** Always show regardless of hover (useful for pinned/active states). */
  alwaysVisible?: boolean;
  /** Keep revealed while focus is within the group. Default: true */
  revealOnFocusWithin?: boolean;
}

const HoverActionGroupMuiFallback: React.FC<HoverActionGroupProps> = ({
  triggerSelector,
  gap = 0.5,
  transitionMs = 150,
  alwaysVisible = false,
  revealOnFocusWithin = true,
  sx,
  children,
  ...props
}) => {
  const revealStyles: Record<string, { opacity: number }> = {};
  if (!alwaysVisible) {
    const trigger = triggerSelector ?? "*:hover >";
    revealStyles[`${trigger} &`] = { opacity: 1 };
    if (revealOnFocusWithin) {
      revealStyles["&:focus-within"] = { opacity: 1 };
    }
    // A pointer that cannot hover never reveals the actions, leaving them
    // invisible but still tappable. Show them outright instead.
    revealStyles["@media (hover: none)"] = { opacity: 1 };
  }

  return (
    <Box
      sx={{
        display: "inline-flex",
        alignItems: "center",
        flexShrink: 0,
        gap,
        opacity: alwaysVisible ? 1 : 0,
        transition: `opacity ${transitionMs}ms ease`,
        ...revealStyles,
        ...sx
      }}
      {...props}
    >
      {children}
    </Box>
  );
};

HoverActionGroupMuiFallback.displayName = "HoverActionGroupMuiFallback";

/**
 * HoverActionGroup - Actions revealed on ancestor hover
 *
 * @example
 * <ListItem>
 *   <ListItemText primary="…" />
 *   <HoverActionGroup>
 *     <EditButton />
 *     <DeleteButton />
 *   </HoverActionGroup>
 * </ListItem>
 */
export const HoverActionGroup: React.FC<HoverActionGroupProps> = memo(
  function HoverActionGroup(allProps) {
    const {
      triggerSelector,
      gap = 0.5,
      transitionMs = 150,
      alwaysVisible = false,
      revealOnFocusWithin = true,
      sx,
      className,
      style,
      children,
      ...rest
    } = allProps;

    if (
      triggerSelector !== undefined ||
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>)
    ) {
      return <HoverActionGroupMuiFallback {...allProps} />;
    }

    const dynamicStyle: CssVarStyle = {};
    if (gap !== 0.5) {
      dynamicStyle["--nt-hag-gap"] = getSpacingPx(gap);
    }
    if (transitionMs !== 150) {
      dynamicStyle["--nt-hag-duration"] = `${transitionMs}ms`;
    }

    const mergedStyle =
      Object.keys(dynamicStyle).length > 0
        ? { ...dynamicStyle, ...style }
        : style;

    return (
      <div
        className={cn(
          "nt-hover-action-group",
          alwaysVisible && "nt-hover-action-group--always-visible",
          !alwaysVisible &&
            revealOnFocusWithin &&
            "nt-hover-action-group--reveal-focus",
          className
        )}
        style={mergedStyle}
        {...(rest as React.HTMLAttributes<HTMLDivElement>)}
      >
        {children}
      </div>
    );
  }
);

HoverActionGroup.displayName = "HoverActionGroup";
