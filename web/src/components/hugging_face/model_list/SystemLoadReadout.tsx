import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Caption } from "../../ui_primitives";
import { useSystemStatsStore } from "../../../stores/systemStatsHandler";
import "./SystemLoadReadout.css";

/**
 * This computer's processor and memory load, beside the local models it
 * explains. It sat in the status bar on every screen, where nobody running
 * cloud models could act on it (UX study 26, study-26-I1).
 */
const SystemLoadReadout: React.FC = () => {
  const { t } = useTranslation();
  const stats = useSystemStatsStore((state) => state.stats);
  if (!stats) {
    return null;
  }
  const memory =
    stats.memory_used_gb !== undefined
      ? `${stats.memory_used_gb.toFixed(1)} GB`
      : `${Math.round(stats.memory_percent)}%`;
  return (
    <Caption
      color="muted"
      className="system-load-readout nt-web-system-load-readout-06729b-sx-1"
     
    >
      {t("i18n-next29.page.systemLoad", {
        cpu: Math.round(stats.cpu_percent),
        memory
      })}
    </Caption>
  );
};

export default memo(SystemLoadReadout);
