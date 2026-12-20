// A bounded unzip, apart from the timeline bundle codec so its importers do
// not construct the timeline schema at module load.
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";

/** Max total decompressed size of a bundle — guards against zip bombs. */
const MAX_BUNDLE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB
/** Max number of entries in a bundle. */
const MAX_BUNDLE_ENTRIES = 10_000;

/**
 * Inflate an uploaded zip with bounds: `unzipSync` trusts header-declared
 * `originalSize` and otherwise inflates every entry into memory with no size
 * limit, so a small highly-compressible upload with a forged header can expand
 * to tens of GB and OOM the server. Streaming `Unzip` counts actual inflated
 * bytes per chunk and terminates immediately on overflow.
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
  const entries: Record<string, Uint8Array> = {};
  let totalHeaderUncompressed = 0;
  let totalActualUncompressed = 0;
  let entryCount = 0;
  let failure: Error | null = null;

  const uz = new Unzip((file) => {
    if (failure) return;
    if (limits.filter && !limits.filter(file.name)) return;
    entryCount += 1;
    if (entryCount > maxEntries) {
      failure = new Error(
        `Bundle rejected: too many entries (limit ${maxEntries})`
      );
      return;
    }
    if (file.originalSize !== undefined && file.originalSize >= 0) {
      totalHeaderUncompressed += file.originalSize;
      if (totalHeaderUncompressed > maxBytes) {
        failure = new Error(
          `Bundle rejected: decompressed size exceeds ${maxBytes} bytes`
        );
        return;
      }
    }
    const chunks: Uint8Array[] = [];
    let entryBytes = 0;
    file.ondata = (err, data, final) => {
      if (failure) return;
      if (err) {
        failure = err;
        return;
      }
      if (data && data.byteLength > 0) {
        totalActualUncompressed += data.byteLength;
        entryBytes += data.byteLength;
        if (totalActualUncompressed > maxBytes) {
          failure = new Error(
            `Bundle rejected: decompressed size exceeds ${maxBytes} bytes`
          );
          file.terminate();
          return;
        }
        chunks.push(data);
      }
      if (final) {
        const merged = new Uint8Array(entryBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        entries[file.name] = merged;
      }
    };
    file.start();
  });
  uz.register(UnzipPassThrough);
  uz.register(UnzipInflate);
  uz.push(zipBytes, true);

  if (failure) {
    throw failure;
  }
  return entries;
}
