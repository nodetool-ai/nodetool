/**
 * Color scheme hook exposed on `@nodetool-ai/ui` so editor packages never import
 * `useColorScheme` directly from `@mui/material/styles`.
 */
import { useMemo } from "react";
import { useColorScheme as useMuiColorScheme } from "@mui/material/styles";

export type ColorSchemeMode = "light" | "dark" | "system";

export interface ColorSchemeState {
  readonly mode: ColorSchemeMode | undefined;
  readonly systemMode: "light" | "dark" | undefined;
  readonly setMode: (mode: ColorSchemeMode | null) => void;
}

export function useColorScheme(): ColorSchemeState {
  const { mode, systemMode, setMode } = useMuiColorScheme();
  return useMemo(
    () => ({ mode, systemMode, setMode }),
    [mode, systemMode, setMode]
  );
}
