// A bounded unzip, apart from the timeline bundle codec so its importers do
// not construct the timeline schema at module load.
import { unzipSync } from "fflate";

/** Max total decompressed size of a bundle — guards against zip bombs. */
const MAX_BUNDLE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB
/** Max number of entries in a bundle. */
const MAX_BUNDLE_ENTRIES = 10_000;

/**
 * Inflate an uploaded zip with bounds: `unzipSync` otherwise inflates every
 * entry into memory with no size limit, so a small highly-compressible upload
 * can expand to tens of GB and OOM the server. The filter runs per entry with
 * the header-declared uncompressed size, before that entry is inflated.
 */
export function unzipBounded(
  zipBytes: Uint8Array,
  limits: { maxBytes?: number; maxEntries?: number } = {}
): Record<string, Uint8Array> {
  const maxBytes = limits.maxBytes ?? MAX_BUNDLE_UNCOMPRESSED_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_BUNDLE_ENTRIES;
  let totalUncompressed = 0;
  let entryCount = 0;
  return unzipSync(zipBytes, {
    filter: (file) => {
      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new Error(
          `Bundle rejected: too many entries (limit ${maxEntries})`
        );
      }
      totalUncompressed += file.originalSize;
      if (totalUncompressed > maxBytes) {
        throw new Error(
          `Bundle rejected: decompressed size exceeds ${maxBytes} bytes`
        );
      }
      return true;
    }
  });
}
