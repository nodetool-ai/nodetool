import { useTimelineInstance } from "../../stores/TimelineInstance.js";
import "../../styles/tracksOverlays.css";
/**
 * ClipLoopHandle
 *
 * The region-loop grip at the top-right corner of a midi or audio clip (CE3).
 * A drag here extends the clip and repeats its window until the pointer; the
 * plain edge below it still trims. The whole drag is one undo entry.
 *
 * `ClipLoopMarks` draws what a loop looks like on the clip body: the repeats
 * dimmed, with a notch at each repeat boundary.
 */
import React, { memo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { activeLoopMs, loopRepeatOffsets } from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";
import { useTimelineStore } from "../../stores/TimelineStore.js";
import { useTimelineHistoryBatch } from "../../stores/useTimelineHistoryBatch.js";
import { findClipById } from "../../stores/clipLookup.js";
import { LoopIcon } from "@nodetool-ai/ui/icons";
import { ICON_SIZE } from "@nodetool-ai/ui";
import {
  clearGestureFeedback,
  collectSnapCandidates,
  publishGestureFeedback,
  readoutFor,
  snapEdge,
  snapGridSpecFrom
} from "./clipSnap.js";

/** Side of the square corner grip. */
export const LOOP_HANDLE_SIZE_PX = 14;
/** Narrower clips have no room for the grip beside the trim edge. */
export const MIN_LOOP_HANDLE_CLIP_WIDTH_PX = 40;

/** Whether a clip type loops. */
export const canLoopClip = (clip: Pick<TimelineClip, "mediaType">): boolean =>
  clip.mediaType === "midi" || clip.mediaType === "audio";

interface ClipLoopMarksProps {
  clip: TimelineClip;
  msPerPx: number;
}

/** Paler repeats and a notch at each repeat boundary. Nothing for a plain clip. */
export const ClipLoopMarks: React.FC<ClipLoopMarksProps> = memo(
  ({ clip, msPerPx }) => {
    const loopMs = activeLoopMs(clip);
    if (loopMs === undefined || msPerPx <= 0) return null;
    const offsets = loopRepeatOffsets(clip, loopMs).slice(1);
    const firstPx = loopMs / msPerPx;
    return (
      <div className="nt-timeline-loop-marks" data-testid={`clip-loop-marks-${clip.id}`} aria-hidden>
        <div
          className="nt-timeline-loop-dim"
          style={{ left: firstPx }}
          data-testid={`clip-loop-dim-${clip.id}`}
        />
        {offsets.map((offset, i) => {
          return (
            <div
              key={i}
              className="nt-timeline-loop-notch"
              style={{ left: offset / msPerPx }}
              data-loop-notch
            />
          );
        })}
      </div>
    );
  }
);
ClipLoopMarks.displayName = "ClipLoopMarks";

interface ClipLoopHandleProps {
  clip: TimelineClip;
  msPerPx: number;
  interactionLocked: boolean;
}

interface LoopGesture {
  startX: number;
  endMsAtStart: number;
  windowMs: number;
  candidates: number[];
}

export const ClipLoopHandle: React.FC<ClipLoopHandleProps> = memo(
  ({ clip, msPerPx, interactionLocked }) => {
    const { t } = useTranslation();
    const timelineInstance = useTimelineInstance();
    const loopClipToEnd = useTimelineStore((s) => s.loopClipToEnd);
    const history = useTimelineHistoryBatch();
    const gestureRef = useRef<LoopGesture | null>(null);
    const clipId = clip.id;

    const onPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (interactionLocked) return;
        // The grip owns the gesture: neither the trim edge nor the clip drag runs.
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        const state = timelineInstance.doc.getState();
        const fresh = findClipById(state.clips, clipId);
        if (!fresh) return;
        const windowMs = activeLoopMs(fresh) ?? fresh.durationMs;
        // Repeat boundaries snap too, so a drag lands on whole repeats.
        const boundaries: number[] = [];
        for (let k = 1; k <= 256; k += 1) {
          boundaries.push(fresh.startMs + k * windowMs);
        }
        gestureRef.current = {
          startX: e.clientX,
          endMsAtStart: fresh.startMs + fresh.durationMs,
          windowMs,
          candidates: [
            ...collectSnapCandidates(
              state.clips,
              state.durationMs,
              timelineInstance.playback.getState().getTimeMs(),
              new Set([clipId]),
              snapGridSpecFrom(state, timelineInstance.ui.getState())
            ),
            ...boundaries
          ]
        };
        history.begin();
      },
      [
        clipId,
        history,
        interactionLocked,
        timelineInstance.doc,
        timelineInstance.playback,
        timelineInstance.ui
      ]
    );

    const onPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const gesture = gestureRef.current;
        if (!gesture || interactionLocked || e.buttons !== 1) return;
        e.stopPropagation();
        const rawMs =
          gesture.endMsAtStart + (e.clientX - gesture.startX) * msPerPx;
        const snapped =
          e.altKey || !timelineInstance.ui.getState().snapEnabled
            ? { valueMs: rawMs, guideMs: null }
            : snapEdge(rawMs, gesture.candidates, msPerPx);
        loopClipToEnd(clipId, snapped.valueMs, gesture.windowMs);
        history.mark();
        const next = findClipById(timelineInstance.doc.getState().clips, clipId);
        if (next) {
          publishGestureFeedback(
            timelineInstance.ui.getState(),
            next.startMs + next.durationMs === snapped.valueMs
              ? snapped.guideMs
              : null,
            readoutFor(next, "trim-end")
          );
        }
      },
      [
        clipId,
        history,
        interactionLocked,
        loopClipToEnd,
        msPerPx,
        timelineInstance.doc,
        timelineInstance.ui
      ]
    );

    const onPointerEnd = useCallback(() => {
      if (!gestureRef.current) return;
      gestureRef.current = null;
      clearGestureFeedback(timelineInstance.ui.getState());
      history.end();
    }, [history, timelineInstance.ui]);

    return (
      <div
        className="nt-timeline-loop-handle"
        data-locked={interactionLocked ? "true" : undefined}
        data-clip-loop-handle
        data-clip-trim-handle
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        aria-label={t("i18n-next73.clip.loopHandle")}
        title={t("i18n-next73.clip.loopHandle")}
        data-testid={`clip-loop-handle-${clipId}`}
      >
        <LoopIcon aria-hidden sx={{ fontSize: ICON_SIZE.xs - 4 }} />
      </div>
    );
  }
);
ClipLoopHandle.displayName = "ClipLoopHandle";
