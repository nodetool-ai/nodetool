/**
 * SAM module barrel export.
 */


export {
  DEFAULT_SAM_MODEL_ID,
  DEFAULT_SAM_MODEL_NAME,
  DEFAULT_SAM_MODEL_PROVIDER
} from "./SamConstants.js";

export type {
  SamModelStatus,
  SamModelInfo,
  SegmentationRequest,
  SegmentationResponse
} from "./SamService.js";

export {
  resizeForInference,
  MAX_INFERENCE_DIMENSION
} from "./resizeForInference.js";

export {
  rasterizeSegmentationToDocumentSpace,
  projectSegmentationMasksToDocumentSpace
} from "./segmentationDocumentSpace.js";

export {
  drawMaskBoundsOverlay,
  drawMaskImageOverlay,
  generateCutoutDataUrl,
  toAlphaMaskDataUrl,
  generateSegmentationRunId
} from "./segmentMaskOverlay.js";
