import { useCallback, useEffect, useRef } from "react";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";

/** How long typing has to pause before an autosave fires. */
export const AUTOSAVE_DELAY_MS = 1000;

interface UseDebouncedAutosaveOptions<T> {
  /** The current content. A change restarts the wait. */
  value: T;
  /** Off for read-only or not-yet-loaded documents. */
  enabled: boolean;
  dirty: boolean;
  saving: boolean;
  /** The last save failed. The same content is not retried on its own. */
  failed: boolean;
  /**
   * Persist the given value. Returning a Promise allows the controller to
   * serialize edits made during an in-flight save or right before close/View.
   */
  save: (value: T) => void | Promise<unknown>;
  /** When true (e.g. external conflict), pause autosave and skip flushes. */
  blocked?: boolean;
  /**
   * Optional workspace tab id kept marked saving/dirty in `DocumentDraftStore`
   * until any serialized background flush settles.
   */
  tabId?: string;
  delayMs?: number;
}

interface DebouncedAutosaveController<T> {
  latestValue: T;
  enabled: boolean;
  dirty: boolean;
  saving: boolean;
  failed: boolean;
  blocked: boolean;
  save: (value: T) => void | Promise<unknown>;
  tabId: string | undefined;
  inFlight: Promise<void> | null;
  inFlightValue: { value: T } | null;
  pendingFlush: boolean;
  unmounted: boolean;
  everEnabled: boolean;
  timer: number | null;
  attempted: { value: T } | null;
}

const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === "object" &&
  value !== null &&
  "then" in value &&
  typeof (value as { then?: unknown }).then === "function";

/**
 * Saves a text document a moment after the last edit, for editors whose
 * document bar shows the save status instead of a Save button (SVG, CSV).
 * A failed save waits for the next edit or the status's Retry, so a broken
 * connection does not retry in a loop. Pending edits are serialized behind any
 * in-flight request and flushed when leaving edit mode or closing the tab.
 */
export const useDebouncedAutosave = <T>({
  value,
  enabled,
  dirty,
  saving,
  failed,
  save,
  blocked = false,
  tabId,
  delayMs = AUTOSAVE_DELAY_MS
}: UseDebouncedAutosaveOptions<T>): { saveNow: () => void } => {
  const controllerRef = useRef<DebouncedAutosaveController<T> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = {
      latestValue: value,
      enabled,
      dirty,
      saving,
      failed,
      blocked,
      save,
      tabId,
      inFlight: null,
      inFlightValue: null,
      pendingFlush: false,
      unmounted: false,
      everEnabled: enabled,
      timer: null,
      attempted: null
    };
  }

  const controller = controllerRef.current;
  controller.latestValue = value;
  controller.enabled = enabled;
  controller.dirty = dirty;
  controller.saving = saving;
  controller.failed = failed;
  controller.blocked = blocked;
  controller.save = save;
  controller.tabId = tabId;
  if (enabled) {
    controller.everEnabled = true;
  }

  const clearTimer = useCallback(() => {
    const ctrl = controllerRef.current;
    if (ctrl && ctrl.timer !== null) {
      window.clearTimeout(ctrl.timer);
      ctrl.timer = null;
    }
  }, []);

  const runSave = useCallback((force = false, fromInFlight = false) => {
    const ctrl = controllerRef.current;
    if (!ctrl || ctrl.blocked) {
      return;
    }
    if (!force && !ctrl.dirty && !ctrl.unmounted) {
      return;
    }
    if (ctrl.inFlight !== null) {
      if (
        !ctrl.inFlightValue ||
        !Object.is(ctrl.inFlightValue.value, ctrl.latestValue)
      ) {
        ctrl.pendingFlush = true;
      }
      return;
    }
    if (ctrl.saving && !fromInFlight) {
      return;
    }

    clearTimer();
    const snapshot = ctrl.latestValue;
    ctrl.attempted = { value: snapshot };
    const result = ctrl.save(snapshot);

    if (isPromiseLike(result)) {
      ctrl.inFlightValue = { value: snapshot };
      const trackingTabId = ctrl.tabId;
      if (trackingTabId) {
        useDocumentDraftStore.getState().setSaving(trackingTabId, true);
      }
      const flight = Promise.resolve(result).then(
        () => {
          ctrl.inFlight = null;
          ctrl.inFlightValue = null;
          const hasNewerDraft = !Object.is(ctrl.latestValue, snapshot);
          if (ctrl.pendingFlush && !ctrl.blocked && hasNewerDraft) {
            ctrl.pendingFlush = false;
            runSave(true, true);
            return;
          }
          ctrl.pendingFlush = false;
          if (trackingTabId) {
            const drafts = useDocumentDraftStore.getState();
            drafts.setSaving(trackingTabId, false);
            if (ctrl.unmounted) {
              drafts.setDirty(trackingTabId, false);
            }
          }
        },
        () => {
          ctrl.inFlight = null;
          ctrl.inFlightValue = null;
          ctrl.pendingFlush = false;
          if (trackingTabId) {
            const drafts = useDocumentDraftStore.getState();
            drafts.setSaving(trackingTabId, false);
            if (ctrl.unmounted) {
              drafts.setDirty(trackingTabId, false);
            }
          }
        }
      );
      ctrl.inFlight = flight;
    }
  }, [clearTimer]);

  const prevEnabledRef = useRef(enabled);

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl) {
      return;
    }

    // Switching out of edit mode (e.g. Edit -> View) before the debounce
    // expires flushes pending edits instead of dropping them. When a save is
    // already in flight, compare directly against the in-flight value even if
    // reverting to the old baseline temporarily makes `dirty` false.
    if (prevEnabledRef.current && !enabled) {
      prevEnabledRef.current = enabled;
      if (!blocked) {
        if (ctrl.inFlight !== null) {
          if (!ctrl.inFlightValue || !Object.is(ctrl.inFlightValue.value, value)) {
            ctrl.pendingFlush = true;
          }
        } else if (
          dirty &&
          !saving &&
          (!failed || !ctrl.attempted || !Object.is(ctrl.attempted.value, value))
        ) {
          runSave();
        }
      }
      return;
    }
    prevEnabledRef.current = enabled;

    if (!enabled || !dirty || saving || blocked || ctrl.inFlight !== null) {
      return;
    }
    if (failed && ctrl.attempted && Object.is(ctrl.attempted.value, value)) {
      return;
    }
    ctrl.timer = window.setTimeout(() => {
      ctrl.timer = null;
      runSave();
    }, delayMs);
    return clearTimer;
  }, [value, enabled, dirty, saving, failed, blocked, delayMs, runSave, clearTimer]);

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (ctrl) {
      ctrl.unmounted = false;
    }
    return () => {
      const current = controllerRef.current;
      if (!current) {
        return;
      }
      current.unmounted = true;
      clearTimer();

      const wasExplicitlyDiscarded = Boolean(
        current.tabId &&
          current.dirty &&
          useDocumentDraftStore.getState().dirtyTabs[current.tabId] === undefined
      );
      if (wasExplicitlyDiscarded || current.blocked) {
        return;
      }

      if (current.inFlight !== null) {
        if (
          !current.inFlightValue ||
          !Object.is(current.inFlightValue.value, current.latestValue)
        ) {
          current.pendingFlush = true;
        }
        return;
      }

      if (
        (current.enabled || current.everEnabled) &&
        current.dirty &&
        !current.saving &&
        (!current.failed ||
          !current.attempted ||
          !Object.is(current.attempted.value, current.latestValue))
      ) {
        runSave(true);
      }
    };
  }, [clearTimer, runSave]);

  const saveNow = useCallback(() => {
    runSave(true);
  }, [runSave]);

  return { saveNow };
};
