/**
 * Focus management, off-screen item reveal, Space-pan/Escape keyboard handling,
 * and viewport drag-and-drop / paste handlers.
 */

import {
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import type { Camera } from "@nodetool-ai/canvas-core/camera";
import type { CanvasPoint } from "@nodetool-ai/canvas-core/gestures";
import {
  asElement,
  hasInteractiveOptOut,
  isActivatableNativeControl,
  isInsideViewport,
  isTextEditableTarget
} from "./interactive.js";
import type { CameraTransitionOptions } from "./types.js";
import type { StageCameraRefs, StageMutableRefs } from "./stageGestureTypes.js";

export interface UseStageKeyboardAndDropOptions {
  readonly refs: StageMutableRefs;
  readonly cameraRefs: StageCameraRefs;
  readonly cancelGesture: () => boolean;
  readonly setCameraWithOptions: (target: Camera, options?: CameraTransitionOptions) => void;
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly hostOnKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  readonly hostOnFocus?: (event: FocusEvent<HTMLElement>) => void;
}

export interface UseStageKeyboardAndDropResult {
  readonly focusedId: string | null;
  readonly forcedVisibleId: string | null;
  readonly spacePanActive: boolean;
  readonly dropping: boolean;
  readonly focusItem: (id: string | null) => void;
  readonly handleKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly handleKeyUp: (event: KeyboardEvent<HTMLElement>) => void;
  readonly handleFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly handleBlur: (event: FocusEvent<HTMLElement>) => void;
  readonly handleDragOver: (event: DragEvent<HTMLDivElement>) => void;
  readonly handleDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  readonly handleDrop: (event: DragEvent<HTMLDivElement>) => void;
  readonly handlePaste: (event: ClipboardEvent<HTMLDivElement>) => void;
}

export function useStageKeyboardAndDrop(
  options: UseStageKeyboardAndDropOptions
): UseStageKeyboardAndDropResult {
  const {
    refs,
    cameraRefs,
    cancelGesture,
    setCameraWithOptions,
    screenToCanvas,
    hostOnKeyDown,
    hostOnFocus
  } = options;

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [forcedVisibleId, setForcedVisibleId] = useState<string | null>(null);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [dropping, setDropping] = useState(false);

  const pendingFocusIdRef = useRef<string | null>(null);

  const tryFocusDomTile = useCallback(
    (id: string): boolean => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl) {
        return false;
      }
      const tiles = viewportEl.querySelectorAll<HTMLElement>("[data-stage-item-id]");
      for (const tile of tiles) {
        if (tile.dataset.stageItemId === id) {
          tile.focus({ preventScroll: true });
          return true;
        }
      }
      return false;
    },
    [refs]
  );

  useLayoutEffect(() => {
    const pending = pendingFocusIdRef.current;
    if (!pending) {
      return;
    }
    if (tryFocusDomTile(pending)) {
      pendingFocusIdRef.current = null;
      setFocusedId(pending);
      setForcedVisibleId(null);
    }
  });

  const focusItem = useCallback(
    (id: string | null) => {
      const viewportEl = refs.viewportRef.current;
      if (id === null) {
        pendingFocusIdRef.current = null;
        setForcedVisibleId(null);
        viewportEl?.focus({ preventScroll: true });
        return;
      }
      const rect = refs.resolvedAbsRectsRef.current.get(id);
      if (!rect) {
        viewportEl?.focus({ preventScroll: true });
        return;
      }
      // Reveal item if its center lies outside viewport.
      const sz = cameraRefs.sizeRef.current;
      const cam = cameraRefs.cameraRef.current;
      if (sz.width > 0 && sz.height > 0) {
        const cx = rect.x + rect.width / 2;
        const cy = rect.y + rect.height / 2;
        const sx = cam.x + cx * cam.zoom;
        const sy = cam.y + cy * cam.zoom;
        if (sx < 0 || sy < 0 || sx > sz.width || sy > sz.height) {
          setCameraWithOptions({
            zoom: cam.zoom,
            x: sz.width / 2 - cx * cam.zoom,
            y: sz.height / 2 - cy * cam.zoom
          });
        }
      }
      if (tryFocusDomTile(id)) {
        pendingFocusIdRef.current = null;
        setFocusedId(id);
        setForcedVisibleId(null);
      } else {
        pendingFocusIdRef.current = id;
        setForcedVisibleId(id);
      }
    },
    [cameraRefs, refs, setCameraWithOptions, tryFocusDomTile]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl || !isInsideViewport(viewportEl, event.target)) {
        return;
      }
      // Active gesture cancellation on Escape.
      if (event.key === "Escape" && cancelGesture()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // Suppress arrow nudges/resizes while a pointer or pinch gesture is active.
      if (
        (refs.gestureRef.current !== null || refs.pinchRef.current !== null) &&
        (event.key === "ArrowLeft" ||
          event.key === "ArrowRight" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowDown")
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // Temporary Space-pan hold when enabled and no item or interactive control has focus.
      if (
        (event.key === " " || event.code === "Space") &&
        (refs.interactionRef.current?.spacePan ?? true)
      ) {
        const targetEl = asElement(event.target);
        const activeEl =
          typeof document !== "undefined" && document.activeElement instanceof Element
            ? document.activeElement
            : null;
        const itemHasFocus =
          Boolean(targetEl?.closest("[data-stage-item-id]")) ||
          Boolean(
            activeEl &&
              viewportEl.contains(activeEl) &&
              activeEl.closest("[data-stage-item-id]")
          );
        const blocked =
          itemHasFocus ||
          hasInteractiveOptOut(event.target, "keys", viewportEl) ||
          isActivatableNativeControl(event.target, viewportEl) ||
          isTextEditableTarget(event.target, viewportEl);
        if (!blocked) {
          event.preventDefault();
          if (!event.repeat) {
            setSpacePanActive(true);
          }
          return;
        }
      }

      hostOnKeyDown?.(event);
    },
    [cancelGesture, hostOnKeyDown, refs]
  );

  const handleKeyUp = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key === " " || event.code === "Space") {
      setSpacePanActive(false);
    }
  }, []);

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl || !isInsideViewport(viewportEl, event.target)) {
        return;
      }
      const el = asElement(event.target);
      const tile = el?.closest<HTMLElement>("[data-stage-item-id]");
      if (tile && viewportEl.contains(tile)) {
        const id = tile.dataset.stageItemId ?? null;
        setFocusedId(id);
        if (id && refs.contactsRef.current.size === 0) {
          let focusVisible = false;
          try {
            focusVisible = tile.matches(":focus-visible");
          } catch {
            focusVisible = false;
          }
          if (focusVisible) {
            const rect = refs.resolvedAbsRectsRef.current.get(id);
            const sz = cameraRefs.sizeRef.current;
            const cam = cameraRefs.cameraRef.current;
            if (rect && sz.width > 0 && sz.height > 0) {
              const cx = rect.x + rect.width / 2;
              const cy = rect.y + rect.height / 2;
              const sx = cam.x + cx * cam.zoom;
              const sy = cam.y + cy * cam.zoom;
              if (sx < 0 || sy < 0 || sx > sz.width || sy > sz.height) {
                setCameraWithOptions({
                  zoom: cam.zoom,
                  x: sz.width / 2 - cx * cam.zoom,
                  y: sz.height / 2 - cy * cam.zoom
                });
              }
            }
          }
        }
      } else {
        setFocusedId(null);
      }
      hostOnFocus?.(event);
    },
    [cameraRefs, hostOnFocus, refs, setCameraWithOptions]
  );

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl) {
        return;
      }
      const next = event.relatedTarget;
      if (!(next instanceof Node && viewportEl.contains(next))) {
        setFocusedId(null);
        setSpacePanActive(false);
      }
    },
    [refs]
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!isInsideViewport(viewportEl, event.target)) {
        return;
      }
      const activePort = refs.portRef.current;
      if (activePort.onDrop && activePort.editable && !activePort.busy) {
        event.preventDefault();
        setDropping(true);
      }
    },
    [refs]
  );

  const handleDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl) {
        return;
      }
      if (!(event.relatedTarget instanceof Node && viewportEl.contains(event.relatedTarget))) {
        setDropping(false);
      }
    },
    [refs]
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!isInsideViewport(viewportEl, event.target)) {
        return;
      }
      setDropping(false);
      const activePort = refs.portRef.current;
      if (!activePort.onDrop || !activePort.editable || activePort.busy) {
        return;
      }
      event.preventDefault();
      const at = screenToCanvas({
        x: Number.isFinite(event.clientX) ? event.clientX : 0,
        y: Number.isFinite(event.clientY) ? event.clientY : 0
      });
      activePort.onDrop(event.dataTransfer, at, event);
    },
    [refs, screenToCanvas]
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      const viewportEl = refs.viewportRef.current;
      if (!viewportEl || !isInsideViewport(viewportEl, event.target)) {
        return;
      }
      if (
        isTextEditableTarget(event.target, viewportEl) ||
        hasInteractiveOptOut(event.target, "keys", viewportEl)
      ) {
        return;
      }
      const activePort = refs.portRef.current;
      if (!activePort.onPaste || !activePort.editable || activePort.busy) {
        return;
      }
      const rect = viewportEl.getBoundingClientRect();
      const sz = cameraRefs.sizeRef.current;
      const at = screenToCanvas({
        x: rect.left + sz.width / 2,
        y: rect.top + sz.height / 2
      });
      activePort.onPaste(event.clipboardData, at, event);
    },
    [cameraRefs, refs, screenToCanvas]
  );

  return {
    focusedId,
    forcedVisibleId,
    spacePanActive,
    dropping,
    focusItem,
    handleKeyDown,
    handleKeyUp,
    handleFocus,
    handleBlur,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handlePaste
  };
}
