/**
 * Guest-safe media-ref resolution, prompt asset refs, and MIME sniffing
 * (`@nodetool-ai/runtime/media-ref`).
 */

export {
  decodeBase64,
  encodeBase64,
  isAbsoluteFilePath,
  loadMediaRefBytes,
  type MediaRefValue,
  type MediaRefContext,
  type MediaRefByteOptions
} from "./media-ref-bytes.js";

export {
  fetchExternalMedia,
  privateMediaFetchAllowed
} from "./external-media-fetch.js";

export {
  assetRefToPromptToken,
  classifyAssetToken,
  classifyTextToken,
  expandAssetReferences,
  expandEntityRefs,
  expandEntitiesForGeneration,
  findAssetRefs,
  findImageAssetRefs,
  findTextAssetRefs,
  inlineTextAssetRefs,
  stripAssetRefs,
  mapPromptAssetsToInputs,
  type AssetMediaKind,
  type PromptAssetRef,
  type TextAssetRef,
  type PromptAssetTextField,
  type PromptAssetInputField,
  type InjectedAssetRef,
  type EntityRefResolver,
  type ExpandedEntityPrompt
} from "./prompt-asset-refs.js";

export {
  IMAGE_MIME_TO_EXT,
  SVG_MIME,
  sniffImageMime,
  isSvgBytes,
  detectImageMime,
  bytesToImageDataUri,
  extForImageMime
} from "./providers/image-mime.js";
export { sniffAudioMime, sniffAudioMimeOrNull } from "./providers/audio-mime.js";
export { sniffVideoMime, sniffVideoMimeOrNull } from "./providers/video-mime.js";
export {
  sniffMedia,
  sniffMediaMime,
  MEDIA_KINDS,
  type MediaKind
} from "./providers/media-mime.js";
