import { createContext, useContext } from "react";
import type { Camera, Size } from "@nodetool-ai/canvas-core/camera";
import type { CanvasPoint } from "@nodetool-ai/canvas-core/gestures";
import type { StageSlotContext } from "./types.js";

export type StageItemsContextValue = Pick<
  StageSlotContext,
  "items" | "itemsById" | "absoluteRects"
>;

export interface StageCameraContextValue {
  readonly camera: Camera;
  readonly size: Size;
  canvasToScreen(point: CanvasPoint): CanvasPoint;
  screenToCanvas(point: CanvasPoint): CanvasPoint;
}

export const StageItemsContext = createContext<StageItemsContextValue | null>(null);
export const StageCameraContext = createContext<StageCameraContextValue | null>(null);

export function useStageItems(): StageItemsContextValue {
  const ctx = useContext(StageItemsContext);
  if (!ctx) {
    throw new Error("useStageItems must be used inside <CanvasStage>.");
  }
  return ctx;
}

export function useStageCamera(): StageCameraContextValue {
  const ctx = useContext(StageCameraContext);
  if (!ctx) {
    throw new Error("useStageCamera must be used inside <CanvasStage>.");
  }
  return ctx;
}
