import React, { type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../editor_ui/editorUtils.js";
import { isNumber } from "../utils/typePredicates.js";

type SizePreset = "small" | "medium" | "large";

const VIEWBOX_SIZE = 44;

/** Spinner diameter in px for each preset. */
const SPINNER_SIZE = {
  small: 20,
  medium: 32,
  large: 48
} as const satisfies Record<SizePreset, number>;

/** Small rings get a heavier stroke so they stay legible beside 14px and
 * 16px icons. */
const thicknessFor = (diameter: number): number =>
  diameter <= 16 ? 5 : diameter <= 20 ? 4 : 3.6;

export interface LoadingSpinnerProps {
  /** `small` (20px) in lists, rows and sidebars, `medium` (32px) to fill a
   * panel, `large` (48px) to fill a page. An `inline` spinner that stands in
   * for an icon takes that icon's size in px: 14 beside caption text or in a
   * chip, 16 in a button. Button primitives pass their own icon size. */
  size?: SizePreset | number;
  /** What is loading, in sentence case with no trailing ellipsis:
   * "Loading models". The spinner already says it is in progress. */
  text?: string;
  /** `inherit` inside a button or chip, so the ring takes the label colour. */
  color?: "primary" | "secondary" | "inherit";
  /** Render just the ring without the centered wrapper and status role, for
   * use inside buttons, chips, rows and other inline contexts. */
  inline?: boolean;
  /** Custom class name */
  className?: string;
  /** Inline styles */
  style?: CSSProperties;
}

export const LoadingSpinner: React.FC<LoadingSpinnerProps> = ({
  size = "medium",
  text,
  color = "primary",
  inline = false,
  className,
  style
}) => {
  const { t } = useTranslation();

  const diameter = isNumber(size) ? size : SPINNER_SIZE[size];
  const sizePreset: SizePreset = isNumber(size) ? "small" : size;
  const strokeWidth = thicknessFor(diameter);
  const radius = (VIEWBOX_SIZE - strokeWidth) / 2;

  const ring = (
    <span
      role="progressbar"
      className={cn(
        "nt-spinner-ring",
        `nt-spinner-ring--color-${color}`,
        inline && className
      )}
      style={{
        width: diameter,
        height: diameter,
        ...(inline ? style : undefined)
      }}
    >
      <svg
        className="nt-spinner-svg"
        viewBox={`${VIEWBOX_SIZE / 2} ${VIEWBOX_SIZE / 2} ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
      >
        <circle
          className="nt-spinner-circle"
          cx={VIEWBOX_SIZE}
          cy={VIEWBOX_SIZE}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
        />
      </svg>
    </span>
  );

  if (inline) {
    return ring;
  }

  return (
    <div
      className={cn(
        "nt-loading-spinner",
        `nt-loading-spinner--${sizePreset}`,
        "loading-spinner",
        className
      )}
      style={style}
      role="status"
      aria-live="polite"
      aria-label={text || t("i18n-next91.loadingSpinner.loading")}
    >
      {ring}
      {text && (
        <p className="nt-loading-spinner-text loading-text">{text}</p>
      )}
    </div>
  );
};

export default LoadingSpinner;
