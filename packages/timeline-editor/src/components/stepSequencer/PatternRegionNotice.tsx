/**
 * The Piano Roll and Step Editor tabs on a pattern region (SQ27, D86): the
 * notes are derived from the pattern, so these views draw the expanded notes
 * read-only and dimmed, with the conversion as the way to edit them.
 */

import React, { memo, useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { expandPatternClip, msToTicks, resolveTempo } from "@nodetool-ai/timeline";

import { AlertBanner, Box, Caption, EditorButton, FlexColumn, FlexRow, ScrollArea, SPACING } from "@nodetool-ai/ui";
import { useTimelineStore } from "../../stores/TimelineInstance.js";
import { findClipById } from "../../stores/clipLookup.js";
import { PianoRollKeyboard } from "../pianoRoll/PianoRollKeyboard.js";
import { makeRowSet, pitchName, type PianoRollGeometry } from "../pianoRoll/pianoRollGeometry.js";
import { useStepPatternOps } from "./useStepPatternOps.js";
import "../../styles/midiStep.css";

/** One pitch row, tall enough for the key name the editable Piano Roll draws. */
const ROW_HEIGHT_PX = 18;

interface Props {
  clipId: string;
  /** The tab the read-only notes stand in for. */
  view?: "pianoRoll" | "stepEditor";
}

export const PatternRegionNotice: React.FC<Props> = memo(({ clipId, view = "pianoRoll" }) => {
  const { t } = useTranslation();
  const ops = useStepPatternOps();
  const [error, setError] = useState<string | null>(null);
  const clip = useTimelineStore((s) => findClipById(s.clips, clipId));
  const tracks = useTimelineStore((s) => s.tracks);
  const tempo = useTimelineStore((s) => s.tempo);

  const expanded = useMemo(() => {
    if (!clip?.pattern) return null;
    const notes = expandPatternClip(clip, { tracks, tempo })?.notes ?? [];
    const totalTicks = Math.max(1, msToTicks(clip.durationMs, resolveTempo({ tempo }).bpm));
    const pitches = notes.map((n) => n.pitch);
    const high = pitches.length > 0 ? Math.max(...pitches) : 60;
    // The Piano Roll's Collapse Mode: one named row per pitch the pattern plays.
    const rowSet = makeRowSet([...new Set(pitches)].sort((a, b) => b - a));
    const geometry: PianoRollGeometry = { pxPerTick: 1, scrollTick: 0, rowHeightPx: ROW_HEIGHT_PX, topPitch: high, rows: rowSet, topRow: 0 };
    return { notes, totalTicks, rowSet, geometry };
  }, [clip, tracks, tempo]);

  const convert = () => {
    ops.run([{ op: "convert_pattern_to_midi", clipIds: [clipId] }]).then(
      () => setError(null),
      (err: unknown) => setError(err instanceof Error ? err.message : String(err))
    );
  };

  const notesLayer = (
    <Box className="nt-timeline-pattern-readonly-notes">
      {expanded?.notes.map((note) => {
        const left = (note.startTick / expanded.totalTicks) * 100;
        const width = Math.max(0.4, (note.durationTick / expanded.totalTicks) * 100);
        const noteStyle: CSSProperties =
          view === "pianoRoll"
            ? {
                left: `${left}%`,
                width: `${width}%`,
                top: (expanded.rowSet.index.get(note.pitch) ?? 0) * ROW_HEIGHT_PX,
                height: ROW_HEIGHT_PX
              }
            : {
                left: `${left}%`,
                width: `max(2px, ${width / 3}%)`,
                height: `${(note.velocity / 127) * 100}%`
              };
        return (
          <Box
            key={note.id}
            data-testid="pattern-readonly-note"
            data-view={view}
            className="nt-timeline-pattern-readonly-note"
            style={noteStyle}
          />
        );
      })}
    </Box>
  );

  return (
    <FlexColumn fullWidth gap={SPACING.sm} className="nt-timeline-pattern-notice" data-testid="pattern-region-notice">
      {error && (
        <AlertBanner severity="error" compact data-testid="pattern-region-notice-error">
          {error}
        </AlertBanner>
      )}
      <FlexRow fullWidth align="center" justify="space-between" gap={SPACING.md}>
        <Caption color="muted">{t("stepSequencer.patternNotice")}</Caption>
        <EditorButton variant="outlined" onClick={convert}>
          {t("stepSequencer.convertToMidi")}
        </EditorButton>
      </FlexRow>
      <Box
        role="img"
        aria-label={t("stepSequencer.readOnlyNotes")}
        aria-readonly="true"
        data-testid="pattern-readonly-view"
        data-view={view}
        className="nt-timeline-pattern-readonly"
      >
        {view === "pianoRoll" && expanded ? (
          <ScrollArea className="nt-timeline-pattern-readonly-scroll">
            <FlexRow
              className="nt-timeline-pattern-readonly-row"
              style={{ height: expanded.rowSet.pitches.length * ROW_HEIGHT_PX }}
            >
              <Box
                data-testid="pattern-readonly-keyboard"
                data-pitches={expanded.rowSet.pitches.map(pitchName).join(",")}
                className="nt-timeline-pattern-readonly-keyboard"
              >
                <PianoRollKeyboard geometry={expanded.geometry} heightPx={expanded.rowSet.pitches.length * ROW_HEIGHT_PX} instrument={undefined} />
              </Box>
              {notesLayer}
            </FlexRow>
          </ScrollArea>
        ) : (
          notesLayer
        )}
      </Box>
    </FlexColumn>
  );
});
PatternRegionNotice.displayName = "PatternRegionNotice";
