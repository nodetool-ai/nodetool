/**
 * Dedicated marker context indicating an enclosing NodeTool ThemeRoot is active.
 *
 * Used by EditorThemeScope (UI-OPUS-13) so foreign MUI themes that happen to
 * define `theme.vars` without NodeTool's theme contract (e.g. `theme.rounded`)
 * do not bypass ThemeRoot mounting.
 */
import { createContext, useContext } from "react";

export const NodeToolThemeContext = createContext<boolean>(false);

export function useHasNodeToolTheme(): boolean {
  return useContext(NodeToolThemeContext);
}
