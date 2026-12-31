/**
 * SectionRangeOverlay
 *
 * The range picked with Shift+drag in the ruler, drawn over every lane. It
 * renders in the lanes container, like the rubber-band marquee.
 */

import React, { memo } from "react";
import "../../styles/tracksOverlays.css";
import { useDrawPalette } from "@nodetool-ai/ui";
import { useTranslation } from "react-i18next";

import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";

export const SectionRangeOverlay: React.FC = memo(() => {
  const palette = useDrawPalette();
  const { t } = useTranslation();
  const range = useTimelineUIStore((s) => s.sectionRange);
  const msPerPx = useTimelineUIStore((s) => s.msPerPx);
  if (!range) {
    return null;
  }
  return (
    <div
      className="nt-timeline-section-range"
      data-testid="timeline-section-range"
      role="img"
      aria-label={t("i18n-next59.rangeMenu.overlay")}
      style={{
        left: range.fromMs / msPerPx,
        width: (range.toMs - range.fromMs) / msPerPx,
        "--nt-timeline-range": palette.timelineRange,
        "--nt-timeline-range-fill": palette.timelineRangeFill
      } as React.CSSProperties}
    />
  );
});

SectionRangeOverlay.displayName = "SectionRangeOverlay";
