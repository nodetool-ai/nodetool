/**
 * Reactive literal-color palette hook for Canvas2D, WebGPU, and Monaco callers.
 *
 * Canvas 2D and WebGPU contexts cannot consume CSS `var(--...)` references, and
 * calling `getComputedStyle` on zoom/scroll frames causes layout thrash. This
 * hook returns memoized concrete color literals per active scheme and contrast,
 * shares a single module-level MutationObserver for standalone DOM tracking
 * (UI-OPUS-19), and updates only when the color scheme or contrast changes.
 */
import { useMemo } from "react";
import type { NodeToolPalette } from "../themeTypes.js";
import { paletteDark } from "../themes/paletteDark.js";
import { paletteLight } from "../themes/paletteLight.js";
import { paletteDarkSoft, paletteLightSoft } from "../themes/paletteSoft.js";
import type { ThemeContrast } from "../themes/themeContrasts.js";
import {
  useColorScheme,
  useDocumentThemeSnapshot,
  useNodeToolThemeSettings
} from "./useColorScheme.js";

export type DrawPaletteMode = "dark" | "light";

export interface DrawPaletteGrey {
  readonly 0: string;
  readonly 50: string;
  readonly 100: string;
  readonly 200: string;
  readonly 300: string;
  readonly 400: string;
  readonly 500: string;
  readonly 600: string;
  readonly 700: string;
  readonly 800: string;
  readonly 900: string;
  readonly 1000: string;
}

export interface DrawPalette {
  readonly mode: DrawPaletteMode;
  readonly primary: string;
  readonly primaryLight: string;
  readonly primaryDark: string;
  readonly primaryContrastText: string;
  readonly secondary: string;
  readonly secondaryLight: string;
  readonly secondaryDark: string;
  readonly error: string;
  readonly warning: string;
  readonly warningLight: string;
  readonly info: string;
  readonly success: string;
  readonly bg: string;
  readonly surface: string;
  readonly surfaceOverlay: string;
  readonly text: string;
  readonly textSecondary: string;
  readonly textDisabled: string;
  readonly divider: string;
  readonly editorBg: string;
  readonly editorGrid: string;
  readonly editorAxis: string;
  readonly selection: string;
  readonly selectionRect: string;
  readonly timelineRange: string;
  readonly timelineRangeFill: string;
  readonly timelineChord: string;
  readonly timelineChordFill: string;
  readonly black: string;
  readonly white: string;
  readonly grey: DrawPaletteGrey;
  readonly trackColors: readonly [string, string, string, string, string, string];
}

function buildDrawPalette(
  mode: DrawPaletteMode,
  source: NodeToolPalette
): DrawPalette {
  const primary = source.primary.main;
  const secondary = source.secondary.main;
  const error = source.error.main;
  const warning = source.warning.main;
  const info = source.info.main;
  const success = source.success.main;

  return {
    mode,
    primary,
    primaryLight: source.primary.light,
    primaryDark: source.primary.dark,
    primaryContrastText: source.primary.contrastText,
    secondary,
    secondaryLight: source.secondary.light,
    secondaryDark: source.secondary.dark,
    error,
    warning,
    warningLight: source.warning.light,
    info,
    success,
    bg: source.background.default,
    surface: source.background.paper,
    surfaceOverlay: source.Paper.overlay,
    text: source.text.primary,
    textSecondary: source.text.secondary,
    textDisabled: source.text.disabled,
    divider: source.divider,
    editorBg: source.c_editor_bg_color,
    editorGrid: source.c_editor_grid_color,
    editorAxis: source.c_editor_axis_color,
    selection: source.c_selection,
    selectionRect: source.c_selection_rect,
    timelineRange: source.c_timeline_range,
    timelineRangeFill: source.c_timeline_range_fill,
    timelineChord: source.c_timeline_chord,
    timelineChordFill: source.c_timeline_chord_fill,
    black: source.c_black,
    white: source.c_white,
    grey: {
      0: source.grey[0],
      50: source.grey[50],
      100: source.grey[100],
      200: source.grey[200],
      300: source.grey[300],
      400: source.grey[400],
      500: source.grey[500],
      600: source.grey[600],
      700: source.grey[700],
      800: source.grey[800],
      900: source.grey[900],
      1000: source.grey[1000]
    },
    trackColors: [info, success, warning, secondary, primary, error]
  };
}

const PALETTE_CACHE: Record<
  `${DrawPaletteMode}:${ThemeContrast}`,
  DrawPalette
> = {
  "dark:standard": buildDrawPalette("dark", paletteDark),
  "light:standard": buildDrawPalette("light", paletteLight),
  "dark:soft": buildDrawPalette("dark", paletteDarkSoft),
  "light:soft": buildDrawPalette("light", paletteLightSoft)
};

export function useDrawPalette(): DrawPalette {
  const settings = useNodeToolThemeSettings();
  const { mode, systemMode } = useColorScheme();
  const domSnapshot = useDocumentThemeSnapshot();

  const schemeResolved: DrawPaletteMode | undefined =
    mode === "system" ? systemMode : mode;
  const activeMode: DrawPaletteMode =
    schemeResolved ?? domSnapshot.scheme ?? "dark";
  const activeContrast: ThemeContrast =
    settings?.contrast ?? domSnapshot.contrast ?? "standard";

  return useMemo(
    () => PALETTE_CACHE[`${activeMode}:${activeContrast}`],
    [activeMode, activeContrast]
  );
}
