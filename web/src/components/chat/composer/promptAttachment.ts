/**
 * Shared attachment model and mode-routing helpers for `PromptBar`.
 *
 * Unifies chat's `DroppedFile` and Create's `CreateReference` into one
 * representation so files attached by upload, paste, drag-and-drop, `@`
 * mention, or the attach dialog stay attached across Chat, Image, Video and
 * Audio modes.
 */
import type { Asset, MessageContent } from "../../../stores/ApiTypes";
import {
  referenceKind,
  type CreateMode,
  type CreateReference
} from "../../../stores/CreateViewStore";
import { DOC_TYPES_REGEX, type DroppedFile } from "../types/chat.types";
import {
  assetToUri,
  parseAssetUri
} from "../../node_types/editing/promptComposer/promptTokens";

export interface PromptAttachment {
  /** Stable key for list rendering and removal (assetId when backed by an asset). */
  id: string;
  name: string;
  contentType: string;
  /** Asset library id when uploaded or picked from the library. */
  assetId?: string;
  /** `asset://<id>.<ext>` URI sent on chat/media messages. */
  assetUri?: string;
  /** Preview or inline `data:` URL fallback. */
  dataUri?: string;
}

export const attachmentFromAsset = (asset: Asset): PromptAttachment => ({
  id: asset.id,
  name: asset.name || asset.id,
  contentType: asset.content_type || "application/octet-stream",
  assetId: asset.id,
  assetUri: assetToUri(asset),
  dataUri: asset.thumb_url || asset.get_url || ""
});

export const attachmentFromReference = (
  ref: CreateReference
): PromptAttachment => ({
  id: ref.assetId,
  name: ref.name,
  contentType: ref.contentType,
  assetId: ref.assetId,
  assetUri: `asset://${ref.assetId}`
});

export const attachmentFromDroppedFile = (
  file: DroppedFile
): PromptAttachment => {
  const assetId = file.assetUri
    ? parseAssetUri(file.assetUri).assetId
    : undefined;
  return {
    id: assetId || file.id || `file_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    name: file.name,
    contentType: file.type || "application/octet-stream",
    assetId,
    assetUri: file.assetUri,
    dataUri: file.dataUri
  };
};

export const attachmentToCreateReference = (
  attachment: PromptAttachment
): CreateReference | null => {
  const assetId =
    attachment.assetId ??
    (attachment.assetUri ? parseAssetUri(attachment.assetUri).assetId : null);
  if (!assetId) {
    return null;
  }
  return {
    assetId,
    contentType: attachment.contentType,
    name: attachment.name
  };
};

export const attachmentToDroppedFile = (
  attachment: PromptAttachment
): DroppedFile => ({
  id: attachment.id,
  name: attachment.name,
  type: attachment.contentType,
  dataUri: attachment.dataUri ?? "",
  assetUri:
    attachment.assetUri ??
    (attachment.assetId ? `asset://${attachment.assetId}` : undefined)
});

export const attachmentToMessageContent = (
  attachment: PromptAttachment
): MessageContent => {
  const uri =
    attachment.assetUri ??
    (attachment.assetId ? `asset://${attachment.assetId}` : attachment.dataUri ?? "");
  if (attachment.contentType.startsWith("image/")) {
    return {
      type: "image_url",
      image: { type: "image", uri }
    };
  }
  if (attachment.contentType.startsWith("audio/")) {
    return {
      type: "audio",
      audio: { type: "audio", uri }
    };
  }
  if (attachment.contentType.startsWith("video/")) {
    return {
      type: "video",
      video: { type: "video", uri }
    };
  }
  if (attachment.contentType.match(DOC_TYPES_REGEX)) {
    return {
      type: "document",
      document: { type: "document", uri, title: attachment.name }
    };
  }
  return {
    type: "text",
    text: attachment.name
  };
};

export const dedupeAttachments = (
  current: readonly PromptAttachment[],
  added: readonly PromptAttachment[]
): PromptAttachment[] => {
  const seen = new Set(current.map((item) => item.assetId ?? item.id));
  const fresh: PromptAttachment[] = [];
  for (const item of added) {
    const key = item.assetId ?? item.id;
    if (!seen.has(key)) {
      seen.add(key);
      fresh.push(item);
    }
  }
  return fresh.length > 0 ? [...current, ...fresh] : [...current];
};

export const modelTasks = (
  listed: { supported_tasks?: string[] } | undefined,
  selected: { supported_tasks?: string[] } | null | undefined
): readonly string[] => {
  if (Array.isArray(listed?.supported_tasks) && listed.supported_tasks.length > 0) {
    return listed.supported_tasks;
  }
  if (Array.isArray(selected?.supported_tasks) && selected.supported_tasks.length > 0) {
    return selected.supported_tasks;
  }
  return [];
};

const countUniqueImages = (items: readonly CreateReference[]): number => {
  const seen = new Set<string>();
  let count = 0;
  for (const item of items) {
    if (referenceKind(item) === "image" && !seen.has(item.assetId)) {
      seen.add(item.assetId);
      count += 1;
    }
  }
  return count;
};

/**
 * The mode an image attachment moves a media mode to:
 * - A picture added to text-only `image` makes an `image_edit` (models that
 *   support `image_to_image` keep `image` mode and forward `reference_images`).
 * - A single picture added to `video` animates it (`image_to_video`).
 * - A 2nd+ picture in `video` or `image_to_video` switches to
 *   `reference_to_video` when the selected model supports it.
 */
export const modeForAttachment = (
  mode: CreateMode,
  existing: readonly CreateReference[],
  added: readonly CreateReference[],
  options: {
    supportsImageReferences: boolean;
    supportsReferenceToVideo: boolean;
  }
): CreateMode | null => {
  if (!added.some((item) => referenceKind(item) === "image")) {
    return null;
  }
  const totalImages = countUniqueImages([...existing, ...added]);
  if (mode === "image") {
    return options.supportsImageReferences ? null : "image_edit";
  }
  if (mode === "video") {
    if (totalImages >= 2 && options.supportsReferenceToVideo) {
      return "reference_to_video";
    }
    return "image_to_video";
  }
  if (
    mode === "image_to_video" &&
    totalImages >= 2 &&
    options.supportsReferenceToVideo
  ) {
    return "reference_to_video";
  }
  return null;
};
