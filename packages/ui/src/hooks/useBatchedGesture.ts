import {
  useCallback,
  useEffect,
  useMemo,
  useRef
} from "react";

export interface GestureHistory {
  begin: () => void;
  mark: () => void;
  end: () => void;
}

export interface BatchedGesture<T> {
  /** Open the undo batch. A no-op while a gesture is already open. */
  begin: () => void;
  /** Queue a value for the next frame, opening the gesture if needed. */
  schedule: (value: T) => void;
  /**
   * Flush synchronously and close the gesture. With `value`, that value wins
   * over anything queued; without one, the queued value is applied. A no-op
   * when no gesture is open.
   */
  commit: (value?: T) => void;
  /** Drop the queued value and close the gesture without applying it. */
  cancel: () => void;
}

export function useBatchedGesture<T>(
  apply: (value: T) => void,
  history?: GestureHistory
): BatchedGesture<T> {
  const historyBegin = history?.begin;
  const mark = history?.mark;
  const end = history?.end;

  const applyRef = useRef(apply);
  applyRef.current = apply;
  const activeRef = useRef(false);
  const pendingRef = useRef<{ value: T } | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    rafIdRef.current = null;
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    applyRef.current(pending.value);
    mark?.();
  }, [mark]);

  const begin = useCallback(() => {
    if (activeRef.current) return;
    activeRef.current = true;
    historyBegin?.();
  }, [historyBegin]);

  const schedule = useCallback(
    (value: T) => {
      begin();
      pendingRef.current = { value };
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flush);
      }
    },
    [begin, flush]
  );

  const cancelFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const commit = useCallback(
    (value?: T) => {
      if (!activeRef.current) return;
      cancelFrame();
      const pending = pendingRef.current;
      pendingRef.current = null;
      const next = value !== undefined ? value : pending?.value;
      if (next !== undefined) {
        applyRef.current(next);
        mark?.();
      }
      end?.();
      activeRef.current = false;
    },
    [cancelFrame, mark, end]
  );

  const cancel = useCallback(() => {
    if (!activeRef.current) return;
    cancelFrame();
    pendingRef.current = null;
    end?.();
    activeRef.current = false;
  }, [cancelFrame, end]);

  useEffect(() => cancelFrame, [cancelFrame]);

  return useMemo(
    () => ({ begin, schedule, commit, cancel }),
    [begin, schedule, commit, cancel]
  );
}
