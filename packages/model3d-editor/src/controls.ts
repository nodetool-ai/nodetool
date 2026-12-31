import { useEffect, useState, type RefObject } from "react";
import type { ShortcutOptions } from "./slots.js";

/** Standalone bindings only handle keys from this editor's subtree. */
export function registerLocalShortcut(
  combo: string,
  options: ShortcutOptions
): () => void {
  const root = options.target();
  const handle = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) {
      return;
    }
    if (
      !options.allowInInputs &&
      event.target instanceof Element &&
      event.target.closest("input,textarea,select,[contenteditable=true]")
    ) {
      return;
    }
    const keys = [event.key.toLowerCase()];
    if (event.shiftKey) {
      keys.push("shift");
    }
    if (event.ctrlKey) {
      keys.push("control");
    }
    if (event.metaKey) {
      keys.push("meta");
    }
    if (keys.sort().join("+") === combo) {
      if (options.preventDefault) {
        event.preventDefault();
      }
      options.callback();
    }
  };
  root?.addEventListener("keydown", handle);
  return () => root?.removeEventListener("keydown", handle);
}

export function useSnapModifier(
  target: RefObject<HTMLElement | null>,
  active: boolean
): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const view = target.current?.ownerDocument.defaultView;
    if (!active || !view) {
      return;
    }
    const update = (event: KeyboardEvent) =>
      setHeld(event.ctrlKey || event.metaKey);
    const reset = () => setHeld(false);
    view.addEventListener("keydown", update);
    view.addEventListener("keyup", update);
    view.addEventListener("blur", reset);
    return () => {
      view.removeEventListener("keydown", update);
      view.removeEventListener("keyup", update);
      view.removeEventListener("blur", reset);
      reset();
    };
  }, [target, active]);
  return held;
}

export function downloadModel(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  try {
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
