/**
 * useColorActions
 *
 * Eyedropper handling, foreground/background color management,
 * and S+drag brush-size changes.
 */

import { useSketchInstance } from "../../stores/SketchInstance.js";
import { useCallback, useEffect, useRef } from "react";
import type { SketchTool } from "../types/index.js";
import { isShapeTool, mergeRgbHexIntoColor } from "../types/index.js";

interface UseColorActionsParams {
  activeTool: SketchTool;
  setForegroundColor: (color: string) => void;
  setBrushSettings: (settings: { color?: string; size?: number }) => void;
  setPencilSettings: (settings: { color?: string; size?: number }) => void;
  setEraserSettings: (settings: { size?: number }) => void;
  setFillSettings: (settings: { color?: string }) => void;
  setBlurSettings: (settings: { size?: number }) => void;
  setCloneStampSettings: (settings: { size?: number }) => void;
  setShapeSettings: (settings: { strokeColor?: string }) => void;
  setGradientSettings: (settings: { startColor?: string }) => void;
}

/** Sync the foreground color into the given tool's color setting. */
function syncFgToTool(
  tool: SketchTool,
  color: string,
  setBrushSettings: (s: { color?: string }) => void,
  setPencilSettings: (s: { color?: string }) => void,
  setFillSettings: (s: { color?: string }) => void,
  setShapeSettings: (s: { strokeColor?: string }) => void,
  setGradientSettings: (s: { startColor?: string }) => void
): void {
  if (tool === "brush") {
    setBrushSettings({ color });
  } else if (tool === "pencil") {
    setPencilSettings({ color });
  } else if (tool === "fill") {
    setFillSettings({ color });
  } else if (isShapeTool(tool)) {
    setShapeSettings({ strokeColor: color });
  } else if (tool === "gradient") {
    setGradientSettings({ startColor: color });
  }
}

export interface UseColorActionsReturn {
  handleEyedropperPick: (color: string) => void;
  handleBrushSizeChange: (size: number) => void;
}

export function useColorActions({
  activeTool,
  setForegroundColor,
  setBrushSettings,
  setPencilSettings,
  setEraserSettings,
  setFillSettings,
  setBlurSettings,
  setCloneStampSettings,
  setShapeSettings,
  setGradientSettings
}: UseColorActionsParams): UseColorActionsReturn {
  const sketchInstance = useSketchInstance();
  // ─── Sync foreground color on tool change ───────────────────────
  const prevToolRef = useRef(activeTool);
  useEffect(() => {
    if (prevToolRef.current !== activeTool) {
      prevToolRef.current = activeTool;
      const fg = sketchInstance.editor.getState().foregroundColor;
      syncFgToTool(
        activeTool,
        fg,
        setBrushSettings,
        setPencilSettings,
        setFillSettings,
        setShapeSettings,
        setGradientSettings
      );
    }
  }, [
    sketchInstance.editor,
    activeTool,
    setBrushSettings,
    setPencilSettings,
    setFillSettings,
    setShapeSettings,
    setGradientSettings
  ]);

  // ─── Eyedropper tool and Alt+click ──────────
  const handleEyedropperPick = useCallback(
    (color: string) => {
      const fg = sketchInstance.editor.getState().foregroundColor;
      const merged = mergeRgbHexIntoColor(color, fg);
      setForegroundColor(merged);
      syncFgToTool(
        activeTool,
        merged,
        setBrushSettings,
        setPencilSettings,
        setFillSettings,
        setShapeSettings,
        setGradientSettings
      );
    },
    [
      sketchInstance.editor,
      activeTool,
      setForegroundColor,
      setBrushSettings,
      setPencilSettings,
      setFillSettings,
      setShapeSettings,
      setGradientSettings
    ]
  );

  // ─── S + drag brush size change ────────────────────────────────
  const handleBrushSizeChange = useCallback(
    (size: number) => {
      const tool = activeTool;
      if (tool === "brush") {
        setBrushSettings({ size });
      } else if (tool === "pencil") {
        setPencilSettings({ size });
      } else if (tool === "eraser") {
        setEraserSettings({ size });
      } else if (tool === "blur") {
        setBlurSettings({ size });
      } else if (tool === "clone_stamp") {
        setCloneStampSettings({ size });
      } else {
        setBrushSettings({ size });
      }
    },
    [
      activeTool,
      setBrushSettings,
      setPencilSettings,
      setEraserSettings,
      setBlurSettings,
      setCloneStampSettings
    ]
  );

  return { handleEyedropperPick, handleBrushSizeChange };
}
