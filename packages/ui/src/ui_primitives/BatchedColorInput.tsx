import { memo, useCallback, useEffect, useRef, useState } from "react";

import { useBatchedGesture, type GestureHistory } from "../hooks/useBatchedGesture.js";

export interface BatchedColorInputProps {
  value: string;
  history?: GestureHistory;
  /** Receives at most one call per frame while the picker is open. */
  onChange: (color: string) => void;
  ariaLabel: string;
  disabled?: boolean;
}

/**
 * A native colour picker whose drag is one undo entry. The native control
 * fires `input` on every tick, so ticks go through `useBatchedGesture` and the
 * gesture closes on the native `change` event, on blur, or on unmount.
 */
export const BatchedColorInput = memo(function BatchedColorInput({
  value,
  history,
  onChange,
  ariaLabel,
  disabled = false
}: BatchedColorInputProps) {
  const gesture = useBatchedGesture<string>(onChange, history);
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const draftRef = useRef<string | null>(null);

  const commit = useCallback(() => {
    const pending = draftRef.current;
    draftRef.current = null;
    gesture.commit(pending ?? undefined);
    setDraft(null);
  }, [gesture]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.addEventListener("change", commit);
    return () => {
      el.removeEventListener("change", commit);
      commit();
    };
  }, [commit]);

  return (
    <input
      ref={inputRef}
      type="color"
      className="nt-color-input"
      value={draft ?? value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(event) => {
        const next = event.target.value;
        draftRef.current = next;
        setDraft(next);
        gesture.schedule(next);
      }}
      onBlur={commit}
    />
  );
});
