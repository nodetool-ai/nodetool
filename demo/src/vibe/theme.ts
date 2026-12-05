import { useCurrentFrame } from "remotion";

/**
 * Timing and palette for the Vibe Race cut. Every section starts on a bar, so
 * the synthesized track (scripts/vibe-track.ts) and the picture share one grid.
 *
 * Scenes are written in design frames, where a beat is 20 frames. `SLOW`
 * stretches that grid in real time: at 1.5 a beat lasts 30 real frames, which
 * is 120 BPM at 60 fps. Read the scene clock with `useDesignFrame` and place
 * sequences and audio with `real`.
 */
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const FPS = 60;
export const SLOW = 1.5;
export const BPM = 180 / SLOW;
/** A beat is 20 design frames. */
export const BEAT = (FPS * 60) / (BPM * SLOW);
export const BAR = BEAT * 4;

/** Section starts, in bars. */
export const SECTION = {
  lights: 0,
  sprites: 2,
  props: 5,
  backgrounds: 7,
  music: 9,
  sfx: 12,
  build: 14,
  run: 16,
  capture: 19,
  endCard: 21,
  end: 24,
} as const;

/** Real frames in the composition. */
export const DURATION = Math.round(SECTION.end * BAR * SLOW);

/** The game's music plays from this point, past its quiet intro. */
export const MUSIC_OFFSET_S = 6;

export const bars = (n: number): number => Math.round(n * BAR);
export const beats = (n: number): number => Math.round(n * BEAT);
/** Design frames to real frames. */
export const real = (designFrames: number): number => Math.round(designFrames * SLOW);

export const COLOR = {
  ink: "#05070c",
  panel: "#0b1119",
  line: "#1c2735",
  text: "#e9eef5",
  dim: "#7d8a9c",
  ember: "#ff8a2a",
  flame: "#ffd166",
  teal: "#3fe0d0",
  violet: "#a78bfa",
  red: "#ff3b3b",
  green: "#3dff8a",
} as const;

export const FONT = {
  display: "Inter, 'Helvetica Neue', Arial, sans-serif",
  hud: "VibeBebas, 'Bebas Neue', Impact, sans-serif",
  mono: "'SF Mono', Menlo, Monaco, monospace",
} as const;

/** The scene clock in design frames, relative to the enclosing sequence. */
export function useDesignFrame(): number {
  return useCurrentFrame() / SLOW;
}
