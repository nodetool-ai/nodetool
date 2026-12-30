/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { MenuOutlinedIcon } from "@nodetool-ai/ui/icons";

import { usePanelStore } from "../../stores/PanelStore";
import {
  BORDER_RADIUS,
  CONTROL,
  FlexRow,
  focusRing,
  getSpacingPx,
  ICON_SIZE,
  MOTION,
  reducedMotion,
  SPACING,
  TYPOGRAPHY
} from "../ui_primitives";

const browseButtonStyles = (theme: Theme) =>
  css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    border: "none",
    background: "transparent",
    cursor: "pointer",
    // Keep the outer button transparent so mobile.css's 44px touch target
    // wraps a crisp 32px visual chip vertically centered in the 48px header.
    "& .mobile-browse-chip": {
      display: "inline-flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.sm),
      height: CONTROL.height.lg - 4,
      padding: `0 ${getSpacingPx(SPACING.md)}`,
      borderRadius: BORDER_RADIUS.md,
      border: `1px solid ${theme.vars.palette.divider}`,
      backgroundColor: theme.vars.palette.c_overlay_subtle,
      color: theme.vars.palette.text.primary,
      ...TYPOGRAPHY.sans.label,
      lineHeight: 1,
      whiteSpace: "nowrap",
      transition: `${MOTION.background}, ${MOTION.border}`,
      ...reducedMotion({ transition: MOTION.none }),
      "& svg": {
        fontSize: ICON_SIZE.sm,
        "--nt-icon-size": `${ICON_SIZE.sm}px`,
        color: theme.vars.palette.text.secondary,
        flexShrink: 0
      }
    },
    "&:hover .mobile-browse-chip": {
      backgroundColor: theme.vars.palette.c_overlay,
      borderColor: theme.vars.palette.c_overlay_strong
    },
    "&.active .mobile-browse-chip": {
      backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.22)`,
      borderColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.45)`,
      "& svg": {
        color: theme.vars.palette.primary.light
      }
    },
    "&:focus-visible": {
      outline: "none",
      "& .mobile-browse-chip": focusRing(theme)
    }
  });

/**
 * The Browse trigger at the leading edge of the mobile top bar. Opens the
 * unified mobile Browse sheet (project switcher, current project destinations,
 * and More) and stays keyboard-focusable.
 */
const MobileRailLauncher: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const isVisible = usePanelStore((state) => state.panel.isVisible);
  const setVisibility = usePanelStore((state) => state.setVisibility);
  const buttonCss = useMemo(() => browseButtonStyles(theme), [theme]);

  const toggle = useCallback(
    () => setVisibility(!isVisible),
    [setVisibility, isVisible]
  );

  return (
    <FlexRow
      align="center"
      className="mobile-rail-launcher"
      sx={{
        WebkitAppRegion: "no-drag",
        flexShrink: 0,
        px: SPACING.xs
      }}
    >
      <button
        type="button"
        css={buttonCss}
        className={`panel-left-mobile-launcher ${isVisible ? "active" : ""}`}
        onClick={toggle}
        aria-expanded={isVisible}
      >
        <span className="mobile-browse-chip">
          <MenuOutlinedIcon aria-hidden="true" />
          <span>{t("i18n-next58.panels.browse", "Browse")}</span>
        </span>
      </button>
    </FlexRow>
  );
};

MobileRailLauncher.displayName = "MobileRailLauncher";

export default MobileRailLauncher;
