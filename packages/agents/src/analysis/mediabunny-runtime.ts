/**
 * Open an in-memory media container with pure-JS Mediabunny.
 *
 * Container demuxing and metadata probing need no codecs and run on both Node
 * and browsers. Codec-backed decode and encode route through
 * `@nodetool-ai/runtime/media` on Node and WebCodecs in browsers.
 */

import { ALL_FORMATS, BufferSource, Input } from "mediabunny";

/** Open an in-memory media file. The caller owns disposing the result. */
export function inputFrom(bytes: Uint8Array): Input {
  return new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
}
