/**
 * Reactive literal-color palette hook for Canvas2D, WebGPU, and Monaco callers.
 *
 * Canvas 2D and WebGPU contexts cannot consume CSS `var(--...)` references, and
 * calling `getComputedStyle` on zoom/scroll frames causes layout thrash. This
 * hook memoizes concrete color literals per active theme scope, shares a single
 * module-level MutationObserver for standalone DOM class tracking (UI-OPUS-19),
 * and updates only when the color scheme or theme changes (ASTRA-ARCH-3).
 */
import { useMemo, useSyncExternalStore } from "react";
import { useTheme } from "@mui/material/styles";
import { paletteDark } from "../themes/paletteDark.js";
import { paletteLight } from "../themes/paletteLight.js";
import { useColorScheme } from "./useColorScheme.js";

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

interface PaletteColorLike {
  main?: string;
  light?: string;
  dark?: string;
  contrastText?: string;
}

interface SchemePaletteLike {
  primary?: PaletteColorLike;
  secondary?: PaletteColorLike;
  error?: PaletteColorLike;
  warning?: PaletteColorLike;
  info?: PaletteColorLike;
  success?: PaletteColorLike;
  background?: { default?: string; paper?: string };
  Paper?: { overlay?: string };
  text?: { primary?: string; secondary?: string; disabled?: string };
  divider?: string;
  common?: { black?: string; white?: string };
  grey?: Partial<Record<keyof DrawPaletteGrey, string>>;
  c_black?: string;
  c_white?: string;
  c_editor_bg_color?: string;
  c_editor_grid_color?: string;
  c_editor_axis_color?: string;
  c_selection?: string;
  c_selection_rect?: string;
  c_timeline_range?: string;
  c_timeline_range_fill?: string;
  c_timeline_chord?: string;
  c_timeline_chord_fill?: string;
}

function readDocumentColorScheme(): DrawPaletteMode | null {
  if (typeof document === "undefined") {
    return null;
  }
  const cls = document.documentElement.classList;
  if (cls.contains("light")) {
    return "light";
  }
  if (cls.contains("dark")) {
    return "dark";
  }
  return null;
}

// Single shared MutationObserver across all useDrawPalette consumers (UI-OPUS-19).
const domSchemeListeners = new Set<() => void>();
let domSchemeObserver: MutationObserver | null = null;

function subscribeDocumentColorScheme(listener: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  domSchemeListeners.add(listener);
  if (!domSchemeObserver) {
    domSchemeObserver = new MutationObserver(() => {
      for (const cb of domSchemeListeners) {
        cb();
      }
    });
    domSchemeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"]
    });
  }
  return () => {
    domSchemeListeners.delete(listener);
    if (domSchemeListeners.size === 0 && domSchemeObserver) {
      domSchemeObserver.disconnect();
      domSchemeObserver = null;
    }
  };
}

const SERVER_SCHEME_SNAPSHOT = () => null;

function buildDrawPalette(
  mode: DrawPaletteMode,
  schemePalette: SchemePaletteLike | undefined
): DrawPalette {
  const fallback = (mode === "light" ? paletteLight : paletteDark) as SchemePaletteLike;
  const pick = <T,>(a: T | undefined, b: T | undefined, c: T): T => a ?? b ?? c;

  const greySource = schemePalette?.grey;
  const greyFallback = fallback.grey;
  const pickGrey = (k: keyof DrawPaletteGrey): string =>
    pick(greySource?.[k], greyFallback?.[k], "");

  const primary = pick(schemePalette?.primary?.main, fallback.primary?.main, "");
  const secondary = pick(schemePalette?.secondary?.main, fallback.secondary?.main, "");
  const error = pick(schemePalette?.error?.main, fallback.error?.main, "");
  const warning = pick(schemePalette?.warning?.main, fallback.warning?.main, "");
  const info = pick(schemePalette?.info?.main, fallback.info?.main, "");
  const success = pick(schemePalette?.success?.main, fallback.success?.main, "");

  return {
    mode,
    primary,
    primaryLight: pick(schemePalette?.primary?.light, fallback.primary?.light, primary),
    primaryDark: pick(schemePalette?.primary?.dark, fallback.primary?.dark, primary),
    primaryContrastText: pick(
      schemePalette?.primary?.contrastText,
      fallback.primary?.contrastText,
      ""
    ),
    secondary,
    secondaryLight: pick(schemePalette?.secondary?.light, fallback.secondary?.light, secondary),
    secondaryDark: pick(schemePalette?.secondary?.dark, fallback.secondary?.dark, secondary),
    error,
    warning,
    warningLight: pick(schemePalette?.warning?.light, fallback.warning?.light, warning),
    info,
    success,
    bg: pick(schemePalette?.background?.default, fallback.background?.default, ""),
    surface: pick(schemePalette?.background?.paper, fallback.background?.paper, ""),
    surfaceOverlay: pick(
      schemePalette?.Paper?.overlay,
      fallback.Paper?.overlay,
      pick(schemePalette?.background?.paper, fallback.background?.paper, "")
    ),
    text: pick(schemePalette?.text?.primary, fallback.text?.primary, ""),
    textSecondary: pick(schemePalette?.text?.secondary, fallback.text?.secondary, ""),
    textDisabled: pick(schemePalette?.text?.disabled, fallback.text?.disabled, ""),
    divider: pick(schemePalette?.divider, fallback.divider, ""),
    editorBg: pick(schemePalette?.c_editor_bg_color, fallback.c_editor_bg_color, ""),
    editorGrid: pick(schemePalette?.c_editor_grid_color, fallback.c_editor_grid_color, ""),
    editorAxis: pick(schemePalette?.c_editor_axis_color, fallback.c_editor_axis_color, ""),
    selection: pick(schemePalette?.c_selection, fallback.c_selection, ""),
    selectionRect: pick(schemePalette?.c_selection_rect, fallback.c_selection_rect, ""),
    timelineRange: pick(schemePalette?.c_timeline_range, fallback.c_timeline_range, primary),
    timelineRangeFill: pick(
      schemePalette?.c_timeline_range_fill,
      fallback.c_timeline_range_fill,
      ""
    ),
    timelineChord: pick(schemePalette?.c_timeline_chord, fallback.c_timeline_chord, warning),
    timelineChordFill: pick(
      schemePalette?.c_timeline_chord_fill,
      fallback.c_timeline_chord_fill,
      ""
    ),
    black: pick(
      schemePalette?.common?.black,
      fallback.c_black,
      pickGrey(mode === "light" ? 0 : 1000)
    ),
    white: pick(
      schemePalette?.common?.white,
      fallback.c_white,
      pickGrey(mode === "light" ? 1000 : 0)
    ),
    grey: {
      0: pickGrey(0),
      50: pickGrey(50),
      100: pickGrey(100),
      200: pickGrey(200),
      300: pickGrey(300),
      400: pickGrey(400),
      500: pickGrey(500),
      600: pickGrey(600),
      700: pickGrey(700),
      800: pickGrey(800),
      900: pickGrey(900),
      1000: pickGrey(1000)
    },
    trackColors: [info, success, warning, secondary, primary, error]
  };
}

export function useDrawPalette(): DrawPalette {
  const theme = useTheme();
  const { mode, systemMode } = useColorScheme();
  const domMode = useSyncExternalStore(
    subscribeDocumentColorScheme,
    readDocumentColorScheme,
    SERVER_SCHEME_SNAPSHOT
  );

  const schemeResolved: DrawPaletteMode | undefined =
    mode === "system" ? systemMode : mode;
  const activeMode: DrawPaletteMode = schemeResolved ?? domMode ?? "dark";
  const schemePalette = theme?.colorSchemes?.[activeMode]?.palette as
    | SchemePaletteLike
    | undefined;

  return useMemo(
    () => buildDrawPalette(activeMode, schemePalette),
    [activeMode, schemePalette]
  );
}
