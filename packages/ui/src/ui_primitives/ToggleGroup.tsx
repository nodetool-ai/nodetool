/**
 * ToggleGroup Component
 *
 * A semantic wrapper around MUI ToggleButtonGroup/ToggleButton
 * for exclusive or multi-select toggle options.
 */

import React, { createContext, forwardRef, memo, useContext } from "react";
import {
  ToggleButtonGroup,
  ToggleButtonGroupProps,
  ToggleButton,
  ToggleButtonProps,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  BORDER_RADIUS,
  CONTROL,
  ICON_SIZE,
  MOTION,
  TYPOGRAPHY,
  reducedMotion,
  sxEntries,
} from "./tokens.js";
import { SPACING } from "./spacing.js";

const ToggleGroupValueContext = createContext<unknown>(undefined);

function isOptionSelected(optionValue: unknown, groupValue: unknown): boolean {
  if (groupValue === undefined || optionValue === undefined) {
    return false;
  }
  if (Array.isArray(groupValue)) {
    return groupValue.indexOf(optionValue) >= 0;
  }
  return optionValue === groupValue;
}

// --- ToggleGroup ---

export interface ToggleGroupProps
  extends Omit<ToggleButtonGroupProps, "size" | "ref"> {
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Compact mode with reduced padding */
  compact?: boolean;
  /** Semantic density preset: default, compact (28px toolbars), or micro (24px tight rows). */
  density?: "default" | "compact" | "micro";
  /** Quiet node controls: no enclosing border, with a filled selected option. */
  quiet?: boolean;
  /**
   * Segmented toolbar variant: a single bordered pill with a fixed 32px
   * height, sentence-case small text, and standardized selected/hover colors.
   * Use for toolbar filter/scope controls so they all share one look without
   * per-call `sx`.
   */
  segmented?: boolean;
  /** Full width */
  fullWidth?: boolean;
}

/** Fixed height for the segmented toolbar variant — keeps it level with 32px toolbar controls. */
const SEGMENTED_HEIGHT = 32;

/**
 * ToggleGroup - A themed toggle button group
 *
 * @example
 * // Exclusive selection (radio-like)
 * <ToggleGroup value={view} exclusive onChange={handleView}>
 *   <ToggleOption value="grid">Grid</ToggleOption>
 *   <ToggleOption value="list">List</ToggleOption>
 * </ToggleGroup>
 *
 * @example
 * // Multi-select
 * <ToggleGroup value={filters} onChange={handleFilters} compact>
 *   <ToggleOption value="images">Images</ToggleOption>
 *   <ToggleOption value="videos">Videos</ToggleOption>
 *   <ToggleOption value="audio">Audio</ToggleOption>
 * </ToggleGroup>
 */
const ToggleGroupInternal = forwardRef<HTMLDivElement, ToggleGroupProps>(
  (
    {
      size = "medium",
      compact = false,
      density,
      quiet = false,
      segmented = false,
      fullWidth = false,
      sx,
      className,
      children,
      value,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    // Prefer the CSS-variables palette, but fall back to the static palette so the
    // primitive still renders under a plain (non-cssVariables) theme, e.g. in unit
    // tests without a ThemeProvider.
    const palette = theme.vars?.palette ?? theme.palette;
    const isDenseCompact = density === "compact";
    const isDenseMicro = density === "micro";

    const segmentedHeight = isDenseMicro
      ? CONTROL.height.xs
      : isDenseCompact
        ? CONTROL.height.sm
        : SEGMENTED_HEIGHT;

    const segmentedSx = segmented
      ? {
          height: segmentedHeight,
          borderRadius: BORDER_RADIUS.lg,
          border: `1px solid ${palette.divider}`,
          backgroundColor: palette.action.hover,
          overflow: "hidden",
          "& .MuiToggleButton-root": {
            border: "none",
            borderRadius: 0,
            margin: 0,
            height: "100%",
            // The theme's control min-height would push the options past a
            // group shorter than 32px (ModeSwitch sits at 28px).
            minHeight: 0,
            minWidth: 0,
            py: 0,
            px: isDenseMicro ? SPACING.xs : isDenseCompact ? SPACING.sm : 1.5,
            fontSize: isDenseMicro
              ? TYPOGRAPHY.sans.caption.fontSize
              : theme.fontSizeSmall || "0.8125rem",
            fontWeight: 500,
            lineHeight: 1,
            letterSpacing: 0,
            textTransform: "none" as const,
            // An icon option draws the toolbar glyph size.
            "--nt-icon-size": `${ICON_SIZE.sm}px`,
            "& .MuiSvgIcon-root, & .nt-icon": { fontSize: ICON_SIZE.sm },
            color: palette.text.secondary,
            transition: `${MOTION.background}, color ${MOTION.fast}`,
            "&:hover": {
              backgroundColor: palette.action.hover,
              color: palette.text.primary,
            },
            "&.Mui-selected": {
              backgroundColor: palette.action.selected,
              color: palette.text.primary,
              "&:hover": {
                backgroundColor: palette.action.selected,
              },
            },
          },
        }
      : {};

    const densitySx =
      !segmented && isDenseCompact
        ? {
            "& .MuiToggleButton-root": {
              minHeight: CONTROL.height.sm,
              padding: theme.spacing(SPACING.micro, SPACING.md),
              ...TYPOGRAPHY.sans.label,
              "&.Mui-selected": {
                backgroundColor: palette.action.selected,
                color: palette.text.primary,
                "&:hover": {
                  backgroundColor: palette.action.hover,
                },
              },
            },
          }
        : !segmented && isDenseMicro
          ? {
              "& .MuiToggleButton-root": {
                minHeight: CONTROL.height.xs,
                padding: theme.spacing(SPACING.none, SPACING.xs),
                ...TYPOGRAPHY.sans.caption,
                fontWeight: TYPOGRAPHY.sans.label.fontWeight,
                "&.Mui-selected": {
                  backgroundColor: palette.action.selected,
                  color: palette.text.primary,
                  "&:hover": {
                    backgroundColor: palette.action.hover,
                  },
                },
              },
            }
          : {};

    const rootClasses = ["nt-toggle-group"];
    // mobile.css grows the segmented pill to the phone touch height.
    if (segmented) rootClasses.push("toggle-group-segmented");
    if (isDenseCompact) rootClasses.push("nt-toggle-group--density-compact");
    if (isDenseMicro) rootClasses.push("nt-toggle-group--density-micro");
    if (className) rootClasses.push(className);

    return (
      <ToggleGroupValueContext.Provider value={value}>
        <ToggleButtonGroup
          ref={ref}
          value={value}
          size={compact || segmented || isDenseCompact || isDenseMicro ? "small" : size}
          fullWidth={fullWidth}
          data-nt-part="root"
          data-nt-density={density}
          className={rootClasses.join(" ")}
          sx={[
            {
              ...(compact &&
                !segmented &&
                !isDenseCompact &&
                !isDenseMicro && {
                  "& .MuiToggleButton-root": {
                    py: 0.5,
                    px: 1,
                    fontSize: theme.fontSizeSmall || "0.875rem",
                  },
                }),
              ...densitySx,
              ...segmentedSx,
              ...(quiet && {
                gap: SPACING.micro,
                "& .MuiToggleButtonGroup-grouped": {
                  minHeight: 24,
                  margin: 0,
                  border: "none",
                  borderRadius: BORDER_RADIUS.sm,
                  color: palette.text.secondary,
                  transition: MOTION.background,
                  ...reducedMotion({ transition: MOTION.none }),
                  "&:hover": { backgroundColor: palette.action.hover },
                  "&.Mui-selected": {
                    backgroundColor: palette.action.selected,
                    color: palette.text.primary,
                    "&:hover": { backgroundColor: palette.action.selected },
                  },
                  "&.Mui-focusVisible": {
                    outline: `2px solid ${palette.primary.main}`,
                    outlineOffset: -2,
                  },
                  "&.Mui-disabled": { color: palette.action.disabled },
                },
              }),
            },
            ...sxEntries(sx),
          ]}
          {...props}
        >
          {children}
        </ToggleButtonGroup>
      </ToggleGroupValueContext.Provider>
    );
  }
);

export const ToggleGroup = memo(ToggleGroupInternal);
ToggleGroup.displayName = "ToggleGroup";

// --- ToggleOption ---

export interface ToggleOptionProps extends Omit<ToggleButtonProps, "ref"> {
  /** Icon shown before label text */
  icon?: React.ReactNode;
}

/**
 * ToggleOption - A single option within a ToggleGroup
 *
 * @example
 * <ToggleOption value="grid" icon={<GridIcon />}>Grid view</ToggleOption>
 */
const ToggleOptionInternal = forwardRef<HTMLButtonElement, ToggleOptionProps>(
  ({ icon, children, selected, className, ...props }, ref) => {
    const groupValue = useContext(ToggleGroupValueContext);
    const isSelected = selected ?? isOptionSelected(props.value, groupValue);
    const mergedClassName = className
      ? `nt-toggle-option ${className}`
      : "nt-toggle-option";

    return (
      <ToggleButton
        ref={ref}
        selected={selected}
        className={mergedClassName}
        data-nt-part="button"
        data-nt-selected={isSelected ? "true" : undefined}
        {...props}
      >
        {icon && (
          <span style={{ display: "flex", marginRight: children ? 4 : 0 }}>
            {icon}
          </span>
        )}
        {children}
      </ToggleButton>
    );
  }
);

export const ToggleOption = memo(ToggleOptionInternal);
ToggleOption.displayName = "ToggleOption";
