import {
  decodeSketchLayerData,
  encodeSketchLayerData,
  SERIALIZED_LAYER_DATA_PREFIX,
  type SketchLayerBounds
} from "@nodetool-ai/protocol/api-schemas/sketch.js";

import type { MediaPort } from "@nodetool-ai/editor-kit/ports";
import type { StoreApi } from "zustand";
import type { LayerWorkflowBinding } from "@nodetool-ai/image-editor";
import type { SketchStore } from "../components/state/index.js";
import {
  DEFAULT_SKETCH_ACTIVE_TOOL,
  getDataUrlByteLength,
  getImageDocumentByteLength,
  MAX_INLINE_LAYER_BYTES,
  MAX_PERSISTED_IMAGE_DOCUMENT_BYTES,
  stripHistoryCanvasSnapshots,
  type PersistedSketchEditorState,
  type SketchPersistenceSnapshot
} from "./persistence.js";

interface ExternalizationResult {
  sketch: PersistedSketchEditorState;
  byteLength: number;
  externalizedLayerIds: string[];
}

function sanitizeLayerFileName(name: string, index: number): string {
  const collapsed = name.trim().replace(/[^a-z0-9-_]+/gi, "-");
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed[start] === "-") {
    start++;
  }
  while (end > start && collapsed[end - 1] === "-") {
    end--;
  }
  const base = collapsed.slice(start, end);
  return `${base || "layer"}-${index + 1}.png`;
}

function dataUrlToFile(dataUrl: string, fileName: string): File {
  const comma = dataUrl.indexOf(",");
  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  const type = header.slice(5).split(";")[0] || "image/png";
  const bytes = header.endsWith(";base64")
    ? Uint8Array.from(atob(payload), (character) => character.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return new File([bytes], fileName, { type });
}

export async function externalizeOversizedBitmaps(
  media: MediaPort | null,
  sketch: PersistedSketchEditorState,
  layerBindings: LayerWorkflowBinding[],
  uploadedRefs: Map<string, string>,
  options?: { requireWrappedData: boolean }
): Promise<ExternalizationResult> {
  const nextSketch = structuredClone(sketch);
  const externalizedLayerIds = new Set<string>();
  const inlineBytes = getImageDocumentByteLength(nextSketch, layerBindings);
  if (!media) {
    // A guest has no library to upload to, so the bitmaps stay in the
    // document. The undo history is the part that can go when it is too large.
    const tooLarge = inlineBytes > MAX_PERSISTED_IMAGE_DOCUMENT_BYTES;
    if (tooLarge) {
      nextSketch.history = [];
      nextSketch.historyIndex = -1;
    }
    return {
      sketch: nextSketch,
      byteLength: tooLarge
        ? getImageDocumentByteLength(nextSketch, layerBindings)
        : inlineBytes,
      externalizedLayerIds: []
    };
  }
  const fitsInline = inlineBytes <= MAX_PERSISTED_IMAGE_DOCUMENT_BYTES;
  const hasUploadedBitmaps = uploadedRefs.size > 0;

  type Candidate = {
    data: string;
    image: string;
    bounds: SketchLayerBounds | undefined;
    bytes: number;
    replace: (uri: string, bounds: SketchLayerBounds | undefined) => number;
    fileName: string;
    layerId?: string;
  };

  const candidates: Candidate[] = [];
  const decodedLayers = new Map<string, ReturnType<typeof decodeSketchLayerData>>();
  const addCandidate = (
    data: string | null,
    fileName: string,
    replace: Candidate["replace"],
    layerId?: string
  ): void => {
    const rawBitmap = options?.requireWrappedData && data?.startsWith("data:");
    if (!data || (!rawBitmap && fitsInline && !hasUploadedBitmaps && data.length <= MAX_INLINE_LAYER_BYTES)) {
      return;
    }
    let image: string | null = data;
    let bounds: SketchLayerBounds | undefined;
    if (data.startsWith(SERIALIZED_LAYER_DATA_PREFIX)) {
      let decoded = decodedLayers.get(data);
      if (!decoded) {
        decoded = decodeSketchLayerData(
          data,
          nextSketch.canvas.width,
          nextSketch.canvas.height
        );
        decodedLayers.set(data, decoded);
      }
      ({ image, bounds } = decoded);
    }
    if (image?.startsWith("data:")) {
      candidates.push({
        data,
        image,
        bounds,
        bytes: getDataUrlByteLength(image),
        replace,
        fileName,
        layerId
      });
    }
  };

  nextSketch.layers.forEach((layer, index) => {
    addCandidate(
      layer.data,
      sanitizeLayerFileName(layer.name, index),
      (uri, bounds) => {
        if (bounds) {
          layer.data = encodeSketchLayerData(uri, bounds);
          return layer.data.length;
        }
        layer.data = null;
        layer.imageReference = {
          uri,
          naturalWidth: Math.max(
            1,
            layer.contentBounds?.width ?? nextSketch.canvas.width
          ),
          naturalHeight: Math.max(
            1,
            layer.contentBounds?.height ?? nextSketch.canvas.height
          ),
          objectFit: "fill"
        };
        return uri.length + 512;
      },
      layer.id
    );
  });

  nextSketch.history?.forEach((entry, entryIndex) => {
    Object.entries(entry.layerSnapshots).forEach(([layerId, snapshot]) => {
      addCandidate(snapshot, sanitizeLayerFileName(layerId, entryIndex), (uri, bounds) => {
        const replacement = bounds ? encodeSketchLayerData(uri, bounds) : uri;
        entry.layerSnapshots[layerId] = replacement;
        return replacement.length;
      });
    });
  });

  if (hasUploadedBitmaps) {
    const liveImages = new Set(candidates.map(({ image }) => image));
    for (const image of uploadedRefs.keys()) {
      if (!liveImages.has(image)) {
        uploadedRefs.delete(image);
      }
    }
  }
  candidates.sort((a, b) => b.bytes - a.bytes);

  // Serializing the whole document is O(total bytes); do it once and track the
  // running total as candidates are externalized instead of re-serializing per
  // iteration. Legacy layer replacements reserve space for the imageReference
  // object. Recheck the exact size if any bitmap was externalized.
  let totalBytes = inlineBytes;
  let replacedBitmap = false;

  for (const candidate of candidates) {
    let uri = uploadedRefs.get(candidate.image);
    if (
      !uri &&
      !(options?.requireWrappedData && candidate.data.startsWith("data:")) &&
      candidate.bytes <= MAX_INLINE_LAYER_BYTES &&
      totalBytes <= MAX_PERSISTED_IMAGE_DOCUMENT_BYTES
    ) {
      continue;
    }

    if (!uri) {
      const asset = await media.upload(dataUrlToFile(candidate.image, candidate.fileName));
      uri = `asset://${asset.id}`;
      uploadedRefs.set(candidate.image, uri);
    }

    const replacementBytes = candidate.replace(uri, candidate.bounds);
    totalBytes += replacementBytes - candidate.data.length;
    replacedBitmap = true;
    if (candidate.layerId) {
      externalizedLayerIds.add(candidate.layerId);
    }
  }

  return {
    sketch: nextSketch,
    byteLength: replacedBitmap
      ? getImageDocumentByteLength(nextSketch, layerBindings)
      : inlineBytes,
    externalizedLayerIds: [...externalizedLayerIds]
  };
}

export function buildSnapshot(
  editorStore: StoreApi<SketchStore>
): SketchPersistenceSnapshot {
  const sketchState = editorStore.getState();
  return {
    // Tool settings live in their own slice. The copy inside the document is
    // only the value it was loaded with.
    document: { ...sketchState.document, toolSettings: sketchState.toolSettings },
    activeTool: sketchState.activeTool ?? DEFAULT_SKETCH_ACTIVE_TOOL,
    zoom: sketchState.zoom,
    pan: sketchState.pan,
    history: stripHistoryCanvasSnapshots(sketchState.history),
    historyIndex: sketchState.historyIndex
  };
}

