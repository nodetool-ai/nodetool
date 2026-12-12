import type { StorageAdapter } from "./storage-adapter.js";

/**
 * Bytes `start` to `end` (inclusive) of the object at `uri`. An adapter that
 * reads ranges asks the store for just those bytes. Any other reads the whole
 * object and cuts the range out of it. Null when the object is missing or
 * `start` is past its end.
 */
export async function retrieveByteRange(
  adapter: Pick<StorageAdapter, "retrieve" | "retrieveRange">,
  uri: string,
  range: { start: number; end: number }
): Promise<Uint8Array | null> {
  if (adapter.retrieveRange) return adapter.retrieveRange(uri, range);
  const bytes = await adapter.retrieve(uri);
  if (!bytes || range.start >= bytes.byteLength) return null;
  return bytes.subarray(range.start, range.end + 1);
}
