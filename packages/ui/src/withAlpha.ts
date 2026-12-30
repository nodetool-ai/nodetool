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

function parseRgbChannels(trimmed: string): [number, number, number] | null {
  const match =
    /^rgba?\(\s*([0-9]+(?:\.[0-9]+)?%?)\s*[\s,]\s*([0-9]+(?:\.[0-9]+)?%?)\s*[\s,]\s*([0-9]+(?:\.[0-9]+)?%?)(?:\s*[,/]\s*[0-9]*\.?[0-9]+%?)?\s*\)$/i.exec(
      trimmed
    );
  if (!match) {
    return null;
  }
  const toByte = (raw: string): number => {
    const n = parseFloat(raw);
    const scaled = raw.endsWith("%") ? (n / 100) * 255 : n;
    return Math.round(Math.min(255, Math.max(0, scaled)));
  };
  return [toByte(match[1]), toByte(match[2]), toByte(match[3])];
}

function parseHslChannels(trimmed: string): [string, string, string] | null {
  const match =
    /^hsla?\(\s*(-?[0-9]+(?:\.[0-9]+)?(?:deg|rad|grad|turn)?)\s*[\s,]\s*([0-9]+(?:\.[0-9]+)?%)\s*[\s,]\s*([0-9]+(?:\.[0-9]+)?%)(?:\s*[,/]\s*[0-9]*\.?[0-9]+%?)?\s*\)$/i.exec(
      trimmed
    );
  if (!match) {
    return null;
  }
  return [match[1], match[2], match[3]];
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
