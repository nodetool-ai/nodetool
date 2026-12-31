/**
 * Rendering module barrel export
 *
 * Provides the SketchRuntime interface, Canvas2D implementation,
 * WebGPU implementation, and runtime factory.
 */

export type {
  SketchRuntime,
  DirtyRect,
  ActiveStrokeInfo,
  ResolvedLayerBitmap
} from "./types.js";

export { Canvas2DRuntime } from "./Canvas2DRuntime.js";
export {
  isWebGPUAvailable,
  initWebGPU,
  createRuntime
} from "./initWebGPU.js";
export type { WebGPUInitResult } from "./initWebGPU.js";
