import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Tooltip,
  ToolbarIconButton,
  Text,
  FlexRow,
  Box,
  ContextMenu,
  MenuItemPrimitive,
  SPACING
} from "../ui_primitives";
import { useStore, useReactFlow } from "@xyflow/react";
import { CenterFocusStrongIcon, FilterCenterFocusIcon, LabelOutlinedIcon, AddOutlinedIcon as AddIcon, RemoveIcon, MapIcon } from "@nodetool-ai/ui/icons";
import { useMiniMapStore } from "../../stores/MiniMapStore";
import { getShortcutTooltip } from "../../config/shortcuts";
import "./ViewportStatusIndicator.css";

interface ViewportStatusIndicatorProps {
  visible?: boolean;
  showPortLabels?: boolean;
  onTogglePortLabels?: () => void;
}

const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
type ZoomPreset = (typeof ZOOM_PRESETS)[number];

const findZoomPreset = (zoom: number): ZoomPreset | null =>
  ZOOM_PRESETS.find((preset) => Math.abs(preset - zoom) < 0.01) ?? null;

/**
 * The zoom readout is the only part of the indicator that changes on every
 * zoom step, so it holds the per-step store subscription on its own.
 */
const ZoomPercentage = memo(function ZoomPercentage() {
  const zoomPercentage = useStore((s) => Math.round(s.transform[2] * 100));
  return <>{zoomPercentage}%</>;
});

const ViewportStatusIndicator: React.FC<ViewportStatusIndicatorProps> = ({
  visible = true,
  showPortLabels = false,
  onTogglePortLabels
}) => {
  const { t } = useTranslation();
  const miniMapVisible = useMiniMapStore((s) => s.visible);
  const toggleMiniMap = useMiniMapStore((s) => s.toggleVisible);
  const currentPreset = useStore((s) => findZoomPreset(s.transform[2]));
  const { zoomTo, fitView, getNodes, getZoom } = useReactFlow();
  const [zoomMenuAnchor, setZoomMenuAnchor] = useState<HTMLElement | null>(
    null
  );

  const handleFitView = useCallback(() => {
    fitView({ padding: 0.2, duration: 200 });
  }, [fitView]);

  const handleFitSelection = useCallback(() => {
    const selectedNodes = getNodes().filter((node) => node.selected);
    if (selectedNodes.length === 0) {
      fitView({ padding: 0.2, duration: 200 });
      return;
    }
    fitView({ nodes: selectedNodes, padding: 0.2, duration: 200 });
  }, [fitView, getNodes]);

  const handleZoomIn = useCallback(() => {
    zoomTo(Math.min(getZoom() * 1.2, 5), { duration: 100 });
  }, [zoomTo, getZoom]);

  const handleZoomOut = useCallback(() => {
    zoomTo(Math.max(getZoom() / 1.2, 0.1), { duration: 100 });
  }, [zoomTo, getZoom]);

  const handlePresetZoom = useCallback(
    (presetZoom: ZoomPreset) => {
      zoomTo(presetZoom, { duration: 200 });
      setZoomMenuAnchor(null);
    },
    [zoomTo]
  );

  const handleOpenZoomMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      setZoomMenuAnchor(event.currentTarget);
    },
    []
  );

  const handleCloseZoomMenu = useCallback(() => {
    setZoomMenuAnchor(null);
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <>
      <FlexRow
        data-testid="viewport-status-indicator"
        gap={SPACING.micro}
        align="center"
        className="nt-viewport-status-container"
      >
        <ToolbarIconButton
          icon={<RemoveIcon size="sm" />}
          tooltip={getShortcutTooltip("zoomOut")}
          tooltipPlacement="top"
          onClick={handleZoomOut}
          ariaLabel={t("i18n-next32.viewportStatus.zoomOut")}
          size="small"
          className="nt-viewport-status-btn"
        />

        <Tooltip
          title={
            <Box>
              <Box>{getShortcutTooltip("resetZoom")}</Box>
              <Box className="nt-web-viewport-status-indicator-5b7f45-sx-1">
                {t("i18n-next32.viewportStatus.clickForZoomPresets")}
              </Box>
            </Box>
          }
          placement="top"
        >
          <Text
            component="button"
            onClick={handleOpenZoomMenu}
            aria-label={t("i18n-next32.viewportStatus.zoomPresets")}
            data-preset-active={currentPreset !== null ? "true" : undefined}
            className="nt-viewport-status-zoom-label"
          >
            <ZoomPercentage />
          </Text>
        </Tooltip>

        <ToolbarIconButton
          icon={<AddIcon size="sm" />}
          tooltip={getShortcutTooltip("zoomIn")}
          tooltipPlacement="top"
          onClick={handleZoomIn}
          ariaLabel={t("i18n-next32.viewportStatus.zoomIn")}
          size="small"
          className="nt-viewport-status-btn"
        />

        <Box className="nt-web-viewport-status-indicator-5b7f45-sx-2" />

        <ToolbarIconButton
          icon={<CenterFocusStrongIcon size="sm" />}
          tooltip={getShortcutTooltip("fitView")}
          tooltipPlacement="top"
          onClick={handleFitView}
          ariaLabel={t("i18n-next32.viewportStatus.fitView")}
          size="small"
          className="nt-viewport-status-btn"
        />

        <ToolbarIconButton
          icon={<FilterCenterFocusIcon size="sm" />}
          tooltip={t("i18n-next32.viewportStatus.fitSelection")}
          tooltipPlacement="top"
          onClick={handleFitSelection}
          ariaLabel={t("i18n-next32.viewportStatus.fitSelection")}
          size="small"
          className="nt-viewport-status-btn"
        />

        <ToolbarIconButton
          icon={<MapIcon size="sm" />}
          tooltip={t("i18n-cont-panels-12.toolbar.miniMap")}
          tooltipPlacement="top"
          onClick={toggleMiniMap}
          ariaLabel={t("i18n-cont-panels-12.toolbar.miniMap")}
          aria-pressed={miniMapVisible}
          active={miniMapVisible}
          size="small"
          className="nt-viewport-status-btn"
          data-testid="viewport-minimap-toggle"
        />

        {onTogglePortLabels ? (
          <ToolbarIconButton
            icon={<LabelOutlinedIcon size="sm" />}
            tooltip={showPortLabels ? t("i18n-next32.viewportStatus.hidePortLabels") : t("i18n-next32.viewportStatus.showPortLabels")}
            tooltipPlacement="top"
            onClick={onTogglePortLabels}
            ariaLabel={showPortLabels ? t("i18n-next32.viewportStatus.hidePortLabels") : t("i18n-next32.viewportStatus.showPortLabels")}
            aria-pressed={showPortLabels}
            size="small"
            className="nt-viewport-status-btn"
          />
        ) : null}
      </FlexRow>

      <ContextMenu
        open={Boolean(zoomMenuAnchor)}
        anchorEl={zoomMenuAnchor}
        onClose={handleCloseZoomMenu}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        transformOrigin={{ vertical: "bottom", horizontal: "center" }}
        minWidth={120}
      >
        {ZOOM_PRESETS.map((preset) => (
          <MenuItemPrimitive
            key={preset}
            label={`${Math.round(preset * 100)}%`}
            selected={preset === currentPreset}
            onClick={() => handlePresetZoom(preset)}
          />
        ))}
      </ContextMenu>
    </>
  );
};

export default memo(ViewportStatusIndicator);
