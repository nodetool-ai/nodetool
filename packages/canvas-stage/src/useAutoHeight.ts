/**
 * Shared ResizeObserver and exact rendered-width measurement tracking for autoHeight item tiles.
 */

import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef
} from "react";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import {
  type PreviewState,
  type StageMutableRefs,
  WIDTH_MATCH_EPSILON
} from "./stageGestureTypes.js";

export interface UseAutoHeightOptions {
  readonly refs: StageMutableRefs;
  readonly preview: PreviewState;
  readonly setPreview: Dispatch<SetStateAction<PreviewState>>;
}

export interface UseAutoHeightResult {
  readonly autoHeightByIdRef: MutableRefObject<Map<string, HTMLElement>>;
  readonly registerAutoHeight: (id: string, el: HTMLElement | null) => void;
}

export function useAutoHeight(options: UseAutoHeightOptions): UseAutoHeightResult {
  const { refs, preview, setPreview } = options;
  const autoHeightElementsRef = useRef(new Map<HTMLElement, string>());
  const autoHeightByIdRef = useRef(new Map<string, HTMLElement>());
  const autoHeightObserverRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const id = autoHeightElementsRef.current.get(el);
        if (!id) {
          continue;
        }
        const item = refs.resolvedItemsByIdRef.current.get(id);
        if (!item) {
          continue;
        }
        const measured = el.offsetHeight;
        const activeGesture = refs.gestureRef.current;
        if (activeGesture?.kind === "resizing" && activeGesture.base.id === id) {
          if (measured > 0 && activeGesture.renderedRect) {
            const domWidth = Number.parseFloat(el.style.width);
            if (
              !Number.isFinite(domWidth) ||
              Math.abs(domWidth - activeGesture.renderedRect.width) <= WIDTH_MATCH_EPSILON
            ) {
              const renderedWidth = activeGesture.renderedRect.width;
              activeGesture.renderedMeasuredWidth = renderedWidth;
              activeGesture.renderedMeasuredHeight = measured;
              activeGesture.renderedRect = { ...activeGesture.renderedRect, height: measured };
              if (
                Math.abs(activeGesture.lastRect.width - renderedWidth) <= WIDTH_MATCH_EPSILON &&
                Math.abs(measured - activeGesture.lastRect.height) > 0.5
              ) {
                const nextRect: Rect = { ...activeGesture.lastRect, height: measured };
                activeGesture.lastRect = nextRect;
                setPreview((prev) => ({
                  phase: "active",
                  token: prev.token || ++refs.gestureTokenRef.current,
                  resize: { id, rect: nextRect }
                }));
              }
            }
          }
          continue;
        }
        if (refs.previewRef.current.phase === "settling" && refs.previewRef.current.resize?.id === id) {
          continue;
        }
        if (measured > 0 && Math.abs(measured - item.height) > 0.5) {
          refs.portRef.current.onMeasure?.(id, measured);
        }
      }
    });
    autoHeightObserverRef.current = observer;
    for (const el of autoHeightElementsRef.current.keys()) {
      observer.observe(el);
    }
    return () => {
      observer.disconnect();
      autoHeightObserverRef.current = null;
    };
  }, [refs, setPreview]);

  // Record the exact rect committed to the DOM for an active autoHeight resize.
  useLayoutEffect(() => {
    const active = refs.gestureRef.current;
    if (
      active?.kind !== "resizing" ||
      !active.autoHeight ||
      preview.phase !== "active" ||
      preview.resize?.id !== active.base.id
    ) {
      return;
    }
    const rendered = preview.resize.rect;
    if (
      active.renderedMeasuredWidth !== undefined &&
      Math.abs(active.renderedMeasuredWidth - rendered.width) <= WIDTH_MATCH_EPSILON
    ) {
      active.renderedRect =
        active.renderedMeasuredHeight !== undefined
          ? { ...rendered, height: active.renderedMeasuredHeight }
          : rendered;
    } else {
      active.renderedRect = rendered;
      active.renderedMeasuredWidth = undefined;
      active.renderedMeasuredHeight = undefined;
    }
  }, [preview, refs]);

  const registerAutoHeight = useCallback((id: string, el: HTMLElement | null) => {
    const prev = autoHeightByIdRef.current.get(id);
    if (prev === el) {
      return;
    }
    if (prev) {
      autoHeightElementsRef.current.delete(prev);
      autoHeightByIdRef.current.delete(id);
      autoHeightObserverRef.current?.unobserve(prev);
    }
    if (el) {
      autoHeightElementsRef.current.set(el, id);
      autoHeightByIdRef.current.set(id, el);
      autoHeightObserverRef.current?.observe(el);
    }
  }, []);

  return { autoHeightByIdRef, registerAutoHeight };
}
