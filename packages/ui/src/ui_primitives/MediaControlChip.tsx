/** @jsxImportSource @emotion/react */
import React, { memo } from "react";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { ExpandLessIcon } from "../icons.js";
import {
  BORDER_RADIUS,
  FlexRow,
  Text,
  MOTION,
  Tooltip
} from "./index.js";

interface MediaControlChipProps {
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

const createStyles = (
  theme: Theme,
  size: "sm" | "md",
  emphasis: "default" | "primary",
  warning: boolean,
  active: boolean,
  truncate: boolean,
  grow: boolean,
  iconOnly: boolean,
  maxWidth: number
) =>
  css({
    display: "inline-flex",
    alignItems: "center",
    gap: iconOnly ? 0 : size === "sm" ? 6 : 8,
    height: size === "sm" ? 30 : 34,
    padding: iconOnly
      ? size === "sm"
        ? "0 7px"
        : "0 8px"
      : size === "sm"
        ? "0 10px"
        : "0 12px",
    borderRadius: BORDER_RADIUS.pill,
    border: "1px solid transparent",
    backgroundColor: active
      ? theme.vars.palette.c_overlay_strong
      : emphasis === "primary"
        ? theme.vars.palette.c_overlay
        : "transparent",
    color: warning
      ? theme.vars.palette.warning.main
      : theme.vars.palette.grey[100],
    fontFamily: theme.fontFamily1,
    fontSize: size === "sm" ? "var(--fontSizeSmall)" : "var(--fontSizeNormal)",
    lineHeight: 1,
    cursor: "pointer",
    outline: "none",
    transition: `background-color ${MOTION.normal}, border-color ${MOTION.normal}, color ${MOTION.normal}`,
    whiteSpace: "nowrap",
    justifyContent: "flex-start",
    flex: grow ? "1 1 auto" : undefined,
    flexShrink: grow || truncate ? 1 : 0,
    // Enough room for an icon and a few letters, so a squeezed chip stays a chip.
    minWidth: grow || truncate ? (iconOnly ? 0 : 72) : undefined,
    maxWidth: grow || truncate ? maxWidth : undefined,
    overflow: grow || truncate ? "hidden" : undefined,
    "&:hover:not(:disabled)": {
      backgroundColor: theme.vars.palette.c_overlay
    },
    "&:focus-visible": {
      borderColor: theme.vars.palette.primary.main
    },
    "&:disabled": {
      opacity: 0.5,
      cursor: "not-allowed"
    },
    ".media-chip-icon": {
      display: "inline-flex",
      alignItems: "center",
      flexShrink: 0,
      color: warning
        ? theme.vars.palette.warning.main
        : theme.vars.palette.grey[300],
      "--nt-icon-size": size === "sm" ? "16px" : "18px",
      "& svg": { fontSize: size === "sm" ? 16 : 18 }
    },
    ".media-chip-chevron": {
      display: "inline-flex",
      alignItems: "center",
      flexShrink: 0,
      opacity: 0.6,
      // A grown chip pins its caret to the far edge, so the widened pill
      // reads as a select rather than a label with a gap after it.
      marginLeft: grow ? "auto" : 2,
      "--nt-icon-size": "16px",
      "& svg": { fontSize: 16 }
    }
  });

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
  ref
}: MediaControlChipProps) {
  const theme = useTheme();
  const hasLabel = label !== undefined && label !== null && label !== "";
  return (
    <Tooltip title={title} describeChild disabled={disabled}>
      <button
        ref={ref}
        type="button"
        aria-label={!hasLabel ? title : undefined}
        className={`media-control-chip${className ? ` ${className}` : ""}${grow ? " media-control-chip-grow" : ""}${active ? " active" : ""}`}
        css={createStyles(
          theme,
          size,
          emphasis,
          warning,
          active,
          truncate,
          grow,
          !hasLabel,
          maxWidth
        )}
        onClick={onClick}
        disabled={disabled}
        aria-pressed={active || undefined}
      >
        <FlexRow
          align="center"
          gap={hasLabel ? 1 : 0}
          sx={grow || truncate ? { flex: 1, minWidth: 0 } : undefined}
        >
          {icon && <span className="media-chip-icon">{icon}</span>}
          {hasLabel && (
            <Text
              component="span"
              size="small"
              weight={500}
              sx={{
                color: "inherit",
                lineHeight: 1.2,
                ...((grow || truncate) && {
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                })
              }}
            >
              {label}
            </Text>
          )}
          {showChevron && (
            <span className="media-chip-chevron">
              <ExpandLessIcon />
            </span>
          )}
        </FlexRow>
      </button>
    </Tooltip>
  );
});

export default MediaControlChip;
