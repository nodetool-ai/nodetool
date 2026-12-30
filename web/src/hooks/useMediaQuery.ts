import { useEffect, useState } from "react";

export type BreakpointKey = "xs" | "sm" | "md" | "lg" | "xl";

/** Canonical viewport breakpoints matching `TOKEN_BREAKPOINTS` in `@nodetool-ai/ui`. */
export const BREAKPOINTS: Record<BreakpointKey, number> = {
  xs: 0,
  sm: 600,
  md: 900,
  lg: 1200,
  xl: 1536
};

const BREAKPOINT_ORDER: readonly BreakpointKey[] = ["xs", "sm", "md", "lg", "xl"];

export interface MediaQueryBreakpoints {
  values: Record<BreakpointKey, number>;
  up: (key: BreakpointKey | number) => string;
  down: (key: BreakpointKey | number) => string;
  between: (start: BreakpointKey | number, end: BreakpointKey | number) => string;
  only: (key: BreakpointKey) => string;
}

export interface MediaQueryTheme {
  breakpoints: MediaQueryBreakpoints;
}

export interface UseMediaQueryOptions {
  /** Fallback returned when `window.matchMedia` is unavailable (SSR / jsdom). Defaults to `false`. */
  defaultMatches?: boolean;
  /** Accepted for API compatibility with MUI's `useMediaQuery`. */
  noSsr?: boolean;
}

function breakpointValue(key: BreakpointKey | number): number {
  return typeof key === "number" ? key : BREAKPOINTS[key];
}

export function mediaQueryUp(key: BreakpointKey | number): string {
  return `(min-width: ${breakpointValue(key)}px)`;
}

export function mediaQueryDown(key: BreakpointKey | number): string {
  const value = breakpointValue(key);
  return `(max-width: ${Math.max(0, value - 0.05)}px)`;
}

export function mediaQueryBetween(
  start: BreakpointKey | number,
  end: BreakpointKey | number
): string {
  const min = breakpointValue(start);
  const max = Math.max(0, breakpointValue(end) - 0.05);
  return `(min-width: ${min}px) and (max-width: ${max}px)`;
}

export function mediaQueryOnly(key: BreakpointKey): string {
  const idx = BREAKPOINT_ORDER.indexOf(key);
  if (idx === -1 || idx === BREAKPOINT_ORDER.length - 1) {
    return mediaQueryUp(key);
  }
  return mediaQueryBetween(key, BREAKPOINT_ORDER[idx + 1]);
}

const DEFAULT_MEDIA_QUERY_THEME: MediaQueryTheme = {
  breakpoints: {
    values: BREAKPOINTS,
    up: (key) => `@media ${mediaQueryUp(key)}`,
    down: (key) => `@media ${mediaQueryDown(key)}`,
    between: (start, end) => `@media ${mediaQueryBetween(start, end)}`,
    only: (key) => `@media ${mediaQueryOnly(key)}`
  }
};

function normalizeMediaQuery(raw: string): string {
  return raw.replace(/^@media\s*/i, "").trim();
}

function getMatches(query: string, defaultMatches: boolean): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return defaultMatches;
  }
  return window.matchMedia(query).matches;
}

/**
 * Native `window.matchMedia` hook compatible with MUI's `useMediaQuery(queryOrFn)` signature.
 * Strips any leading `@media ` prefix and safely defaults to `false` when `window.matchMedia`
 * is unavailable (SSR / jsdom).
 */
export function useMediaQuery(
  queryInput: string | ((theme: MediaQueryTheme) => string),
  options?: UseMediaQueryOptions
): boolean {
  const defaultMatches = options?.defaultMatches ?? false;
  const rawQuery = typeof queryInput === "function" ? queryInput(DEFAULT_MEDIA_QUERY_THEME) : queryInput;
  const query = normalizeMediaQuery(rawQuery);

  const [matches, setMatches] = useState<boolean>(() => getMatches(query, defaultMatches));

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      setMatches(defaultMatches);
      return;
    }

    const mediaQueryList = window.matchMedia(query);
    setMatches(mediaQueryList.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setMatches(event.matches);
    };

    if (typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", handleChange);
      return () => {
        mediaQueryList.removeEventListener("change", handleChange);
      };
    }

    // Legacy MediaQueryList fallback for older jsdom / browser mocks
    const legacyList = mediaQueryList as MediaQueryList & {
      addListener?: (cb: (event: MediaQueryListEvent) => void) => void;
      removeListener?: (cb: (event: MediaQueryListEvent) => void) => void;
    };
    if (typeof legacyList.addListener === "function") {
      legacyList.addListener(handleChange);
      return () => {
        legacyList.removeListener?.(handleChange);
      };
    }
    return undefined;
  }, [query, defaultMatches]);

  return matches;
}

export default useMediaQuery;
