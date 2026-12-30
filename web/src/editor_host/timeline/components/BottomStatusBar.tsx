/**
 * BottomStatusBar — Timeline Editor bottom status bar.
 *
 * Contains: local/cloud indicator, generating count, failed count, the
 * sequence's list-price cost estimate, and a zoom slider.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { FlexRow, Caption, StatusBar, ZoomControls, StatusIndicator, StatusDot } from "../../../components/ui_primitives";
import type { StatusType } from "../../../components/ui_primitives";
import CostEstimateLine, {
  type CostLineDetail
} from "../../../components/costs/CostEstimateLine";
import { CloudIcon, ComputerIcon } from "@nodetool-ai/ui/icons";
import "./BottomStatusBar.css";

interface BottomStatusBarProps {
  /** Whether the session is local or cloud */
  mode?: "local" | "cloud";
  /** Number of clips currently generating */
  generatingCount?: number;
  /** Number of failed generations */
  failedCount?: number;
  /**
   * List price of generating every clip in the sequence. Omitted (or null)
   * when nothing in the sequence can be priced.
   */
  costEstimate?: CostLineDetail | null;
  /** Current zoom level (1 = 100%) */
  zoom?: number;
  /** Callback when zoom changes */
  onZoomChange?: (zoom: number) => void;
  /**
   * Optional control rendered at the start of the bar. The phone layout puts
   * the panel-sheet toggle here, where a thumb reaches it and it can't collide
   * with the zoom controls on the right.
   */
  actionSlot?: React.ReactNode;
  /**
   * Optional readout rendered left of the zoom controls — the editor puts the
   * playhead position here, in the units the ruler is counting.
   */
  readoutSlot?: React.ReactNode;
}

const noop = () => {};

export const BottomStatusBar: React.FC<BottomStatusBarProps> = memo(
  ({
    mode = "local",
    generatingCount = 0,
    failedCount = 0,
    costEstimate = null,
    zoom = 1,
    onZoomChange,
    actionSlot,
    readoutSlot
  }) => {
    const { t } = useTranslation();
    const theme = useTheme();

    const modeStatus: StatusType = mode === "cloud" ? "success" : "info";
    const modeLabel = t(mode === "cloud" ? "timeline.status.cloud" : "timeline.status.local");
    const ModeIcon = mode === "cloud" ? CloudIcon : ComputerIcon;

    return (
      <StatusBar className="nt-web-bottom-status-bar-999894-sx-1">
        {/* Left: panel toggle + local/cloud + counts */}
        <FlexRow gap={2} align="center" className="nt-web-bottom-status-bar-999894-sx-2">
          {actionSlot}

          <FlexRow gap={1} align="center">
            <ModeIcon
              sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-bottom-status-bar-999894-sx-3"
              aria-hidden={true}
            />
            <StatusIndicator status={modeStatus} label={modeLabel} size="small" />
          </FlexRow>

          {generatingCount > 0 && (
            <FlexRow gap={0.5} align="center">
              <StatusDot tone="primary" />
              <Caption>{t("timeline.status.generating", { count: generatingCount })}</Caption>
            </FlexRow>
          )}

          {failedCount > 0 && (
            <StatusIndicator
              status="error"
              size="small"
              label={t("timeline.status.failed", { count: failedCount })}
            />
          )}

          <CostEstimateLine
            estimate={costEstimate}
            title={t("timeline.status.estimatedSequenceCost")}
            ariaPrefix={t("timeline.status.estimatedSequenceCostAria")}
          />
        </FlexRow>

        {/* Right: playhead readout + zoom */}
        <FlexRow gap={2} align="center">
          {readoutSlot}
          <ZoomControls
            zoom={zoom}
            onZoomChange={onZoomChange ?? noop}
            minZoom={0.1}
            maxZoom={5}
            step={0.25}
            showReset
            tooltipPlacement="top"
          />
        </FlexRow>
      </StatusBar>
    );
  }
);

BottomStatusBar.displayName = "BottomStatusBar";

export default BottomStatusBar;
