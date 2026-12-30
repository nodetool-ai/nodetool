/**
 * Provides the active `<CanvasStage>` handle ref to creative canvas chrome
 * mounted outside the stage slots (toolbars, agent status steps, take reveal).
 */

import { createContext, useContext, type RefObject } from "react";
import type { StageHandle } from "@nodetool-ai/canvas-stage";

export const CanvasStageHandleContext =
  createContext<RefObject<StageHandle | null> | null>(null);

export const useCanvasStageHandleRef = (): RefObject<StageHandle | null> | null =>
  useContext(CanvasStageHandleContext);
