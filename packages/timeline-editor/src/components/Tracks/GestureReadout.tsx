/**
 * GestureReadout
 *
 * A mono timecode pill showing the live geometry of the clip under a drag or
 * trim gesture:
 *   move       start · duration
 *   trim-start in    · duration
 *   trim-end   duration · end
 *
 * It sits pinned to the top-left corner of the visible lanes viewport. The
 * wrapper is a zero-size sticky box placed first in the lanes container, so
 * it takes no layout space and stays put while the lanes scroll on both axes.
 */

import React, { memo } from "react";
import "../../styles/tracksOverlays.css";

import { useTimelineStore } from "../../stores/TimelineStore.js";
import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";
import type { GestureReadout as GestureReadoutValue } from "../../stores/TimelineUIStore.js";
import { formatTimecode } from "../Inspector/InspectorPrimitives.helpers.js";

/** The two timecodes the pill shows for a gesture kind. */
export function readoutText(
  readout: GestureReadoutValue,
  fps: number
): string {
  const tc = (ms: number) => formatTimecode(ms, fps);
  switch (readout.kind) {
    case "move":
      return `${tc(readout.startMs)} · ${tc(readout.durationMs)}`;
    case "trim-start":
      return `${tc(readout.inPointMs)} · ${tc(readout.durationMs)}`;
    case "trim-end":
      return `${tc(readout.durationMs)} · ${tc(readout.startMs + readout.durationMs)}`;
  }
}

export const GestureReadout: React.FC = memo(() => {
  const readout = useTimelineUIStore((s) => s.gestureReadout);
  const fps = useTimelineStore((s) => s.fps);

  if (!readout) {
    return null;
  }

  return (
    <div className="nt-timeline-gesture-anchor" aria-hidden="true">
      <div className="nt-timeline-gesture-pill" data-testid="timeline-gesture-readout">
        {readoutText(readout, fps)}
      </div>
    </div>
  );
});

GestureReadout.displayName = "GestureReadout";
