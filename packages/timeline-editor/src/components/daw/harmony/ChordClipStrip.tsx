/**
 * The chord strip along the bottom edge of a MIDI clip that follows the chord
 * track in the music view: one cell per chord under the clip, in a darker
 * shade of the chord's colour. A clip that does not follow chords has none.
 */

import React, { memo, useMemo } from "react";
import "../../../styles/dawWorkspace.css";
import { chordName, chordTrackFor, resolveTempo, type TimelineClip } from "@nodetool-ai/timeline";

import { useTimelineLayoutStore } from "../../../stores/TimelineLayoutStore.js";
import { useTimelineStore } from "../../../stores/TimelineStore.js";
import { useTimelineUIStore } from "../../../stores/TimelineUIStore.js";
import { Text } from "@nodetool-ai/ui";
import { chordColor } from "./chordGrid.js";
import { chordStripCells, followsChordTrack } from "./chordRows.js";

/** Height of the strip. */
export const CHORD_STRIP_PX = 14;

export interface ChordClipStripProps {
  clip: Pick<TimelineClip, "mediaType" | "startMs" | "durationMs" | "harmony">;
}

export const ChordClipStrip = memo(function ChordClipStrip({ clip }: ChordClipStripProps): React.JSX.Element | null {
  const dawMode = useTimelineLayoutStore((s) => s.dawMode);
  const follows = clip.mediaType === "midi" && followsChordTrack(clip.harmony);
  const tracks = useTimelineStore((s) => s.tracks);
  const tempoState = useTimelineStore((s) => s.tempo);
  const msPerPx = useTimelineUIStore((s) => s.msPerPx);
  const chords = useMemo(
    () => (dawMode && follows ? (chordTrackFor(clip.harmony, tracks)?.chords ?? []) : []),
    [dawMode, follows, clip.harmony, tracks]
  );
  const cells = useMemo(
    () => chordStripCells(chords, clip, resolveTempo({ tempo: tempoState }), msPerPx),
    [chords, clip, tempoState, msPerPx]
  );
  if (!dawMode || !follows || cells.length === 0) {
    return null;
  }
  return (
    <div
      aria-hidden
      data-testid="chord-clip-strip"
      className="nt-timeline-chord-strip"
      style={{ height: CHORD_STRIP_PX }}
    >
      {cells.map((cell) => (
        <div
          key={cell.id}
          className="nt-timeline-chord-strip-cell"
          style={{ left: cell.leftPx, width: Math.max(1, cell.widthPx - 1), backgroundColor: chordColor(cell.chord.root, "strip") }}
        >
          {cell.widthPx > 18 && (
            <Text size="smaller" color="inherit" truncate>
              {chordName(cell.chord)}
            </Text>
          )}
        </div>
      ))}
    </div>
  );
});
