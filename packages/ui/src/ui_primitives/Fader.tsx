/**
 * Fader
 *
 * A vertical slider for channel levels. The value runs through `toPosition`
 * and `fromPosition` (0 at the bottom, 1 at the top), so a decibel fader can
 * use an audio taper while the control stays a plain `role="slider"`.
 *
 * - Pressing the cap drags it relative to where it was grabbed; pressing the
 *   track jumps the cap there first. Shift drags ten times finer.
 * - Arrow keys move 1% of the travel (Shift 0.1%), Page Up/Down 10%,
 *   Home/End the ends. Double-click or Delete resets to `defaultValue`.
 * - `marks` draws a scale beside the track; the same mapping places them.
 *   When the fader is too short for every label, earlier marks win and the
 *   later labels that would overlap them are hidden (their ticks stay).
 * - `onChangeStart`/`onChangeEnd` bracket one gesture, for one undo entry.
 * - The fader fills its parent's height; give the parent one.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { joinClassNames } from "./Box.js";
import { CONTROL } from "./tokens.js";

export interface FaderMark {
  value: number;
  label: string;
}

export interface FaderProps {
  value: number;
  min: number;
  max: number;
  /** Value → travel position, 0 (bottom) to 1 (top). Default linear. */
  toPosition?: (value: number) => number;
  /** Travel position → value. Must invert `toPosition`. Default linear. */
  fromPosition?: (position: number) => number;
  defaultValue?: number;
  onChange: (value: number) => void;
  onChangeStart?: () => void;
  onChangeEnd?: () => void;
  /** Accessible name. */
  label: string;
  /** Spoken value, e.g. "-6.0 dB". Default the number. */
  valueText?: (value: number) => string;
  /** Scale beside the track. */
  marks?: readonly FaderMark[];
  disabled?: boolean;
  className?: string;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Cap size, from the control scale. */
const CAP_HEIGHT = CONTROL.height.xs - 4;
/** Closest two scale labels may sit, in px (one caption line). */
const MARK_LABEL_GAP = 12;

export const Fader = memo(function Fader({
  value,
  min,
  max,
  toPosition,
  fromPosition,
  defaultValue,
  onChange,
  onChangeStart,
  onChangeEnd,
  label,
  valueText,
  marks,
  disabled = false,
  className
}: FaderProps): React.JSX.Element {
  const slotRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ grabOffset: number } | null>(null);
  const [travelPx, setTravelPx] = useState(0);

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      setTravelPx(Math.max(0, slot.clientHeight - CAP_HEIGHT));
    });
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);

  const posOf = useCallback(
    (v: number) =>
      clamp01(toPosition ? toPosition(v) : (v - min) / (max - min || 1)),
    [toPosition, min, max]
  );
  const valueOf = useCallback(
    (p: number) => {
      const v = fromPosition ? fromPosition(clamp01(p)) : min + clamp01(p) * (max - min);
      return Math.min(max, Math.max(min, v));
    },
    [fromPosition, min, max]
  );

  const emit = useCallback(
    (next: number) => {
      if (next !== value) onChange(next);
    },
    [value, onChange]
  );

  /** Travel position under a pointer, from the slot's geometry. */
  const pointerPosition = useCallback((clientY: number): number => {
    const slot = slotRef.current;
    if (!slot) return 0;
    const rect = slot.getBoundingClientRect();
    const travel = rect.height - CAP_HEIGHT;
    if (travel <= 0) return 0;
    return clamp01((rect.bottom - CAP_HEIGHT / 2 - clientY) / travel);
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();
      onChangeStart?.();
      const onCap = (event.target as HTMLElement).classList.contains("fader__cap");
      const here = pointerPosition(event.clientY);
      if (onCap) {
        drag.current = { grabOffset: here - posOf(value) };
      } else {
        drag.current = { grabOffset: 0 };
        emit(valueOf(here));
      }
    },
    [disabled, onChangeStart, pointerPosition, posOf, value, emit, valueOf]
  );

  const lastY = useRef(0);
  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d) {
        lastY.current = event.clientY;
        return;
      }
      if (event.shiftKey) {
        // Fine: move a tenth of the pointer's travel from the current spot.
        const slot = slotRef.current;
        const travel = slot ? slot.getBoundingClientRect().height - CAP_HEIGHT : 0;
        if (travel > 0) {
          const delta = (lastY.current - event.clientY) / travel / 10;
          emit(valueOf(posOf(value) + delta));
          d.grabOffset = pointerPosition(event.clientY) - posOf(value) - delta;
        }
      } else {
        emit(valueOf(pointerPosition(event.clientY) - d.grabOffset));
      }
      lastY.current = event.clientY;
    },
    [emit, valueOf, posOf, value, pointerPosition]
  );

  const endDrag = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    onChangeEnd?.();
  }, [onChangeEnd]);

  const once = useCallback(
    (next: number) => {
      onChangeStart?.();
      emit(next);
      onChangeEnd?.();
    },
    [onChangeStart, emit, onChangeEnd]
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      const p = posOf(value);
      let next: number;
      switch (event.key) {
        case "ArrowUp":
        case "ArrowRight":
          next = valueOf(p + (event.shiftKey ? 0.001 : 0.01));
          break;
        case "ArrowDown":
        case "ArrowLeft":
          next = valueOf(p - (event.shiftKey ? 0.001 : 0.01));
          break;
        case "PageUp":
          next = valueOf(p + 0.1);
          break;
        case "PageDown":
          next = valueOf(p - 0.1);
          break;
        case "Home":
          next = min;
          break;
        case "End":
          next = max;
          break;
        case "Delete":
        case "Backspace":
          if (defaultValue === undefined) return;
          next = defaultValue;
          break;
        default:
          return;
      }
      event.preventDefault();
      once(next);
    },
    [disabled, posOf, value, valueOf, min, max, defaultValue, once]
  );

  const onDoubleClick = useCallback(() => {
    if (!disabled && defaultValue !== undefined) once(defaultValue);
  }, [disabled, defaultValue, once]);

  const position = posOf(value);
  const capBottom = `calc(${position} * (100% - ${CAP_HEIGHT}px))`;
  const markBottom = (v: number): string => `${posOf(v) * 100}%`;
  const labelledMarks = useMemo(() => {
    if (!marks || travelPx <= 0) return marks ?? [];
    const kept: FaderMark[] = [];
    for (const mark of marks) {
      const y = posOf(mark.value) * travelPx;
      if (kept.every((k) => Math.abs(posOf(k.value) * travelPx - y) >= MARK_LABEL_GAP)) {
        kept.push(mark);
      }
    }
    return kept;
  }, [marks, travelPx, posOf]);

  return (
    <div className={joinClassNames("nt-fader", disabled && "nt-fader--disabled", className)}>
      {marks && marks.length > 0 && (
        <div className="fader__scale" aria-hidden="true">
          {labelledMarks.map((mark) => (
            <span key={mark.value} className="fader__mark" style={{ bottom: markBottom(mark.value) }}>
              {mark.label}
            </span>
          ))}
        </div>
      )}
      <div
        ref={slotRef}
        className="fader__slot"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText ? valueText(value) : String(value)}
        aria-disabled={disabled || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown}
        onDoubleClick={onDoubleClick}
      >
        <div className="fader__track" />
        {marks?.map((mark) => (
          <div
            key={mark.value}
            className="fader__tick"
            style={{
              bottom: `calc(${CAP_HEIGHT / 2}px + ${posOf(mark.value)} * (100% - ${CAP_HEIGHT}px))`
            }}
          />
        ))}
        <div className="fader__cap" style={{ bottom: `calc(${capBottom} + ${CAP_HEIGHT / 2}px)` }} />
      </div>
    </div>
  );
});
