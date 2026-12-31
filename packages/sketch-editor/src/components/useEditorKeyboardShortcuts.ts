import { useSketchInstance } from "../stores/SketchInstance.js";
import { useEffect, useMemo, useRef } from "react";
import type {
  SketchTool,
  BrushSettings,
  PencilSettings,
  EraserSettings,
  BlurSettings,
  CloneStampSettings,
  ShapeSettings,
  SelectSettings
} from "./types/index.js";
import { resolveAction, isInteractiveTarget, focusOwnsKey } from "./shortcuts/dispatcher.js";
import { createActionHandlers } from "./shortcuts/actionHandlers.js";
import { ACTION_REGISTRY } from "./shortcuts/actionRegistry.js";
import { displayCombo } from "./shortcuts/normalize.js";
import { useSpringLoadedModifiers } from "./shortcuts/springLoadedModifiers.js";
import { useSketchSlots, type SketchCommand as ContextCommand } from "../slots.js";
import { offsetSelectionByDocumentDelta } from "./selection/index.js";

type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

function isArrowKey(key: string): key is ArrowKey {
  return key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";
}

export interface UseEditorKeyboardShortcutsParams {
  handleUndo: () => void;
  handleRedo: () => void;
  handleZoomIn: () => void;
  handleZoomOut: () => void;
  handleZoomFit: () => void;
  handleExportPng: () => void;
  handleClearLayer: () => void;
  handleFillLayerWithColor: (color: string) => void;
  handleCopy: () => void;
  handleCut: () => void;
  handlePaste: (preferInternalClipboardFirst?: boolean) => Promise<void>;
  /**
   * Photoshop-style Ctrl+V: pastes the clipboard image into a NEW layer
   * centered on the cursor.
   */
  handlePasteAsNewLayer: () => Promise<string | null>;
  handleNudgeLayer: (
    dx: number,
    dy: number,
    options?: { recordHistory?: boolean; syncOutputs?: boolean }
  ) => void;
  syncSketchOutputsNow: () => void;
  setActiveTool: (tool: SketchTool) => void;
  setZoom: (zoom: number) => void;
  setBrushSettings: (settings: Partial<BrushSettings>) => void;
  setPencilSettings: (settings: Partial<PencilSettings>) => void;
  setEraserSettings: (settings: Partial<EraserSettings>) => void;
  setShapeSettings: (settings: Partial<ShapeSettings>) => void;
  setBlurSettings: (settings: Partial<BlurSettings>) => void;
  setCloneStampSettings: (settings: Partial<CloneStampSettings>) => void;
  setSelectSettings: (settings: Partial<SelectSettings>) => void;
  swapColors: () => void;
  resetColors: () => void;
  togglePanelsHidden: () => void;
  cancelActiveTool: () => void;
  handleInvertLayerColors: () => void;
  handleTransformCommit: () => void;
  handleCropCommit: () => void;
  handleTransformCancel: () => void;
  handleTransformReset: () => void;
  handleTransformUndo: () => void;
  handleTransformRedo: () => void;
  handleLayerViaCopy: () => void;
  handleLayerViaCut: () => void;
  /** Move the active layer one step up ("up") or down ("down") in the stack. */
  handleMoveActiveLayer: (direction: "up" | "down") => void;
  handleFreeTransform: () => void;
  handleRepeatLastTransform: () => void;
  handleRepeatLastTransformOnCopy: () => void;
  /**
   * When true (e.g. keyboard shortcuts overlay open), editor shortcuts are ignored
   * so keys can reach the overlay / on-screen keyboard demo.
   */
  suspendKeyboardShortcuts?: boolean;
}

export function useEditorKeyboardShortcuts(
  params: UseEditorKeyboardShortcutsParams
): void {
  const sketchInstance = useSketchInstance();
  const handlers = useMemo(() => createActionHandlers(sketchInstance.editor), [sketchInstance]);
  const { isCommandMenuShortcut, registerCommands } = useSketchSlots();
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useSpringLoadedModifiers({
    isSuspended: () => Boolean(paramsRef.current.suspendKeyboardShortcuts)
  });

  const heldArrowsRef = useRef<Record<ArrowKey, boolean>>({
    ArrowUp: false,
    ArrowDown: false,
    ArrowLeft: false,
    ArrowRight: false,
  });
  const shiftHeldRef = useRef(false);
  const nudgeRafRef = useRef<number | null>(null);
  const nudgeHistoryPendingRef = useRef(false);

  useEffect(() => {
    const anyArrowHeld = (): boolean => {
      const h = heldArrowsRef.current;
      return h.ArrowUp || h.ArrowDown || h.ArrowLeft || h.ArrowRight;
    };

    const stopNudgeLoop = (): void => {
      if (nudgeRafRef.current !== null) {
        cancelAnimationFrame(nudgeRafRef.current);
        nudgeRafRef.current = null;
      }
      nudgeHistoryPendingRef.current = false;
      paramsRef.current.syncSketchOutputsNow();
    };

    const runNudgeFrame = (): void => {
      nudgeRafRef.current = null;
      if (!anyArrowHeld()) return;

      const step = shiftHeldRef.current ? 10 : 1;
      let dx = 0;
      let dy = 0;
      const held = heldArrowsRef.current;
      if (held.ArrowLeft) dx -= step;
      if (held.ArrowRight) dx += step;
      if (held.ArrowUp) dy -= step;
      if (held.ArrowDown) dy += step;

      if (dx !== 0 || dy !== 0) {
        const recordHistory = nudgeHistoryPendingRef.current;
        nudgeHistoryPendingRef.current = false;
        // When the selection tool is active and a selection mask exists,
        // arrow keys nudge the selection (matches Photoshop/Affinity). This
        // is purely a selection offset — the underlying pixels stay put.
        // Falls back to the regular layer nudge for every other tool, and
        // also when there's no selection to move.
        const sketchState = sketchInstance.editor.getState();
        const sel = sketchState.selection;
        if (sketchState.activeTool === "select" && sel) {
          sketchState.setSelection(
            offsetSelectionByDocumentDelta(sel, dx, dy)
          );
          if (recordHistory) {
            sketchState.pushHistory("nudge selection", undefined, {
              selectionOnly: true
            });
          }
        } else {
          paramsRef.current.handleNudgeLayer(dx, dy, {
            recordHistory,
            syncOutputs: false
          });
        }
      }

      if (anyArrowHeld()) {
        nudgeRafRef.current = requestAnimationFrame(runNudgeFrame);
      } else {
        stopNudgeLoop();
      }
    };

    const keydownHandler = (e: KeyboardEvent): void => {
      // Let interactive controls (inputs, comboboxes, etc.) handle their own events.
      if (isInteractiveTarget(document.activeElement)) return;
      if (focusOwnsKey(document.activeElement, e)) return;

      if (paramsRef.current.suspendKeyboardShortcuts) {
        return;
      }
      // The app's command menu owns Cmd/Ctrl+K on every view.
      if (isCommandMenuShortcut?.(e)) {
        return;
      }

      // Prevent all sketch key events from bleeding into the node editor.
      e.stopPropagation();

      // Track Shift for the nudge step multiplier.
      if (e.key === "Shift" || e.code === "ShiftLeft" || e.code === "ShiftRight") {
        shiftHeldRef.current = true;
        return;
      }

      // Arrow keys drive the held-nudge RAF loop — handled here, not via the catalog.
      if (isArrowKey(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (e.shiftKey) shiftHeldRef.current = true;
        heldArrowsRef.current[e.key] = true;
        if (nudgeRafRef.current === null) {
          nudgeHistoryPendingRef.current = true;
          runNudgeFrame();
        }
        return;
      }

      const actionId = resolveAction(e, { activeTool: sketchInstance.editor.getState().activeTool });
      if (!actionId) return;

      e.preventDefault();
      handlers[actionId]?.(e, paramsRef.current);
    };

    const keyupHandler = (e: KeyboardEvent): void => {
      // Release held keys whatever has focus now: an arrow pressed on the
      // canvas and released on a control must still end the nudge loop.
      if (e.key === "Shift" || e.code === "ShiftLeft" || e.code === "ShiftRight") {
        shiftHeldRef.current = false;
      }
      const releasedArrow = isArrowKey(e.key) && heldArrowsRef.current[e.key];
      if (releasedArrow) {
        heldArrowsRef.current[e.key] = false;
        if (!anyArrowHeld()) stopNudgeLoop();
      }

      if (isInteractiveTarget(document.activeElement)) return;
      if (focusOwnsKey(document.activeElement, e)) return;

      if (paramsRef.current.suspendKeyboardShortcuts) {
        return;
      }

      e.stopPropagation();

      if (releasedArrow) {
        e.preventDefault();
      }
    };

    const blurHandler = (): void => {
      shiftHeldRef.current = false;
      const hadArrowHeld = anyArrowHeld();
      heldArrowsRef.current = {
        ArrowUp: false,
        ArrowDown: false,
        ArrowLeft: false,
        ArrowRight: false
      };
      if (hadArrowHeld) {
        stopNudgeLoop();
      }
    };

    // Not on the dispatcher: this is the sketch editor's own action registry —
    // capture phase (to beat the canvas), keyup for arrow-nudge batching, and a
    // suspend flag the store has no equivalent for.
    window.addEventListener("keydown", keydownHandler, true);
    window.addEventListener("keyup", keyupHandler, true);
    window.addEventListener("blur", blurHandler);

    return () => {
      window.removeEventListener("keydown", keydownHandler, true);
      window.removeEventListener("keyup", keyupHandler, true);
      window.removeEventListener("blur", blurHandler);
      if (nudgeRafRef.current !== null) {
        cancelAnimationFrame(nudgeRafRef.current);
        nudgeRafRef.current = null;
      }
      const hadArrowHeld = anyArrowHeld();
      heldArrowsRef.current = { ArrowUp: false, ArrowDown: false, ArrowLeft: false, ArrowRight: false };
      if (hadArrowHeld) paramsRef.current.syncSketchOutputsNow();
    };
  }, [isCommandMenuShortcut, sketchInstance.editor, handlers]);

  useEffect(() => {
    if (!params.suspendKeyboardShortcuts) {
      return;
    }
    if (nudgeRafRef.current !== null) {
      cancelAnimationFrame(nudgeRafRef.current);
      nudgeRafRef.current = null;
    }
    nudgeHistoryPendingRef.current = false;
    heldArrowsRef.current = {
      ArrowUp: false,
      ArrowDown: false,
      ArrowLeft: false,
      ArrowRight: false
    };
    shiftHeldRef.current = false;
    paramsRef.current.syncSketchOutputsNow();
    sketchInstance.editor.getState().setTransientMoveModifierHeld(false);
  }, [sketchInstance.editor, params.suspendKeyboardShortcuts]);

  // The same actions in the command menu. Mode-only actions (transform, crop)
  // and the held-key ones (nudge, opacity digits) only make sense as keys.
  const commands = useMemo<ContextCommand[]>(
    () =>
      ACTION_REGISTRY.filter(
        (action) =>
          !action.displayGroup.startsWith("Mode:") &&
          action.id !== "tool-opacity-preset" &&
          handlers[action.id] !== undefined
      ).map((action) => ({
        id: action.id,
        label: action.displayGroup === "Tools" ? `${action.label} Tool` : action.label,
        keywords: [action.displayGroup],
        shortcut: displayCombo(action.id) || undefined,
        run: () =>
          handlers[action.id]?.(
            new KeyboardEvent("keydown"),
            paramsRef.current
          )
      })),
    [handlers]
  );
  useEffect(() => {
    if (!params.suspendKeyboardShortcuts) {
      return registerCommands?.(commands);
    }
    return undefined;
  }, [registerCommands, commands, params.suspendKeyboardShortcuts]);
}
