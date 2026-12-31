import { useMemo } from "react";
import type { TimelineClip } from "@nodetool-ai/timeline";
import { readSectionContent } from "@nodetool-ai/timeline/ops";

import { useTimelineOp, type ApplyTimelineOp } from "../../operations.js";
import {
  useTimelineInstance,
  type TimelineInstance
} from "../../stores/TimelineInstance.js";

export interface SectionRange {
  fromMs: number;
  toMs: number;
}

export function useSectionActions(): ReturnType<typeof createSectionActions> {
  const timeline = useTimelineInstance();
  const apply = useTimelineOp();
  return useMemo(
    () => createSectionActions(timeline, apply),
    [timeline, apply]
  );
}

/** One clipboard per editor. Both the toolbar and the agent apply the same ops. */
export function createSectionActions(
  instance: TimelineInstance,
  apply: ApplyTimelineOp
) {
  const { doc, ui, playback, section } = instance;
  const hasSectionClipboard = (): boolean => section.clipboard !== null;

  function requireSequence(): string {
    const { sequenceId } = doc.getState();
    if (!sequenceId) {
      throw new Error("No timeline sequence is open.");
    }
    return sequenceId;
  }

  function selectIfCurrent(
    sequenceId: string,
    range: SectionRange | null
  ): void {
    if (doc.getState().sequenceId === sequenceId) {
      ui.getState().setSectionRange(range);
    }
  }

  async function insertSilenceInRange({
    fromMs,
    toMs
  }: SectionRange): Promise<void> {
    requireSequence();
    await apply({ op: "insert_time", atMs: fromMs, ms: toMs - fromMs });
  }

  async function deleteRange({ fromMs, toMs }: SectionRange): Promise<void> {
    const sequenceId = requireSequence();
    await apply({ op: "delete_time", fromMs, toMs });
    selectIfCurrent(sequenceId, null);
  }

  async function duplicateRange({ fromMs, toMs }: SectionRange): Promise<void> {
    const sequenceId = requireSequence();
    await apply({ op: "duplicate_range", fromMs, toMs });
    selectIfCurrent(sequenceId, { fromMs: toMs, toMs: toMs + (toMs - fromMs) });
  }

  // Copy reads even locked tracks. Paste assigns fresh IDs to these copies.
  function copySelection({ fromMs, toMs }: SectionRange): void {
    const state = doc.getState();
    let id = 0;
    section.clipboard = readSectionContent(
      {
        fps: state.fps,
        width: state.width,
        height: state.height,
        tempo: state.tempo,
        tracks: state.tracks,
        clips: state.clips,
        markers: state.markers,
        mediaTracks: state.mediaTracks,
        playheadMs: 0,
        selectedClipIds: []
      },
      { fromMs, toMs },
      (kind) => `scratch_${kind}_${++id}`
    );
  }

  async function copyRange(range: SectionRange): Promise<void> {
    copySelection(range);
  }

  async function cutRange(range: SectionRange): Promise<void> {
    requireSequence();
    copySelection(range);
    await deleteRange(range);
  }

  async function pasteAtPlayhead(
    mode: "insert" | "overwrite" = "insert"
  ): Promise<void> {
    const content = section.clipboard;
    if (!content) {
      throw new Error("Copy a section first.");
    }
    const sequenceId = requireSequence();
    const atMs = playback.getState().getTimeMs();
    await apply({ op: "paste_range", atMs, mode, content });
    selectIfCurrent(sequenceId, {
      fromMs: atMs,
      toMs: atMs + content.lengthMs
    });
  }

  function crossesCut(clip: TimelineClip, atMs: number): boolean {
    return (
      clip.mediaType !== "group" &&
      atMs > clip.startMs &&
      atMs < clip.startMs + clip.durationMs
    );
  }

  /** Both cuts share a store write and an undo step. */
  async function splitAtRangeEdges({
    fromMs,
    toMs
  }: SectionRange): Promise<void> {
    requireSequence();
    doc.getState().splitClipsAtTimes([fromMs, toMs]);
    for (const edge of [fromMs, toMs]) {
      const remaining = doc
        .getState()
        .clips.find((clip) => crossesCut(clip, edge));
      if (remaining) {
        throw new Error(
          `Clip "${remaining.name}" could not be cut at ${edge} ms. It is locked or cannot be split.`
        );
      }
    }
  }

  function setLocatorsFromRange(range: SectionRange): void {
    playback.getState().setRangeIn(range.fromMs);
    playback.getState().setRangeOut(range.toMs);
  }

  return {
    hasSectionClipboard,
    insertSilenceInRange,
    deleteRange,
    duplicateRange,
    copyRange,
    cutRange,
    pasteAtPlayhead,
    splitAtRangeEdges,
    setLocatorsFromRange
  };
}
