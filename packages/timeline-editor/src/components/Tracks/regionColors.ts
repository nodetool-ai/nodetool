/**
 * Region colors (spec 2.1). A region takes its track's color, muted: the name
 * band at the muted color, the body as a darker tint, the note lines as a lighter
 * tint. A clip `labelColor` overrides the track color.
 *
 * Canvas 2D cannot resolve `var(--…)` or `color-mix()`, so these helpers
 * return plain hex colors from the active color scheme.
 */
import type { DrawPalette } from "@nodetool-ai/ui";

/** The default track colors, in track order, from the theme palette. */
const TRACK_PALETTE_KEYS = [
  "info",
  "success",
  "warning",
  "secondary",
  "primary",
  "error"
] as const;

type SchemeMode = "light" | "dark";

interface ThemeLikePalette {
  readonly colorSchemes?: Partial<
    Record<
      SchemeMode,
      { readonly palette?: Partial<Record<(typeof TRACK_PALETTE_KEYS)[number], { readonly main?: string }>> }
    >
  >;
  readonly palette?: Partial<Record<(typeof TRACK_PALETTE_KEYS)[number], { readonly main?: string }>>;
}

/** The plain hex color of the track at `trackIndex` in the active scheme. */
export function trackRegionColor(palette: DrawPalette, trackIndex: number): string;
export function trackRegionColor(
  theme: ThemeLikePalette,
  mode: SchemeMode,
  trackIndex: number
): string;
export function trackRegionColor(
  paletteOrTheme: DrawPalette | ThemeLikePalette,
  modeOrIndex: SchemeMode | number,
  maybeTrackIndex?: number
): string {
  if (typeof modeOrIndex === "number" && "trackColors" in paletteOrTheme) {
    const colors = paletteOrTheme.trackColors;
    return colors[((modeOrIndex % colors.length) + colors.length) % colors.length];
  }
  const mode = modeOrIndex as SchemeMode;
  const trackIndex = maybeTrackIndex ?? 0;
  const theme = paletteOrTheme as ThemeLikePalette;
  const key =
    TRACK_PALETTE_KEYS[
      ((trackIndex % TRACK_PALETTE_KEYS.length) + TRACK_PALETTE_KEYS.length) %
        TRACK_PALETTE_KEYS.length
    ];
  return (
    theme.colorSchemes?.[mode]?.palette?.[key]?.main ??
    theme.palette?.[key]?.main ??
    ""
  );
}

type RgbTuple = [number, number, number];

const NAMED_CSS_RGB: Readonly<Record<string, RgbTuple>> = {
  aqua: [0, 255, 255],
  black: [0, 0, 0],
  blue: [0, 0, 255],
  cyan: [0, 255, 255],
  fuchsia: [255, 0, 255],
  gray: [128, 128, 128],
  green: [0, 128, 0],
  grey: [128, 128, 128],
  lime: [0, 255, 0],
  magenta: [255, 0, 255],
  maroon: [128, 0, 0],
  navy: [0, 0, 128],
  olive: [128, 128, 0],
  orange: [255, 165, 0],
  pink: [255, 192, 203],
  purple: [128, 0, 128],
  red: [255, 0, 0],
  silver: [192, 192, 192],
  teal: [0, 128, 128],
  white: [255, 255, 255],
  yellow: [255, 255, 0]
};

let probeContext: CanvasRenderingContext2D | null | undefined;

function getProbeContext(): CanvasRenderingContext2D | null {
  if (probeContext !== undefined) {
    return probeContext;
  }
  if (typeof document === "undefined") {
    probeContext = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    probeContext = canvas.getContext("2d");
  } catch {
    probeContext = null;
  }
  return probeContext;
}

function rgbToHex([r, g, b]: RgbTuple): string {
  const ch = (v: number): string =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

function parseHex(color: string): RgbTuple | null {
  const trimmed = color.trim();
  if (!trimmed.startsWith("#")) {
    return null;
  }
  const hex = trimmed.slice(1);
  let full: string;
  if (hex.length === 3 || hex.length === 4) {
    full = hex
      .slice(0, 3)
      .split("")
      .map((c) => c + c)
      .join("");
  } else if (hex.length === 6 || hex.length === 8) {
    full = hex.slice(0, 6);
  } else {
    return null;
  }
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return null;
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16)
  ];
}

const ALPHA_VALUE = /^(?:\d+(?:\.\d+)?|\.\d+)%?$/;
const RGB_CHANNEL = /^\d+(?:\.\d+)?%?$/;
const HSL_HUE = /^-?\d+(?:\.\d+)?(?:deg)?$/i;
const HSL_PCT = /^\d+(?:\.\d+)?%$/;

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

function parseFunctionalColorArgs(
  color: string,
  fn: "rgb" | "hsl"
): { channels: [string, string, string]; alpha?: string } | null {
  if (!color.endsWith(")")) {
    return null;
  }
  const lower = color.toLowerCase();
  let start: number;
  if (lower.startsWith(`${fn}(`)) {
    start = fn.length + 1;
  } else if (lower.startsWith(`${fn}a(`)) {
    start = fn.length + 2;
  } else {
    return null;
  }
  const inner = color.slice(start, -1).trim();
  if (!inner) {
    return null;
  }
  let pos = 0;
  const skipWs = (): number => {
    const from = pos;
    while (pos < inner.length && isAsciiWhitespace(inner[pos])) {
      pos++;
    }
    return pos - from;
  };
  const readToken = (): string => {
    const from = pos;
    while (pos < inner.length && !isAsciiWhitespace(inner[pos]) && inner[pos] !== "," && inner[pos] !== "/") {
      pos++;
    }
    return inner.slice(from, pos);
  };
  const readChannelSep = (): boolean => {
    const wsBefore = skipWs();
    if (pos < inner.length && inner[pos] === ",") {
      pos++;
      skipWs();
      return true;
    }
    return wsBefore > 0;
  };

  const c1 = readToken();
  if (!c1 || !readChannelSep()) {
    return null;
  }
  const c2 = readToken();
  if (!c2 || !readChannelSep()) {
    return null;
  }
  const c3 = readToken();
  if (!c3) {
    return null;
  }
  skipWs();
  if (pos === inner.length) {
    return { channels: [c1, c2, c3] };
  }
  if (inner[pos] !== "," && inner[pos] !== "/") {
    return null;
  }
  pos++;
  skipWs();
  const alpha = readToken();
  skipWs();
  if (!alpha || pos !== inner.length) {
    return null;
  }
  return { channels: [c1, c2, c3], alpha };
}

function parseRgbFunction(color: string): RgbTuple | null {
  const parsed = parseFunctionalColorArgs(color, "rgb");
  if (!parsed) {
    return null;
  }
  const [c1, c2, c3] = parsed.channels;
  if (
    !RGB_CHANNEL.test(c1) ||
    !RGB_CHANNEL.test(c2) ||
    !RGB_CHANNEL.test(c3) ||
    (parsed.alpha !== undefined && !ALPHA_VALUE.test(parsed.alpha))
  ) {
    return null;
  }
  if (parsed.alpha !== undefined) {
    const rawAlpha = parsed.alpha.endsWith("%")
      ? parseFloat(parsed.alpha) / 100
      : parseFloat(parsed.alpha);
    if (rawAlpha <= 0) {
      return null;
    }
  }
  const parseChannel = (raw: string): number => {
    const n = parseFloat(raw);
    return raw.endsWith("%") ? Math.round((n / 100) * 255) : Math.round(n);
  };
  return [parseChannel(c1), parseChannel(c2), parseChannel(c3)];
}

function hslToRgb(hDeg: number, satPct: number, lightPct: number): RgbTuple {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const sat = Math.min(1, Math.max(0, satPct / 100));
  const l = Math.min(1, Math.max(0, lightPct / 100));
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  const hue = (t: number): number => {
    const tt = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (tt < 1 / 6) {
      return p + (q - p) * 6 * tt;
    }
    if (tt < 1 / 2) {
      return q;
    }
    if (tt < 2 / 3) {
      return p + (q - p) * (2 / 3 - tt) * 6;
    }
    return p;
  };
  return [
    Math.round(Math.min(1, Math.max(0, hue(h + 1 / 3))) * 255),
    Math.round(Math.min(1, Math.max(0, hue(h))) * 255),
    Math.round(Math.min(1, Math.max(0, hue(h - 1 / 3))) * 255)
  ];
}

function parseHslFunction(color: string): RgbTuple | null {
  const parsed = parseFunctionalColorArgs(color, "hsl");
  if (!parsed) {
    return null;
  }
  const [c1, c2, c3] = parsed.channels;
  if (
    !HSL_HUE.test(c1) ||
    !HSL_PCT.test(c2) ||
    !HSL_PCT.test(c3) ||
    (parsed.alpha !== undefined && !ALPHA_VALUE.test(parsed.alpha))
  ) {
    return null;
  }
  if (parsed.alpha !== undefined) {
    const rawAlpha = parsed.alpha.endsWith("%")
      ? parseFloat(parsed.alpha) / 100
      : parseFloat(parsed.alpha);
    if (rawAlpha <= 0) {
      return null;
    }
  }
  return hslToRgb(parseFloat(c1), parseFloat(c2), parseFloat(c3));
}

function parseViaBrowserCanvas(color: string): RgbTuple | null {
  const ctx = getProbeContext();
  if (!ctx) {
    return null;
  }
  const sentinelA = rgbToHex([1, 2, 3]);
  const sentinelB = rgbToHex([4, 5, 6]);
  ctx.fillStyle = sentinelA;
  ctx.fillStyle = color;
  const first = typeof ctx.fillStyle === "string" ? ctx.fillStyle : "";
  if (first === sentinelA) {
    ctx.fillStyle = sentinelB;
    ctx.fillStyle = color;
    const second = typeof ctx.fillStyle === "string" ? ctx.fillStyle : "";
    if (second !== sentinelA) {
      return null;
    }
  }
  return parseHex(first) ?? parseRgbFunction(first);
}

/**
 * Resolve any CSS color (hex, rgb/rgba, hsl/hsla, or named CSS color like
 * `"white"`) into a plain `#rrggbb` hex string, or `null` if unparseable or
 * fully transparent.
 */
export function normalizeCssColorToHex(color: string | undefined): string | null {
  if (!color) {
    return null;
  }
  const trimmed = color.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "transparent") {
    return null;
  }
  const rgb =
    parseHex(trimmed) ??
    NAMED_CSS_RGB[lower] ??
    parseRgbFunction(trimmed) ??
    parseHslFunction(trimmed) ??
    parseViaBrowserCanvas(trimmed);
  return rgb ? rgbToHex(rgb) : null;
}

/**
 * Resolve a clip's optional `labelColor` to a plain `#rrggbb` hex color,
 * falling back to the track color when absent or unsupported.
 */
export function resolveRegionBaseColor(
  labelColor: string | undefined,
  fallback: string
): string {
  return normalizeCssColorToHex(labelColor) ?? normalizeCssColorToHex(fallback) ?? fallback;
}

/** Mix `color` toward `toward` by `amount` (0..1). Returns `color` if either is not hex. */
export function mixHex(color: string, toward: string, amount: number): string {
  const a = parseHex(color);
  const b = parseHex(toward);
  if (!a || !b) {
    return color;
  }
  const channel = (i: number): string =>
    Math.round(a[i] + (b[i] - a[i]) * amount)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

export interface RegionColors {
  /** Name band: the muted track color. */
  band: string;
  /** Body fill: a darker tint in dark mode, a lighter tint in light mode. */
  body: string;
  /** Note lines and curves: reads against `body` in both modes. */
  content: string;
}

function toHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h / 6, sat, l];
}

function fromHsl(h: number, sat: number, l: number): string {
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  const hue = (t: number): number => {
    const tt = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const channel = (v: number): string =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(hue(h + 1 / 3))}${channel(hue(h))}${channel(hue(h - 1 / 3))}`;
}

function relativeLuminance([r, g, b]: RgbTuple): number {
  const channel = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * Pick `"light"` or `"dark"` ink for a region band using WCAG contrast ratio
 * against white (threshold 3.0, matching MUI `getContrastText`), or `null` if
 * `color` cannot be parsed.
 */
export function contrastInkTone(color: string): "light" | "dark" | null {
  const hex = normalizeCssColorToHex(color);
  const rgb = hex ? parseHex(hex) : null;
  if (!rgb) {
    return null;
  }
  const contrastWithWhite = 1.05 / (relativeLuminance(rgb) + 0.05);
  return contrastWithWhite >= 3 ? "light" : "dark";
}

/**
 * The track color muted for a region: the hue kept, saturation and lightness
 * pulled to a narrow band so neighbouring regions read as one calm palette.
 */
export function muteRegionColor(color: string, mode: SchemeMode): string {
  const hex = normalizeCssColorToHex(color);
  const rgb = hex ? parseHex(hex) : null;
  if (!rgb) {
    return color;
  }
  const [h, sat] = toHsl(rgb);
  return mode === "dark"
    ? fromHsl(h, Math.min(sat, 0.85) * 0.5, 0.4)
    : fromHsl(h, Math.min(sat, 0.85) * 0.55, 0.62);
}

export function regionColors(
  base: string,
  mode: SchemeMode,
  paper: string,
  common: { black: string; white: string }
): RegionColors {
  const band = muteRegionColor(base, mode);
  const paperHex = normalizeCssColorToHex(paper) ?? paper;
  if (mode === "light") {
    const blackHex = normalizeCssColorToHex(common.black) ?? common.black;
    return {
      band,
      body: mixHex(band, paperHex, 0.62),
      content: mixHex(band, blackHex, 0.6)
    };
  }
  const whiteHex = normalizeCssColorToHex(common.white) ?? common.white;
  return {
    band,
    body: mixHex(band, paperHex, 0.5),
    content: mixHex(band, whiteHex, 0.72)
  };
}
