/**
 * Framework-neutral theme boundary for standalone editor mounts (OPUS-6).
 *
 * Detects an enclosing NodeTool theme via NodeToolThemeContext (provided by
 * ThemeRoot) so foreign providers never bypass ThemeRoot mounting (UI-OPUS-13).
 * When mounted standalone, wraps children in pure ThemeRoot.
 */
import type { ReactNode } from "react";
import { useHasNodeToolTheme } from "./NodeToolThemeContext.js";
import { ThemeRoot } from "./ui_primitives/ThemeRoot.js";

export interface EditorThemeScopeProps {
  children?: ReactNode;
}

export function EditorThemeScope({ children }: EditorThemeScopeProps) {
  const hasNodeToolTheme = useHasNodeToolTheme();
  if (hasNodeToolTheme) {
    return <>{children}</>;
  }
  return <ThemeRoot injectGlobalBaseline={false}>{children}</ThemeRoot>;
}
