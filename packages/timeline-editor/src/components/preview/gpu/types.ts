import type { TemporalSources } from "@nodetool-ai/timeline/render";
import type {
  AnimationSampleMask,
  ClipCrop,
  ClipEffect,
  ClipMask,
  ClipTransform,
  TrackEffect
} from "@nodetool-ai/timeline";
import type {
  CompositorBlendMode,
  FrameSourceWindow,
  MatteMode,
  ResolvedTransition
} from "@nodetool-ai/timeline/render";

export type { CompositorBlendMode };

/**
 * Pixels a layer draws from.
 *
 * `OffscreenCanvas` is what a 3D layer's render session hands over: both
 * backends take one directly — `copyExternalImageToTexture` on the GPU path,
 * `drawImage` on the Canvas 2D one — so a 3D frame never round-trips through
 * an `ImageBitmap`. It is also the one member whose pixels change while its
 * size does not, which is what {@link isCanvasSource} exists for.
 *
 * `VideoFrame` is a frame from the WebCodecs preview or export decoder. Both backends
 * take it directly, so a decoded frame is never copied to an `ImageBitmap`.
 */
export type CompositeSource =
  | HTMLVideoElement
  | HTMLImageElement
  | ImageBitmap
  | OffscreenCanvas
  | VideoFrame;

export interface CompositeLayer {
  id: string;
  source: CompositeSource;
  temporalSources?: TemporalSources<CompositeSource>;
  opacity: number;
  blendMode: CompositorBlendMode;
  zIndex: number;
  /** Bottom-to-top order among clips and group surfaces at this zIndex. */
  stackOrder?: number;
  /** Optional 2D placement. Default: identity (centered, contain-fit). */
  transform?: ClipTransform;
  /**
   * The resolved matrix of the group the clip is parented to, from the scene
   * model. Composes as `parent × own`; absent when the clip names no group.
   */
  parentMatrix?: Float32Array;
  /**
   * The precomposite this layer draws into instead of the main stack, from the
   * scene model. Absent on every layer of a document whose groups carry no
   * effects and no blend mode, which is the path that allocates nothing.
   */
  precomposeGroupId?: string;
  /**
   * The source is this window of a frame-sized raster: a text or shape
   * rasterized only where it draws. Placed as the whole raster would be. Only
   * the WebGPU backend reads it, so only that backend is handed windowed
   * sources (see `compositeLayers.ts`).
   */
  sourceWindow?: FrameSourceWindow;
  /** Rounded-corner radius in source pixels. Default 0. */
  borderRadius?: number;
  /**
   * The part of the source this layer draws, from the scene model. Taken before
   * anything else reads the pixels, so the contain fit, the transform, the
   * border radius and the masks all see the cropped rectangle as the layer's
   * whole picture.
   */
  crop?: ClipCrop;
  /**
   * Wipe mask (from a `wipe` animation) applied in the layer's own quad
   * space, so the wipe edge rotates with the layer. Absent means unmasked.
   */
  mask?: AnimationSampleMask;
  /**
   * The clip's shape mask, in the layer's own normalized space. Kept as the
   * authored shape rather than a raster because only one of the two backends
   * wants pixels: Canvas 2D clips the path directly, and the WebGPU path
   * rasterizes it into coverage on its way to `maskApply`.
   */
  shapeMask?: ClipMask;
  /**
   * The track matte driving this layer's alpha, with the source clip already
   * resolved to a layer of its own. The source is not in the layer list: a
   * matte source never draws itself.
   */
  matte?: CompositeMatte;
  /**
   * Set when the layer has a matte whose source has no pixels yet (a video
   * still loading its metadata). The WebGPU path draws nothing for it, as the
   * shared compositor does for a matte source it cannot upload, rather than
   * showing everything the matte is there to hide.
   */
  mattePending?: true;
  /** Per-clip GPU effects applied as a pre-pass before this layer's draw. */
  effects?: ClipEffect[];
  /**
   * Track-level video effects applied after `effects`, mirroring the audio
   * DSP chain on audio tracks. Only video-type variants of TrackEffect are
   * acted on; audio variants are ignored.
   */
  trackEffects?: TrackEffect[];
  /**
   * The cut this layer is part of, from the scene model. Its opacity is
   * already in `opacity`; the offset, scale, reveal mask and dip solid it
   * names are what the compositor draws with.
   */
  transition?: ResolvedTransition;
}

/** A track matte with its source layer already resolved. */
export interface CompositeMatte {
  mode: MatteMode;
  invert: boolean;
  layer: CompositeLayer;
  /** Multiplies the matte's alpha. Absent means 1. */
  strength?: number;
  /** Softens the matte's edge, in pixels. GPU only. */
  featherPx?: number;
}

/**
 * A group that composites its children onto an intermediate surface, runs its
 * effect chain on the composed picture, and blends the result once.
 *
 * Mirrors `PrecompositeLayer` from the scene model with `trackIndex` already
 * resolved to a `zIndex`, the way {@link CompositeLayer} mirrors `ActiveLayer`.
 */
export interface CompositePrecomposite {
  /** The group clip's id — what a layer names in `precomposeGroupId`. */
  id: string;
  /** Composite order of the blended result, ascending. */
  zIndex: number;
  /** Bottom-to-top order among clips and group surfaces at this zIndex. */
  stackOrder?: number;
  opacity: number;
  blendMode: CompositorBlendMode;
  /** Run once on the composed surface, not once per child. */
  effects?: ClipEffect[];
  /** Applied once to the composed group. */
  transition?: ResolvedTransition;
  /** Set when a precompositing group holds this one: the surface it draws into. */
  precomposeGroupId?: string;
}

/** A scene adjustment at its resolved z-order, shared by both backends. */
export interface CompositeAdjustment {
  id: string;
  zIndex: number;
  opacity: number;
  effects: ClipEffect[];
  mask?: ClipMask;
  wipe?: AnimationSampleMask;
  precomposeGroupId?: string;
}

export interface CompositorInitResult {
  ok: boolean;
  reason?: string;
  /** An unsupported backend can fall back without reporting a renderer fault. */
  unavailable?: boolean;
}

/**
 * Common surface implemented by both the WebGPU compositor and the Canvas2D
 * fallback, so the live preview and the offline renderer can drive either
 * backend through one reference. See {@link createCompositor}.
 */
export interface TimelineCompositor {
  init(canvas: HTMLCanvasElement): Promise<CompositorInitResult>;
  /** Reference (sequence) resolution that `transform.position` is stored in. */
  setReferenceSize(width: number, height: number): void;
  /**
   * Seed each frame fully transparent instead of opaque black — an alpha
   * export. Off until a caller says otherwise, so the live preview keeps the
   * ground it has.
   */
  setAlpha(alpha: boolean): void;
  resize(width: number, height: number): void;
  /**
   * The frame to draw: the layers, and the groups that composite their children
   * before blending (scene-model order, innermost first). A document with no
   * precompositing group passes none and no intermediate is allocated.
   */
  setLayers(
    layers: CompositeLayer[],
    precomposites?: CompositePrecomposite[],
    adjustments?: CompositeAdjustment[]
  ): void;
  render(): void;
  /** Resolve once all submitted GPU work has completed (no-op on Canvas2D). */
  flush(): Promise<void>;
  dispose(): void;
}
