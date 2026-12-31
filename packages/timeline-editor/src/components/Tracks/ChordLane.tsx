/**
 * ChordLane — the row of a `chord` track in the tracks region. A chord track
 * holds chord regions instead of clips; the regions and their editing live in
 * `daw/harmony/ChordLaneBody`.
 */

import React, { memo } from "react";
import "../../styles/tracksOverlays.css";
import type { TimelineTrack } from "@nodetool-ai/timeline";

import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";
import { useTimelineLayoutStore } from "../../stores/TimelineLayoutStore.js";
import { ChordLaneBody } from "../daw/harmony/ChordLaneBody.js";
import { trackRowHeightPx } from "./trackHeight.js";

interface ChordLaneProps {
  track: TimelineTrack;
}

export const ChordLane: React.FC<ChordLaneProps> = memo(({ track }) => {
  const msPerPx = useTimelineUIStore((s) => s.msPerPx);
  const verticalZoom = useTimelineUIStore((s) => s.verticalZoom);
  const dawMode = useTimelineLayoutStore((s) => s.dawMode);
  const heightPx = trackRowHeightPx(track, dawMode) * verticalZoom;
  return (
    <div
      className="nt-timeline-chord-lane"
      data-hidden={!track.visible ? "true" : undefined}
      style={{ height: heightPx }}
      data-testid={`chord-lane-${track.id}`}
      data-track-lane-id={track.id}
    >
      <ChordLaneBody track={track} msPerPx={msPerPx} />
    </div>
  );
});

ChordLane.displayName = "ChordLane";
