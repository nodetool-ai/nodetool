/**
 * Transitional MUI theme and sx compatibility exports for F2/F3 packages.
 *
 * New code must not import from `@nodetool-ai/ui/legacy`. Use semantic CSS
 * tokens (`--nt-*`), `useDrawPalette()`, and `@nodetool-ai/ui` primitives
 * instead. Every import from this entry point is tracked and scheduled for
 * deletion before MUI removal.
 */
import type {} from "./themeTypes.js";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import type { SxProps as MuiSxProps, Theme as MuiTheme } from "@mui/material/styles";

export type * from "./themeTypes.js";

/**
 * @deprecated Transitional compatibility shim for Wave 2 migration.
 * Read `--nt-*` CSS custom properties in stylesheets or `useDrawPalette()` for
 * Canvas2D/WebGPU/Monaco drawing instead of calling `useTheme()`.
 */
export const useTheme = useMuiTheme;

/**
 * @deprecated Transitional compatibility shim for Wave 2 migration.
 */
export type Theme = MuiTheme;

/**
 * @deprecated Transitional compatibility shim for Wave 2 migration.
 */
export type SxProps<T extends object = MuiTheme> = MuiSxProps<T>;
