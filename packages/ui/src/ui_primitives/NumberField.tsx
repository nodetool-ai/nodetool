import {
  forwardRef,
  memo,
  useCallback,
  useRef,
  type ChangeEvent,
  type PointerEvent
} from "react";

import { TextInput, type TextInputProps } from "./TextInput.js";
import type { FieldDensity } from "./fieldDensity.js";
import { BORDER_RADIUS, CONTROL, MOTION, TYPOGRAPHY } from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { cn } from "../editor_ui/editorUtils.js";

export interface NumberFieldThemeLike {
  vars?: {
    palette?: {
      background?: { default?: string };
      Paper?: { overlay?: string };
      primary?: { main?: string };
      c_overlay?: string;
      divider?: string;
      text?: { primary?: string; secondary?: string };
    };
  };
  spacing?: (value: number) => string;
}

/** Control height of a number field: the small token on a compact surface, else the large one. */
export const numberFieldHeight = (density: FieldDensity): number =>
  density === "compact" ? CONTROL.height.sm : CONTROL.height.lg;

/**
 * The shared number-field surface: height per density, field background,
 * border, radius and the focus ring (a primary border). Retained for legacy
 * web callers such as `inputs/numberInputStyles.ts`.
 */
export const numberFieldSurfaceStyles = (
  theme: NumberFieldThemeLike | undefined,
  density: FieldDensity,
  focused: boolean
) => {
  const palette = theme?.vars?.palette;
  const bgDefault = palette?.background?.default ?? "var(--nt-color-bg)";
  const bgOverlay = palette?.Paper?.overlay ?? "var(--nt-color-surface-overlay)";
  const primary = palette?.primary?.main ?? "var(--nt-color-primary)";
  const overlayBorder = palette?.c_overlay ?? "var(--nt-color-overlay)";
  const divider = palette?.divider ?? "var(--nt-color-divider)";
  return {
    boxSizing: "border-box" as const,
    height: numberFieldHeight(density),
    backgroundColor: density === "compact" ? bgDefault : bgOverlay,
    border: `1px solid ${focused ? primary : overlayBorder}`,
    borderRadius: BORDER_RADIUS.sm,
    transition: `border-color ${MOTION.fast}`,
    "&:hover": {
      borderColor: focused ? primary : divider
    }
  };
};

/** Value text of a number field (the compact field label size). */
export const numberFieldTextStyles = (theme?: NumberFieldThemeLike) => ({
  ...TYPOGRAPHY.sans.label,
  color: theme?.vars?.palette?.text?.primary ?? "var(--nt-color-text)"
});

/** Unit or suffix text: mono label, secondary colour. */
export const numberFieldUnitStyles = (theme?: NumberFieldThemeLike) => ({
  ...TYPOGRAPHY.mono.label,
  color:
    theme?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)",
  flexShrink: 0
});

/** Horizontal inset of the value inside the surface. */
export const numberFieldPaddingX = (theme?: NumberFieldThemeLike): string =>
  theme?.spacing ? theme.spacing(SPACING.md) : getSpacingPx(SPACING.md);

export interface NumberFieldProps
  extends Omit<
    TextInputProps,
    "type" | "value" | "onChange" | "inputProps" | "InputProps"
  > {
  /** Current text of the field. Kept as text so a half-typed value ("-", "1.") survives. */
  value: string | number;
  /** Native change event, fired while typing. */
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Raw text after a typed edit or a scrub step. Required for `scrub` to do anything. */
  onValueChange?: (raw: string) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Suffix shown inside the field, such as "%", "px" or "ms". */
  unit?: string;
  /**
   * Drag horizontally on the unfocused field to change the value by `step`
   * per pixel (Shift x10, Alt x0.1), clamped to min/max. A press that does
   * not move focuses the field as usual.
   */
  scrub?: boolean;
  /** Accessible name when the visible label is hidden or absent. */
  ariaLabel?: string;
  /** Centre the value, for tight rows of channel values (RGB, HSL). */
  align?: "start" | "center";
}

const SCRUB_THRESHOLD_PX = 3;

const decimalsOf = (step: number): number =>
  (String(step).split(".")[1] ?? "").length;

/** Scrub and arrow-key step multiplier: Shift is coarse (x10), Alt is fine (x0.1). */
export const stepMultiplier = (event: {
  shiftKey: boolean;
  altKey: boolean;
}): number => (event.shiftKey ? 10 : event.altKey ? 0.1 : 1);

/**
 * Decimals to format a stepped value with: the base step's, plus one for the
 * Alt x0.1 step so the fine step is not rounded away.
 */
export const stepDecimals = (step: number, multiplier: number): number =>
  decimalsOf(step) + (multiplier < 1 ? 1 : 0);

/** Clamp to an optional min and max. */
export const clampToRange = (
  value: number,
  min?: number,
  max?: number
): number => {
  let clamped = value;
  if (min != null) clamped = Math.max(min, clamped);
  if (max != null) clamped = Math.min(max, clamped);
  return clamped;
};

/**
 * NumberField - the one number input.
 *
 * A TextInput type="number" with a shared unit suffix, min/max/step, optional
 * drag-to-scrub, the field density of the surrounding surface
 * (FieldDensityContext) and one focus ring. Native spinner buttons are hidden;
 * ArrowUp/ArrowDown still step the value.
 */
export const NumberField = memo(
  forwardRef<HTMLDivElement, NumberFieldProps>(function NumberField(
    {
      value,
      onChange,
      onValueChange,
      min,
      max,
      step,
      unit,
      scrub = false,
      ariaLabel,
      align = "start",
      className,
      onPointerDown,
      ...rest
    },
    ref
  ) {
    const dragRef = useRef<{
      startX: number;
      startValue: number;
      moved: boolean;
      pointerId: number;
    } | null>(null);
    const focusedRef = useRef(false);

    const handleChange = useCallback(
      (event: ChangeEvent<HTMLInputElement>) => {
        onChange?.(event);
        onValueChange?.(event.target.value);
      },
      [onChange, onValueChange]
    );

    const handlePointerDown = useCallback(
      (event: PointerEvent<HTMLDivElement>) => {
        onPointerDown?.(event);
        if (
          !scrub ||
          !onValueChange ||
          focusedRef.current ||
          rest.disabled ||
          event.button !== 0
        ) {
          return;
        }
        const start = parseFloat(String(value));
        if (!Number.isFinite(start)) return;
        dragRef.current = {
          startX: event.clientX,
          startValue: start,
          moved: false,
          pointerId: event.pointerId
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      },
      [onPointerDown, scrub, onValueChange, value, rest.disabled]
    );

    const handlePointerMove = useCallback(
      (event: PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || !onValueChange) return;
        const dx = event.clientX - drag.startX;
        if (!drag.moved) {
          if (Math.abs(dx) < SCRUB_THRESHOLD_PX) return;
          drag.moved = true;
        }
        const base = step ?? 1;
        const multiplier = stepMultiplier(event);
        const next = clampToRange(
          drag.startValue + dx * base * multiplier,
          min,
          max
        );
        onValueChange(next.toFixed(stepDecimals(base, multiplier)));
      },
      [onValueChange, step, min, max]
    );

    const handlePointerEnd = useCallback(
      (event: PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        // Only a press that never moved focuses the field.
        if (!drag.moved && event.type === "pointerup") {
          const input = event.currentTarget.querySelector("input");
          input?.focus();
        }
      },
      []
    );

    return (
      <TextInput
        {...rest}
        ref={ref}
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        align={align === "center" ? "center" : undefined}
        inputAriaLabel={ariaLabel}
        className={cn(
          "nt-number-field",
          scrub && "nt-number-field--scrub",
          className
        )}
        onChange={handleChange}
        onFocus={(event) => {
          focusedRef.current = true;
          rest.onFocus?.(event);
        }}
        onBlur={(event) => {
          focusedRef.current = false;
          rest.onBlur?.(event);
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        InputProps={
          unit
            ? {
                endAdornment: (
                  <span className="nt-number-field-unit">{unit}</span>
                )
              }
            : undefined
        }
      />
    );
  })
);
