/**
 * Lightweight runtime helpers for generation services and sidecars without
 * importing the full provider barrel (`./providers/index.js`).
 */
export {
  generationRegistry,
  generationDeliveryOf,
  type CompletedGeneration,
  type GenerationDelivery,
  type GenerationOutcome
} from "./generation-registry.js";
export {
  getCostReconciler,
  registerCostReconciler,
  type CostReconcileInput,
  type CostReconciler,
  type ReconciledCost
} from "./cost-reconciler.js";
export {
  FAL_PROVIDER_ID,
  FAL_QUEUE_ORIGIN,
  FAL_QUEUE_STATES,
  createFalQueueOperations,
  decodeFalQueueResult,
  falSubmitAndWait,
  type FalQueueOperations,
  type FalQueueOperationsOptions,
  type FalQueueResult,
  type FalQueueState,
  type FalQueueSubmission,
  type FalQueueSubmitInput
} from "./providers/fal-queue.js";
export {
  fetchExternalMedia,
  privateMediaFetchAllowed
} from "./external-media-fetch.js";
export {
  IMAGE_MIME_TO_EXT,
  SVG_MIME,
  bytesToImageDataUri,
  detectImageMime,
  extForImageMime,
  isSvgBytes,
  sniffImageMime
} from "./providers/image-mime.js";
export {
  extractJson,
  generateStructured,
  messageText,
  type StructuredCallArgs
} from "./providers/structured-output.js";
export {
  runNativeWebSearch,
  type NativeWebSearchResult,
  type NativeWebSource
} from "./providers/native-web-search.js";
export { rasterizeSvgInput } from "./image-codec.js";
export { loadMediaModule } from "./media-loader.js";
export { expandEntitiesForGeneration } from "./prompt-asset-refs.js";
export { getAttachedGenerationOutputs } from "./generation-receipt.js";
export { ACESTEP_PROVIDER_ID } from "./providers/defaults.js";
export { GenerationAlreadyAcceptedError } from "./context.js";
export type { AppRunContext } from "./run-context.js";
export type {
  AssetInfoEntry,
  GenerationAttachmentChange,
  GenerationAttachmentRecord,
  GenerationOutputRecord,
  GenerationOutputState,
  GenerationRecord,
  GenerationRecordUpdate,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime-core";
