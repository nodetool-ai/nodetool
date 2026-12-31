/**
 * SnapGuideOverlay
 *
 * A 2px vertical line at the position a drag or trim gesture is snapped to.
 * Renders in the lanes container so it spans every track, like the
 * rubber-band marquee.
 */

import React, { memo } from "react";
import "../../styles/tracksOverlays.css";

import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";

export const SnapGuideOverlay: React.FC = memo(() => {
  const snapGuideMs = useTimelineUIStore((s) => s.snapGuideMs);
  const msPerPx = useTimelineUIStore((s) => s.msPerPx);

  if (snapGuideMs === null) {
    return null;
  }

  return (
    <div
      className="nt-timeline-snap-guide"
      data-testid="timeline-snap-guide"
      style={{ left: snapGuideMs / msPerPx }}
      aria-hidden="true"
    />
  );
});

SnapGuideOverlay.displayName = "SnapGuideOverlay";
