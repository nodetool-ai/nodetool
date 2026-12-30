import React, { memo, useState } from "react";
import "../../styles/tracksOverlays.css";
import { useTranslation } from "react-i18next";
import { useTheme } from "@nodetool-ai/ui/legacy";
import type { Theme } from "@nodetool-ai/ui/legacy";
import { AddOutlinedIcon as AddIcon, RemoveIcon, FitScreenIcon, UnfoldMoreIcon } from "@nodetool-ai/ui/icons";

import {
  DEFAULT_MS_PER_PX,
  MAX_MS_PER_PX,
  MAX_VERTICAL_ZOOM,
  MIN_MS_PER_PX,
  MIN_VERTICAL_ZOOM,
  useTimelineUIStore
} from "../../stores/TimelineUIStore.js";
import {
  Caption,
  FlexRow,
  Popover,
  SPACING,
  Slider,
  Tooltip
} from "@nodetool-ai/ui";

const TIME_ZOOM_RANGE = Math.log(MAX_MS_PER_PX / MIN_MS_PER_PX);

/** Layout only: the slider fills the step-button row height. The look is Slider's. */
const sliderLayoutSx = (theme: Theme) => ({
  height: theme.spacing(6),
  padding: 0,
  margin: 0,
  boxSizing: "border-box"
});

interface TimelineZoomControlsProps {
  /** Narrow toolbar: keep the step buttons, drop the slider. */
  compact: boolean;
  /** Fits all content to the viewport (the Shift+Z handler). */
  onZoomToFit?: () => void;
  /** Fold track-height control into the zoom group (T4/T6). */
  showTrackHeight?: boolean;
}

/** Horizontal zoom and optional track-height popover, inline in the timeline toolbar. */
export const TimelineZoomControls: React.FC<TimelineZoomControlsProps> = memo(
  ({ compact, onZoomToFit, showTrackHeight = false }) => {
    const theme = useTheme();
    const { t } = useTranslation();
    const msPerPx = useTimelineUIStore((state) => state.msPerPx);
    const setZoom = useTimelineUIStore((state) => state.setZoom);
    const verticalZoom = useTimelineUIStore((state) => state.verticalZoom);
    const [heightAnchor, setHeightAnchor] = useState<HTMLElement | null>(null);
    const zoomPercent = Math.round((DEFAULT_MS_PER_PX / msPerPx) * 100);
    const heightPercent = `${Math.round(verticalZoom * 100)}%`;

    return (
      <div
        className="nt-timeline-zoom-group"
        role="group"
        aria-label={t("i18n-next59.controls.horizontalZoom")}
      >
        <button
          type="button"
          className="nt-timeline-zoom-step-btn"
          onClick={() => setZoom(msPerPx * 1.25)}
          aria-label={t("i18n-next59.controls.zoomOut")}
          disabled={msPerPx >= MAX_MS_PER_PX}
        >
          <RemoveIcon />
        </button>
        {!compact && (
          <Tooltip title={`${zoomPercent}%`} placement="bottom">
            <Slider
              density="compact"
              sx={{ ...sliderLayoutSx(theme), width: theme.spacing(24) }}
              min={0}
              max={100}
              step={1}
              value={
                (100 * Math.log(MAX_MS_PER_PX / msPerPx)) / TIME_ZOOM_RANGE
              }
              onChange={(_, value) =>
                setZoom(
                  MAX_MS_PER_PX *
                    Math.exp((-Number(value) / 100) * TIME_ZOOM_RANGE)
                )
              }
              aria-label={t("i18n-next59.controls.horizontalZoom")}
              aria-valuetext={`${zoomPercent}%`}
            />
          </Tooltip>
        )}
        <button
          type="button"
          className="nt-timeline-zoom-step-btn"
          onClick={() => setZoom(msPerPx * 0.8)}
          aria-label={t("i18n-next59.controls.zoomIn")}
          disabled={msPerPx <= MIN_MS_PER_PX}
        >
          <AddIcon />
        </button>
        {onZoomToFit && (
          <Tooltip
            title={t("i18n-next59.controls.zoomToFit")}
            shortcut={["Shift", "Z"]}
          >
            <button
              type="button"
              className="nt-timeline-zoom-step-btn"
              onClick={onZoomToFit}
              aria-label={t("i18n-next59.controls.zoomToFit")}
            >
              <FitScreenIcon />
            </button>
          </Tooltip>
        )}
        {showTrackHeight && (
          <>
            <Tooltip
              title={`${t("timelineRedesign.toolbar.trackHeight", {
                defaultValue: "Track height"
              })} (${heightPercent})`}
            >
              <button
                type="button"
                className="nt-timeline-zoom-step-btn"
                onClick={(event) => setHeightAnchor(event.currentTarget)}
                aria-label={t("timelineRedesign.toolbar.trackHeight", {
                  defaultValue: "Track height"
                })}
                aria-haspopup="dialog"
                aria-expanded={Boolean(heightAnchor)}
                data-testid="track-height-button"
              >
                <UnfoldMoreIcon />
              </button>
            </Tooltip>
            <Popover
              open={Boolean(heightAnchor)}
              anchorEl={heightAnchor}
              onClose={() => setHeightAnchor(null)}
              placement="top-right"
              paperSx={{ px: SPACING.md, py: SPACING.sm, minWidth: 180 }}
            >
              <FlexRow align="center" gap={SPACING.sm}>
                <Caption sx={{ whiteSpace: "nowrap" }}>
                  {t("timelineRedesign.toolbar.trackHeight", {
                    defaultValue: "Track height"
                  })}
                </Caption>
                <TrackHeightSlider />
                <Caption sx={{ minWidth: 34, textAlign: "right" }}>
                  {heightPercent}
                </Caption>
              </FlexRow>
            </Popover>
          </>
        )}
      </div>
    );
  }
);

TimelineZoomControls.displayName = "TimelineZoomControls";

/**
 * Track height, in the tracks panel header. Shrinks with the header column, so
 * a narrow column keeps the label and the add button.
 */
export const TrackHeightSlider: React.FC = memo(() => {
  const theme = useTheme();
  const { t } = useTranslation();
  const verticalZoom = useTimelineUIStore((state) => state.verticalZoom);
  const setVerticalZoom = useTimelineUIStore((state) => state.setVerticalZoom);
  const percent = `${Math.round(verticalZoom * 100)}%`;

  return (
    <Tooltip
      title={`${t("i18n-next59.controls.trackHeight")} ${percent}`}
      placement="bottom"
    >
      <Slider
        density="compact"
        sx={{
          ...sliderLayoutSx(theme),
          flex: `0 1 ${theme.spacing(24)}`,
          minWidth: 0,
          marginLeft: "auto"
        }}
        min={MIN_VERTICAL_ZOOM}
        max={MAX_VERTICAL_ZOOM}
        step={0.05}
        value={verticalZoom}
        onChange={(_, value) => setVerticalZoom(Number(value))}
        aria-label={t("i18n-next59.controls.trackHeight")}
        aria-valuetext={percent}
        data-testid="track-height-slider"
      />
    </Tooltip>
  );
});

TrackHeightSlider.displayName = "TrackHeightSlider";
