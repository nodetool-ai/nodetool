import { useEffect, useRef } from "react";

/** How long typing has to pause before an autosave fires. */
export const AUTOSAVE_DELAY_MS = 1000;

interface UseDebouncedAutosaveOptions<T> {
  /** The current content. A change restarts the wait. */
  value: T;
  /** Off for read-only or not-yet-loaded documents. */
  enabled: boolean;
  dirty: boolean;
  saving: boolean;
  /** The last save failed. The same content is not retried on its own. */
  failed: boolean;
  save: () => void;
  delayMs?: number;
}

/**
 * Saves a text document a moment after the last edit, for editors whose
 * document bar shows the save status instead of a Save button (SVG, CSV).
 * A failed save waits for the next edit or the status's Retry, so a broken
 * connection does not retry in a loop. Pending edits are saved when the
 * editor unmounts, so closing the tab right after typing keeps them.
 */
export const useDebouncedAutosave = <T>({
  value,
  enabled,
  dirty,
  saving,
  failed,
  save,
  delayMs = AUTOSAVE_DELAY_MS
}: UseDebouncedAutosaveOptions<T>): void => {
  const attempted = useRef<{ value: T } | null>(null);

  useEffect(() => {
    if (!enabled || !dirty || saving) return;
    if (failed && attempted.current && attempted.current.value === value) {
      return;
    }
    const id = window.setTimeout(() => {
      attempted.current = { value };
      save();
    }, delayMs);
    return () => window.clearTimeout(id);
  }, [value, enabled, dirty, saving, failed, save, delayMs]);

  const flush = useRef<() => void>(() => undefined);
  flush.current = () => {
    if (enabled && dirty && !saving) save();
  };
  useEffect(() => () => flush.current(), []);
};
