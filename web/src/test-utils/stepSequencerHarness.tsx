/**
 * Step Sequencer test harness: mounts the clip-editor panel against a real
 * timeline store with one MIDI clip holding a step pattern. Geometry: steps
 * are 40 px wide with 6 px after every fourth step, rows are 60 px tall with
 * 3 px cell insets, and jsdom puts every strip at (0, 0).
 */

import React from "react";
import { act, render } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import {
  DEFAULT_MIDI_INSTRUMENT,
  makeTrack,
  normalizePattern
} from "@nodetool-ai/timeline";
import type {
  StepPattern,
  StepRow,
  TimelineClip,
  TimelineTrack
} from "@nodetool-ai/timeline";

import mockTheme from "../__mocks__/themeMock";
import {
  TimelineProvider,
  createTimelineInstance,
  type TimelineInstance
} from "../editor_host/timeline/TimelineInstance";
import { timelineTemporalOf } from "../editor_host/timeline/TimelineStore";
import { PianoRollPanel } from "../editor_host/timeline/components/pianoRoll/PianoRollPanel";

export const CLIP_ID = "clip-pattern";

export type RowSeed = Partial<StepRow> & Pick<StepRow, "id" | "assignment">;

/** Client x for the middle of a step cell. */
export const x = (step: number): number =>
  step * 40 + Math.floor(step / 4) * 6 + 20;

/** Client y for a value fraction inside a 60 px row. */
export const y = (fraction: number): number => 3 + (1 - fraction) * 54;

/** Put one MIDI track and one pattern clip into the instance and open its editor. */
export function seed(
  instance: TimelineInstance,
  rows: RowSeed[],
  extra: Partial<StepPattern> = {},
  instrument: TimelineTrack["instrument"] = DEFAULT_MIDI_INSTRUMENT
): void {
  const track = makeTrack({ type: "midi", name: "Drums", instrument });
  const clip: TimelineClip = {
    id: CLIP_ID,
    trackId: track.id,
    name: "Beat",
    startMs: 0,
    durationMs: 2000,
    inPointMs: 0,
    mediaType: "midi",
    sourceType: "imported",
    status: "generated",
    locked: false,
    versions: [],
    pattern: normalizePattern({
      lengthSteps: 16,
      rows: rows as StepRow[],
      ...extra
    })
  };
  act(() => {
    instance.doc.setState({ tracks: [track], clips: [clip] });
    instance.ui.getState().openPianoRoll(CLIP_ID);
  });
}

/** Render the panel, then seed it. */
export function setup(
  rows: RowSeed[] = [{ id: "kick", assignment: { type: "note", pitch: 36 } }],
  extra: Partial<StepPattern> = {},
  instrument: TimelineTrack["instrument"] = DEFAULT_MIDI_INSTRUMENT
): TimelineInstance {
  const instance = createTimelineInstance();
  render(
    <ThemeProvider theme={mockTheme}>
      <TimelineProvider instance={instance}>
        <PianoRollPanel />
      </TimelineProvider>
    </ThemeProvider>
  );
  seed(instance, rows, extra, instrument);
  return instance;
}

export const patternOf = (i: TimelineInstance): StepPattern =>
  i.doc.getState().clips.find((c) => c.id === CLIP_ID)!.pattern!;

export const rowOf = (i: TimelineInstance, rowId = "kick"): StepRow =>
  patternOf(i).rows.find((r) => r.id === rowId)!;

export const stepsOf = (i: TimelineInstance, rowId = "kick") =>
  rowOf(i, rowId).steps;

export const undoDepth = (i: TimelineInstance): number =>
  timelineTemporalOf(i.doc).pastStates.length;
