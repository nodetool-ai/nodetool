/**
 * Slider
 *
 * The one slider for the app. Built on `@base-ui/react/slider` with
 * `@layer nt.components` styling.
 *
 * - `density`: `"normal"` (default), `"compact"`, or `"micro"` for dense node
 *   bodies, color pickers, inspectors and tool panels. `size="small"` also
 *   selects compact.
 * - `layout`: `"inline"` (default) renders just the track; `"row"` renders
 *   `label | track | value` using `label` and `display`.
 * - `changed`: node-editor convention. `false` draws a neutral thumb (value is
 *   at its default); `true` or unset draws a primary thumb.
 * - `origin`: neutral value for bipolar controls. The fill grows outward from
 *   it instead of from the left edge and a tick marks it. With `resetValue`
 *   (defaults to `origin`) a double-click on the track resets the value via
 *   `onChange`.
 */

import React, { forwardRef, useCallback, useState, type CSSProperties } from "react";
import { Slider as BaseSlider } from "@base-ui/react/slider";
import { cn } from "../editor_ui/editorUtils.js";

export interface SliderMark {
  value: number;
  label?: React.ReactNode;
}

type SliderSlotValue =
  | Record<string, unknown>
  | ((ownerState: Record<string, unknown>) => Record<string, unknown> | undefined);

export interface SliderSlotProps {
  root?: SliderSlotValue;
  rail?: SliderSlotValue;
  track?: SliderSlotValue;
  thumb?: SliderSlotValue;
}

function resolveSlotObject(
  slot: unknown,
  ownerState: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!slot) {
    return undefined;
  }
  if (typeof slot === "function") {
    return (slot as (state: unknown) => Record<string, unknown> | undefined)(
      ownerState
    );
  }
  if (typeof slot === "object") {
    return slot as Record<string, unknown>;
  }
  return undefined;
}

function resolveMarks(
  marks: boolean | readonly SliderMark[] | undefined,
  min: number,
  max: number,
  step: number | null | undefined
): SliderMark[] {
  if (!marks) {
    return [];
  }
  if (Array.isArray(marks)) {
    return [...marks];
  }
  if (marks === true && typeof step === "number" && step > 0 && max > min) {
    const count = Math.floor((max - min) / step);
    if (count > 200) {
      return [];
    }
    const result: SliderMark[] = [];
    for (let i = 0; i <= count; i += 1) {
      const v = Number((min + i * step).toFixed(10));
      if (v <= max) {
        result.push({ value: v });
      }
    }
    return result;
  }
  return [];
}

function formatValueLabel(
  rawValue: number,
  index: number,
  scale?: (value: number) => number,
  valueLabelFormat?:
    | string
    | ((value: number, index: number) => React.ReactNode)
): React.ReactNode {
  const scaled = scale ? scale(rawValue) : rawValue;
  if (typeof valueLabelFormat === "function") {
    return valueLabelFormat(scaled, index);
  }
  if (typeof valueLabelFormat === "string") {
    return valueLabelFormat;
  }
  return scaled;
}

export interface SliderProps
  extends Omit<
    React.HTMLAttributes<HTMLSpanElement>,
    "onChange" | "defaultValue" | "color" | "onReset"
  > {
  /** Controlled slider value */
  value?: number | number[];
  /** Uncontrolled initial slider value */
  defaultValue?: number | number[];
  /** Minimum value */
  min?: number;
  /** Maximum value */
  max?: number;
  /** Step granularity (`null` restricts to marks) */
  step?: number | null;
  /** Step granularity when Shift is held */
  shiftStep?: number;
  /** Marks along the slider track */
  marks?: boolean | readonly SliderMark[];
  /** Controls visibility of the floating value label */
  valueLabelDisplay?: "on" | "auto" | "off";
  /** Custom formatter for the value label */
  valueLabelFormat?:
    | string
    | ((value: number, index: number) => React.ReactNode);
  /** Transformation applied to values before displaying */
  scale?: (value: number) => number;
  /** Slider orientation */
  orientation?: "horizontal" | "vertical";
  /** Disable interaction */
  disabled?: boolean;
  /** Name attribute for form submission */
  name?: string;
  /** Size alias (`small` maps to compact density) */
  size?: "small" | "medium";
  /** Semantic color token (retained for prop compatibility) */
  color?: string;
  /** Track fill presentation */
  track?: "normal" | false | "inverted";
  /** Prevent multi-thumb sliders from crossing each other */
  disableSwap?: boolean;
  /** Fired whenever the slider value changes */
  onChange?: (
    event: Event,
    value: number | number[],
    activeThumb: number
  ) => void;
  /** Fired when a drag or keyboard change commits */
  onChangeCommitted?: (
    event: React.SyntheticEvent | Event,
    value: number | number[]
  ) => void;
  /** Per-thumb accessible label generator */
  getAriaLabel?: (index: number) => string;
  /** Per-thumb accessible value-text generator */
  getAriaValueText?: (value: number, index: number) => string;
  /** Slot attribute overrides for root, rail, track, and thumb */
  slotProps?: SliderSlotProps;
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
      defaultValue,
      min = 0,
      max = 100,
      step = 1,
      shiftStep,
      marks,
      valueLabelDisplay = "off",
      valueLabelFormat,
      scale,
      orientation = "horizontal",
      disabled = false,
      name,
      tabIndex,
      onChange,
      onChangeCommitted,
      onDoubleClick,
      track,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      "aria-valuetext": ariaValueText,
      getAriaLabel,
      getAriaValueText,
      color: _color,
      disableSwap,
      ...rest
    },
    ref
  ) => {
    const [uncontrolledVal, setUncontrolledVal] = useState<number | number[]>(
      () =>
        defaultValue !== undefined
          ? Array.isArray(defaultValue)
            ? [...defaultValue]
            : defaultValue
          : min
    );

    const isControlled = value !== undefined;
    const activeValue = isControlled ? value : uncontrolledVal;

    const handleValueChange = useCallback(
      (
        nextValue: number | readonly number[],
        eventDetails: BaseSlider.Root.ChangeEventDetails
      ) => {
        const normalized = Array.isArray(nextValue)
          ? [...nextValue]
          : (nextValue as number);
        if (!isControlled) {
          setUncontrolledVal(normalized);
        }
        onChange?.(
          eventDetails.event as unknown as Event,
          normalized,
          eventDetails.activeThumbIndex
        );
      },
      [isControlled, onChange]
    );

    const handleValueCommitted = useCallback(
      (
        nextValue: number | readonly number[],
        eventDetails: BaseSlider.Root.CommitEventDetails
      ) => {
        if (!onChangeCommitted) {
          return;
        }
        const normalized = Array.isArray(nextValue)
          ? [...nextValue]
          : (nextValue as number);
        onChangeCommitted(
          eventDetails.event as unknown as React.SyntheticEvent | Event,
          normalized
        );
      },
      [onChangeCommitted]
    );

    const resetTarget = resetValue ?? origin;
    const handleDoubleClick = useCallback(
      (event: React.MouseEvent<HTMLSpanElement>) => {
        onDoubleClick?.(event);
        if (resetTarget !== undefined && !disabled) {
          if (!isControlled) {
            setUncontrolledVal(resetTarget);
          }
          if (onReset) {
            onReset(resetTarget);
          } else {
            onChange?.(event.nativeEvent as unknown as Event, resetTarget, 0);
          }
        }
      },
      [onDoubleClick, onChange, onReset, resetTarget, disabled, isControlled]
    );

    const isMicro = density === "micro";
    const compact =
      isMicro ||
      density === "compact" ||
      (density === undefined && size === "small");
    const trackDisabled = hideFill || origin !== undefined || track === false;

    const thumbValues: readonly number[] = Array.isArray(activeValue)
      ? activeValue
      : [typeof activeValue === "number" ? activeValue : min];

    const ownerState = {
      min,
      max,
      step,
      disabled,
      orientation,
      value: activeValue
    };
    const rootSlot = resolveSlotObject(slotProps?.root, ownerState);
    const railSlot = resolveSlotObject(slotProps?.rail, ownerState);
    const trackSlot = resolveSlotObject(slotProps?.track, ownerState);
    const thumbSlot = resolveSlotObject(slotProps?.thumb, ownerState);

    const mergedStyle: CSSProperties | undefined = (() => {
      const slotStyle = rootSlot?.style as CSSProperties | undefined;
      const hasCustomVars =
        trackBackground !== undefined || thumbColor !== undefined;
      if (origin === undefined && !hasCustomVars && !slotStyle) {
        return style;
      }
      const next: Record<string, string | number | undefined> = {
        ...(slotStyle as Record<string, string | number | undefined> | undefined),
        ...(style as Record<string, string | number | undefined> | undefined)
      };
      if (origin !== undefined) {
        const span = max - min || 1;
        const pct = (v: number) =>
          ((Math.min(max, Math.max(min, v)) - min) / span) * 100;
        const current = typeof activeValue === "number" ? activeValue : min;
        const valuePct = pct(current);
        const originPct = pct(origin);
        const lo = `${Math.min(originPct, valuePct)}%`;
        const hi = `${Math.max(originPct, valuePct)}%`;
        const originStr = `${originPct}%`;
        const showTick = origin > min && origin < max ? 1 : 0;
        next["--fill-lo"] = lo;
        next["--fill-hi"] = hi;
        next["--fill-origin"] = originStr;
        next["--fill-show-tick"] = showTick;
        next["--nt-slider-fill-lo"] = lo;
        next["--nt-slider-fill-hi"] = hi;
        next["--nt-slider-fill-origin"] = originStr;
        next["--nt-slider-fill-show-tick"] = showTick;
      }
      if (trackBackground !== undefined) {
        next["--nt-slider-track-bg"] = trackBackground;
      }
      if (thumbColor !== undefined) {
        next["--nt-slider-thumb-color"] = thumbColor;
      }
      return next as CSSProperties;
    })();

    const rootClassName = cn(
      "nt-slider",
      compact ? "nt-slider--compact" : "nt-slider--normal",
      isMicro && "nt-slider--density-micro",
      layout === "row" && "nt-slider--row-slider",
      origin !== undefined && "nt-slider--bipolar",
      trackBackground !== undefined && "nt-slider--custom-track",
      thumbColor !== undefined && "nt-slider--custom-thumb",
      hideFill && "nt-slider--hide-fill",
      track === false && "nt-slider--track-false",
      trackDisabled && "MuiSlider-trackFalse",
      changed === false && "nt-slider--unchanged",
      orientation === "vertical" && "nt-slider--vertical",
      disabled && "nt-slider--disabled",
      rootSlot?.className as string | undefined,
      className
    );

    const { className: _rootSlotCls, style: _rootSlotStyle, ...rootSlotRest } =
      rootSlot ?? {};
    const { className: railSlotCls, ...railSlotRest } = railSlot ?? {};
    const { className: trackSlotCls, ...trackSlotRest } = trackSlot ?? {};
    const { className: thumbSlotCls, ...thumbSlotRest } = thumbSlot ?? {};

    const resolvedMarks = resolveMarks(marks, min, max, step);
    const span = max - min || 1;
    const isVertical = orientation === "vertical";

    const slider = (
      <BaseSlider.Root
        ref={ref as unknown as React.Ref<HTMLDivElement>}
        render={<span />}
        value={isControlled ? (value as number | readonly number[]) : undefined}
        defaultValue={
          !isControlled
            ? ((defaultValue ?? min) as number | readonly number[])
            : undefined
        }
        min={min}
        max={max}
        step={step ?? undefined}
        largeStep={shiftStep}
        orientation={orientation}
        disabled={disabled}
        name={name}
        thumbCollisionBehavior={disableSwap ? "none" : "push"}
        onValueChange={handleValueChange}
        onValueCommitted={handleValueCommitted}
        onDoubleClick={
          resetTarget !== undefined ? handleDoubleClick : onDoubleClick
        }
        data-nt-ui="base"
        data-nt-part="root"
        data-nt-hide-fill={hideFill ? "true" : undefined}
        className={rootClassName}
        style={mergedStyle}
        {...rootSlotRest}
        {...(rest as Record<string, unknown>)}
      >
        <BaseSlider.Control className="nt-slider-control">
          <BaseSlider.Track
            data-nt-part="rail"
            className={cn("nt-slider-rail", railSlotCls as string | undefined)}
            {...railSlotRest}
          >
            <BaseSlider.Indicator
              data-nt-part="track"
              className={cn("nt-slider-track", trackSlotCls as string | undefined)}
              {...trackSlotRest}
            />
            {resolvedMarks.map((mark) => {
              const pct =
                ((Math.min(max, Math.max(min, mark.value)) - min) / span) * 100;
              const posStyle: CSSProperties = isVertical
                ? { bottom: `${pct}%` }
                : { left: `${pct}%` };
              return (
                <React.Fragment key={mark.value}>
                  <span
                    className="nt-slider-mark"
                    style={posStyle}
                    aria-hidden="true"
                  />
                  {mark.label !== undefined && (
                    <span className="nt-slider-mark-label" style={posStyle}>
                      {mark.label}
                    </span>
                  )}
                </React.Fragment>
              );
            })}
            {thumbValues.map((thumbVal, idx) => (
              <BaseSlider.Thumb
                key={idx}
                index={idx}
                data-nt-part="thumb"
                className={cn(
                  "nt-slider-thumb",
                  thumbSlotCls as string | undefined
                )}
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledBy}
                aria-valuetext={ariaValueText}
                getAriaLabel={getAriaLabel}
                getAriaValueText={
                  getAriaValueText
                    ? (_formatted, val, index) => getAriaValueText(val, index)
                    : undefined
                }
                tabIndex={tabIndex}
                {...thumbSlotRest}
              >
                {valueLabelDisplay !== "off" && (
                  <span
                    className={cn(
                      "nt-slider-value-label",
                      valueLabelDisplay === "on" && "nt-slider-value-label--on"
                    )}
                    aria-hidden="true"
                  >
                    {formatValueLabel(thumbVal, idx, scale, valueLabelFormat)}
                  </span>
                )}
              </BaseSlider.Thumb>
            ))}
          </BaseSlider.Track>
        </BaseSlider.Control>
      </BaseSlider.Root>
    );

    if (layout !== "row") return slider;

    return (
      <div className="nt-slider-row" data-nt-part="row">
        <span title={label} className="nt-slider-label" data-nt-part="label">
          {label}
        </span>
        {slider}
        <span className="nt-slider-value" data-nt-part="value">
          {display}
        </span>
      </div>
    );
  }
);

Slider.displayName = "Slider";
