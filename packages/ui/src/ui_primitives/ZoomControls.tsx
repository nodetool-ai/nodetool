/**
 * ZoomControls
 *
 * Standardized zoom in / percentage / zoom out / reset control strip styled
 * via `@layer nt.components`.
 */

import React, { useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { RestartAltIcon, ZoomInIcon, ZoomOutIcon } from "../icons.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface ZoomControlsProps {
  /** Current zoom level (1 = 100%) */
  zoom: number;
  /** Callback when zoom changes */
  onZoomChange: (zoom: number) => void;
  /** Minimum zoom level (default: 0.1) */
  minZoom?: number;
  /** Maximum zoom level (default: 5) */
  maxZoom?: number;
  /** Zoom step amount (default: 0.1) */
  step?: number;
  /** Button size */
  buttonSize?: "small" | "medium";
  /** Show zoom percentage value */
  showValue?: boolean;
  /** Show reset button */
  showReset?: boolean;
  /** Default zoom for reset (default: 1) */
  defaultZoom?: number;
  /** Tooltip placement */
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  /** Custom class name */
  className?: string;
}

export const ZoomControls: React.FC<ZoomControlsProps> = memo(({
  zoom,
  onZoomChange,
  minZoom = 0.1,
  maxZoom = 5,
  step = 0.1,
  buttonSize = "small",
  showValue = true,
  showReset = true,
  defaultZoom = 1,
  tooltipPlacement = "top",
  className
}) => {
  const { t } = useTranslation();

  const handleZoomIn = useCallback(() => {
    onZoomChange(Math.min(maxZoom, zoom + step));
  }, [zoom, maxZoom, step, onZoomChange]);

  const handleZoomOut = useCallback(() => {
    onZoomChange(Math.max(minZoom, zoom - step));
  }, [zoom, minZoom, step, onZoomChange]);

  const handleReset = useCallback(() => {
    onZoomChange(defaultZoom);
  }, [defaultZoom, onZoomChange]);

  const zoomPercentage = Math.round(zoom * 100);
  const iconSize = buttonSize === "small" ? "sm" : "md";

  return (
    <div
      className={cn(
        "nt-zoom-controls",
        editorClassNames.nodrag,
        "zoom-controls",
        className
      )}
      role="group"
      aria-label={t("batch2_18.zoom.controls")}
    >
      <Tooltip title={t("batch2_18.zoom.out")} placement={tooltipPlacement} enterDelay={TOOLTIP_ENTER_DELAY}>
        <span className="nt-action-icon-btn-wrap">
          <button
            type="button"
            className={cn(
              "nt-zoom-btn",
              `nt-zoom-btn--size-${buttonSize}`,
              "zoom-button"
            )}
            onClick={handleZoomOut}
            disabled={zoom <= minZoom}
            aria-label={t("batch2_18.zoom.out")}
          >
            <ZoomOutIcon size={iconSize} />
          </button>
        </span>
      </Tooltip>

      {showValue && (
        <span className="nt-zoom-value zoom-value">
          {zoomPercentage}%
        </span>
      )}

      <Tooltip title={t("batch2_18.zoom.in")} placement={tooltipPlacement} enterDelay={TOOLTIP_ENTER_DELAY}>
        <span className="nt-action-icon-btn-wrap">
          <button
            type="button"
            className={cn(
              "nt-zoom-btn",
              `nt-zoom-btn--size-${buttonSize}`,
              "zoom-button"
            )}
            onClick={handleZoomIn}
            disabled={zoom >= maxZoom}
            aria-label={t("batch2_18.zoom.in")}
          >
            <ZoomInIcon size={iconSize} />
          </button>
        </span>
      </Tooltip>

      {showReset && (
        <Tooltip title={t("batch2_18.zoom.reset")} placement={tooltipPlacement} enterDelay={TOOLTIP_ENTER_DELAY}>
          <span className="nt-action-icon-btn-wrap">
            <button
              type="button"
              className={cn(
                "nt-zoom-btn",
                `nt-zoom-btn--size-${buttonSize}`,
                "zoom-button"
              )}
              onClick={handleReset}
              aria-label={t("batch2_18.zoom.reset")}
            >
              <RestartAltIcon size={iconSize} />
            </button>
          </span>
        </Tooltip>
      )}
    </div>
  );
});

ZoomControls.displayName = "ZoomControls";

export default ZoomControls;
