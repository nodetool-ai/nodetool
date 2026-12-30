/**
 * Framework-free responsive media query hooks backed by TOKEN_BREAKPOINTS.
 * Uses `useSyncExternalStore` to avoid hydration mismatches and stale frames
 * (UI-OPUS-18).
 */
import { useCallback, useSyncExternalStore } from "react";
import { TOKEN_BREAKPOINTS } from "../tokenSource.js";

export type BreakpointKey = keyof typeof TOKEN_BREAKPOINTS;

/**
 * Strip a leading `@media ` prefix so MUI `theme.breakpoints.*` strings work
 * identically with `window.matchMedia()` (OPUS-10).
 */
export function normalizeMediaQuery(query: string): string {
  return query.trim().replace(/^@media\s+/i, "").trim();
}

const SERVER_SNAPSHOT = () => false;

/**
 * Subscribe to a CSS media query via `window.matchMedia`.
 * Accepts both bare queries (`(max-width: 599.95px)`) and `@media`-prefixed
 * queries (`@media (max-width: 599.95px)`). SSR-safe (returns `false`).
 */
export function useMediaQuery(query: string): boolean {
  const normalized = normalizeMediaQuery(query);

  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const mql = window.matchMedia(normalized);
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onChange);
        return () => {
          mql.removeEventListener("change", onChange);
        };
      }
      mql.addListener(onChange);
      return () => {
        mql.removeListener(onChange);
      };
    },
    [normalized]
  );

  const getSnapshot = useCallback((): boolean => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(normalized).matches;
  }, [normalized]);

  return useSyncExternalStore(subscribe, getSnapshot, SERVER_SNAPSHOT);
}

/**
 * Returns `true` when the viewport width is strictly below the given semantic
 * breakpoint (`sm` = 600px, `md` = 900px, `lg` = 1200px, `xl` = 1536px).
 * Matches MUI's `theme.breakpoints.down(bp)` threshold (`bp - 0.05px`).
 */
export function useBreakpointDown(breakpoint: BreakpointKey): boolean {
  const maxWidth = TOKEN_BREAKPOINTS[breakpoint] - 0.05;
  return useMediaQuery(`(max-width: ${maxWidth}px)`);
}
