import { parse, alpha, rgba } from "./colorMath.js";

// Utility to detect CSS variable references (e.g. "var(--palette-primary-main)")
function isCssVar(color: string): boolean {
  return color.trim().startsWith("var(");
}

export function hexToRgba(hex: string, alphaValue: number): string {
  if (!hex) {
    return "transparent";
  }

  // If the supplied color is a CSS variable token we cannot compute the RGBA
  // value in JS because the browser resolves it at paint‐time. In this case
  // we return a CSS `rgb()` function that preserves the variable and embeds
  // the requested alpha value using the modern slash syntax: `rgb(var(--foo) / a)`.
  if (isCssVar(hex)) {
    return `rgb(${hex} / ${alphaValue})`;
  }

  try {
    const [r, g, b, a] = rgba(alpha(parse(hex), alphaValue));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  } catch (err) {
    // Fallback: if the color cannot be parsed, just return the original
    // string unchanged to avoid runtime errors.
    console.error("hexToRgba: unable to parse color", hex, err);
    return hex;
  }
}
