/**
 * Image codec helpers for the raw-RGBA in-flight format.
 *
 * GPU image ops emit `ImageRef`s whose `data` is raw straight-alpha RGBA8
 * (marked by `mimeType === RAW_RGBA_MIME`) so adjacent GPU ops skip the codec.
 * Any boundary that needs portable bytes (client, storage, file save, the
 * Python bridge) lazily encodes them to PNG via these helpers. Everything else
 * must go through the shared decode/encode paths rather than assume `data` is
 * already an encoded image.
 */
import { importOptionalModule } from "@nodetool-ai/config";
import { isRawRgbaImage, missingRuntimePackageError, type ImageRef } from "@nodetool-ai/protocol/guest";
import { withTaskSpan } from "./tracing-helpers.js";
import { isSvgBytes, sniffImageMime } from "./providers/image-mime.js";

type SharpModuleNs = typeof import("sharp");
type SharpFn = SharpModuleNs["default"];
type SharpModule = SharpModuleNs | { default: SharpFn };

let _sharpPromise: Promise<SharpFn | null> | null = null;

/**
 * Installation guidance for a missing `sharp` codec in the imaging runtime.
 */
export const SHARP_UNAVAILABLE_MESSAGE =
  missingRuntimePackageError("sharp", "imaging").message;

/**
 * Lazily load `sharp`. Resolves `null` — never throws an opaque module-load
 * error — off Node (browser/edge) or when the Node native addon can't load
 * (musl, unbundled serverless, ABI mismatch, partial install). A rejected
 * attempt is never cached, so a fixed install is picked up on the next call.
 * Callers handle `null` with a Canvas fallback or a clear, actionable error.
 */
async function loadSharp(): Promise<SharpFn | null> {
  if (!_sharpPromise) {
    // Failed imports must be retried after installing the imaging runtime.
    const attempt = (async (): Promise<SharpFn | null> => {
      const mod = await importOptionalModule<SharpModule>("sharp");
      if (!mod) return null;
      return "default" in mod ? mod.default : mod;
    })();
    _sharpPromise = attempt;
    attempt.catch(() => {
      if (_sharpPromise === attempt) _sharpPromise = null;
    });
  }
  // Never surface an opaque module-load error to callers; a broken addon is
  // reported as `null` (caller falls back to Canvas or a clear, actionable
  // error). The cache reset above already happened on the rejected attempt.
  return _sharpPromise.catch(() => null);
}

/** Load the image codec or report the imaging runtime required by this host. */
export async function loadSharpOrThrow(): Promise<SharpFn> {
  const sharp = await loadSharp();
  if (!sharp) {
    throw missingRuntimePackageError("sharp", "imaging");
  }
  return sharp;
}

/**
 * The alpha channel of a cutout as a white-on-black PNG mask (white where
 * the object is), with its size.
 */
export async function alphaMaskOf(
  cutout: Uint8Array,
  size?: { width: number; height: number } | null
): Promise<{ mask: Uint8Array; width: number; height: number }> {
  const sharp = await loadSharpOrThrow();
  let pipeline = sharp(Buffer.from(cutout)).ensureAlpha().extractChannel("alpha");
  // A model can answer at its own resolution: stretch the mask back onto the
  // source so mask pixels line up with the image that was segmented.
  if (size) {
    pipeline = pipeline.resize(size.width, size.height, { fit: "fill" });
  }
  const { data, info } = await pipeline
    .png()
    .toBuffer({ resolveWithObject: true });
  return { mask: new Uint8Array(data), width: info.width, height: info.height };
}

/** Pixel size of an encoded image. */
export async function imageSizeOf(
  image: Uint8Array
): Promise<{ width: number; height: number }> {
  const sharp = await loadSharpOrThrow();
  const { width, height } = await sharp(Buffer.from(image)).metadata();
  if (!width || !height) throw new Error("Could not read the image size");
  return { width, height };
}

/**
 * Draw click and box prompts onto a copy of the image, for models that take
 * a marked image instead of coordinates: a red box outline, a green dot on
 * each included point and a red cross on each excluded one. Returns null
 * when there is nothing to draw.
 */
export async function markSegmentPrompts(
  image: Uint8Array,
  points: ReadonlyArray<{ x: number; y: number; include: boolean }> | null | undefined,
  box: { x: number; y: number; width: number; height: number } | null | undefined
): Promise<Uint8Array | null> {
  if (!points?.length && !box) return null;
  const sharp = await loadSharpOrThrow();
  const { width, height } = await imageSizeOf(image);
  const unit = Math.max(2, Math.round(Math.min(width, height) / 150));
  const shapes: string[] = [];
  if (box) {
    shapes.push(
      `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="none" stroke="#ff0000" stroke-width="${unit}"/>`
    );
  }
  for (const point of points ?? []) {
    const r = unit * 3;
    shapes.push(
      point.include
        ? `<circle cx="${point.x}" cy="${point.y}" r="${r}" fill="#00e000" stroke="#ffffff" stroke-width="${unit}"/>`
        : `<path d="M${point.x - r} ${point.y - r}L${point.x + r} ${point.y + r}M${point.x + r} ${point.y - r}L${point.x - r} ${point.y + r}" stroke="#ff0000" stroke-width="${unit * 1.5}"/>`
    );
  }
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`;
  const marked = await sharp(Buffer.from(image))
    .composite([{ input: Buffer.from(overlay), top: 0, left: 0 }])
    .png()
    .toBuffer();
  return new Uint8Array(marked);
}

/** Encode raw straight-alpha RGBA8 pixels to PNG bytes. */
export function encodeRawRgbaToPng(
  data: Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  return withTaskSpan(
    "cpu",
    "image.encode_png",
    { "nodetool.image.width": width, "nodetool.image.height": height },
    () => encodePng(data, width, height)
  );
}

async function encodePng(
  data: Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  const sharp = await loadSharp();
  if (!sharp) {
    // No sharp (off Node, or a Node target where the addon won't load). Use
    // OffscreenCanvas when the runtime exposes one (a bundled browser/edge or a
    // Node build with Canvas); otherwise fail with a clear, actionable error.
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(data), width, height),
        0,
        0
      );
      const blob = await canvas.convertToBlob({ type: "image/png" });
      return new Uint8Array(await blob.arrayBuffer());
    }
    throw missingRuntimePackageError("sharp", "imaging");
  }
  const png = await sharp(
    Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    { raw: { width, height, channels: 4 } }
  )
    .png()
    .toBuffer();
  return new Uint8Array(png);
}

/**
 * If `ref` is a raw-RGBA image, return an equivalent ImageRef with `data`
 * encoded to PNG and `mimeType` set to `image/png`; otherwise return it
 * unchanged. Use at any boundary that must hand out a portable image.
 */
export async function encodeRawImageRef<T>(ref: T): Promise<T | ImageRef> {
  if (!isRawRgbaImage(ref)) return ref;
  const png = await encodeRawRgbaToPng(ref.data, ref.width, ref.height);
  return { ...ref, data: png, mimeType: "image/png" };
}

/**
 * Where an SVG can name a resource: an `href` / `xlink:href` attribute, and a
 * CSS `url()`. Used to *split* the markup, so each piece that follows is where
 * one value begins.
 *
 * Splitting rather than matching the values is the whole point, and it took
 * two CodeQL findings to arrive at. A regex that matches a value restarts at
 * the next candidate when it fails, and a value scan that runs to the end of
 * the document on each of n candidates is quadratic: `"url(" + 2000 spaces`
 * never finished against the first version, and `"url(".repeat(400_000)`
 * took 15s against the second. Pieces, by contrast, partition the document —
 * bounded work per piece sums to linear however many openers there are.
 */
const REFERENCE_OPENER = /(url\(|(?:xlink:)?href\s*=\s*)/i;

/** Longest value the screen reads. Past this it is not a URL anyone meant. */
const MAX_REFERENCE_VALUE = 2048;

const isSpace = (ch: string): boolean =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";

/** Characters that end a reference value in either syntax. */
const VALUE_END = new Set([")", '"', "'", ">", " ", "\t", "\n", "\r", "\f"]);

/**
 * Read the value out of the text following an opener.
 *
 * Truncating at {@link MAX_REFERENCE_VALUE} is safe in the direction that
 * matters: the value is only tested for a `#` or `data:` prefix, and a
 * truncated value keeps its prefix — so a long `data:` payload still reads as
 * internal, and anything else still reads as external.
 */
function referenceValue(piece: string): string {
  let i = 0;
  while (i < piece.length && isSpace(piece[i]!)) i++;
  if (piece[i] === '"' || piece[i] === "'") i++;
  const start = i;
  const limit = Math.min(piece.length, start + MAX_REFERENCE_VALUE);
  while (i < limit && !VALUE_END.has(piece[i]!)) i++;
  return piece.slice(start, i);
}

/**
 * Whether a reference points outside the document. A fragment (`#id`) and a
 * `data:` payload are self-contained; an empty value names nothing.
 */
function isExternalReference(value: string): boolean {
  if (!value) return false;
  if (value.startsWith("#")) return false;
  return !value.slice(0, 5).toLowerCase().startsWith("data:");
}

/** The first reference in this markup that points outside it, if any. */
function firstExternalReference(markup: string): string | null {
  // One capture group, so `split` interleaves: text, opener, text, opener, …
  // Every even index from 2 up is the text a value starts in.
  const parts = markup.split(REFERENCE_OPENER);
  for (let i = 2; i < parts.length; i += 2) {
    const value = referenceValue(parts[i]!);
    if (isExternalReference(value)) return value;
  }
  return null;
}

/** Largest SVG this rasterizer will hand to the decoder. */
const MAX_SVG_BYTES = 8 * 1024 * 1024;

/** Longest side an SVG is rendered at when the caller names no `minSide`. */
const SVG_FALLBACK_SIDE = 1024;

/** Ceiling on the raster an SVG is rendered into, whatever `minSide` asks for. */
const MAX_SVG_RASTER_SIDE = 4096;

/**
 * Rasterize SVG markup to PNG bytes.
 *
 * Vector sources reach the raster paths (a vision provider's image block, a
 * crop, a downscale) only through here. Two rules the caller does not have to
 * know about:
 *
 * - **No external references.** The decoder behind `sharp` is librsvg, which
 *   resolves `href` and `url()` against the process's own filesystem and
 *   network. Since the markup here is written by a model or uploaded by
 *   whoever, a document that reaches outward is refused by name rather than
 *   rendered — the error tells the caller to inline the resource.
 * - **A usable size.** An SVG that declares `width="24"` renders to a 24px
 *   PNG, which is not something a model can read. `minSide` scales the render
 *   up so the result is worth looking at, defaulting to
 *   {@link SVG_FALLBACK_SIDE}.
 */
export interface RasterizeSvgOptions {
  minSide?: number;
  maxSide?: number;
  /** Target output pixel width. When set (alone or with `height`), resizes to these exact dimensions. */
  width?: number;
  /** Target output pixel height. When set (alone or with `width`), resizes to these exact dimensions. */
  height?: number;
  /** Explicit DPI for SVG decoding (72 is 1:1). Overrides the `minSide`-derived density when positive. */
  density?: number;
}

export function rasterizeSvg(
  bytes: Uint8Array,
  opts: RasterizeSvgOptions = {}
): Promise<{ data: Uint8Array; width: number; height: number }> {
  return withTaskSpan(
    "cpu",
    "image.rasterize_svg",
    { "nodetool.image.input_bytes": bytes.byteLength },
    () => rasterize(bytes, opts)
  );
}

/**
 * Longest side an SVG image input is rendered at before a generation model
 * reads it. Image and video models take raster frames only, and an SVG that
 * declares `width="24"` would otherwise reach them as a 24px picture. The
 * storyboard editor renders SVG stills at the same size
 * (`web/src/components/storyboard/svgStill.ts`), so a mask or a reframe
 * padding drawn in the browser lines up with the frame the model receives.
 */
export const SVG_GENERATION_SIDE = 2048;

/**
 * The bytes a generation model can read: SVG markup rendered to a PNG whose
 * longest side is {@link SVG_GENERATION_SIDE}, anything else unchanged.
 *
 * A raster container is recognised first, so a PNG or JPEG whose metadata
 * happens to mention `<svg` is never re-rendered.
 */
export async function rasterizeSvgInput(bytes: Uint8Array): Promise<Uint8Array> {
  if (sniffImageMime(bytes) !== null || !isSvgBytes(bytes)) {
    return bytes;
  }
  const { data } = await rasterizeSvg(bytes, {
    minSide: SVG_GENERATION_SIDE,
    maxSide: SVG_GENERATION_SIDE
  });
  return data;
}

async function rasterize(
  bytes: Uint8Array,
  opts: RasterizeSvgOptions
): Promise<{ data: Uint8Array; width: number; height: number }> {
  if (bytes.byteLength > MAX_SVG_BYTES) {
    throw new Error(
      `SVG is ${bytes.byteLength} bytes, over the ${MAX_SVG_BYTES}-byte limit for rasterization.`
    );
  }
  const markup = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const external = firstExternalReference(markup);
  if (external !== null) {
    throw new Error(
      `Refusing to render an SVG that references "${external}". ` +
        `The renderer would fetch it from this host's filesystem or network. ` +
        `Inline the resource as a data: URI, or drop the reference.`
    );
  }

  const sharp = await loadSharp();
  if (!sharp) {
    throw missingRuntimePackageError("sharp", "imaging");
  }

  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let density: number;
  if (opts.density !== undefined && opts.density > 0) {
    density = opts.density;
  } else {
    const intrinsic = await sharp(buffer).metadata();
    const srcSide = Math.max(intrinsic.width ?? 0, intrinsic.height ?? 0);
    const targetSide = Math.min(
      opts.minSide ?? SVG_FALLBACK_SIDE,
      MAX_SVG_RASTER_SIDE
    );
    // librsvg scales the whole render by DPI, so a density is how an SVG is asked
    // for more pixels than it declares; 72 is the 1:1 baseline. The density is
    // left unbounded because what it produces is not: the render lands at
    // `targetSide` however few units the document declares, so a `width="0.01"`
    // document costs the same pixels as any other.
    density =
      srcSide > 0 && srcSide < targetSide
        ? Math.ceil((72 * targetSide) / srcSide)
        : 72;
  }

  let pipeline = sharp(buffer, { density, failOn: "none" });
  if (opts.width !== undefined || opts.height !== undefined) {
    pipeline = pipeline.resize(opts.width, opts.height);
  } else if (opts.maxSide && opts.maxSide > 0) {
    pipeline = pipeline.resize({
      width: opts.maxSide,
      height: opts.maxSide,
      fit: "inside",
      withoutEnlargement: true
    });
  }
  const { data, info } = await pipeline
    .png()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** A crop box in source-image pixels. */
export interface ImageRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Decode encoded image bytes (PNG/JPEG/WebP/…), optionally crop to a pixel
 * `region` and/or downscale so the longest side fits `maxSide`, then re-encode
 * to PNG. Used by the `view_image` tool to load only the pixels an agent asks
 * for — a region crop and a "low" detail downscale both cut the token cost of
 * the image the model actually sees.
 *
 * Coordinates are clamped to the image bounds, so an over-large or partly
 * out-of-frame region yields the overlapping area rather than an error. When
 * `sharp` is unavailable (off Node, or a broken native addon) the original
 * bytes are returned unchanged with `width`/`height` 0 — the caller still gets
 * a viewable full image, just uncropped. In that pass-through case the returned
 * `mimeType` is `opts.sourceMime` (the caller's known format) so the bytes are
 * never mislabeled; it falls back to `image/png` only when the caller didn't
 * provide one.
 */
export function extractImageRegion(
  bytes: Uint8Array,
  opts: { region?: ImageRegion; maxSide?: number; sourceMime?: string } = {}
): Promise<{ data: Uint8Array; mimeType: string; width: number; height: number }> {
  return withTaskSpan(
    "cpu",
    "image.extract_region",
    { "nodetool.image.input_bytes": bytes.byteLength },
    () => extractRegion(bytes, opts)
  );
}

async function extractRegion(
  bytes: Uint8Array,
  opts: { region?: ImageRegion; maxSide?: number; sourceMime?: string }
): Promise<{ data: Uint8Array; mimeType: string; width: number; height: number }> {
  const sharp = await loadSharp();
  if (!sharp) {
    // No re-encode happened — keep the true source mime rather than claiming
    // PNG for what may be JPEG/WebP/GIF bytes (which a vision provider rejects).
    return {
      data: bytes,
      mimeType: opts.sourceMime || "image/png",
      width: 0,
      height: 0
    };
  }

  let pipeline = sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
    failOn: "none"
  });
  const meta = await pipeline.metadata();
  const srcW = meta.width ?? 0;
  const srcH = meta.height ?? 0;

  const region = opts.region;
  if (region) {
    const left = Math.max(0, Math.min(Math.floor(region.x), Math.max(0, srcW - 1)));
    const top = Math.max(0, Math.min(Math.floor(region.y), Math.max(0, srcH - 1)));
    const maxW = srcW ? srcW - left : Math.floor(region.width);
    const maxH = srcH ? srcH - top : Math.floor(region.height);
    const width = Math.max(1, Math.min(Math.floor(region.width), maxW));
    const height = Math.max(1, Math.min(Math.floor(region.height), maxH));
    pipeline = pipeline.extract({ left, top, width, height });
  }

  if (opts.maxSide && opts.maxSide > 0) {
    pipeline = pipeline.resize({
      width: opts.maxSide,
      height: opts.maxSide,
      fit: "inside",
      withoutEnlargement: true
    });
  }

  const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
  return {
    data: new Uint8Array(data),
    mimeType: "image/png",
    width: info.width,
    height: info.height
  };
}

/** Decode every pixel before accepting an image as required visual evidence. */
export async function validateImageEvidence(bytes: Uint8Array): Promise<void> {
  const sharp = await loadSharp();
  if (!sharp) {
    throw missingRuntimePackageError("sharp", "imaging");
  }
  await sharp(bytes, { failOn: "warning" })
    .raw()
    .toBuffer();
}
