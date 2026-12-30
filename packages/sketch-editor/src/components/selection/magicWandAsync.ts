import {
  magicWandFromRgba,
  magicWandNonContiguousFromRgba
} from "./selectionMask.js";

interface MagicWandSelectionRequest {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  seedX: number;
  seedY: number;
  tolerance: number;
  contiguous: boolean;
}

interface MagicWandWorkerRequest extends Omit<MagicWandSelectionRequest, "rgba"> {
  id: number;
  rgbaBuffer: ArrayBuffer;
}

interface MagicWandWorkerResponse {
  id: number;
  maskBuffer?: ArrayBuffer;
  error?: string;
}

function createAbortError(): Error {
  const error = new Error("Magic wand request aborted");
  error.name = "AbortError";
  return error;
}

function computeMagicWandSelection(
  request: MagicWandSelectionRequest
): Uint8ClampedArray {
  const imageData = {
    width: request.width,
    height: request.height,
    data: request.rgba
  } as ImageData;

  return request.contiguous
    ? magicWandFromRgba(
        imageData,
        request.seedX,
        request.seedY,
        request.tolerance
      )
    : magicWandNonContiguousFromRgba(
        imageData,
        request.seedX,
        request.seedY,
        request.tolerance
      );
}

export function runMagicWandSelectionAsync(
  request: MagicWandSelectionRequest,
  signal?: AbortSignal
): Promise<Uint8ClampedArray> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  if (typeof Worker === "undefined") {
    return Promise.resolve(computeMagicWandSelection(request));
  }

  // One worker per gesture. Cancelling a selection stops the computation and
  // cannot reject a request from a different canvas.
  const worker = new Worker(new URL("./magicWandWorker.js", import.meta.url), { type: "module" });
  const id = 1;
  let abortHandler: (() => void) | undefined;
  return new Promise<Uint8ClampedArray>((resolve, reject) => {
    abortHandler = () => reject(createAbortError());
    signal?.addEventListener("abort", abortHandler, { once: true });
    worker.addEventListener("message", ({ data }: MessageEvent<MagicWandWorkerResponse>) => {
      if (data.error || !data.maskBuffer) {
        reject(new Error(data.error ?? "Magic wand worker returned no mask."));
      } else {
        resolve(new Uint8ClampedArray(data.maskBuffer));
      }
    });
    worker.addEventListener("error", (event) => reject(event.error ?? new Error(event.message)));
    const { buffer: srcBuf, byteOffset, byteLength } = request.rgba;
    const rgbaBuffer = srcBuf.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer;

    const message: MagicWandWorkerRequest = {
      id,
      rgbaBuffer,
      width: request.width,
      height: request.height,
      seedX: request.seedX,
      seedY: request.seedY,
      tolerance: request.tolerance,
      contiguous: request.contiguous
    };
    worker.postMessage(message, [message.rgbaBuffer]);
  }).finally(() => {
    if (abortHandler) {
      signal?.removeEventListener("abort", abortHandler);
    }
    worker.terminate();
  });
}
