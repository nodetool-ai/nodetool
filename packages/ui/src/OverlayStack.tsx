/**
 * OverlayStack
 *
 * Coordinates paint order, top-layer-only Escape dismissal, and modal focus
 * ownership across MUI and Base UI overlays. Starts at
 * OVERLAY_STACK_BASE_Z_INDEX (20100) so managed overlays paint above legacy
 * 10000-20000 web modals during migration.
 */

import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from "react";
import { OVERLAY_STACK_BASE_Z_INDEX } from "./tokenSource.js";

export { OVERLAY_STACK_BASE_Z_INDEX };

export type OverlayKind =
  | "dialog"
  | "popover"
  | "menu"
  | "tooltip"
  | "sheet"
  | "custom";

export type OverlayDismissReason = "escape";

export interface OverlayEntry {
  readonly id: string;
  readonly kind: OverlayKind;
  readonly zIndex: number;
  readonly dismissOnEscape: boolean;
  readonly onDismiss?: (reason: OverlayDismissReason) => void;
}

export interface OverlayRegistrationOptions {
  readonly open: boolean;
  readonly kind: OverlayKind;
  readonly dismissOnEscape?: boolean;
  readonly onDismiss?: (reason: OverlayDismissReason) => void;
}

export interface OverlayRegistration {
  readonly id: string;
  /** Managed z-index while open, retained through exit transition until `onExited` fires (UI-OPUS-10). */
  readonly zIndex: number | undefined;
  /** True when this entry is the topmost registered overlay of any kind. */
  readonly isTopmost: boolean;
  /** True when this entry is the topmost modal overlay (excludes tooltips, UI-OPUS-5). */
  readonly isTopmostModal: boolean;
  /** True while registered inside an OverlayStackProvider and open. */
  readonly managed: boolean;
  /**
   * Root `onKeyDown` handler that consumes Escape inside the topmost overlay
   * and stops React synthetic propagation across portals (UI-OPUS-4).
   */
  readonly onKeyDown: (event: ReactKeyboardEvent) => void;
  /** Call from the overlay's transition `onExited` to release retained exit z-index (UI-OPUS-10). */
  readonly onExited: () => void;
}

export interface OverlayStackContextValue {
  readonly baseZIndex: number;
  getEntries(): readonly OverlayEntry[];
  register(entry: Omit<OverlayEntry, "zIndex">): number;
  update(id: string, patch: Partial<Pick<OverlayEntry, "dismissOnEscape" | "onDismiss">>): void;
  unregister(id: string): void;
  getZIndex(id: string): number | undefined;
  isTopmost(id: string): boolean;
  isTopmostModal(id: string): boolean;
  isAtOrBelow(id: string, targetId: string): boolean;
  getTopmostEscapeTarget(): OverlayEntry | undefined;
  getSnapshotFor(id: string): string;
  subscribe(listener: () => void): () => void;
}

function isImeComposingKeyEvent(event: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  return Boolean(event.isComposing || event.keyCode === 229);
}

class OverlayStackStore implements OverlayStackContextValue {
  readonly baseZIndex: number;
  private entries: OverlayEntry[] = [];
  private listeners = new Set<() => void>();

  constructor(baseZIndex: number) {
    this.baseZIndex = baseZIndex;
  }

  getEntries = (): readonly OverlayEntry[] => this.entries;

  register = (entry: Omit<OverlayEntry, "zIndex">): number => {
    const existing = this.entries.find((item) => item.id === entry.id);
    if (existing) {
      return existing.zIndex;
    }
    const maxZ =
      this.entries.length > 0
        ? this.entries[this.entries.length - 1].zIndex
        : this.baseZIndex - 1;
    const zIndex = Math.max(this.baseZIndex, maxZ + 1);
    this.entries = [...this.entries, { ...entry, zIndex }];
    this.emit();
    return zIndex;
  };

  update = (
    id: string,
    patch: Partial<Pick<OverlayEntry, "dismissOnEscape" | "onDismiss">>
  ): void => {
    const index = this.entries.findIndex((item) => item.id === id);
    if (index === -1) {
      return;
    }
    const current = this.entries[index];
    const nextDismiss = patch.dismissOnEscape ?? current.dismissOnEscape;
    const nextOnDismiss = "onDismiss" in patch ? patch.onDismiss : current.onDismiss;
    if (nextDismiss === current.dismissOnEscape && nextOnDismiss === current.onDismiss) {
      return;
    }
    const next = this.entries.slice();
    next[index] = {
      ...current,
      dismissOnEscape: nextDismiss,
      onDismiss: nextOnDismiss
    };
    this.entries = next;
    this.emit();
  };

  unregister = (id: string): void => {
    const next = this.entries.filter((item) => item.id !== id);
    if (next.length === this.entries.length) {
      return;
    }
    this.entries = next;
    this.emit();
  };

  getZIndex = (id: string): number | undefined =>
    this.entries.find((item) => item.id === id)?.zIndex;

  isTopmost = (id: string): boolean => {
    if (this.entries.length === 0) {
      return false;
    }
    return this.entries[this.entries.length - 1].id === id;
  };

  isTopmostModal = (id: string): boolean => {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i].kind !== "tooltip") {
        return this.entries[i].id === id;
      }
    }
    return false;
  };

  isAtOrBelow = (id: string, targetId: string): boolean => {
    const selfIndex = this.entries.findIndex((item) => item.id === id);
    const targetIndex = this.entries.findIndex((item) => item.id === targetId);
    return selfIndex !== -1 && targetIndex >= selfIndex;
  };

  getTopmostEscapeTarget = (): OverlayEntry | undefined => {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.kind === "tooltip" && !entry.dismissOnEscape) {
        continue;
      }
      return entry;
    }
    return undefined;
  };

  getSnapshotFor = (id: string): string => {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) {
      return "";
    }
    const top = this.entries[this.entries.length - 1];
    const topmost = top?.id === id ? 1 : 0;
    const topmostModal = this.isTopmostModal(id) ? 1 : 0;
    return `${entry.zIndex}:${topmost}:${topmostModal}`;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

const OverlayStackContext = createContext<OverlayStackContextValue | null>(null);

export interface OverlayStackProviderProps {
  /** Base z-index for the first registered overlay. Defaults to 20100. */
  readonly baseZIndex?: number;
  readonly children?: ReactNode;
}

export function OverlayStackProvider({
  baseZIndex = OVERLAY_STACK_BASE_Z_INDEX,
  children
}: OverlayStackProviderProps) {
  const storeRef = useRef<OverlayStackStore | null>(null);
  if (storeRef.current === null || storeRef.current.baseZIndex !== baseZIndex) {
    storeRef.current = new OverlayStackStore(baseZIndex);
  }
  const store = storeRef.current;

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposingKeyEvent(event)
      ) {
        return;
      }
      const target = store.getTopmostEscapeTarget();
      if (!target || !target.dismissOnEscape || !target.onDismiss) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      target.onDismiss("escape");
    };
    document.addEventListener("keydown", onKeyDown, false);
    return () => {
      document.removeEventListener("keydown", onKeyDown, false);
    };
  }, [store]);

  return (
    <OverlayStackContext.Provider value={store}>
      {children}
    </OverlayStackContext.Provider>
  );
}

/** Returns the active OverlayStack store, or null if mounted without a provider. */
export function useOverlayStack(): OverlayStackContextValue | null {
  return useContext(OverlayStackContext);
}

const NOOP_SUBSCRIBE = () => () => {};
const CLOSED_SNAPSHOT = () => "";

function parseSnapshot(snapshot: string): {
  zIndex: number | undefined;
  isTopmost: boolean;
  isTopmostModal: boolean;
} {
  if (!snapshot) {
    return { zIndex: undefined, isTopmost: true, isTopmostModal: true };
  }
  const [zRaw, topRaw, modalRaw] = snapshot.split(":");
  const parsedZ = Number(zRaw);
  return {
    zIndex: Number.isFinite(parsedZ) ? parsedZ : undefined,
    isTopmost: topRaw === "1",
    isTopmostModal: modalRaw === "1"
  };
}

/**
 * Registers an open overlay with the nearest OverlayStackProvider (falling back
 * gracefully when mounted without a provider).
 *
 * - Closed overlays do not subscribe to the stack (UI-OPUS-11).
 * - Open overlays subscribe to a primitive per-ID snapshot so unrelated stack
 *   changes (e.g. tooltip hovers) do not re-render unaffected overlays.
 * - Retains the last managed z-index across exit transitions until `onExited`
 *   fires while removing the overlay as an Escape target immediately on close
 *   (UI-OPUS-10).
 */
export function useOverlayRegistration(
  options: OverlayRegistrationOptions
): OverlayRegistration {
  const { open, kind, dismissOnEscape = true, onDismiss } = options;
  const stack = useOverlayStack();
  const id = useId();
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const dismissOnEscapeRef = useRef(dismissOnEscape);
  dismissOnEscapeRef.current = dismissOnEscape;
  const retainedZIndexRef = useRef<number | undefined>(undefined);

  const stableDismiss = useCallback((reason: OverlayDismissReason) => {
    onDismissRef.current?.(reason);
  }, []);

  const isSubscribed = Boolean(stack && open);
  const subscribe = useCallback(
    (listener: () => void) =>
      isSubscribed && stack ? stack.subscribe(listener) : NOOP_SUBSCRIBE(),
    [isSubscribed, stack]
  );
  const getSnapshot = useCallback(
    () => (isSubscribed && stack ? stack.getSnapshotFor(id) : ""),
    [isSubscribed, stack, id]
  );

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, CLOSED_SNAPSHOT);

  useLayoutEffect(() => {
    if (!stack || !open) {
      return;
    }
    const assigned = stack.register({
      id,
      kind,
      dismissOnEscape: dismissOnEscapeRef.current,
      onDismiss: stableDismiss
    });
    retainedZIndexRef.current = assigned;
    return () => {
      stack.unregister(id);
    };
  }, [stack, open, id, kind, stableDismiss]);

  useLayoutEffect(() => {
    if (!stack || !open) {
      return;
    }
    stack.update(id, { dismissOnEscape });
  }, [stack, open, id, dismissOnEscape]);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (
        !stack ||
        !open ||
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposingKeyEvent(event.nativeEvent)
      ) {
        return;
      }
      const target = stack.getTopmostEscapeTarget();
      if (
        !target ||
        !stack.isAtOrBelow(id, target.id) ||
        !target.dismissOnEscape ||
        !target.onDismiss
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation?.();
      target.onDismiss("escape");
    },
    [stack, open, id]
  );

  const onExited = useCallback(() => {
    retainedZIndexRef.current = undefined;
  }, []);

  if (!stack) {
    return {
      id,
      zIndex: undefined,
      isTopmost: true,
      isTopmostModal: true,
      managed: false,
      onKeyDown,
      onExited
    };
  }

  if (!open) {
    return {
      id,
      zIndex: retainedZIndexRef.current,
      isTopmost: false,
      isTopmostModal: false,
      managed: false,
      onKeyDown,
      onExited
    };
  }

  const parsed = parseSnapshot(snapshot);
  const effectiveZ = parsed.zIndex ?? retainedZIndexRef.current ?? stack.baseZIndex;
  retainedZIndexRef.current = effectiveZ;

  return {
    id,
    zIndex: effectiveZ,
    isTopmost: parsed.isTopmost,
    isTopmostModal: parsed.isTopmostModal,
    managed: true,
    onKeyDown,
    onExited
  };
}
