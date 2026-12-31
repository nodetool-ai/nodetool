import React, { memo } from "react";
import { ExpandLessIcon } from "../icons.js";
import { joinClassNames } from "./Box.js";
import { Tooltip } from "./index.js";

interface MediaControlChipProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "title" | "onClick"> {
  /** Leading icon (e.g. clock, aspect, resolution). */
  icon?: React.ReactNode;
  /**
   * Primary label displayed inside the chip. Omit for an icon-only chip
   * (rendered compact); pair with `title` to keep it accessible.
   */
  label?: React.ReactNode;
  /** Native tooltip / accessible name — used for icon-only chips. */
  title?: string;
  /** Whether the chip is currently "active" (open popover). */
  active?: boolean;
  /** Show a chevron indicator on the right. Defaults to true. */
  showChevron?: boolean;
  /** Click handler for the chip. */
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Disable the chip. */
  disabled?: boolean;
  /** Size preset. */
  size?: "sm" | "md";
  /** Optional class name. */
  className?: string;
  /** Show as emphasized / primary. */
  emphasis?: "default" | "primary";
  /** Mark the chip's setting as needing attention (warning colour). */
  warning?: boolean;
  /** Allow this chip to shrink and truncate its label. */
  truncate?: boolean;
  /**
   * Let the chip claim the row's leftover width (up to `maxWidth`) instead of
   * hugging its label, pinning its caret to the right edge so the extra width
   * reads as a select rather than a label with a gap after it. For the one
   * chip in a row that deserves the space — the model select.
   */
  grow?: boolean;
  /** Max width in px when truncating or growing. Defaults to 200. */
  maxWidth?: number;
  ref?: React.Ref<HTMLButtonElement>;
}

/**
 * Compact rounded chip used for the media-generation composer controls
 * (mode selector, model chip, resolution chip, aspect ratio, duration, etc.).
 * Matches the pill shape shown in the reference screenshots.
 */
const MediaControlChip = memo(function MediaControlChip({
  icon,
  label,
  title,
  active = false,
  showChevron = true,
  onClick,
  disabled = false,
  size = "md",
  className,
  emphasis = "default",
  warning = false,
  truncate = false,
  grow = false,
  maxWidth = 200,
  ref,
  ...rest
}: MediaControlChipProps) {
  const hasLabel = label !== undefined && label !== null && label !== "";
  return (
    <Tooltip title={title} describeChild disabled={disabled}>
      <button
        {...rest}
        ref={ref}
        type="button"
        aria-label={!hasLabel ? title : undefined}
        className={joinClassNames(
          "nt-media-chip",
          size === "sm" && "nt-media-chip--sm",
          !hasLabel && "nt-media-chip--icon-only",
          emphasis === "primary" && "nt-media-chip--primary",
          active && "nt-media-chip--active",
          warning && "nt-media-chip--warning",
          truncate && "nt-media-chip--truncate",
          grow && "nt-media-chip--grow",
          "media-control-chip",
          grow && "media-control-chip-grow",
          active && "active",
          className
        )}
        style={grow || truncate ? { maxWidth } : undefined}
        onClick={onClick}
        disabled={disabled}
        aria-pressed={active || undefined}
      >
        <span className="nt-media-chip__inner">
          {icon && <span className="media-chip-icon">{icon}</span>}
          {hasLabel && <span className="nt-media-chip__label">{label}</span>}
          {showChevron && (
            <span className="media-chip-chevron">
              <ExpandLessIcon />
            </span>
          )}
        </span>
      </button>
    </Tooltip>
  );
});

export default MediaControlChip;
