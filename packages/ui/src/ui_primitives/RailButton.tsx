/**
 * RailButton
 *
 * A destination in a vertical navigation rail: an icon above a short visible
 * label. The label is the button's name, so it needs no tooltip and nobody
 * hovers icon by icon to find a destination. A rail keeps one item selected.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `ButtonBase` when `sx` or an Emotion `css-*`
 * className is passed.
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

import { getSpacingPx, SPACING } from "./spacing.js";
import {
  BORDER_RADIUS,
  CONTROL,
  FONT_WEIGHT,
  MOTION,
  TYPOGRAPHY,
  reducedMotion
} from "./tokens.js";
import { focusRing } from "./selectionStyles.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName } from "./Box.js";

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

const RailButtonMuiFallback = forwardRef<HTMLButtonElement, RailButtonProps>(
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
          padding: `${getSpacingPx(SPACING.xs)} 0`,
          borderRadius: BORDER_RADIUS.sm,
          color: active
            ? theme.vars.palette.text.primary
            : theme.vars.palette.text.secondary,
          backgroundColor: "transparent",
          transition: `color ${MOTION.fast}`,
          ...reducedMotion({ transition: MOTION.none }),
          // The selection and hover fill sit on a crisp rounded indicator
          // around the glyph, so the label stays on the rail background.
          "& .rail-button-icon": {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: getSpacingPx(11),
            height: CONTROL.height.md,
            borderRadius: BORDER_RADIUS.md,
            color: active ? theme.vars.palette.primary.light : "inherit",
            backgroundColor: active
              ? `rgba(${theme.vars.palette.primary.mainChannel} / 0.22)`
              : "transparent",
            transition: `${MOTION.background}, ${MOTION.transform}`,
            ...reducedMotion({ transition: MOTION.none }),
            // The glyph size the icon-only rail buttons draw.
            "& svg": { fontSize: "var(--fontSizeBig)" }
          },
          "&:hover": {
            color: theme.vars.palette.text.primary,
            backgroundColor: "transparent",
            "& .rail-button-icon": {
              backgroundColor: active
                ? `rgba(${theme.vars.palette.primary.mainChannel} / 0.3)`
                : theme.vars.palette.action.hover
            }
          },
          "&:active .rail-button-icon": {
            transform: "scale(0.94)"
          },
          "& .rail-button-label": {
            ...TYPOGRAPHY.sans.caption,
            fontWeight: active ? FONT_WEIGHT.medium : FONT_WEIGHT.normal,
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
);

RailButtonMuiFallback.displayName = "RailButtonMuiFallback";

export const RailButton = memo(
  forwardRef<HTMLButtonElement, RailButtonProps>((props, ref) => {
    const {
      icon,
      label,
      active = false,
      onClick,
      tabIndex = 0,
      className,
      sx
    } = props;

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <RailButtonMuiFallback ref={ref} {...props} />;
    }

    return (
      <button
        ref={ref}
        type="button"
        // Equal to the visible label; selectors and study scripts read it.
        aria-label={label}
        aria-pressed={active}
        tabIndex={tabIndex}
        onClick={onClick}
        className={cn(
          "nt-rail-btn",
          active && "nt-rail-btn--active",
          "rail-button",
          editorClassNames.nodrag,
          active && "active",
          className
        )}
      >
        <span className="nt-rail-btn-icon rail-button-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="nt-rail-btn-label rail-button-label">
          {label}
        </span>
      </button>
    );
  })
);

RailButton.displayName = "RailButton";
