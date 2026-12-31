import React, { forwardRef, memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../editor_ui/editorUtils.js";
import { hexToRgba } from "../utils/ColorUtils.js";

export type ProgressBarColor =
  | "primary"
  | "secondary"
  | "error"
  | "info"
  | "success"
  | "warning"
  | "inherit";

export interface ProgressBarProps
  extends Omit<React.HTMLAttributes<HTMLSpanElement>, "color"> {
  /** Progress value (0-100) */
  value: number;
  /** Buffer value (0-100) for `progressVariant="buffer"` */
  valueBuffer?: number;
  /** Semantic color variant */
  color?: ProgressBarColor;
  /** What is progressing, shown above the bar and used as its accessible name */
  label?: string;
  /** Show the value above the bar */
  showValue?: boolean;
  /** Custom format for value display */
  formatValue?: (value: number) => string;
  /** Determinate when the work reports progress, indeterminate otherwise */
  progressVariant?: "determinate" | "indeterminate" | "buffer";
  /** `medium` (6px) on its own line, `small` (4px) on a card edge or in a
   * dense row. */
  size?: "small" | "medium";
  /** A surface's own colour (a clip, a node namespace) for the bar. The track
   * takes the same colour at low strength. Overrides `color`. */
  accent?: string;
  /** Custom class name */
  className?: string;
}

export const ProgressBar = memo(
  forwardRef<HTMLSpanElement, ProgressBarProps>(
    (
      {
        value,
        label,
        showValue = true,
        formatValue,
        progressVariant = "determinate",
        size = "medium",
        accent,
        className,
        color = "primary",
        valueBuffer,
        style,
        ...rest
      },
      ref
    ) => {
      const { t } = useTranslation();

      const displayValue = formatValue
        ? formatValue(value)
        : `${Math.round(value)}%`;
      const isDeterminateOrBuffer =
        progressVariant === "determinate" || progressVariant === "buffer";

      const trackStyle: CSSProperties | undefined = accent
        ? { backgroundColor: hexToRgba(accent, 0.16), ...style }
        : style;

      const bar1Style: CSSProperties = {};
      if (isDeterminateOrBuffer) {
        bar1Style.transform = `translateX(${value - 100}%)`;
      }
      if (accent) {
        bar1Style.backgroundColor = accent;
      }

      const bar2Style: CSSProperties = {};
      if (progressVariant === "buffer") {
        bar2Style.transform = `translateX(${(valueBuffer ?? 0) - 100}%)`;
      }
      if (accent) {
        bar2Style.backgroundColor = accent;
      }

      return (
        <div className={cn("nt-progress", "progress-bar-container", className)}>
          {(label || showValue) && (
            <div className="nt-progress-header progress-header">
              {label && (
                <p className="nt-progress-label progress-label" title={label}>
                  {label}
                </p>
              )}
              {showValue && (
                <p className="nt-progress-value progress-value">{displayValue}</p>
              )}
            </div>
          )}
          <span
            ref={ref}
            role="progressbar"
            aria-label={label || t("i18n-next91.progressBar.progress")}
            aria-valuenow={isDeterminateOrBuffer ? Math.round(value) : undefined}
            aria-valuemin={isDeterminateOrBuffer ? 0 : undefined}
            aria-valuemax={isDeterminateOrBuffer ? 100 : undefined}
            className={cn(
              "nt-progress-track",
              `nt-progress-track--${size}`,
              `nt-progress-track--${progressVariant}`,
              !accent && `nt-progress-track--color-${color}`,
              "progress-bar"
            )}
            style={trackStyle}
            {...rest}
          >
            {progressVariant === "buffer" && (
              <span className="nt-progress-dashed" />
            )}
            <span
              className={cn(
                "nt-progress-bar",
                `nt-progress-bar1--${progressVariant}`
              )}
              style={bar1Style}
            />
            {progressVariant !== "determinate" && (
              <span
                className={cn(
                  "nt-progress-bar",
                  `nt-progress-bar2--${progressVariant}`
                )}
                style={bar2Style}
              />
            )}
          </span>
        </div>
      );
    }
  )
);

ProgressBar.displayName = "ProgressBar";

export default ProgressBar;
