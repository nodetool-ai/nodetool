/**
 * The physics behind the asset viewer's swipe, kept free of React and the DOM
 * so it can be tested on its own. Distances are px, time is seconds.
 */

/** Spring that settles the page: slightly under critical damping, so a flick
 * lands with the small overshoot an iOS gallery has. */
export const SPRING = { stiffness: 380, damping: 32 } as const;

/** A page past this share of the width, once momentum is added, turns. */
const TURN_FRACTION = 0.5;
/** Faster than this (px/s) a flick turns the page however short the drag. */
const FLICK_VELOCITY = 450;
/** How far ahead (s) the finger's momentum is projected on release. */
const PROJECTION_SECONDS = 0.18;
/** Past the first or last asset the page follows the finger this much. */
const RUBBER_BAND = 0.55;

export interface SpringState {
  position: number;
  velocity: number;
}

/**
 * Offset of the page for a finger `delta` px from where it started. Where
 * there is no page to turn to, the page stretches and resists, like the
 * edge of a scroll view on iOS, and never moves further than `width`.
 */
export function dragOffset(
  delta: number,
  width: number,
  hasPrev: boolean,
  hasNext: boolean
): number {
  const blocked = delta > 0 ? !hasPrev : !hasNext;
  if (!blocked) {
    return delta;
  }
  const distance = Math.abs(delta);
  const stretched = (RUBBER_BAND * distance * width) / (width + RUBBER_BAND * distance);
  return Math.sign(delta) * stretched;
}

/**
 * What a release does: turn to the next page (1), the previous one (-1), or
 * settle back (0). The finger's velocity is projected forward, so a short
 * fast flick turns and a slow drag that stops short does not.
 */
export function releaseDirection(
  offset: number,
  velocity: number,
  width: number,
  hasPrev: boolean,
  hasNext: boolean
): -1 | 0 | 1 {
  const projected = offset + velocity * PROJECTION_SECONDS;
  const flicked = Math.abs(velocity) >= FLICK_VELOCITY && Math.sign(velocity) === Math.sign(offset);
  const far =
    Math.sign(projected) === Math.sign(offset) &&
    Math.abs(projected) >= width * TURN_FRACTION * 0.6;
  if (!(flicked || far) || Math.abs(offset) < 1) {
    return 0;
  }
  // Dragging left (negative offset) reveals the next asset.
  if (offset < 0) {
    return hasNext ? 1 : 0;
  }
  return hasPrev ? -1 : 0;
}

/**
 * One step of a damped spring pulling `position` to `target`, with the
 * semi-implicit Euler step that stays stable at frame times up to ~50 ms.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  dt: number
): SpringState {
  const step = Math.min(dt, 0.032);
  const force = -SPRING.stiffness * (state.position - target) - SPRING.damping * state.velocity;
  const velocity = state.velocity + force * step;
  return { position: state.position + velocity * step, velocity };
}

/** Whether a spring is close enough to rest to snap to its target. */
export function isSettled(state: SpringState, target: number): boolean {
  return Math.abs(state.position - target) < 0.4 && Math.abs(state.velocity) < 8;
}

/**
 * Where the incoming asset starts. It arrives from the side it was swiped
 * toward, a short way off, so the move reads as one continuous slide rather
 * than a jump cut.
 */
export function enterOffset(direction: -1 | 1, width: number): number {
  return direction * width * 0.35;
}
