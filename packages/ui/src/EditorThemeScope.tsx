/**
 * Framework-neutral theme boundary for standalone editor mounts (OPUS-6).
 *
 * Detects an enclosing NodeTool theme via NodeToolThemeContext (provided by
 * ThemeRoot) or the NodeTool theme contract (`theme.vars` + `theme.rounded`) so
 * a foreign MUI ThemeProvider with `cssVariables: true` never bypasses
 * ThemeRoot mounting (UI-OPUS-13). When mounted standalone, wraps children in
 * ThemeRoot with `injectGlobalBaseline={false}`.
 */
import type { ReactNode } from "react";
import { useTheme } from "@mui/material/styles";
import { useHasNodeToolTheme } from "./NodeToolThemeContext.js";
import { ThemeRoot } from "./ui_primitives/ThemeRoot.js";
import ThemeNodetool from "./themes/ThemeNodetool.js";

export interface EditorThemeScopeProps {
  children?: ReactNode;
}

export function EditorThemeScope({ children }: EditorThemeScopeProps) {
  const hasNodeToolTheme = useHasNodeToolTheme();
  const outerTheme = useTheme() as { vars?: unknown; rounded?: unknown } | undefined;
  if (hasNodeToolTheme || (Boolean(outerTheme?.vars) && Boolean(outerTheme?.rounded))) {
    return <>{children}</>;
  }
  return (
    <ThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
      {children}
    </ThemeRoot>
  );
}
