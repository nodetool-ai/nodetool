/**
 * Concrete color strings for the piano roll, step editor, and step sequencer canvases.
 *
 * Canvas 2D cannot parse `var(--…)`. We resolve CSS custom properties from the
 * active element when mounted in a browser and fall back to the concrete palette
 * values from `@nodetool-ai/ui/themes` for the active color mode.
 */

import { paletteDark, paletteLight } from "@nodetool-ai/ui/themes";

export interface PianoRollColors {
  /** The grid's ground, under a white key's row. */
  whiteRow: string;
  /** A black key's row, drawn a shade darker. */
  blackRow: string;
  /** The part of the grid outside the clip's window. */
  outsideWindow: string;
  /** A subdivision line. */
  gridLine: string;
  /** A beat line, between a subdivision and a bar line. */
  beatLine: string;
  /** A bar line — the strongest grid line. */
  barLine: string;
  /** A note bar. */
  note: string;
  /** A selected note's outline. */
  noteSelected: string;
  /** Text on a note or a key. */
  text: string;
  /** The marquee's fill and outline. */
  marquee: string;
}

const DARK_FALLBACK: PianoRollColors = {
  whiteRow: "rgb(24, 25, 28)",
  blackRow: "rgb(17, 18, 20)",
  outsideWindow: "rgba(0, 0, 0, 0.45)",
  gridLine: "rgba(255, 255, 255, 0.08)",
  beatLine: "rgba(255, 255, 255, 0.22)",
  barLine: "rgba(255, 255, 255, 0.55)",
  note: "rgb(91, 155, 213)",
  noteSelected: "rgb(240, 240, 240)",
  text: "rgb(160, 160, 160)",
  marquee: "rgba(91, 155, 213, 0.25)"
};

const LIGHT_FALLBACK: PianoRollColors = {
  whiteRow: "rgb(255, 255, 255)",
  blackRow: "rgb(238, 236, 233)",
  outsideWindow: "rgba(0, 0, 0, 0.12)",
  gridLine: "rgba(0, 0, 0, 0.08)",
  beatLine: "rgba(0, 0, 0, 0.22)",
  barLine: "rgba(0, 0, 0, 0.55)",
  note: "rgb(25, 118, 210)",
  noteSelected: "rgb(20, 20, 20)",
  text: "rgb(90, 85, 80)",
  marquee: "rgba(25, 118, 210, 0.2)"
};

interface PaletteLike {
  background?: { default?: string; paper?: string };
  divider?: string;
  text?: { primary?: string; secondary?: string; disabled?: string };
  primary?: { main?: string };
  secondary?: { main?: string };
  info?: { main?: string };
  success?: { main?: string };
  warning?: { main?: string };
  error?: { main?: string };
}

export function schemePalette(mode: "light" | "dark"): PaletteLike {
  return (mode === "light" ? paletteLight : paletteDark) as PaletteLike;
}

function readToken(style: CSSStyleDeclaration | null, name: string): string | undefined {
  if (!style) return undefined;
  const raw = style.getPropertyValue(name).trim();
  if (!raw || raw.includes("var(")) return undefined;
  return raw;
}

const TRACK_PALETTE_KEYS = [
  "info",
  "success",
  "warning",
  "secondary",
  "primary",
  "error"
] as const;

/** Plain concrete color of the track at `trackIndex` in the active color scheme. */
export function trackColorForScheme(
  mode: "light" | "dark",
  trackIndex: number,
  element?: Element | null
): string {
  const key =
    TRACK_PALETTE_KEYS[
      ((trackIndex % TRACK_PALETTE_KEYS.length) + TRACK_PALETTE_KEYS.length) %
        TRACK_PALETTE_KEYS.length
    ];
  const style = element && typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
  const token = readToken(style, `--nt-color-${key}`);
  if (token) return token;
  const p = schemePalette(mode);
  return p[key]?.main ?? DARK_FALLBACK.note;
}

/** Concrete light/dark surface and ink tokens for canvas drawing. */
export function schemeCanvasColors(
  mode: "light" | "dark",
  element?: Element | null
): { paper: string; bg: string; text: string; secondary: string; divider: string } {
  const p = schemePalette(mode);
  const fallback = mode === "dark" ? DARK_FALLBACK : LIGHT_FALLBACK;
  const style = element && typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
  return {
    paper: readToken(style, "--nt-color-surface") ?? p.background?.paper ?? fallback.whiteRow,
    bg: readToken(style, "--nt-color-bg") ?? p.background?.default ?? fallback.blackRow,
    text: readToken(style, "--nt-color-text") ?? p.text?.primary ?? fallback.noteSelected,
    secondary: readToken(style, "--nt-color-secondary") ?? p.secondary?.main ?? fallback.note,
    divider: readToken(style, "--nt-color-divider") ?? p.divider ?? fallback.gridLine
  };
}

/** The palette the piano roll draws with, for one color mode. */
export function pickPianoRollColors(
  mode: "light" | "dark",
  element?: Element | null
): PianoRollColors {
  const p = schemePalette(mode);
  const fallback = mode === "dark" ? DARK_FALLBACK : LIGHT_FALLBACK;
  const style = element && typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
  return {
    whiteRow: readToken(style, "--nt-color-surface") ?? p.background?.paper ?? fallback.whiteRow,
    blackRow: readToken(style, "--nt-color-bg") ?? p.background?.default ?? fallback.blackRow,
    outsideWindow: fallback.outsideWindow,
    gridLine: readToken(style, "--nt-color-divider") ?? p.divider ?? fallback.gridLine,
    beatLine: readToken(style, "--nt-color-text-disabled") ?? p.text?.disabled ?? fallback.beatLine,
    barLine: readToken(style, "--nt-color-text-secondary") ?? p.text?.secondary ?? fallback.barLine,
    note: readToken(style, "--nt-color-primary") ?? p.primary?.main ?? fallback.note,
    noteSelected: readToken(style, "--nt-color-text") ?? p.text?.primary ?? fallback.noteSelected,
    text: readToken(style, "--nt-color-text-secondary") ?? p.text?.secondary ?? fallback.text,
    marquee: fallback.marquee
  };
}

export type Rgb = readonly [number, number, number];

/** Parse `#rgb`, `#rrggbb` or `rgb(r, g, b)`. Anything else (a CSS variable) is null. */
export function parseCssColor(value: string | undefined): Rgb | null {
  if (!value) return null;
  const text = value.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short) {
    return [short[1], short[2], short[3]].map((h) => parseInt(h + h, 16)) as unknown as Rgb;
  }
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  if (long) return [parseInt(long[1], 16), parseInt(long[2], 16), parseInt(long[3], 16)];
  const fn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(text);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3])];
  return null;
}

/** Mix `rgb` toward black (`target` 0) or white (`target` 255) by `amount` 0..1. */
export function mixToward(rgb: Rgb, target: 0 | 255, amount: number): Rgb {
  return [
    Math.round(rgb[0] + (target - rgb[0]) * amount),
    Math.round(rgb[1] + (target - rgb[1]) * amount),
    Math.round(rgb[2] + (target - rgb[2]) * amount)
  ];
}

export const rgbCss = (rgb: Rgb): string => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

/** How dark a note's border is: the note color mixed this far toward black. */
const NOTE_BORDER_MIX = 0.35;
/** How light a note's velocity line is: the note color mixed this far toward white. */
const NOTE_LINE_MIX = 0.5;

/** The fill, border and velocity-line colors of a note drawn in `base`. */
export function noteDrawColors(base: Rgb): {
  fill: string;
  border: string;
  line: string;
} {
  return {
    fill: rgbCss(base),
    border: rgbCss(mixToward(base, 0, NOTE_BORDER_MIX)),
    line: rgbCss(mixToward(base, 255, NOTE_LINE_MIX))
  };
}

/** Black or white, whichever reads on `rgb`. */
export function readableOn(rgb: Rgb): "dark" | "light" {
  const luma = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return luma > 0.6 ? "dark" : "light";
}

/** Fallback note color when the theme gives none the canvas can read. */
export const NEUTRAL_NOTE_RGB: Rgb = [91, 155, 213];
