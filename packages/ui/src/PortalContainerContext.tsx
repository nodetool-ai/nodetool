/**
 * PortalContainerContext
 *
 * Supplies the target DOM element for portaled overlays (dialogs, popovers,
 * menus, tooltips, selects, sheets). Defaults to document.body so fullscreen
 * containers such as PreviewArea can redirect portals into the browser top
 * layer cleanly.
 */

import { createContext, useCallback, useContext, type ReactNode } from "react";

export type PortalContainerValue = HTMLElement | (() => HTMLElement | null) | null | undefined;

export type PortalContainerTarget = HTMLElement | (() => HTMLElement | null) | undefined;

const PortalContainerContext = createContext<PortalContainerValue>(undefined);

export interface PortalContainerProviderProps {
  /** Target element (or resolver) for nested portals. Omit or pass null for document.body. */
  readonly container?: PortalContainerValue;
  readonly children?: ReactNode;
}

export function PortalContainerProvider({
  container,
  children
}: PortalContainerProviderProps) {
  return (
    <PortalContainerContext.Provider value={container}>
      {children}
    </PortalContainerContext.Provider>
  );
}

function defaultBodyContainer(): HTMLElement | null {
  return typeof document !== "undefined" ? document.body : null;
}

/**
 * Returns the active portal container element immediately, defaulting to
 * document.body in browser environments (and null during SSR).
 */
export function usePortalContainer(): HTMLElement | null {
  const value = useContext(PortalContainerContext);
  const resolved = typeof value === "function" ? value() : value;
  if (resolved) {
    return resolved;
  }
  return defaultBodyContainer();
}

/**
 * Returns a portal container target suitable for MUI `container` props
 * (UI-OPUS-17). Preserves ref-based resolver functions lazily so MUI evaluates
 * them when the portal mounts/opens (after refs are populated) instead of
 * eagerly resolving `null -> document.body` during initial render.
 */
export function usePortalContainerTarget(): PortalContainerTarget {
  const value = useContext(PortalContainerContext);
  const resolveLazy = useCallback((): HTMLElement | null => {
    const resolved = typeof value === "function" ? value() : value;
    return resolved ?? defaultBodyContainer();
  }, [value]);

  if (typeof value === "function") {
    return resolveLazy;
  }
  if (value) {
    return value;
  }
  return typeof document !== "undefined" ? document.body : undefined;
}
