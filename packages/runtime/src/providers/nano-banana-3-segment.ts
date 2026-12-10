/**
 * Nano Banana 3 segmentation from the prompts a point-and-box segmenter
 * takes. The model reads a marked copy of the image instead of coordinates,
 * so clicks and a box are drawn onto one; with nothing to go on it extracts
 * the main subject. Gemini and fal share this.
 */

import { markSegmentPrompts } from "../image-codec.js";
import type { SegmentImageParams } from "./types.js";

/** What the marks on a drawn image mean, said to the model. */
export const NB3_MARK_LEGEND =
  "In the marked image, a red box frames the object, green dots lie on it and red crosses lie on areas to leave out.";

/**
 * Parameters with point and box prompts turned into a marked image. A
 * caller's own marked image or object list wins. The concept prompt becomes
 * the object to extract.
 */
export async function nanoBanana3SegmentParams(
  image: Uint8Array,
  params: SegmentImageParams
): Promise<SegmentImageParams> {
  if (params.objects?.length || params.markedImage?.length) return params;
  const concept = params.prompt?.trim() || null;
  const marked = await markSegmentPrompts(image, params.points, params.box);
  if (marked) {
    return {
      ...params,
      objects: concept ? [concept] : [],
      markedImage: marked,
      prompt: NB3_MARK_LEGEND
    };
  }
  return { ...params, objects: [concept ?? "main subject"], prompt: null };
}
