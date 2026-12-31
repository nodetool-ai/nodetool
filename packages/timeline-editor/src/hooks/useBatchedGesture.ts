import { useEffect, useRef, type RefObject } from "react";
import { useBatchedGesture as useGesture, type BatchedGesture } from "@nodetool-ai/ui";
import { useTimelineHistoryBatch } from "../stores/useTimelineHistoryBatch.js";

export type { BatchedGesture };

export function useBatchedGesture<T>(apply: (value: T) => void): BatchedGesture<T> {
  return useGesture(apply, useTimelineHistoryBatch());
}

/**
 * A wheel burst as one undo entry.
 *
 * Attached natively with `passive: false`: React's `onWheel` is passive, so
 * `preventDefault()` there cannot stop the page from scrolling under the
 * handle. `onTick` and `disabled` are read through refs so the listener is
 * attached once and a re-render mid-burst cannot close the batch early.
 *
 * `direction` is `1` for a wheel-up tick and `-1` for wheel-down, so a call
 * site reads as an increment rather than as a `deltaY` sign test.
 */
export function useWheelBatch(
  ref: RefObject<Element | null>,
  onTick: (direction: 1 | -1) => void,
  disabled = false,
  quietMs = 300
): void {
  const { begin, mark, end } = useTimelineHistoryBatch();
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let active = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const onWheel = (e: Event) => {
      if (disabledRef.current) return;
      e.preventDefault();
      if (!active) {
        active = true;
        begin();
      }
      // SAFETY: the listener is registered for "wheel" only, and `Element`'s
      // overloads type its handler as a plain `Event`.
      onTickRef.current((e as WheelEvent).deltaY > 0 ? -1 : 1);
      mark();
      if (timeout !== null) clearTimeout(timeout);
      timeout = setTimeout(() => {
        timeout = null;
        active = false;
        end();
      }, quietMs);
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (timeout !== null) clearTimeout(timeout);
      if (active) {
        active = false;
        end();
      }
    };
  }, [ref, begin, mark, end, quietMs]);
}
