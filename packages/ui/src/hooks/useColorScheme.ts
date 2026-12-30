/**
 * Framework-free color scheme hook and shared theme settings context for
 * `@nodetool-ai/ui`.
 *
 * Coordinates with `<ThemeRoot>` via React context and tracks external
 * `document.documentElement` class / `data-nt-*` mutations through a single
 * shared module-level MutationObserver (UI-OPUS-19).
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore
} from "react";
import {
  DEFAULT_TEXT_SIZE,
  type TextSize
} from "../themes/textSizes.js";
import {
  DEFAULT_THEME_CONTRAST,
  type ThemeContrast
} from "../themes/themeContrasts.js";

export type ColorSchemeMode = "light" | "dark" | "system";
export type ResolvedColorScheme = "light" | "dark";

export interface ColorSchemeState {
  readonly mode: ColorSchemeMode | undefined;
  readonly systemMode: ResolvedColorScheme | undefined;
  readonly setMode: (mode: ColorSchemeMode | null) => void;
}

export interface NodeToolThemeSettingsValue {
  readonly mode: ColorSchemeMode;
  readonly systemMode: ResolvedColorScheme | undefined;
  readonly contrast: ThemeContrast;
  readonly textSize: TextSize;
  readonly setMode: (mode: ColorSchemeMode | null) => void;
}

export const NodeToolThemeSettingsContext =
  createContext<NodeToolThemeSettingsValue | null>(null);

export function useNodeToolThemeSettings(): NodeToolThemeSettingsValue | null {
  return useContext(NodeToolThemeSettingsContext);
}

export interface DocumentThemeSnapshot {
  readonly scheme: ResolvedColorScheme | null;
  readonly contrast: ThemeContrast;
  readonly textSize: TextSize;
}

const DEFAULT_SNAPSHOT: DocumentThemeSnapshot = {
  scheme: null,
  contrast: DEFAULT_THEME_CONTRAST,
  textSize: DEFAULT_TEXT_SIZE
};

let cachedSnapshot: DocumentThemeSnapshot = DEFAULT_SNAPSHOT;

function readDocumentSnapshotRaw(): DocumentThemeSnapshot {
  if (typeof document === "undefined" || !document.documentElement) {
    return DEFAULT_SNAPSHOT;
  }
  const el = document.documentElement;
  const cls = el.classList;
  let scheme: ResolvedColorScheme | null = null;
  if (cls.contains("light")) {
    scheme = "light";
  } else if (cls.contains("dark")) {
    scheme = "dark";
  } else {
    const attr = el.getAttribute("data-nt-scheme");
    if (attr === "light" || attr === "dark") {
      scheme = attr;
    }
  }

  const contrastAttr = el.getAttribute("data-nt-contrast");
  const contrast: ThemeContrast =
    contrastAttr === "soft" ||
    cls.contains("dark-soft") ||
    cls.contains("light-soft")
      ? "soft"
      : DEFAULT_THEME_CONTRAST;

  const textSizeAttr = el.getAttribute("data-nt-text-size");
  const textSize: TextSize =
    textSizeAttr === "small" ||
    textSizeAttr === "default" ||
    textSizeAttr === "large" ||
    textSizeAttr === "larger"
      ? textSizeAttr
      : DEFAULT_TEXT_SIZE;

  if (
    cachedSnapshot.scheme === scheme &&
    cachedSnapshot.contrast === contrast &&
    cachedSnapshot.textSize === textSize
  ) {
    return cachedSnapshot;
  }
  cachedSnapshot = { scheme, contrast, textSize };
  return cachedSnapshot;
}

const domThemeListeners = new Set<() => void>();
let domThemeObserver: MutationObserver | null = null;

function notifyDomThemeListeners(): void {
  readDocumentSnapshotRaw();
  for (const cb of domThemeListeners) {
    cb();
  }
}

export function applyDocumentColorScheme(scheme: ResolvedColorScheme): void {
  if (typeof document === "undefined" || !document.documentElement) {
    return;
  }
  const el = document.documentElement;
  const other: ResolvedColorScheme = scheme === "light" ? "dark" : "light";
  if (el.classList.contains(other)) {
    el.classList.remove(other);
  }
  if (!el.classList.contains(scheme)) {
    el.classList.add(scheme);
  }
  if (el.getAttribute("data-nt-scheme") !== scheme) {
    el.setAttribute("data-nt-scheme", scheme);
  }
  notifyDomThemeListeners();
}

function subscribeDocumentTheme(listener: () => void): () => void {
  if (
    typeof document === "undefined" ||
    !document.documentElement ||
    typeof MutationObserver === "undefined"
  ) {
    return () => {};
  }
  domThemeListeners.add(listener);
  if (!domThemeObserver) {
    const el = document.documentElement;
    domThemeObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === "class") {
          const cls = el.classList;
          if (cls.contains("light") && el.getAttribute("data-nt-scheme") !== "light") {
            el.setAttribute("data-nt-scheme", "light");
          } else if (cls.contains("dark") && el.getAttribute("data-nt-scheme") !== "dark") {
            el.setAttribute("data-nt-scheme", "dark");
          }
        } else if (record.attributeName === "data-nt-scheme") {
          const attr = el.getAttribute("data-nt-scheme");
          if (attr === "light" && !el.classList.contains("light")) {
            el.classList.remove("dark");
            el.classList.add("light");
          } else if (attr === "dark" && !el.classList.contains("dark")) {
            el.classList.remove("light");
            el.classList.add("dark");
          }
        }
      }
      notifyDomThemeListeners();
    });
    domThemeObserver.observe(el, {
      attributes: true,
      attributeFilter: ["class", "data-nt-scheme", "data-nt-contrast", "data-nt-text-size"]
    });
  }
  return () => {
    domThemeListeners.delete(listener);
    if (domThemeListeners.size === 0 && domThemeObserver) {
      domThemeObserver.disconnect();
      domThemeObserver = null;
    }
  };
}

const SERVER_THEME_SNAPSHOT = (): DocumentThemeSnapshot => DEFAULT_SNAPSHOT;

export function useDocumentThemeSnapshot(): DocumentThemeSnapshot {
  return useSyncExternalStore(
    subscribeDocumentTheme,
    readDocumentSnapshotRaw,
    SERVER_THEME_SNAPSHOT
  );
}

const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

function readSystemMode(): ResolvedColorScheme | undefined {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return undefined;
  }
  const mq = window.matchMedia(SYSTEM_DARK_QUERY);
  if (!mq) {
    return undefined;
  }
  return mq.matches ? "dark" : "light";
}

function subscribeSystemMode(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia(SYSTEM_DARK_QUERY);
  if (!mq) {
    return () => {};
  }
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }
  if (typeof mq.addListener === "function") {
    mq.addListener(listener);
    return () => mq.removeListener(listener);
  }
  return () => {};
}

const SERVER_SYSTEM_MODE = (): ResolvedColorScheme | undefined => undefined;

export function useSystemColorScheme(): ResolvedColorScheme | undefined {
  return useSyncExternalStore(
    subscribeSystemMode,
    readSystemMode,
    SERVER_SYSTEM_MODE
  );
}

export function useColorScheme(): ColorSchemeState {
  const ctx = useContext(NodeToolThemeSettingsContext);
  const domSnapshot = useDocumentThemeSnapshot();
  const detectedSystemMode = useSystemColorScheme();

  const fallbackSetMode = useCallback(
    (next: ColorSchemeMode | null) => {
      const target = next ?? "dark";
      const resolved: ResolvedColorScheme =
        target === "system" ? (readSystemMode() ?? "dark") : target;
      applyDocumentColorScheme(resolved);
    },
    []
  );

  const mode: ColorSchemeMode | undefined = ctx
    ? ctx.mode === "system"
      ? "system"
      : (domSnapshot.scheme ?? ctx.mode)
    : (domSnapshot.scheme ?? undefined);
  const systemMode = ctx ? ctx.systemMode : detectedSystemMode;
  const setMode = ctx ? ctx.setMode : fallbackSetMode;

  return useMemo(
    () => ({ mode, systemMode, setMode }),
    [mode, systemMode, setMode]
  );
}
