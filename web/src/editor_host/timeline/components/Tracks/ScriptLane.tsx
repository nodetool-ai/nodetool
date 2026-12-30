/**
 * ScriptLane — a time-aligned transcript lane in the timeline (Descript-style).
 *
 * Sits between the video and audio tracks: each transcript segment renders as a
 * phrase chip positioned by its word times, with "X.Xs" pause chips spanning the
 * silences between phrases. Shares the tracks' time axis (`msPerPx`) and native
 * horizontal scroll, so it stays aligned with the clips above and the waveform
 * below. Clicking a chip seeks the playhead and selects the chip's clip
 * (bidirectional with the tracks + the side panel); the word under the playhead
 * highlights during playback. Read/navigate only — editing stays in the panel.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { GraphicEqIcon } from "@nodetool-ai/ui/icons";
import { useShallow } from "zustand/react/shallow";

import { useTimelineStore } from "../../TimelineStore";
import { useTimelineUIStore } from "../../TimelineUIStore";
import { useTimelinePlaybackStoreApi } from "../../TimelinePlaybackStore";
import {
  buildTranscriptDoc,
  isTranscriptClip,
  type TranscriptSegment
} from "@nodetool-ai/timeline/transcript";
import { useTimelineCrossEditor } from "../../timelineCrossEditorContext";
import type { TimelineClip } from "@nodetool-ai/timeline";
import { trackHeaderWidthCss } from "@nodetool-ai/timeline-editor/tracks";
import "./ScriptLane.css";

export const SCRIPT_LANE_HEIGHT_PX = 46;

/** Minimum silence (ms) between phrases that earns a visible pause chip. */
const PAUSE_MIN_MS = 350;

export const ScriptLaneHeader: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div
      className="nt-script-lane-header"
      style={{ "--nt-script-lane-header-width": trackHeaderWidthCss } as React.CSSProperties}
      aria-label={t("i18n-next73.scriptLane.label")}
    >
      <GraphicEqIcon />
      {t("i18n-next73.scriptLane.title")}
    </div>
  );
};

/** A time span with a stable identity, sorted ascending and non-overlapping. */
interface TimedKey {
  key: string;
  startMs: number;
  endMs: number;
}

/** Binary-search the entry spanning `timeMs` (`start <= timeMs < end`), or null. */
function findActiveRange<T extends TimedKey>(ranges: T[], timeMs: number): T | null {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (timeMs < r.startMs) hi = mid - 1;
    else if (timeMs >= r.endMs) lo = mid + 1;
    else return r;
  }
  return null;
}

/** Precomputed per-segment render inputs (F5c: avoids recomputing `title` per render). */
interface ScriptChipView {
  segment: TranscriptSegment;
  gapMs: number;
  prevEndMs: number | undefined;
  title: string;
  /** The linked script line's text when it no longer matches the take. */
  staleText?: string;
}

interface PhraseChipProps {
  view: ScriptChipView;
  msPerPx: number;
  isSelected: boolean;
  onSelect: (segment: TranscriptSegment) => void;
  registerChipEl: (id: string, el: HTMLButtonElement | null) => void;
  registerWordEl: (key: string, el: HTMLElement | null) => void;
}

/**
 * One phrase chip (plus its leading pause chip, if any). Memoized on the
 * segment's own identity so an edit to one paragraph doesn't re-render every
 * other chip — segments keep their identity across unrelated store publishes
 * (`buildTranscriptDoc` is cached; `ScriptLane` only recomputes it when the
 * transcript-relevant clip subset actually changes).
 */
const PhraseChip: React.FC<PhraseChipProps> = memo(function PhraseChip({
  view,
  msPerPx,
  isSelected,
  onSelect,
  registerChipEl,
  registerWordEl
}) {
  const { segment: seg, gapMs, prevEndMs, title } = view;
  const left = seg.startMs / msPerPx;
  const width = Math.max(10, (seg.endMs - seg.startMs) / msPerPx);

  return (
    <React.Fragment>
      {gapMs >= PAUSE_MIN_MS && prevEndMs !== undefined && (
        <div
          className="nt-script-lane-pause-chip"
          style={{
            left: prevEndMs / msPerPx,
            width: gapMs / msPerPx
          }}
        >
          {(gapMs / 1000).toFixed(1)}s
        </div>
      )}
      <button
        ref={(el) => registerChipEl(seg.id, el)}
        type="button"
        style={{ left, width }}
        className={[
          "nt-script-lane-phrase-chip",
          isSelected ? "is-selected" : "",
          seg.isDraft ? "is-draft" : "",
          view.staleText !== undefined ? "is-stale" : ""
        ]
          .filter(Boolean)
          .join(" ")}
        title={title}
        data-testid="script-chip"
        data-segment={seg.id}
        onClick={() => onSelect(seg)}
      >
        <span className="phrase-text">
          {view.staleText !== undefined
            ? view.staleText || "…"
            : seg.isDraft
            ? seg.draftText || "…"
            : seg.tokens.map((t, ti) => (
                <React.Fragment key={t.wordIndex}>
                  {ti > 0 ? " " : ""}
                  <span
                    ref={(el) => registerWordEl(`${seg.id}:${ti}`, el)}
                    data-start={t.startMs}
                    data-end={t.endMs}
                  >
                    {t.text}
                  </span>
                </React.Fragment>
              ))}
        </span>
      </button>
    </React.Fragment>
  );
});

/**
 * Clip id → the linked script line's current text, for each voiceover clip
 * whose line was edited after its take was voiced.
 */
function useStaleLineTexts(clips: TimelineClip[]): ReadonlyMap<string, string> {
  // The editor keeps the linked script loaded (`useLinkedScriptSync`), so the
  // store is enough here.
  const sequenceId = useTimelineStore((s) => s.sequenceId);
  const { useScriptStore } = useTimelineCrossEditor();
  const script = useScriptStore((s) =>
    sequenceId
      ? Object.values(s.scripts).find((candidate) => candidate.timelineId === sequenceId)
      : undefined
  );
  return useMemo(() => {
    const stale = new Map<string, string>();
    if (!script) return stale;
    const lines = new Map(
      script.sections.flatMap((section) => section.lines).map((line) => [line.id, line])
    );
    for (const clip of clips) {
      if (clip.scriptId !== script.id || !clip.scriptLineId) continue;
      const line = lines.get(clip.scriptLineId);
      const take = line?.takes.find((t) => t.id === line.currentTakeId);
      if (line && take && take.textSnapshot !== line.text) {
        stale.set(clip.id, line.text);
      }
    }
    return stale;
  }, [clips, script]);
}

export const ScriptLane: React.FC = () => {
  // Only the transcript/caption-bearing subset — untouched clips (B-roll,
  // music) keep their identity across store publishes, so `useShallow`
  // returns the SAME array reference for those publishes and the `segments`
  // memo below skips recomputing entirely for a B-roll drag.
  const clips = useTimelineStore(useShallow((s) => s.clips.filter(isTranscriptClip)));
  const msPerPx = useTimelineUIStore((s) => s.msPerPx);
  const selectedClipIds = useTimelineUIStore((s) => s.selectedClipIds);
  const setSelection = useTimelineUIStore((s) => s.setSelection);
  const playbackApi = useTimelinePlaybackStoreApi();
  const staleTexts = useStaleLineTexts(clips);

  // Chip view models plus the two sorted lookup tables the highlight effect
  // binary-searches — all derived from `segments` in one pass so `title` and
  // the ranges never redo the `buildTranscriptDoc` walk.
  const { chipViews, segmentRanges, wordRanges } = useMemo(() => {
    const segments = buildTranscriptDoc(clips).segments;
    const chipViews: ScriptChipView[] = [];
    const segmentRanges: TimedKey[] = [];
    const wordRanges: TimedKey[] = [];

    segments.forEach((seg, i) => {
      const prev = segments[i - 1];
      const gapMs = prev ? seg.startMs - prev.endMs : 0;
      const staleText = seg.clipIds
        .map((id) => staleTexts.get(id))
        .find((text) => text !== undefined);
      const title =
        staleText ??
        (seg.isDraft ? seg.draftText : seg.tokens.map((t) => t.text).join(" "));
      chipViews.push({ segment: seg, gapMs, prevEndMs: prev?.endMs, title, staleText });
      segmentRanges.push({ key: seg.id, startMs: seg.startMs, endMs: seg.endMs });
      seg.tokens.forEach((t, ti) => {
        wordRanges.push({ key: `${seg.id}:${ti}`, startMs: t.startMs, endMs: t.endMs });
      });
    });

    return { chipViews, segmentRanges, wordRanges };
  }, [clips, staleTexts]);

  // DOM refs for the imperative highlight — populated by the chips' callback
  // refs, so applying the highlight is a Map lookup, never a DOM query.
  const chipElsRef = useRef(new Map<string, HTMLButtonElement>());
  const wordElsRef = useRef(new Map<string, HTMLElement>());
  const registerChipEl = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) chipElsRef.current.set(id, el);
    else chipElsRef.current.delete(id);
  }, []);
  const registerWordEl = useCallback((key: string, el: HTMLElement | null) => {
    if (el) wordElsRef.current.set(key, el);
    else wordElsRef.current.delete(key);
  }, []);

  const onSelect = useCallback(
    (segment: TranscriptSegment) => {
      playbackApi.getState().seek(segment.startMs);
      if (segment.clipIds.length > 0) setSelection(segment.clipIds);
    },
    [playbackApi, setSelection]
  );

  // The active word/segment highlight, driven off the transient time channel
  // instead of the reactive `currentTimeMs` (which is frozen during playback
  // — it only updates on discrete seek/scrub/stop — so the old reactive
  // version never lit up while actually playing). Subscribes once per
  // `segmentRanges`/`wordRanges` identity change and toggles classes only when
  // the active id changes, via the ref Maps above (no DOM query per tick).
  useEffect(() => {
    let lastSegmentId: string | null = null;
    let lastWordKey: string | null = null;

    const applyHighlight = (timeMs: number): void => {
      const segId = findActiveRange(segmentRanges, timeMs)?.key ?? null;
      if (segId !== lastSegmentId) {
        if (lastSegmentId) chipElsRef.current.get(lastSegmentId)?.classList.remove("is-active");
        if (segId) chipElsRef.current.get(segId)?.classList.add("is-active");
        lastSegmentId = segId;
      }

      const wordKey = findActiveRange(wordRanges, timeMs)?.key ?? null;
      if (wordKey !== lastWordKey) {
        if (lastWordKey) wordElsRef.current.get(lastWordKey)?.classList.remove("w-active");
        if (wordKey) wordElsRef.current.get(wordKey)?.classList.add("w-active");
        lastWordKey = wordKey;
      }
    };

    applyHighlight(playbackApi.getState().getTimeMs());
    const unsubscribe = playbackApi.getState().subscribeTime(applyHighlight);

    return () => {
      unsubscribe();
      // Strip whatever this effect instance last marked active — otherwise a
      // chip/word highlighted just before segmentRanges/wordRanges changes
      // identity (e.g. transcript edit mid-playback) keeps its stale class,
      // since the next effect instance starts from lastSegmentId/lastWordKey
      // = null and has no memory of what the old instance lit up.
      if (lastSegmentId) chipElsRef.current.get(lastSegmentId)?.classList.remove("is-active");
      if (lastWordKey) wordElsRef.current.get(lastWordKey)?.classList.remove("w-active");
    };
  }, [playbackApi, segmentRanges, wordRanges]);

  return (
    <div className="nt-script-lane" data-testid="script-lane">
      {chipViews.map((view) => (
        <PhraseChip
          key={view.segment.id}
          view={view}
          msPerPx={msPerPx}
          isSelected={view.segment.clipIds.some((id) => selectedClipIds.has(id))}
          onSelect={onSelect}
          registerChipEl={registerChipEl}
          registerWordEl={registerWordEl}
        />
      ))}
    </div>
  );
};
