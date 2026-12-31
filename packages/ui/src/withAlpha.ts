/**
 * Framework-free color alpha helper replacing MUI's `alpha(color, opacity)`.
 *
 * Produces literal `rgba(...)` / `hsla(...)` strings for hex, rgb/rgba, and
 * hsl/hsla inputs (compatible with Canvas2D and WebGPU contexts as well as CSS)
 * and `color-mix(in srgb, <color> <pct>%, transparent)` for CSS custom
 * properties and other CSS color expressions.
 */

function clampOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) {
    return 0;
  }
  return Math.min(1, Math.max(0, opacity));
}

function formatNumber(value: number, maxDecimals: number): string {
  return String(Number(value.toFixed(maxDecimals)));
}

function parseHexChannels(trimmed: string): [number, number, number] | null {
  if (!trimmed.startsWith("#")) {
    return null;
  }
  const hex = trimmed.slice(1);
  let sixDigit: string;
  if (hex.length === 3 || hex.length === 4) {
    sixDigit = hex
      .slice(0, 3)
      .split("")
      .map((ch) => ch + ch)
      .join("");
  } else if (hex.length === 6 || hex.length === 8) {
    sixDigit = hex.slice(0, 6);
  } else {
    return null;
  }
  if (!/^[0-9a-fA-F]{6}$/.test(sixDigit)) {
    return null;
  }
  return [
    parseInt(sixDigit.slice(0, 2), 16),
    parseInt(sixDigit.slice(2, 4), 16),
    parseInt(sixDigit.slice(4, 6), 16)
  ];
}

const ALPHA_VALUE = /^(?:\d+(?:\.\d+)?|\.\d+)%?$/;
const RGB_CHANNEL = /^\d+(?:\.\d+)?%?$/;
const HSL_HUE = /^-?\d+(?:\.\d+)?(?:deg|rad|grad|turn)?$/i;
const HSL_PCT = /^\d+(?:\.\d+)?%$/;

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

function parseFunctionalColorArgs(
  trimmed: string,
  fn: "rgb" | "hsl"
): { channels: [string, string, string]; alpha?: string } | null {
  if (!trimmed.endsWith(")")) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  let start: number;
  if (lower.startsWith(`${fn}(`)) {
    start = fn.length + 1;
  } else if (lower.startsWith(`${fn}a(`)) {
    start = fn.length + 2;
  } else {
    return null;
  }
  const inner = trimmed.slice(start, -1).trim();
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

function parseRgbChannels(trimmed: string): [number, number, number] | null {
  const parsed = parseFunctionalColorArgs(trimmed, "rgb");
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
  const toByte = (raw: string): number => {
    const n = parseFloat(raw);
    const scaled = raw.endsWith("%") ? (n / 100) * 255 : n;
    return Math.round(Math.min(255, Math.max(0, scaled)));
  };
  return [toByte(c1), toByte(c2), toByte(c3)];
}

function parseHslChannels(trimmed: string): [string, string, string] | null {
  const parsed = parseFunctionalColorArgs(trimmed, "hsl");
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
  return [c1, c2, c3];
}

export function withAlpha(color: string, opacity: number): string {
  const trimmed = color.trim();
  const alpha = clampOpacity(opacity);
  const alphaStr = formatNumber(alpha, 4);

  const hexRgb = parseHexChannels(trimmed);
  if (hexRgb) {
    return `rgba(${hexRgb[0]}, ${hexRgb[1]}, ${hexRgb[2]}, ${alphaStr})`;
  }

  const rgb = parseRgbChannels(trimmed);
  if (rgb) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alphaStr})`;
  }

  const hsl = parseHslChannels(trimmed);
  if (hsl) {
    return `hsla(${hsl[0]}, ${hsl[1]}, ${hsl[2]}, ${alphaStr})`;
  }

  const pct = formatNumber(alpha * 100, 2);
  return `color-mix(in srgb, ${trimmed} ${pct}%, transparent)`;
}
