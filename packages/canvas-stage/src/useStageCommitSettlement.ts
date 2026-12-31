/**
 * Preview settlement lifecycle and 120Hz ref-driven SVG/marquee DOM preview helpers.
 */

import { type Dispatch, type RefObject, type SetStateAction, useCallback, useRef } from "react";
import type { CanvasPoint, StrokePoint } from "@nodetool-ai/canvas-core/gestures";
import { buildSvgPath } from "./geometry.js";
import type { CommitResult, StrokeStyle } from "./types.js";
import {
  IDLE_PREVIEW,
  type PreviewState,
  type StageMutableRefs
} from "./stageGestureTypes.js";

export interface UseStageCommitSettlementOptions {
  readonly refs: StageMutableRefs;
  readonly previewSvgRef: RefObject<SVGSVGElement | null>;
  readonly inkPathRef: RefObject<SVGPathElement | null>;
  readonly arrowLineRef: RefObject<SVGLineElement | null>;
  readonly marqueeRef: RefObject<HTMLDivElement | null>;
  readonly setPreview: Dispatch<SetStateAction<PreviewState>>;
}

export interface UseStageCommitSettlementResult {
  readonly clearRefPreviews: () => void;
  readonly invalidateSettling: () => void;
  readonly settleCommit: (
    token: number,
    invoke: () => CommitResult | Promise<CommitResult> | undefined
  ) => void;
  readonly updateInkSvg: (points: readonly StrokePoint[], style: StrokeStyle) => void;
  readonly updateArrowSvg: (start: CanvasPoint, end: CanvasPoint, style: StrokeStyle) => void;
  readonly updateMarqueeElement: (startClient: CanvasPoint, currentClient: CanvasPoint) => void;
}

export function useStageCommitSettlement(
  options: UseStageCommitSettlementOptions
): UseStageCommitSettlementResult {
  const { refs, previewSvgRef, inkPathRef, arrowLineRef, marqueeRef, setPreview } = options;
  const settlingTokenRef = useRef<number | null>(null);

  const clearRefPreviews = useCallback(() => {
    if (inkPathRef.current) {
      inkPathRef.current.setAttribute("d", "");
      inkPathRef.current.style.display = "none";
    }
    if (arrowLineRef.current) {
      arrowLineRef.current.style.display = "none";
    }
    if (marqueeRef.current) {
      marqueeRef.current.style.display = "none";
    }
  }, [arrowLineRef, inkPathRef, marqueeRef]);

  const invalidateSettling = useCallback(() => {
    if (settlingTokenRef.current !== null) {
      refs.gestureTokenRef.current += 1;
      settlingTokenRef.current = null;
      setPreview(IDLE_PREVIEW);
      clearRefPreviews();
    }
  }, [clearRefPreviews, refs, setPreview]);

  const settleCommit = useCallback(
    (
      token: number,
      invoke: () => CommitResult | Promise<CommitResult> | undefined
    ) => {
      settlingTokenRef.current = token;
      const cleanup = () => {
        if (refs.mountedRef.current && settlingTokenRef.current === token) {
          settlingTokenRef.current = null;
          setPreview(IDLE_PREVIEW);
          clearRefPreviews();
        }
      };
      let isAsync = false;
      try {
        const res = invoke();
        if (res && typeof (res as PromiseLike<CommitResult>).then === "function") {
          isAsync = true;
          void (res as PromiseLike<CommitResult>).then(
            () => {
              cleanup();
            },
            (error) => {
              try {
                if (refs.mountedRef.current) {
                  refs.portRef.current.onCommitError?.(error);
                }
              } finally {
                cleanup();
              }
            }
          );
        }
      } catch (error) {
        if (refs.mountedRef.current) {
          refs.portRef.current.onCommitError?.(error);
        }
      } finally {
        if (!isAsync) {
          cleanup();
        }
      }
    },
    [clearRefPreviews, refs, setPreview]
  );

  const updateInkSvg = useCallback(
    (points: readonly StrokePoint[], style: StrokeStyle) => {
      const svg = previewSvgRef.current;
      const path = inkPathRef.current;
      if (!svg || !path) {
        return;
      }
      svg.style.color = style.color;
      path.setAttribute("d", buildSvgPath(points));
      path.setAttribute("stroke-width", String(style.width));
      if (style.dashArray) {
        path.setAttribute("stroke-dasharray", style.dashArray);
      } else {
        path.removeAttribute("stroke-dasharray");
      }
      path.style.display = "";
    },
    [inkPathRef, previewSvgRef]
  );

  const updateArrowSvg = useCallback(
    (start: CanvasPoint, end: CanvasPoint, style: StrokeStyle) => {
      const svg = previewSvgRef.current;
      const line = arrowLineRef.current;
      if (!svg || !line) {
        return;
      }
      svg.style.color = style.color;
      line.setAttribute("x1", String(start.x));
      line.setAttribute("y1", String(start.y));
      line.setAttribute("x2", String(end.x));
      line.setAttribute("y2", String(end.y));
      line.setAttribute("stroke-width", String(style.width));
      if (style.dashArray) {
        line.setAttribute("stroke-dasharray", style.dashArray);
      } else {
        line.removeAttribute("stroke-dasharray");
      }
      line.style.display = "";
    },
    [arrowLineRef, previewSvgRef]
  );

  const updateMarqueeElement = useCallback(
    (startClient: CanvasPoint, currentClient: CanvasPoint) => {
      const el = marqueeRef.current;
      const viewportEl = refs.viewportRef.current;
      if (!el || !viewportEl) {
        return;
      }
      const rect = viewportEl.getBoundingClientRect();
      const x1 = startClient.x - rect.left;
      const y1 = startClient.y - rect.top;
      const x2 = currentClient.x - rect.left;
      const y2 = currentClient.y - rect.top;
      el.style.display = "";
      el.style.left = `${Math.min(x1, x2)}px`;
      el.style.top = `${Math.min(y1, y2)}px`;
      el.style.width = `${Math.abs(x2 - x1)}px`;
      el.style.height = `${Math.abs(y2 - y1)}px`;
    },
    [marqueeRef, refs]
  );

  return {
    clearRefPreviews,
    invalidateSettling,
    settleCommit,
    updateInkSvg,
    updateArrowSvg,
    updateMarqueeElement
  };
}
