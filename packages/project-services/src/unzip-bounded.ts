// A bounded unzip, apart from the timeline bundle codec so its importers do
// not construct the timeline schema at module load.
import { unzipSync } from "fflate";

/** Max total decompressed size of a bundle — guards against zip bombs. */
const MAX_BUNDLE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB
/** Max number of entries in a bundle. */
const MAX_BUNDLE_ENTRIES = 10_000;

/**
 * Inflate an uploaded zip with bounds: `unzipSync` reads the ZIP central
 * directory (so nested ZIPs such as `.sketch` files extract intact), checks
 * header-declared sizes before inflating, and verifies actual inflated byte
 * totals afterwards so forged headers cannot bypass `maxBytes`.
 */
export function unzipBounded(
  zipBytes: Uint8Array,
  limits: {
    maxBytes?: number;
    maxEntries?: number;
    filter?: (name: string) => boolean;
  } = {}
): Record<string, Uint8Array> {
  const maxBytes = limits.maxBytes ?? MAX_BUNDLE_UNCOMPRESSED_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_BUNDLE_ENTRIES;
  let totalHeaderUncompressed = 0;
  let entryCount = 0;
  const entries = unzipSync(zipBytes, {
    filter: (file) => {
      if (limits.filter && !limits.filter(file.name)) return false;
      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new Error(
          `Bundle rejected: too many entries (limit ${maxEntries})`
        );
      }
      if (
        !Number.isFinite(file.originalSize) ||
        !Number.isFinite(file.size) ||
        file.originalSize < 0 ||
        file.size < 0
      ) {
        throw new Error("Bundle rejected: invalid entry size");
      }
      // fflate slices `file.size` bytes for STORE entries regardless of
      // `file.originalSize`, so bound against the larger of the two headers.
      totalHeaderUncompressed += Math.max(file.originalSize, file.size);
      if (totalHeaderUncompressed > maxBytes) {
        throw new Error(
          `Bundle rejected: decompressed size exceeds ${maxBytes} bytes`
        );
      }
      return true;
    }
  });
  let totalActualUncompressed = 0;
  for (const data of Object.values(entries)) {
    totalActualUncompressed += data.byteLength;
    if (totalActualUncompressed > maxBytes) {
      throw new Error(
        `Bundle rejected: decompressed size exceeds ${maxBytes} bytes`
      );
    }
  }
  return entries;
}
