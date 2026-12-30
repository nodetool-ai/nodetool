import { describe, it, expect } from "vitest";
import { createTheme } from "@mui/material/styles";
import {
  contrastInkTone,
  mixHex,
  normalizeCssColorToHex,
  regionColors,
  resolveRegionBaseColor,
  trackRegionColor
} from "../../src/components/Tracks/regionColors.js";

describe("regionColors", () => {
  it("mixes two hex colors", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("var(--x)", "#ffffff", 0.5)).toBe("var(--x)");
  });

  it("gives neighbouring tracks distinct colors", () => {
    const theme = createTheme();
    const colors = [0, 1, 2, 3, 4, 5].map((i) => trackRegionColor(theme, "dark", i));
    expect(new Set(colors).size).toBe(6);
    expect(trackRegionColor(theme, "dark", 6)).toBe(colors[0]);
  });

  it("draws content lighter than the body in dark mode and darker in light mode", () => {
    const common = { black: "#000000", white: "#ffffff" };
    const luma = (hex: string): number => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
    const dark = regionColors("#50fa7b", "dark", "#101113", common);
    expect(luma(dark.content)).toBeGreaterThan(luma(dark.body) + 200);
    const light = regionColors("#16a34a", "light", "#ffffff", common);
    expect(luma(light.content)).toBeLessThan(luma(light.body) - 200);
  });
});

describe("muted region palette", () => {
  it("keeps the band less saturated than a bright track color in both modes", () => {
    const common = { black: "#000000", white: "#ffffff" };
    const spread = (hex: string): number => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      return Math.max(...c) - Math.min(...c);
    };
    for (const mode of ["dark", "light"] as const) {
      const { band } = regionColors("#22d3ee", mode, mode === "dark" ? "#101113" : "#ffffff", common);
      expect(spread(band)).toBeLessThan(spread("#22d3ee") / 2);
    }
  });

  it("normalizes named, rgb, and hsl CSS colors so MUI getContrastText never throws", () => {
    const theme = createTheme();
    const common = { black: "#000000", white: "#ffffff" };
    expect(normalizeCssColorToHex("white")).toBe("#ffffff");
    expect(normalizeCssColorToHex("rgb(255, 0, 128)")).toBe("#ff0080");
    expect(normalizeCssColorToHex("hsl(120, 100%, 50%)")).toBe("#00ff00");
    expect(normalizeCssColorToHex("#fff")).toBe("#ffffff");
    expect(normalizeCssColorToHex("#336699cc")).toBe("#336699");
    expect(normalizeCssColorToHex("transparent")).toBeNull();
    expect(normalizeCssColorToHex("not-a-color")).toBeNull();

    for (const raw of ["white", "red", "rgb(255, 255, 255)", "hsl(200, 80%, 60%)"]) {
      for (const mode of ["dark", "light"] as const) {
        const result = regionColors(raw, mode, mode === "dark" ? "#101113" : "#ffffff", common);
        expect(result.band).toMatch(/^#[0-9a-f]{6}$/i);
        expect(() => theme.palette.getContrastText(result.band)).not.toThrow();
        expect(contrastInkTone(result.band)).toMatch(/^(light|dark)$/);
      }
    }
    expect(contrastInkTone("white")).toBe("dark");
    expect(contrastInkTone("black")).toBe("light");
    expect(contrastInkTone("not-a-color")).toBeNull();
  });

  it("falls back to the track color when labelColor is empty or invalid", () => {
    expect(resolveRegionBaseColor(undefined, "#22d3ee")).toBe("#22d3ee");
    expect(resolveRegionBaseColor("not-a-color", "#22d3ee")).toBe("#22d3ee");
    expect(resolveRegionBaseColor("transparent", "#22d3ee")).toBe("#22d3ee");
    expect(resolveRegionBaseColor("white", "#22d3ee")).toBe("#ffffff");
  });
});
