import { useSketchStore } from "./state/index.js";
import type { LayerTransform, SketchDocument } from "./types/index.js";
import { IDENTITY_AFFINE } from "./types/index.js";

export interface LayerTransformPreview {
  layerId: string;
  transform: LayerTransform;
}

export function resolveDisplayedActiveLayerTransform(
  document: SketchDocument,
  preview: LayerTransformPreview | null
): LayerTransform {
  if (preview && preview.layerId === document.activeLayerId) {
    return preview.transform;
  }

  const activeLayer = document.layers.find((layer) => layer.id === document.activeLayerId);
  return activeLayer?.transform ?? { ...IDENTITY_AFFINE };
}

export function useDisplayedActiveLayerTransform(): LayerTransform {
  const document = useSketchStore((s) => s.document);
  const preview = useSketchStore((state) => state.activeLayerTransformPreview);
  return resolveDisplayedActiveLayerTransform(document, preview);
}
