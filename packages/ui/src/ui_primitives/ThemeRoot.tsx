/**
 * The MUI theme bootstrap every web entry point mounts at its root.
 *
 * The theme is a prop rather than an import: `ThemeNodetool` reads `CONTROL`
 * from this barrel, so importing it back here would make the primitives layer
 * and the theme layer circular.
 */
import { useContext, useInsertionEffect, useMemo, type ReactNode } from "react";
import { createInstance } from "i18next";
import { getI18n, I18nContext, I18nextProvider } from "react-i18next";
import { ThemeProvider, CssBaseline, GlobalStyles } from "@mui/material";
import InitColorSchemeScript from "@mui/material/InitColorSchemeScript";
import { StyledEngineProvider, type Theme } from "@mui/material/styles";
import english from "../locales/en.js";
import { NodeToolThemeContext } from "../NodeToolThemeContext.js";
import { OverlayStackProvider, useOverlayStack } from "../OverlayStack.js";
import {
  PortalContainerProvider,
  type PortalContainerValue
} from "../PortalContainerContext.js";
import { CASCADE_LAYER_STATEMENT } from "../tokenSource.js";

export interface ThemeRootProps {
  theme: Theme;
  /**
   * Inject MUI CssBaseline element resets. Defaults to true.
   * Setting false suppresses global element resets ONLY while preserving
   * `--rounded-*` and `--z-index-node-*` CSS custom properties (OPUS-8).
   */
  injectGlobalBaseline?: boolean;
  /** Optional portal container target for nested overlays (defaults to document.body). */
  portalContainer?: PortalContainerValue;
  children?: ReactNode;
}

const LAYER_ORDER_ATTR = "data-nodetool-layers";

/**
 * Ensures the canonical `@layer reset, vendor, app, mui, ...;` statement sits
 * BEFORE Emotion's `@layer mui { ... }` tags at the top of `<head>` (UI-OPUS-1).
 *
 * Emotion's `<StyledEngineProvider enableCssLayer>` prepends its own tags to
 * `<head>` and wraps `<GlobalStyles>` inside `@layer mui { ... }`, so an
 * unlayered `<style>` tag positioned at `document.head.firstChild` is required
 * so the browser registers `reset, vendor, app` before `mui`.
 */
function ensureCanonicalLayerOrderStyle(): void {
  if (typeof document === "undefined" || !document.head) {
    return;
  }
  let styleEl = document.head.querySelector<HTMLStyleElement>(
    `style[${LAYER_ORDER_ATTR}]`
  );
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.setAttribute(LAYER_ORDER_ATTR, "true");
    styleEl.textContent = CASCADE_LAYER_STATEMENT;
    document.head.prepend(styleEl);
    return;
  }
  if (styleEl.textContent !== CASCADE_LAYER_STATEMENT) {
    styleEl.textContent = CASCADE_LAYER_STATEMENT;
  }
  if (document.head.firstElementChild !== styleEl) {
    document.head.prepend(styleEl);
  }
}

const TokenCustomProperties = () => (
  <GlobalStyles
    styles={(theme) => ({
      ":root": {
        "--rounded-xs": theme.rounded.xs,
        "--rounded-sm": theme.rounded.sm,
        "--rounded-md": theme.rounded.md,
        "--rounded-lg": theme.rounded.lg,
        "--rounded-xl": theme.rounded.xl,
        "--rounded-xxl": theme.rounded.xxl,
        "--rounded-pill": theme.rounded.pill,
        "--rounded-circle": theme.rounded.circle,
        "--rounded-dialog": theme.rounded.dialog,
        "--rounded-node": theme.rounded.node,
        "--rounded-buttonSmall": theme.rounded.buttonSmall,
        "--rounded-buttonLarge": theme.rounded.buttonLarge,
        "--z-index-node-handle": theme.zIndex.mobileStepper - 1,
        "--z-index-node-control-handle": theme.zIndex.mobileStepper,
        "--z-index-node-handle-tooltip": theme.zIndex.mobileStepper + 1,
        "--z-index-node-tooltip": theme.zIndex.popover2
      }
    })}
  />
);

export const ThemeRoot = ({
  theme,
  injectGlobalBaseline = true,
  portalContainer,
  children
}: ThemeRootProps) => {
  // Run before paint and keep canonical @layer order ahead of Emotion tags.
  useInsertionEffect(() => {
    ensureCanonicalLayerOrderStyle();
    if (typeof document === "undefined" || !document.head || typeof MutationObserver === "undefined") {
      return;
    }
    const head = document.head;
    const observer = new MutationObserver(() => {
      ensureCanonicalLayerOrderStyle();
    });
    observer.observe(head, { childList: true });
    return () => {
      observer.disconnect();
    };
  }, []);

  const parent = useContext(I18nContext)?.i18n ?? getI18n();
  const existingOverlayStack = useOverlayStack();
  const fallback = useMemo(() => {
    if (parent) {
      return null;
    }
    const isolated = createInstance();
    void isolated.init({
      lng: "en", initAsync: false, resources: { en: { translation: english } },
      interpolation: { escapeValue: false }, react: { useSuspense: false }
    });
    return isolated;
  }, [parent]);

  const content = fallback ? (
    <I18nextProvider i18n={fallback}>{children}</I18nextProvider>
  ) : (
    children
  );
  const withOverlays = existingOverlayStack ? (
    content
  ) : (
    <OverlayStackProvider>{content}</OverlayStackProvider>
  );
  const withPortal =
    portalContainer !== undefined ? (
      <PortalContainerProvider container={portalContainer}>
        {withOverlays}
      </PortalContainerProvider>
    ) : (
      withOverlays
    );

  return (
    <StyledEngineProvider enableCssLayer>
      <ThemeProvider theme={theme} defaultMode="dark">
        <NodeToolThemeContext.Provider value={true}>
          <InitColorSchemeScript attribute="class" defaultMode="dark" />
          {injectGlobalBaseline ? <CssBaseline /> : <TokenCustomProperties />}
          {withPortal}
        </NodeToolThemeContext.Provider>
      </ThemeProvider>
    </StyledEngineProvider>
  );
};
