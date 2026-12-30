import React, { memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Box,
  LinearProgress,
  Typography,
  type LinearProgressProps
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { SPACING } from "./spacing.js";
import { TYPOGRAPHY } from "./tokens.js";
import { hexToRgba } from "../utils/ColorUtils.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

/** Track height in px. `small` sits on a card edge or in a dense row. */
const BAR_HEIGHT = { small: 4, medium: 6 } as const;

export interface ProgressBarProps
  extends Omit<LinearProgressProps, "variant" | "value"> {
  /** Progress value (0-100) */
  value: number;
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

const MuiProgressBarFallback: React.FC<ProgressBarProps> = ({
  value,
  label,
  showValue = true,
  formatValue,
  progressVariant = "determinate",
  size = "medium",
  accent,
  className,
  color = "primary",
  sx,
  ...rest
}) => {
  const theme = useTheme();
  const { t } = useTranslation();

  const displayValue = formatValue ? formatValue(value) : `${Math.round(value)}%`;

  return (
    <Box
      className={cn("progress-bar-container", className)}
      sx={{
        width: "100%",
        "& .progress-header": {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: theme.spacing(SPACING.md),
          marginBottom: theme.spacing(SPACING.xs)
        },
        "& .progress-label": {
          ...TYPOGRAPHY.sans.caption,
          color: theme.vars.palette.text.secondary,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap"
        },
        "& .progress-value": {
          ...TYPOGRAPHY.mono.caption,
          color: theme.vars.palette.text.secondary,
          flexShrink: 0,
          textAlign: "right"
        }
      }}
    >
      {(label || showValue) && (
        <Box className="progress-header">
          {label && (
            <Typography className="progress-label" title={label}>
              {label}
            </Typography>
          )}
          {showValue && (
            <Typography className="progress-value">{displayValue}</Typography>
          )}
        </Box>
      )}
      <LinearProgress
        className="progress-bar"
        variant={progressVariant}
        value={value}
        color={color}
        aria-label={label || t("i18n-next91.progressBar.progress")}
        sx={[
          { height: BAR_HEIGHT[size] },
          accent
            ? {
                backgroundColor: hexToRgba(accent, 0.16),
                "& .MuiLinearProgress-bar": { backgroundColor: accent }
              }
            : {},
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...rest}
      />
    </Box>
  );
};

export const ProgressBar: React.FC<ProgressBarProps> = memo(
  ({
    value,
    label,
    showValue = true,
    formatValue,
    progressVariant = "determinate",
    size = "medium",
    accent,
    className,
    color = "primary",
    sx,
    classes,
    valueBuffer,
    style,
    ref: progressRef,
    ...rest
  }) => {
    const { t } = useTranslation();

    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClass(className) ||
      classes !== undefined;

    if (needsMuiFallback) {
      return (
        <MuiProgressBarFallback
          ref={progressRef}
          value={value}
          label={label}
          showValue={showValue}
          formatValue={formatValue}
          progressVariant={progressVariant}
          size={size}
          accent={accent}
          className={className}
          color={color}
          sx={sx}
          classes={classes}
          valueBuffer={valueBuffer}
          style={style}
          {...rest}
        />
      );
    }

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
          ref={progressRef as React.Ref<HTMLSpanElement> | undefined}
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
);

ProgressBar.displayName = "ProgressBar";

export default ProgressBar;
