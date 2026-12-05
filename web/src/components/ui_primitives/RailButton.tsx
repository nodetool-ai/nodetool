/**
 * RailButton
 *
 * A destination in a vertical navigation rail: an icon above a short visible
 * label. The label is the button's name, so it needs no tooltip and nobody
 * hovers icon by icon to find a destination. A rail keeps one item selected.
 *
 * @example
 * <RailButton
 *   icon={<ForumOutlinedIcon />}
 *   label="Chats"
 *   active={view === "chats"}
 *   onClick={() => open("chats")}
 * />
 */

import React, { forwardRef, memo } from "react";
import { ButtonBase } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";

import { getSpacingPx, SPACING } from "./spacing";
import { BORDER_RADIUS, MOTION, TYPOGRAPHY, reducedMotion } from "./tokens";
import { focusRing } from "./selectionStyles";
import { editorClassNames, cn } from "../editor_ui/editorUtils";

export interface RailButtonProps {
  /** The destination's icon. */
  icon: React.ReactNode;
  /** Short visible label under the icon. It is also the accessible name. */
  label: string;
  /** The destination is the one in view. Sets `aria-pressed`. */
  active?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** @default 0 */
  tabIndex?: number;
  className?: string;
  sx?: SxProps<Theme>;
}

export const RailButton = memo(
  forwardRef<HTMLButtonElement, RailButtonProps>(
    ({ icon, label, active = false, onClick, tabIndex = 0, className, sx }, ref) => (
      <ButtonBase
        ref={ref}
        disableRipple
        // Equal to the visible label; selectors and study scripts read it.
        aria-label={label}
        aria-pressed={active}
        tabIndex={tabIndex}
        onClick={onClick}
        className={cn("rail-button", editorClassNames.nodrag, active && "active", className)}
        sx={[
          (theme) => ({
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: getSpacingPx(SPACING.micro),
            flexShrink: 0,
            width: "100%",
            padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.xs)}`,
            borderRadius: BORDER_RADIUS.lg,
            color: active
              ? theme.vars.palette.text.primary
              : theme.vars.palette.text.secondary,
            backgroundColor: active
              ? theme.vars.palette.action.selected
              : "transparent",
            transition: `${MOTION.background}, color ${MOTION.fast}`,
            ...reducedMotion({ transition: MOTION.none }),
            "& .rail-button-icon": {
              display: "flex",
              color: active ? theme.vars.palette.primary.main : "inherit",
              // The glyph size the icon-only rail buttons draw.
              "& svg": { fontSize: "var(--fontSizeBig)" }
            },
            "&:hover": {
              color: theme.vars.palette.text.primary,
              backgroundColor: active
                ? theme.vars.palette.action.selected
                : theme.vars.palette.action.hover
            },
            "& .rail-button-label": {
              ...TYPOGRAPHY.sans.caption,
              maxWidth: "100%",
              textAlign: "center",
              // A long translation wraps to a second line, then clips.
              overflowWrap: "anywhere",
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden"
            },
            "&.Mui-focusVisible, &:focus-visible": focusRing(theme)
          }),
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
      >
        <span className="rail-button-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="rail-button-label">
          {label}
        </span>
      </ButtonBase>
    )
  )
);

RailButton.displayName = "RailButton";
