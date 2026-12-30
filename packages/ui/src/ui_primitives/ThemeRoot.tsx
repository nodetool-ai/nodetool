/**
 * Framework-free theme root for `@nodetool-ai/ui` and standalone editors.
 *
 * Ensures canonical `@layer` ordering, sets `.dark`/`.light` and
 * `data-nt-scheme`/`data-nt-contrast`/`data-nt-text-size` on the document root,
 * provides `NodeToolThemeContext`, `NodeToolThemeSettingsContext`,
 * `OverlayStackProvider`, `PortalContainerProvider`, and an isolated i18next
 * fallback when no host i18n instance is present.
 */
import {
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { createInstance } from "i18next";
import { getI18n, I18nContext, I18nextProvider } from "react-i18next";
import {
  applyDocumentColorScheme,
  NodeToolThemeSettingsContext,
  useSystemColorScheme,
  type ColorSchemeMode,
  type ResolvedColorScheme
} from "../hooks/useColorScheme.js";
import english from "../locales/en.js";
import {
  NodeToolThemeContext,
  useHasNodeToolTheme
} from "../NodeToolThemeContext.js";
import { OverlayStackProvider, useOverlayStack } from "../OverlayStack.js";
import {
  PortalContainerProvider,
  type PortalContainerValue
} from "../PortalContainerContext.js";
import { DEFAULT_TEXT_SIZE, type TextSize } from "../themes/textSizes.js";
import {
  DEFAULT_THEME_CONTRAST,
  type ThemeContrast
} from "../themes/themeContrasts.js";
import { CASCADE_LAYER_STATEMENT } from "../tokenSource.js";

export interface ThemeRootProps {
  /** Controlled color scheme mode ("dark" | "light" | "system"). */
  mode?: ColorSchemeMode;
  /** Default color scheme when uncontrolled. Defaults to "dark". */
  defaultMode?: ColorSchemeMode;
  /** Surface contrast level ("standard" | "soft"). Defaults to "standard". */
  contrast?: ThemeContrast;
  /** Text size scale ("small" | "default" | "large" | "larger"). Defaults to "default". */
  textSize?: TextSize;
  /** Optional callback invoked when `useColorScheme().setMode` is called. */
  onModeChange?: (mode: ColorSchemeMode) => void;
  /**
   * Retained for source compatibility with legacy callers. Pure `ThemeRoot`
   * never injects global element resets; `--nt-*` and `--rounded-*` tokens live
   * in `@nodetool-ai/ui/tokens.css`.
   */
  injectGlobalBaseline?: boolean;
  /** Optional portal container target for nested overlays (defaults to document.body). */
  portalContainer?: PortalContainerValue;
  children?: ReactNode;
}

const LAYER_ORDER_ATTR = "data-nodetool-layers";

/**
 * Ensures the canonical `@layer reset, vendor, app, mui, ...;` statement sits
 * at the top of `<head>` before any runtime stylesheet tags (UI-OPUS-1).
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

function readExistingDocumentScheme(): ResolvedColorScheme | null {
  if (typeof document === "undefined" || !document.documentElement) {
    return null;
  }
  const el = document.documentElement;
  if (el.classList.contains("light")) {
    return "light";
  }
  if (el.classList.contains("dark")) {
    return "dark";
  }
  const attr = el.getAttribute("data-nt-scheme");
  if (attr === "light" || attr === "dark") {
    return attr;
  }
  return null;
}

export const ThemeRoot = ({
  mode: controlledMode,
  defaultMode = "dark",
  contrast = DEFAULT_THEME_CONTRAST,
  textSize = DEFAULT_TEXT_SIZE,
  onModeChange,
  portalContainer,
  children
}: ThemeRootProps) => {
  const hasParentTheme = useHasNodeToolTheme();
  const systemMode = useSystemColorScheme();
  const [uncontrolledMode, setUncontrolledMode] = useState<ColorSchemeMode>(
    () => controlledMode ?? readExistingDocumentScheme() ?? defaultMode
  );

  const activeMode = controlledMode ?? uncontrolledMode;
  const resolvedScheme: ResolvedColorScheme =
    activeMode === "system" ? (systemMode ?? "dark") : activeMode;

  // Run before paint and keep canonical @layer order first in <head>.
  useInsertionEffect(() => {
    ensureCanonicalLayerOrderStyle();
    if (
      typeof document === "undefined" ||
      !document.head ||
      typeof MutationObserver === "undefined"
    ) {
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

  // Sync document root scheme, contrast, and text-size attributes when outermost.
  useEffect(() => {
    if (
      hasParentTheme ||
      typeof document === "undefined" ||
      !document.documentElement
    ) {
      return;
    }
    const el = document.documentElement;
    applyDocumentColorScheme(resolvedScheme);
    el.setAttribute("data-nt-contrast", contrast);
    el.setAttribute("data-nt-text-size", textSize);
    return () => {
      if (el.getAttribute("data-nt-contrast") === contrast) {
        el.removeAttribute("data-nt-contrast");
      }
      if (el.getAttribute("data-nt-text-size") === textSize) {
        el.removeAttribute("data-nt-text-size");
      }
    };
  }, [hasParentTheme, resolvedScheme, contrast, textSize]);

  const setMode = useCallback(
    (next: ColorSchemeMode | null) => {
      const target = next ?? defaultMode;
      if (controlledMode === undefined) {
        setUncontrolledMode(target);
      }
      const nextResolved: ResolvedColorScheme =
        target === "system" ? (systemMode ?? "dark") : target;
      applyDocumentColorScheme(nextResolved);
      onModeChange?.(target);
    },
    [controlledMode, defaultMode, onModeChange, systemMode]
  );

  const settingsValue = useMemo(
    () => ({
      mode: activeMode,
      systemMode,
      contrast,
      textSize,
      setMode
    }),
    [activeMode, systemMode, contrast, textSize, setMode]
  );

  const parent = useContext(I18nContext)?.i18n ?? getI18n();
  const existingOverlayStack = useOverlayStack();
  const fallback = useMemo(() => {
    if (parent) {
      return null;
    }
    const isolated = createInstance();
    void isolated.init({
      lng: "en",
      initAsync: false,
      resources: { en: { translation: english } },
      interpolation: { escapeValue: false },
      react: { useSuspense: false }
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
    <NodeToolThemeContext.Provider value={true}>
      <NodeToolThemeSettingsContext.Provider value={settingsValue}>
        {withPortal}
      </NodeToolThemeSettingsContext.Provider>
    </NodeToolThemeContext.Provider>
  );
};
