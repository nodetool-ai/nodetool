/**
 * MUI theme root for layer F5 (`web/`).
 *
 * Wraps `@nodetool-ai/ui`'s framework-free `ThemeRoot` with MUI's
 * `StyledEngineProvider enableCssLayer`, `ThemeProvider`, `CssBaseline`, and
 * bidirectional `useColorScheme` synchronization so legacy `web/` screens keep
 * `--palette-*`, MUI theme hooks, and `sx` overrides working identically while
 * `@nodetool-ai/ui` remains free of MUI and Emotion.
 */

import { useCallback, type ReactNode } from "react";
import { CssBaseline, GlobalStyles, ThemeProvider } from "@mui/material";
import InitColorSchemeScript from "@mui/material/InitColorSchemeScript";
import {
  StyledEngineProvider,
  useColorScheme as useMuiColorScheme,
  type Theme
} from "@mui/material/styles";
import {
  ThemeRoot as UiThemeRoot,
  type ColorSchemeMode,
  type ThemeRootProps as UiThemeRootProps
} from "@nodetool-ai/ui";
import { resolveThemeSettings, ThemeNodetool } from "./themes/index.js";

export interface MuiThemeRootProps extends UiThemeRootProps {
  /** MUI theme instance. Defaults to `ThemeNodetool` when omitted. */
  theme?: Theme;
  /**
   * Inject MUI `CssBaseline` element resets. Defaults to `true`.
   * Setting `false` suppresses global element resets while preserving
   * `--rounded-*` and `--z-index-node-*` CSS custom properties.
   */
  injectGlobalBaseline?: boolean;
  children?: ReactNode;
}

export type ThemeRootProps = MuiThemeRootProps;

type NodetoolExtendedTheme = Theme & {
  rounded?: Record<string, string>;
  zIndex: Theme["zIndex"] & { popover2?: number };
};

const TokenCustomProperties = () => (
  <GlobalStyles
    styles={(rawTheme) => {
      const theme = rawTheme as NodetoolExtendedTheme;
      const rounded = theme.rounded;
      return {
        ":root": {
          ...(rounded
            ? {
                "--rounded-xs": rounded.xs,
                "--rounded-sm": rounded.sm,
                "--rounded-md": rounded.md,
                "--rounded-lg": rounded.lg,
                "--rounded-xl": rounded.xl,
                "--rounded-xxl": rounded.xxl,
                "--rounded-pill": rounded.pill,
                "--rounded-circle": rounded.circle,
                "--rounded-dialog": rounded.dialog,
                "--rounded-node": rounded.node,
                "--rounded-buttonSmall": rounded.buttonSmall,
                "--rounded-buttonLarge": rounded.buttonLarge
              }
            : undefined),
          "--z-index-node-handle": theme.zIndex.mobileStepper - 1,
          "--z-index-node-control-handle": theme.zIndex.mobileStepper,
          "--z-index-node-handle-tooltip": theme.zIndex.mobileStepper + 1,
          ...(theme.zIndex.popover2 !== undefined
            ? { "--z-index-node-tooltip": theme.zIndex.popover2 }
            : undefined)
        }
      };
    }}
  />
);

function MuiColorSchemeBridge({
  mode,
  onModeChange,
  ...uiProps
}: Omit<MuiThemeRootProps, "theme" | "injectGlobalBaseline">) {
  const { mode: muiMode, setMode: setMuiMode } = useMuiColorScheme();
  const effectiveMode = mode ?? (muiMode as ColorSchemeMode | undefined);

  const handleModeChange = useCallback(
    (nextMode: ColorSchemeMode) => {
      setMuiMode(nextMode);
      onModeChange?.(nextMode);
    },
    [setMuiMode, onModeChange]
  );

  return (
    <UiThemeRoot
      {...uiProps}
      mode={effectiveMode}
      onModeChange={handleModeChange}
    />
  );
}

export const MuiThemeRoot = ({
  theme,
  injectGlobalBaseline = true,
  defaultMode = "dark",
  contrast,
  textSize,
  children,
  ...uiProps
}: MuiThemeRootProps) => {
  const resolvedTheme = theme ?? ThemeNodetool;
  const inferred = resolveThemeSettings(resolvedTheme);
  const resolvedContrast = contrast ?? inferred.contrast;
  const resolvedTextSize = textSize ?? inferred.textSize;
  const muiDefaultMode = defaultMode === "light" ? "light" : "dark";

  return (
    <StyledEngineProvider enableCssLayer>
      <ThemeProvider theme={resolvedTheme} defaultMode={muiDefaultMode}>
        <InitColorSchemeScript attribute="class" defaultMode={muiDefaultMode} />
        {injectGlobalBaseline ? <CssBaseline /> : <TokenCustomProperties />}
        <MuiColorSchemeBridge
          defaultMode={defaultMode}
          contrast={resolvedContrast}
          textSize={resolvedTextSize}
          {...uiProps}
        >
          {children}
        </MuiColorSchemeBridge>
      </ThemeProvider>
    </StyledEngineProvider>
  );
};

export const ThemeRoot = MuiThemeRoot;
