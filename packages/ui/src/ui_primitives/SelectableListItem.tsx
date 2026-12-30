/**
 * SelectableListItem Component
 *
 * A clickable row with a left border indicator, selection highlight, and
 * a dashed secondary-state (e.g. comparison target).
 */

import React, { memo, forwardRef, useCallback } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";
import { focusRing } from "./selectionStyles.js";
import { getSpacingPx } from "./spacing.js";
import { MOTION, reducedMotion } from "./tokens.js";

export interface SelectableListItemProps extends Omit<BoxProps, "onClick"> {
  /** Whether the row is currently selected (solid primary border + tint). */
  selected?: boolean;
  /**
   * Whether the row is marked in a secondary state (dashed secondary border
   * + subtle tint). Typical use: compare-against targets, pinned rows.
   */
  secondary?: boolean;
  /** Whether the row is disabled / in-progress (reduces opacity, no hover). */
  disabled?: boolean;
  /** Click / keyboard-activation handler */
  onClick?: (
    event: React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>
  ) => void;
  /** Additional horizontal padding (theme units). Default: 1 */
  paddingX?: number;
  /** Additional vertical padding (theme units). Default: 0.5 */
  paddingY?: number;
  /** Flex gap between children (theme units). Default: 1 */
  gap?: number;
  /** ARIA role. Default: "button" if onClick, else undefined. */
  role?: string;
}

const BORDER_WIDTH = 3;

const MuiSelectableListItemFallback = forwardRef<
  HTMLDivElement,
  SelectableListItemProps & {
    interactive: boolean;
    handleKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  }
>(
  (
    {
      selected = false,
      secondary = false,
      disabled = false,
      onClick,
      paddingX = 1,
      paddingY = 0.5,
      gap = 1,
      role,
      sx,
      children,
      interactive,
      handleKeyDown,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const borderColor = selected
      ? theme.vars.palette.primary.main
      : secondary
        ? theme.vars.palette.secondary.main
        : "transparent";

    const borderStyle = secondary && !selected ? "dashed" : "solid";

    const background = selected
      ? `rgba(${theme.vars.palette.primary.mainChannel} / 0.08)`
      : secondary
        ? `rgba(${theme.vars.palette.action.hoverChannel} / 0.04)`
        : "transparent";

    return (
      <MuiBox
        ref={ref}
        onClick={disabled ? undefined : onClick}
        onKeyDown={interactive ? handleKeyDown : undefined}
        role={role ?? (onClick ? "button" : undefined)}
        tabIndex={interactive ? 0 : undefined}
        aria-disabled={disabled || undefined}
        aria-pressed={onClick ? selected : undefined}
        sx={[
          {
            position: "relative",
            display: "flex",
            alignItems: "center",
            gap: theme.spacing(gap),
            paddingInline: theme.spacing(paddingX),
            paddingBlock: theme.spacing(paddingY),
            cursor: interactive ? "pointer" : "default",
            opacity: disabled ? 0.6 : 1,
            borderLeft: `${BORDER_WIDTH}px ${borderStyle} ${borderColor}`,
            backgroundColor: background,
            transition: `${MOTION.background}, ${MOTION.border}`,
            ...reducedMotion({ transition: MOTION.none }),
            "&:hover":
              interactive && !selected && !secondary
                ? {
                    backgroundColor: theme.vars.palette.action.hover
                  }
                : undefined,
            "&:focus-visible": interactive ? focusRing(theme) : undefined
          },
          ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
        ]}
        {...props}
      >
        {children}
      </MuiBox>
    );
  }
);

MuiSelectableListItemFallback.displayName = "MuiSelectableListItemFallback";

/**
 * SelectableListItem - Row with selection indicator and hover state
 */
export const SelectableListItem = memo(
  forwardRef<HTMLDivElement, SelectableListItemProps>(function SelectableListItem(
    allProps,
    ref
  ) {
    const {
      selected = false,
      secondary = false,
      disabled = false,
      onClick,
      paddingX = 1,
      paddingY = 0.5,
      gap = 1,
      role,
      sx,
      className,
      style,
      component,
      children,
      ...rest
    } = allProps;

    const interactive = Boolean(onClick) && !disabled;

    const handleKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!interactive || !onClick) {
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick(event);
        }
      },
      [interactive, onClick]
    );

    if (
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>)
    ) {
      return (
        <MuiSelectableListItemFallback
          ref={ref}
          {...allProps}
          interactive={interactive}
          handleKeyDown={handleKeyDown}
        />
      );
    }

    const mergedStyle: CssVarStyle = {
      ...(paddingX !== 1 ? { "--nt-sli-px": getSpacingPx(paddingX) } : undefined),
      ...(paddingY !== 0.5 ? { "--nt-sli-py": getSpacingPx(paddingY) } : undefined),
      ...(gap !== 1 ? { "--nt-sli-gap": getSpacingPx(gap) } : undefined),
      ...style
    };

    return React.createElement(
      component ?? "div",
      {
        ref,
        onClick: disabled ? undefined : onClick,
        onKeyDown: interactive ? handleKeyDown : undefined,
        role: role ?? (onClick ? "button" : undefined),
        tabIndex: interactive ? 0 : undefined,
        "aria-disabled": disabled || undefined,
        "aria-pressed": onClick ? selected : undefined,
        className: joinClassNames(
          "nt-selectable-list-item",
          selected && "nt-selectable-list-item--selected",
          !selected && secondary && "nt-selectable-list-item--secondary",
          disabled && "nt-selectable-list-item--disabled",
          interactive && "nt-selectable-list-item--interactive",
          className
        ),
        style: Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
        ...rest
      },
      children
    );
  })
);

SelectableListItem.displayName = "SelectableListItem";
