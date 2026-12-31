import React, { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { MenuOutlinedIcon } from "@nodetool-ai/ui/icons";

import { usePanelStore } from "../../stores/PanelStore";
import { FlexRow } from "../ui_primitives";
import "./MobileRailLauncher.css";

/**
 * The Browse trigger at the leading edge of the mobile top bar. Opens the
 * unified mobile Browse sheet (project switcher, current project destinations,
 * and More) and stays keyboard-focusable.
 */
const MobileRailLauncher: React.FC = () => {
  const { t } = useTranslation();
  const isVisible = usePanelStore((state) => state.panel.isVisible);
  const setVisibility = usePanelStore((state) => state.setVisibility);

  const toggle = useCallback(
    () => setVisibility(!isVisible),
    [setVisibility, isVisible]
  );

  return (
    <FlexRow
      align="center"
      className="mobile-rail-launcher nt-web-mobile-rail-launcher-48c449-sx-1"
    >
      <button
        type="button"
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
