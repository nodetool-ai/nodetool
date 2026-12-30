/**
 * ToggleGroup & ToggleOption Components
 *
 * Semantic toggle group and toggle option built on `@base-ui/react/toggle-group`
 * and `@base-ui/react/toggle` with `@layer nt.components` styling. Falls back to
 * MUI ToggleButtonGroup/ToggleButton when a caller passes `sx`, an Emotion
 * `css-*` className, or MUI `classes` so `@layer mui` styles are never shadowed.
 */

import React, { createContext, forwardRef, memo, useCallback, useContext, useMemo } from "react";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle as BaseToggle } from "@base-ui/react/toggle";
import {
  ToggleButtonGroup,
  type ToggleButtonGroupProps,
  ToggleButton,
  type ToggleButtonProps
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName } from "./Box.js";
import {
  BORDER_RADIUS,
  CONTROL,
  ICON_SIZE,
  MOTION,
  TYPOGRAPHY,
  reducedMotion,
  sxEntries
} from "./tokens.js";
import { SPACING } from "./spacing.js";

interface ToggleGroupContextValue {
  mode: "base" | "mui";
  value: unknown;
}

const ToggleGroupContext = createContext<ToggleGroupContextValue | null>(null);

function encodeToggleValue(value: unknown): string {
  if (typeof value === "string") return `s:${value}`;
  if (typeof value === "number") return `n:${value}`;
  if (typeof value === "boolean") return `b:${value}`;
  try {
    return `j:${JSON.stringify(value)}`;
  } catch {
    return `s:${String(value)}`;
  }
}

function decodeToggleValue(encoded: string): unknown {
  if (encoded.startsWith("s:")) return encoded.slice(2);
  if (encoded.startsWith("n:")) return Number(encoded.slice(2));
  if (encoded.startsWith("b:")) return encoded.slice(2) === "true";
  if (encoded.startsWith("j:")) {
    try {
      return JSON.parse(encoded.slice(2));
    } catch {
      return encoded.slice(2);
    }
  }
  return encoded;
}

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

const ToggleGroupMuiFallback = forwardRef<HTMLDivElement, ToggleGroupProps>(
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
            "--nt-icon-size": `${ICON_SIZE.sm}px`,
            "& .MuiSvgIcon-root, & .nt-icon": { fontSize: ICON_SIZE.sm },
            color: palette.text.secondary,
            transition: `${MOTION.background}, color ${MOTION.fast}`,
            "&:hover": {
              backgroundColor: palette.action.hover,
              color: palette.text.primary
            },
            "&.Mui-selected": {
              backgroundColor: palette.action.selected,
              color: palette.text.primary,
              "&:hover": {
                backgroundColor: palette.action.selected
              }
            }
          }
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
                  backgroundColor: palette.action.hover
                }
              }
            }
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
                    backgroundColor: palette.action.hover
                  }
                }
              }
            }
          : {};

    const rootClasses = ["nt-toggle-group"];
    if (segmented) rootClasses.push("toggle-group-segmented");
    if (isDenseCompact) rootClasses.push("nt-toggle-group--density-compact");
    if (isDenseMicro) rootClasses.push("nt-toggle-group--density-micro");
    if (className) rootClasses.push(className);

    const ctxValue = useMemo<ToggleGroupContextValue>(
      () => ({ mode: "mui", value }),
      [value]
    );

    return (
      <ToggleGroupContext.Provider value={ctxValue}>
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
                    fontSize: theme.fontSizeSmall || "0.875rem"
                  }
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
                    "&:hover": { backgroundColor: palette.action.selected }
                  },
                  "&.Mui-focusVisible": {
                    outline: `2px solid ${palette.primary.main}`,
                    outlineOffset: -2
                  },
                  "&.Mui-disabled": { color: palette.action.disabled }
                }
              })
            },
            ...sxEntries(sx)
          ]}
          {...props}
        >
          {children}
        </ToggleButtonGroup>
      </ToggleGroupContext.Provider>
    );
  }
);

ToggleGroupMuiFallback.displayName = "ToggleGroupMuiFallback";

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
  (allProps, ref) => {
    const {
      size = "medium",
      compact = false,
      density,
      quiet = false,
      segmented = false,
      fullWidth = false,
      exclusive = false,
      disabled = false,
      orientation = "horizontal",
      sx,
      className,
      children,
      value,
      onChange,
      classes,
      color: _color,
      ...rest
    } = allProps;

    const encodedGroupValue = useMemo<readonly string[] | undefined>(() => {
      if (value === undefined) {
        return undefined;
      }
      if (value === null) {
        return [];
      }
      if (Array.isArray(value)) {
        return value.map(encodeToggleValue);
      }
      return [encodeToggleValue(value)];
    }, [value]);

    const handleValueChange = useCallback(
      (
        nextEncodedValues: string[],
        eventDetails: BaseToggleGroup.ChangeEventDetails
      ) => {
        if (!onChange) {
          return;
        }
        const event =
          eventDetails.event as unknown as React.MouseEvent<HTMLElement>;
        if (exclusive) {
          const next =
            nextEncodedValues.length > 0
              ? decodeToggleValue(nextEncodedValues[0])
              : null;
          onChange(event, next);
        } else {
          onChange(event, nextEncodedValues.map(decodeToggleValue));
        }
      },
      [exclusive, onChange]
    );

    const ctxValue = useMemo<ToggleGroupContextValue>(
      () => ({ mode: "base", value }),
      [value]
    );

    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      classes !== undefined;

    if (needsMuiFallback) {
      return <ToggleGroupMuiFallback ref={ref} {...allProps} />;
    }

    const isDenseCompact = density === "compact";
    const isDenseMicro = density === "micro";

    const rootClassName = cn(
      "nt-toggle-group",
      segmented && "toggle-group-segmented nt-toggle-group--segmented",
      quiet && "nt-toggle-group--quiet",
      compact && !segmented && !isDenseCompact && !isDenseMicro && "nt-toggle-group--compact",
      isDenseCompact && "nt-toggle-group--density-compact",
      isDenseMicro && "nt-toggle-group--density-micro",
      fullWidth && "nt-toggle-group--full-width",
      orientation === "vertical" && "nt-toggle-group--vertical",
      !segmented && !isDenseCompact && !isDenseMicro && size !== "medium" && `nt-toggle-group--size-${size}`,
      className
    );

    return (
      <ToggleGroupContext.Provider value={ctxValue}>
        <BaseToggleGroup
          ref={ref}
          value={encodedGroupValue}
          multiple={!exclusive}
          disabled={disabled}
          orientation={orientation}
          onValueChange={handleValueChange}
          data-nt-ui="base"
          data-nt-part="root"
          data-nt-density={density}
          className={rootClassName}
          {...(rest as Record<string, unknown>)}
        >
          {children}
        </BaseToggleGroup>
      </ToggleGroupContext.Provider>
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
  (allProps, ref) => {
    const groupCtx = useContext(ToggleGroupContext);
    const {
      icon,
      children,
      selected,
      value,
      disabled,
      onChange,
      onClick,
      className,
      sx,
      classes,
      // MUI ButtonBase props stripped on native Base UI path
      color: _color,
      size: _size,
      fullWidth: _fullWidth,
      disableRipple: _disableRipple,
      disableFocusRipple: _disableFocusRipple,
      disableTouchRipple: _disableTouchRipple,
      centerRipple: _centerRipple,
      focusRipple: _focusRipple,
      TouchRippleProps: _touchRippleProps,
      touchRippleRef: _touchRippleRef,
      focusVisibleClassName: _focusVisibleClassName,
      action: _action,
      LinkComponent: _linkComponent,
      onFocusVisible: _onFocusVisible,
      ...rest
    } = allProps;

    const handleStandalonePressedChange = useCallback(
      (
        _nextPressed: boolean,
        eventDetails: BaseToggle.ChangeEventDetails
      ) => {
        if (!groupCtx && onChange) {
          onChange(
            eventDetails.event as unknown as React.MouseEvent<HTMLElement>,
            value
          );
        }
      },
      [groupCtx, onChange, value]
    );

    const handleClick = useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(event, value);
      },
      [onClick, value]
    );

    const mergedClassName = cn("nt-toggle-option", className);

    const needsMuiFallback =
      groupCtx?.mode === "mui" ||
      sx !== undefined ||
      hasEmotionClassName(className) ||
      classes !== undefined;

    if (needsMuiFallback) {
      const isSelected = selected ?? isOptionSelected(value, groupCtx?.value);
      return (
        <ToggleButton
          ref={ref}
          selected={selected}
          value={value}
          disabled={disabled}
          onChange={onChange}
          onClick={onClick}
          sx={sx}
          classes={classes}
          className={mergedClassName}
          data-nt-part="button"
          data-nt-selected={isSelected ? "true" : undefined}
          {...rest}
        >
          {icon && (
            <span
              className={cn(
                "nt-toggle-option-icon",
                !children && "nt-toggle-option-icon--solo"
              )}
            >
              {icon}
            </span>
          )}
          {children}
        </ToggleButton>
      );
    }

    const encodedValue = value !== undefined ? encodeToggleValue(value) : undefined;

    return (
      <BaseToggle
        ref={ref}
        value={encodedValue}
        pressed={selected}
        disabled={disabled}
        onPressedChange={handleStandalonePressedChange}
        onClick={onClick ? handleClick : undefined}
        className={mergedClassName}
        render={(renderProps, state) => (
          <button
            {...renderProps}
            data-nt-ui="base"
            data-nt-part="button"
            data-nt-selected={state.pressed ? "true" : undefined}
          />
        )}
        {...(rest as Record<string, unknown>)}
      >
        {icon && (
          <span
            className={cn(
              "nt-toggle-option-icon",
              !children && "nt-toggle-option-icon--solo"
            )}
          >
            {icon}
          </span>
        )}
        {children}
      </BaseToggle>
    );
  }
);

export const ToggleOption = memo(ToggleOptionInternal);
ToggleOption.displayName = "ToggleOption";
