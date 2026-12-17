import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type React from "react";
import {
  dragOffset,
  enterOffset,
  isSettled,
  releaseDirection,
  stepSpring,
  type SpringState
} from "./swipePhysics";

/** Travel (px) before a touch is read as a drag, and its axis decided. */
const AXIS_LOCK_PX = 8;
/** Touches older than this (ms) say nothing about the speed at release. */
const VELOCITY_WINDOW_MS = 100;

type Sample = { x: number; t: number };

interface UseSwipePagerOptions {
  /** Changes with the asset on screen: the page that just turned in. */
  pageKey: string | undefined;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  /** Targets that keep their own drags: sliders, the 3D view, a zoomed image. */
  excluded: string;
  enabled: boolean;
}

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A swipe between pages that moves like an iOS gallery: the asset follows the
 * finger, resists at the first and last page, and on release settles on a
 * spring that carries the finger's speed. Returns touch handlers for the
 * wrapper whose first child is the asset.
 */
export function useSwipePager({
  pageKey,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  excluded,
  enabled
}: UseSwipePagerOptions) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    width: number;
    locked: boolean;
    samples: Sample[];
  } | null>(null);
  const spring = useRef<SpringState>({ position: 0, velocity: 0 });
  const frame = useRef<number | null>(null);
  const entering = useRef<-1 | 1 | null>(null);
  const latest = useRef({ hasPrev, hasNext, onPrev, onNext });
  latest.current = { hasPrev, hasNext, onPrev, onNext };

  // The asset itself, not the wrapper: the wrapper keeps `display: contents`
  // so the viewer's own sizing is untouched.
  const target = useCallback(
    () => wrapperRef.current?.firstElementChild as HTMLElement | null,
    []
  );
  const apply = useCallback(
    (offset: number) => {
      const el = target();
      if (el) {
        el.style.transform = offset === 0 ? "" : `translate3d(${offset}px, 0, 0)`;
        el.style.touchAction = "pan-y";
      }
    },
    [target]
  );
  const cancelFrame = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
  }, []);

  /** Run the spring to `to`, then `done`. */
  const run = useCallback(
    (to: number, done?: () => void) => {
      cancelFrame();
      let last = performance.now();
      const tick = (now: number) => {
        spring.current = stepSpring(spring.current, to, (now - last) / 1000);
        last = now;
        if (isSettled(spring.current, to)) {
          spring.current = { position: to, velocity: 0 };
          apply(to);
          frame.current = null;
          done?.();
          return;
        }
        apply(spring.current.position);
        frame.current = requestAnimationFrame(tick);
      };
      frame.current = requestAnimationFrame(tick);
    },
    [apply, cancelFrame]
  );

  // The new page has mounted: start it off to the side and spring it home.
  useLayoutEffect(() => {
    const direction = entering.current;
    entering.current = null;
    const el = target();
    if (direction === null || !el) {
      return;
    }
    const width = el.getBoundingClientRect().width;
    spring.current = { position: enterOffset(direction, width), velocity: 0 };
    apply(spring.current.position);
    run(0);
  }, [pageKey, apply, run, target]);

  useEffect(() => cancelFrame, [cancelFrame]);

  const onTouchStart = useCallback(
    (event: React.TouchEvent) => {
      const touch = event.touches[0];
      const skip =
        !enabled ||
        event.touches.length !== 1 ||
        !touch ||
        (event.target instanceof Element && event.target.closest(excluded) !== null);
      if (skip) {
        drag.current = null;
        return;
      }
      // A finger landing mid-settle takes the page back over.
      cancelFrame();
      const el = target();
      drag.current = {
        x: touch.clientX,
        y: touch.clientY,
        width: el?.getBoundingClientRect().width || window.innerWidth,
        locked: false,
        samples: [{ x: touch.clientX, t: performance.now() }]
      };
    },
    [enabled, excluded, cancelFrame, target]
  );

  const onTouchMove = useCallback(
    (event: React.TouchEvent) => {
      const state = drag.current;
      const touch = event.touches[0];
      if (!state || !touch) {
        return;
      }
      const dx = touch.clientX - state.x;
      const dy = touch.clientY - state.y;
      if (!state.locked) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_LOCK_PX) {
          return;
        }
        // A mostly vertical drag is a scroll, not a swipe.
        if (Math.abs(dy) > Math.abs(dx)) {
          drag.current = null;
          return;
        }
        state.locked = true;
      }
      const now = performance.now();
      state.samples.push({ x: touch.clientX, t: now });
      while (state.samples.length > 2 && now - state.samples[0].t > VELOCITY_WINDOW_MS) {
        state.samples.shift();
      }
      const offset = dragOffset(dx, state.width, latest.current.hasPrev, latest.current.hasNext);
      spring.current = { position: offset, velocity: 0 };
      apply(offset);
    },
    [apply]
  );

  const onTouchEnd = useCallback(
    (event: React.TouchEvent) => {
      const state = drag.current;
      drag.current = null;
      if (!state || !state.locked) {
        return;
      }
      const first = state.samples[0];
      const lastSample = state.samples[state.samples.length - 1];
      const seconds = Math.max((lastSample.t - first.t) / 1000, 0.001);
      const velocity =
        state.samples.length > 1 ? (lastSample.x - first.x) / seconds : 0;
      const offset = spring.current.position;
      const { hasPrev: prev, hasNext: next } = latest.current;
      const direction = releaseDirection(offset, velocity, state.width, prev, next);
      spring.current = { position: offset, velocity };
      if (direction === 0) {
        if (prefersReducedMotion()) {
          spring.current = { position: 0, velocity: 0 };
          apply(0);
        } else {
          run(0);
        }
        return;
      }
      const turn = () => {
        entering.current = direction;
        // The page leaves off screen; the next one is put in place by the
        // layout effect above, once React has swapped the asset.
        if (direction === 1) {
          latest.current.onNext();
        } else {
          latest.current.onPrev();
        }
      };
      if (prefersReducedMotion()) {
        spring.current = { position: 0, velocity: 0 };
        apply(0);
        turn();
        return;
      }
      run(-direction * state.width, turn);
      event.stopPropagation();
    },
    [apply, run]
  );

  return { wrapperRef, onTouchStart, onTouchMove, onTouchEnd };
}
