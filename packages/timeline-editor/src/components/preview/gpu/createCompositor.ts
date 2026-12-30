import { Canvas2DCompositor } from "./canvas2dCompositor.js";
import type { CompositorInitResult, TimelineCompositor } from "./types.js";
import {
  logPreviewFailure,
  type PreviewFailureHandler
} from "../previewFailure.js";

export type CompositorBackend = "webgpu" | "canvas2d";

interface CreateCompositorResult {
  compositor: TimelineCompositor;
  backend: CompositorBackend;
  init: CompositorInitResult;
}

/**
 * Create and initialise a timeline compositor for `canvas`, preferring WebGPU
 * and falling back to a Canvas2D implementation when WebGPU is unavailable.
 *
 * The fallback keeps the live preview and the offline export working on
 * browsers without WebGPU and in headless CI where SwiftShader's WebGPU fails
 * to initialise — so documentation screenshots still capture composited frames
 * instead of a "WebGPU not available" placeholder.
 *
 * The WebGPU backend (and its typegpu/GPU bundle) is dynamically imported only
 * when `navigator.gpu` is present, so a browser without WebGPU never pays to
 * load it. When WebGPU fails before it ever claims the canvas context — the
 * common case: no adapter — the same canvas is reused for Canvas2D. The
 * returned `compositor` is already initialised when `init.ok` is true; the
 * caller owns disposing it. `webgpu: false` goes straight to Canvas2D.
 */
export async function createCompositor(
  canvas: HTMLCanvasElement,
  onFailure?: PreviewFailureHandler,
  options: { webgpu?: boolean } = {}
): Promise<CreateCompositorResult> {
  if (options.webgpu !== false && typeof navigator !== "undefined" && navigator.gpu) {
    let gpu: TimelineCompositor | undefined;
    try {
      const { WebGPUCompositor } = await import("./compositor.js");
      gpu = new WebGPUCompositor(onFailure);
      const gpuInit = await gpu.init(canvas);
      if (gpuInit.ok) {
        return { compositor: gpu, backend: "webgpu", init: gpuInit };
      }
      if (!gpuInit.unavailable) {
        logPreviewFailure({
          stage: "gpu-init",
          error: new Error(gpuInit.reason ?? "WebGPU initialization failed")
        });
      }
      gpu.dispose();
    } catch (error) {
      logPreviewFailure({ stage: "gpu-init", error });
      gpu?.dispose();
    }
  }

  const canvas2d = new Canvas2DCompositor();
  const init = await canvas2d.init(canvas);
  return { compositor: canvas2d, backend: "canvas2d", init };
}
