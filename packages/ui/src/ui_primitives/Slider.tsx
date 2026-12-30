/** @jsxImportSource @emotion/react */
/**
 * Slider
 *
 * The one slider for the app. A single rail / track / thumb look (rounded
 * pill rail, primary fill, ring-style thumb) shared by transport scrubbers,
 * settings, node bodies and inspectors.
 *
 * - `density`: `"normal"` (default) or `"compact"` for dense node bodies,
 *   inspectors and tool panels. MUI `size="small"` also selects compact.
 * - `layout`: `"inline"` (default) renders just the track; `"row"` renders
 *   `label | track | value` using `label` and `display`.
 * - `changed`: node-editor convention. `false` draws a neutral thumb (value is
 *   at its default); `true` or unset draws a primary thumb.
 * - `origin`: neutral value for bipolar controls. The fill grows outward from
 *   it instead of from the left edge and a tick marks it. With `resetValue`
 *   (defaults to `origin`) a double-click on the track resets the value via
 *   `onChange`.
 *
 * `onChange` / `onChangeCommitted` are MUI's, untouched.
 */

import { forwardRef, useCallback, useMemo, type CSSProperties } from "react";
import { css } from "@emotion/react";
import { Slider as MuiSlider, type SliderProps as MuiSliderProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { BORDER_RADIUS, MOTION, TYPOGRAPHY, reducedMotion, sxEntries } from "./tokens.js";
import { SPACING } from "./spacing.js";

function mergeSliderSlotProps<S>(
  callerSlot: S,
  part: "root" | "rail" | "track" | "thumb"
): S {
  const partAttr = { "data-nt-part": part };
  if (typeof callerSlot === "function") {
    const fn = callerSlot as (ownerState: unknown) => Record<string, unknown> | undefined;
    return ((ownerState: unknown) => ({
      ...partAttr,
      ...fn(ownerState),
    })) as S;
  }
  return {
    ...partAttr,
    ...(callerSlot as Record<string, unknown> | undefined),
  } as S;
}

export interface SliderProps extends Omit<MuiSliderProps, "onReset"> {
  /** Compact or micro sizing for dense toolbars, color pickers, node bodies and inspectors. */
  density?: "compact" | "normal" | "micro";
  /** `inline`: track only. `row`: label, track and value readout. */
  layout?: "inline" | "row";
  /** Row layout: text on the left. */
  label?: string;
  /** Row layout: formatted readout on the right ("0.50", "45°"). */
  display?: string;
  /** `false` = value equals its default (neutral thumb). Unset = primary thumb. */
  changed?: boolean;
  /** Neutral value of a bipolar control; the fill originates here. */
  origin?: number;
  /** Double-click reset target. Defaults to `origin`. Needs `origin` or this. */
  resetValue?: number;
  /** Receives the reset value on double-click. Defaults to `onChange`. */
  onReset?: (value: number) => void;
  /** Custom CSS background (color or gradient) for the slider rail (e.g. hue/alpha sliders). */
  trackBackground?: string;
  /** Custom CSS fill color for the slider thumb. */
  thumbColor?: string;
  /** Hide the active track fill bar while keeping the rail and thumb visible. */
  hideFill?: boolean;
}

export const Slider = forwardRef<HTMLSpanElement, SliderProps>(
  (
    {
      sx,
      className,
      density,
      size,
      layout = "inline",
      label,
      display,
      changed,
      origin,
      resetValue,
      onReset,
      trackBackground,
      thumbColor,
      hideFill = false,
      slotProps,
      style,
      value,
      min = 0,
      max = 100,
      onChange,
      onDoubleClick,
      track,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const isMicro = density === "micro";
    const compact =
      isMicro || density === "compact" || (density === undefined && size === "small");
    const railHeight = compact ? 4 : 6;
    const thumbSize = compact ? 12 : 16;
    const primary = theme.vars.palette.primary.main;
    const ring = `color-mix(in srgb, ${primary} 20%, transparent)`;
    const neutralThumb = changed === false;
    const resolvedThumbColor =
      thumbColor ?? (neutralThumb ? theme.vars.palette.text.secondary : primary);
    const resolvedHoverThumbColor = thumbColor ?? primary;

    const mergedSx = useMemo(() => {
      const baseSx = {
        marginTop: 0,
        minWidth: 0,
        // Comfortable vertical hit area around a thin rail; micro removes outer padding.
        padding: isMicro
          ? 0
          : compact
            ? `${theme.spacing(SPACING.md)} 0`
            : `${theme.spacing(SPACING.lg)} 0`,
        "& .MuiSlider-rail": {
          backgroundColor:
            trackBackground !== undefined
              ? "transparent"
              : theme.vars.palette.action.selected,
          opacity: 1,
          borderRadius: BORDER_RADIUS.pill,
          height: railHeight,
          // Bipolar: the rail draws the fill (driven by --fill-* vars).
          background:
            trackBackground !== undefined
              ? trackBackground
              : origin === undefined
                ? theme.vars.palette.action.selected
                : `linear-gradient(to right, transparent 0, transparent var(--fill-lo, 0%), ${primary} var(--fill-lo, 0%), ${primary} var(--fill-hi, 0%), transparent var(--fill-hi, 0%)), ${theme.vars.palette.action.selected}`,
          "&::before":
            origin === undefined
              ? { display: "none" }
              : {
                  content: '""',
                  position: "absolute",
                  left: "var(--fill-origin, 0%)",
                  top: "50%",
                  width: 2,
                  height: railHeight + 5,
                  transform: "translate(-50%, -50%)",
                  borderRadius: BORDER_RADIUS.xs,
                  backgroundColor: theme.vars.palette.text.disabled,
                  opacity: "var(--fill-show-tick, 0)",
                  pointerEvents: "none"
                }
        },
        "& .MuiSlider-track": {
          height: railHeight,
          opacity: 1,
          left: 0,
          borderRadius: BORDER_RADIUS.pill,
          border: "none",
          backgroundColor: primary,
          ...(hideFill && { display: "none" })
        },
        "& .MuiSlider-thumb": {
          width: thumbSize,
          height: thumbSize,
          borderRadius: BORDER_RADIUS.circle,
          backgroundColor: resolvedThumbColor,
          border: `2px solid ${theme.vars.palette.background.paper}`,
          boxShadow: "none",
          transition: MOTION.background,
          ...reducedMotion({ transition: MOTION.none }),
          "&:hover, &.Mui-focusVisible, &.Mui-active": {
            boxShadow: `0 0 0 6px ${ring}`
          },
          "&:hover, &:focus, &:active": {
            backgroundColor: resolvedHoverThumbColor
          },
          "&.Mui-focusVisible": {
            outline: `2px solid ${primary}`,
            outlineOffset: 3
          },
          // Suppress MUI's value-label ripple pseudo-elements; the thumb ring
          // above is the interaction affordance.
          "&::before, &::after": { display: "none" }
        },
        flex: layout === "row" ? "1 1 auto" : undefined
      };
      if (!sx) return baseSx;
      if (Array.isArray(sx) || typeof sx === "function") {
        return [baseSx, ...sxEntries(sx)];
      }
      return { ...baseSx, ...sx };
    }, [
      theme,
      isMicro,
      compact,
      railHeight,
      thumbSize,
      primary,
      ring,
      resolvedThumbColor,
      resolvedHoverThumbColor,
      trackBackground,
      hideFill,
      origin,
      layout,
      sx
    ]);

    // Bipolar fill geometry and custom track/thumb CSS vars on the root.
    const mergedStyle = useMemo<CSSProperties | undefined>(() => {
      const hasCustomVars =
        trackBackground !== undefined || thumbColor !== undefined;
      if (origin === undefined && !hasCustomVars) return style;
      const next: Record<string, string | number | undefined> = {
        ...(style as Record<string, string | number | undefined> | undefined)
      };
      if (origin !== undefined) {
        const span = max - min || 1;
        const pct = (v: number) =>
          ((Math.min(max, Math.max(min, v)) - min) / span) * 100;
        const current = typeof value === "number" ? value : min;
        const valuePct = pct(current);
        const originPct = pct(origin);
        next["--fill-lo"] = `${Math.min(originPct, valuePct)}%`;
        next["--fill-hi"] = `${Math.max(originPct, valuePct)}%`;
        next["--fill-origin"] = `${originPct}%`;
        next["--fill-show-tick"] = origin > min && origin < max ? 1 : 0;
      }
      if (trackBackground !== undefined) {
        next["--nt-slider-track-bg"] = trackBackground;
      }
      if (thumbColor !== undefined) {
        next["--nt-slider-thumb-color"] = thumbColor;
      }
      return next as CSSProperties;
    }, [origin, min, max, value, style, trackBackground, thumbColor]);

    const mergedClassName = useMemo(() => {
      const classes = ["nt-slider"];
      if (isMicro) classes.push("nt-slider--density-micro");
      if (trackBackground !== undefined) classes.push("nt-slider--custom-track");
      if (thumbColor !== undefined) classes.push("nt-slider--custom-thumb");
      if (hideFill) classes.push("nt-slider--hide-fill");
      if (className) classes.push(className);
      return classes.join(" ");
    }, [isMicro, trackBackground, thumbColor, hideFill, className]);

    const mergedSlotProps = useMemo<MuiSliderProps["slotProps"]>(
      () => ({
        ...slotProps,
        root: mergeSliderSlotProps(slotProps?.root, "root"),
        rail: mergeSliderSlotProps(slotProps?.rail, "rail"),
        track: mergeSliderSlotProps(slotProps?.track, "track"),
        thumb: mergeSliderSlotProps(slotProps?.thumb, "thumb")
      }),
      [slotProps]
    );

    const resetTarget = resetValue ?? origin;
    const handleDoubleClick = useCallback(
      (event: React.MouseEvent<HTMLSpanElement>) => {
        onDoubleClick?.(event);
        if (resetTarget !== undefined && !props.disabled) {
          if (onReset) onReset(resetTarget);
          else onChange?.(event.nativeEvent as unknown as Event, resetTarget, 0);
        }
      },
      [onDoubleClick, onChange, onReset, resetTarget, props.disabled]
    );

    const rowCss = useMemo(
      () =>
        css({
          display: "flex",
          alignItems: "center",
          gap: theme.spacing(SPACING.md),
          minHeight: 24
        }),
      [theme]
    );
    const labelCss = useMemo(
      () =>
        css({
          flex: "0 1 auto",
          minWidth: 60,
          color: theme.vars.palette.text.secondary,
          ...TYPOGRAPHY.sans.label,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap"
        }),
      [theme]
    );
    const valueCss = useMemo(
      () =>
        css({
          flex: "0 0 44px",
          ...TYPOGRAPHY.mono.label,
          color: theme.vars.palette.text.secondary,
          textAlign: "right",
          fontVariantNumeric: "tabular-nums"
        }),
      [theme]
    );

    const slider = (
      <MuiSlider
        ref={ref}
        className={mergedClassName}
        sx={mergedSx}
        slotProps={mergedSlotProps}
        value={value}
        min={min}
        max={max}
        onChange={onChange}
        // Bipolar and hideFill sliders suppress MUI's left-anchored fill.
        track={origin !== undefined || hideFill ? false : track}
        style={mergedStyle}
        data-nt-hide-fill={hideFill ? "true" : undefined}
        onDoubleClick={resetTarget !== undefined ? handleDoubleClick : onDoubleClick}
        {...props}
      />
    );

    if (layout !== "row") return slider;

    return (
      <div css={rowCss} data-nt-part="row">
        <span title={label} css={labelCss} data-nt-part="label">
          {label}
        </span>
        {slider}
        <span css={valueCss} data-nt-part="value">
          {display}
        </span>
      </div>
    );
  }
);

Slider.displayName = "Slider";
