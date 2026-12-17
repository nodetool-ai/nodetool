/**
 * Provider results that went straight into an asset.
 *
 * Twenty-odd provider methods return media bytes. When the generation seam
 * opts in (`persist.stream`), a provider streams a result download into the
 * asset store through the seam's media sink and returns a marker in place of
 * the bytes: an empty `Uint8Array` that this registry maps to the saved
 * asset. The seam recognizes the marker and records that asset instead of
 * saving the bytes a second time. Nothing else may read a marker as media.
 *
 * QuickJS-safe: a WeakMap and plain objects only.
 */
import type { AssetRef } from "@nodetool-ai/protocol";

/** The asset a streamed result was saved as. */
export interface StreamedMedia {
  /** The asset ref the seam reports, with `asset_id` set. */
  readonly ref: AssetRef;
  /** The content type the asset was saved with. */
  readonly mime: string;
}

/** Where one result sits among the results of one provider call. */
export interface StreamedMediaSlot {
  readonly index: number;
  readonly count: number;
}

/**
 * The seam's sink for provider result downloads. `save` reads `stream` once
 * to its end and answers the saved asset. It throws when the asset could not
 * be saved, and the provider then reads the result into memory again.
 */
export interface GenerationMediaSink {
  save(input: {
    stream: AsyncIterable<Uint8Array>;
    /** The response's `content-type`, without parameters, or null. */
    contentType: string | null;
    slot: StreamedMediaSlot;
    signal?: AbortSignal;
  }): Promise<StreamedMedia>;
}

const markers = new WeakMap<Uint8Array, StreamedMedia>();

/** An empty buffer that stands for `media` in a provider result. */
export function streamedMediaMarker(media: StreamedMedia): Uint8Array {
  const marker = new Uint8Array(0);
  markers.set(marker, media);
  return marker;
}

/** The asset a marker stands for, or null for real bytes. */
export function streamedMediaOf(value: unknown): StreamedMedia | null {
  return value instanceof Uint8Array ? (markers.get(value) ?? null) : null;
}
