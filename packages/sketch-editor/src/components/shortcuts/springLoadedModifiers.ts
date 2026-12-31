import { useSketchInstance } from "../../stores/SketchInstance.js";
import { useEffect, useRef } from "react";
import { isMac } from "./normalize.js";

// Tools that own Ctrl/Cmd as a tool-specific modifier and must not flip to
// the move tool while the user is interacting with them.
//   - crop, segment: locked-state interactions.
//   - transform: Ctrl on edge = skew, Ctrl on corner = scale-from-center,
//     Ctrl+Alt+Shift = perspective.
const SPRING_BLOCKED_TOOLS = new Set(["crop", "segment", "transform"]);

export interface UseSpringLoadedModifiersOptions {
  /** When true, Ctrl/Cmd spring-load is not applied (e.g. shortcuts overlay open). */
  isSuspended?: () => boolean;
}

function isSpringModifierPhysicalKey(e: KeyboardEvent): boolean {
  return isMac()
    ? e.code === "MetaLeft" || e.code === "MetaRight"
    : e.code === "ControlLeft" || e.code === "ControlRight";
}

function isSpringModifierStillHeld(e: KeyboardEvent): boolean {
  return isMac() ? e.getModifierState("Meta") : e.getModifierState("Control");
}

/**
 * Manages spring-loaded modifier state independently of the shortcut dispatcher.
 *
 * - Ctrl/Cmd held (physical key) → temporarily activates move tool.
 *   Blocked when activeTool is crop or segment. Select allows spring-load but the gesture lock
 *   in usePointerHandlers prevents mid-selection-drag tool switches.
 *
 * Attaches its own capture-phase window listeners. Cleared on window blur.
 */
export function useSpringLoadedModifiers(
  options?: UseSpringLoadedModifiersOptions
): void {
  const sketchInstance = useSketchInstance();
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    const suspended = (): boolean => Boolean(optsRef.current?.isSuspended?.());

    const onKeyDown = (e: KeyboardEvent): void => {
      if (suspended()) {
        return;
      }
      if (e.repeat) return;

      if (isSpringModifierPhysicalKey(e)) {
        const tool = sketchInstance.editor.getState().activeTool;
        if (SPRING_BLOCKED_TOOLS.has(tool)) return;
        e.preventDefault();
        sketchInstance.editor.getState().setTransientMoveModifierHeld(true);
        return;
      }
    };

    const onKeyUp = (e: KeyboardEvent): void => {
      if (suspended()) {
        sketchInstance.editor.getState().setTransientMoveModifierHeld(false);
        return;
      }
      if (isSpringModifierPhysicalKey(e) || !isSpringModifierStillHeld(e)) {
        sketchInstance.editor.getState().setTransientMoveModifierHeld(false);
      }
    };

    const onBlur = (): void => {
      sketchInstance.editor.getState().setTransientMoveModifierHeld(false);
    };

    // Not on the dispatcher: spring-loaded modifiers are hold-to-engage, so
    // they need the keyup edge the store never dispatches.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [sketchInstance.editor]);
}
