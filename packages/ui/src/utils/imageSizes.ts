export type ImageResolution = "1K" | "2K" | "4K";
export interface AspectRatioOption {
  id: string;
  label: string;
  width: number;
  height: number;
}

export const IMAGE_ASPECT_RATIOS: AspectRatioOption[] = [
  { id: "21:9", label: "21:9", width: 21, height: 9 },
  { id: "16:9", label: "16:9", width: 16, height: 9 },
  { id: "3:2", label: "3:2", width: 3, height: 2 },
  { id: "7:5", label: "7:5", width: 7, height: 5 },
  { id: "4:3", label: "4:3", width: 4, height: 3 },
  { id: "5:4", label: "5:4", width: 5, height: 4 },
  { id: "1:1", label: "1:1", width: 1, height: 1 },
  { id: "9:16", label: "9:16", width: 9, height: 16 },
  { id: "2:3", label: "2:3", width: 2, height: 3 },
  { id: "5:7", label: "5:7", width: 5, height: 7 },
  { id: "3:4", label: "3:4", width: 3, height: 4 },
  { id: "4:5", label: "4:5", width: 4, height: 5 }
];

export const IMAGE_RESOLUTIONS: ImageResolution[] = ["1K", "2K", "4K"];
/**
 * Base short edge in pixels for each named resolution.
 * Used with aspect ratio to derive width/height for provider calls.
 */
export const IMAGE_RESOLUTION_TO_PIXELS = {
  "1K": 1024,
  "2K": 2048,
  "4K": 4096
} satisfies Record<ImageResolution, number>;

/** Parse an aspect-ratio id ("16:9") into positive width/height, or null. */
function parseAspectRatioId(
  aspectRatio: string
): { width: number; height: number } | null {
  const m = aspectRatio.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Compute width/height pixel pair for the named image resolution + aspect.
 * The shorter edge equals the resolution's base pixels.
 */
export function resolveImageSize(
  resolution: ImageResolution,
  aspectRatio: string
) {
  const base = IMAGE_RESOLUTION_TO_PIXELS[resolution];
  const preset = IMAGE_ASPECT_RATIOS.find((a) => a.id === aspectRatio);
  // A model may report a ratio outside the static preset list (e.g. a
  // provider-specific "5:12"); parse "W:H" so the canvas still matches instead
  // of falling back to a square.
  const parsed = preset
    ? { width: preset.width, height: preset.height }
    : parseAspectRatioId(aspectRatio);
  if (!parsed) {
    return { width: base, height: base };
  }
  const { width: aw, height: ah } = parsed;
  if (aw >= ah) {
    const height = base;
    const width = Math.round((height * aw) / ah);
    return { width, height };
  }
  const width = base;
  const height = Math.round((width * ah) / aw);
  return { width, height };
}

/**
 * Nearest aspect-ratio + resolution preset for a concrete pixel size — the
 * inverse of {@link resolveImageSize}. Used to seed the size controls from an
 * existing canvas or binding instead of a fixed default.
 *
 * Shapes are compared as log ratios so that a box and its 90° rotation land on
 * mirrored presets. Subtracting raw ratios does not: it gives landscape the
 * range 1…∞ and portrait 0…1, which pulls every boundary toward portrait.
 */
export function deriveImageSizePreset(
  width: number,
  height: number
) {
  const logRatio = Math.log(width / height);
  // A zero, negative or non-finite edge has no shape to be near, and `?? 1024`
  // at the call sites only covers null/undefined.
  let aspectRatio = "1:1";
  let bestDiff = Infinity;
  for (const a of IMAGE_ASPECT_RATIOS) {
    const diff = Math.abs(Math.log(a.width / a.height) - logRatio);
    if (diff < bestDiff) {
      bestDiff = diff;
      aspectRatio = a.id;
    }
  }
  const shortEdge = Math.min(width, height);
  const resolution: ImageResolution =
    shortEdge >= 3072 ? "4K" : shortEdge >= 1536 ? "2K" : "1K";
  return { aspectRatio, resolution };
}
