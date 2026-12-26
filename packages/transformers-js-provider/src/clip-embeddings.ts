/**
 * CLIP embeddings: text and images in one space, so a text query ranks
 * images by what they show. The `feature-extraction` and
 * `image-feature-extraction` pipelines return CLIP's unprojected hidden
 * states, which are not comparable across the two encoders, so this module
 * loads the projection models directly and reads `text_embeds` and
 * `image_embeds`.
 */

import {
  bytesToRawImage,
  loadTransformers,
  trackModelLoad,
  type ClipImageProcessor,
  type ClipTextModel,
  type ClipTokenizer,
  type ClipVisionModel
} from "@nodetool-ai/transformers-js-nodes";
import type { EmbeddingImage } from "@nodetool-ai/runtime";

/** The default local image embedding model: 512 dimensions, quantized weights. */
export const DEFAULT_CLIP_MODEL = "Xenova/clip-vit-base-patch32";

/**
 * Quantized weights: the two encoders load in about a quarter of the
 * full-precision size, which matters in the desktop indexer process.
 */
const CLIP_DTYPE = "q8";

/**
 * Whether `model` names an OpenAI CLIP checkpoint, such as
 * `Xenova/clip-vit-base-patch32`. Jina CLIP has its own model classes and is
 * not one.
 */
export function isClipModel(model: string): boolean {
  const name = model.split("/").pop()?.toLowerCase() ?? "";
  return /(^|[-_])clip([-_]|$)/.test(name) && !name.startsWith("jina");
}

const NO_CLIP = "This version of @huggingface/transformers cannot load CLIP models.";

interface TextEncoder {
  tokenizer: ClipTokenizer;
  model: ClipTextModel;
}

interface ImageEncoder {
  processor: ClipImageProcessor;
  model: ClipVisionModel;
}

interface DisposableEncoder {
  model: { dispose?(): Promise<void> };
}

interface CacheEntry<T extends DisposableEncoder> {
  model: string;
  encoder: Promise<T>;
  active: number;
  evicted: boolean;
  disposed: boolean;
}

interface AcquiredEncoder<T> {
  encoder: Promise<T>;
  release(): void;
}

/** The loaded encoder of each side. A different model replaces it and frees the old one once idle. */
let textCache: CacheEntry<TextEncoder> | null = null;
let imageCache: CacheEntry<ImageEncoder> | null = null;

function disposeEntry<T extends DisposableEncoder>(entry: CacheEntry<T>): void {
  if (entry.disposed) return;
  entry.disposed = true;
  void entry.encoder.then((loaded) => loaded.model.dispose?.()).catch(() => undefined);
}

function evictEntry<T extends DisposableEncoder>(entry: CacheEntry<T>): void {
  entry.evicted = true;
  if (entry.active === 0) {
    disposeEntry(entry);
  }
}

function acquireEntry<T extends DisposableEncoder>(entry: CacheEntry<T>): AcquiredEncoder<T> {
  entry.active += 1;
  let released = false;
  return {
    encoder: entry.encoder,
    release: (): void => {
      if (released) return;
      released = true;
      entry.active -= 1;
      if (entry.evicted && entry.active === 0) {
        disposeEntry(entry);
      }
    }
  };
}

async function loadPair<H, M extends { dispose?(): Promise<void> }>(
  loadHelper: () => Promise<H>,
  loadModel: () => Promise<M>
): Promise<[H, M]> {
  const helperPromise = loadHelper();
  let modelPromise: Promise<M> | undefined;
  try {
    modelPromise = loadModel();
    return await Promise.all([helperPromise, modelPromise]);
  } catch (error) {
    void helperPromise.catch(() => undefined);
    void modelPromise?.then((loaded) => loaded.dispose?.()).catch(() => undefined);
    throw error;
  }
}

function acquireTextEncoder(model: string): AcquiredEncoder<TextEncoder> {
  if (textCache?.model === model) return acquireEntry(textCache);
  if (textCache) evictEntry(textCache);
  const encoder = (async (): Promise<TextEncoder> => {
    const { CLIPTokenizer, CLIPTextModelWithProjection } = await loadTransformers();
    if (!CLIPTokenizer || !CLIPTextModelWithProjection) throw new Error(NO_CLIP);
    return trackModelLoad(model, async (progress_callback) => {
      const [tokenizer, loaded] = await loadPair(
        () => CLIPTokenizer.from_pretrained(model, { progress_callback }),
        () => CLIPTextModelWithProjection.from_pretrained(model, { dtype: CLIP_DTYPE, progress_callback })
      );
      return { tokenizer, model: loaded };
    });
  })();
  const entry: CacheEntry<TextEncoder> = {
    model,
    encoder,
    active: 0,
    evicted: false,
    disposed: false
  };
  textCache = entry;
  encoder.catch(() => {
    if (textCache === entry) textCache = null;
  });
  return acquireEntry(entry);
}

function acquireImageEncoder(model: string): AcquiredEncoder<ImageEncoder> {
  if (imageCache?.model === model) return acquireEntry(imageCache);
  if (imageCache) evictEntry(imageCache);
  const encoder = (async (): Promise<ImageEncoder> => {
    const { CLIPImageProcessor, CLIPVisionModelWithProjection } = await loadTransformers();
    if (!CLIPImageProcessor || !CLIPVisionModelWithProjection) throw new Error(NO_CLIP);
    return trackModelLoad(model, async (progress_callback) => {
      const [processor, loaded] = await loadPair(
        () => CLIPImageProcessor.from_pretrained(model, { progress_callback }),
        () => CLIPVisionModelWithProjection.from_pretrained(model, { dtype: CLIP_DTYPE, progress_callback })
      );
      return { processor, model: loaded };
    });
  })();
  const entry: CacheEntry<ImageEncoder> = {
    model,
    encoder,
    active: 0,
    evicted: false,
    disposed: false
  };
  imageCache = entry;
  encoder.catch(() => {
    if (imageCache === entry) imageCache = null;
  });
  return acquireEntry(entry);
}

/** Embed texts with CLIP's text encoder, in the space of its image embeddings. */
export async function clipTextEmbedding(texts: string[], model: string): Promise<number[][]> {
  const { encoder: encoderPromise, release } = acquireTextEncoder(model);
  try {
    const encoder = await encoderPromise;
    // CLIP's text encoder reads at most 77 tokens; longer input is cut there.
    const inputs = encoder.tokenizer(texts, { padding: true, truncation: true });
    const { text_embeds } = await encoder.model(inputs);
    return text_embeds.tolist();
  } finally {
    release();
  }
}

/** Embed images with CLIP's vision encoder. */
export async function clipImageEmbedding(images: EmbeddingImage[], model: string): Promise<number[][]> {
  if (images.length === 0) return [];
  const { encoder: encoderPromise, release } = acquireImageEncoder(model);
  try {
    const encoder = await encoderPromise;
    const raw = await Promise.all(images.map((image) => bytesToRawImage(image.data, image.mimeType)));
    const inputs = await encoder.processor(raw);
    const { image_embeds } = await encoder.model(inputs);
    return image_embeds.tolist();
  } finally {
    release();
  }
}

/** Drop the loaded encoders. Intended for tests. */
export function clearClipCache(): void {
  textCache = null;
  imageCache = null;
}
