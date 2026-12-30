/**
 * SectionRangeOverlay
 *
 * The range picked with Shift+drag in the ruler, drawn over every lane. It
 * renders in the lanes container, like the rubber-band marquee.
 */

import React, { memo } from "react";
import "../../styles/tracksOverlays.css";
import { useTheme } from "@nodetool-ai/ui/legacy";
import { useTranslation } from "react-i18next";

import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";

export const SectionRangeOverlay: React.FC = memo(() => {
  const theme = useTheme();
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
        "--nt-timeline-range": theme.vars.palette.c_timeline_range,
        "--nt-timeline-range-fill": theme.vars.palette.c_timeline_range_fill
      } as React.CSSProperties}
    />
  );
});

SectionRangeOverlay.displayName = "SectionRangeOverlay";
