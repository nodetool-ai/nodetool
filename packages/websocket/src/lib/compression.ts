/** Minimum response size (bytes) before gzip compression is worth applying. */
export const GZIP_THRESHOLD = 256 * 1024;

/**
 * Minimum tRPC JSON response size (bytes) to gzip. Model catalog listings run
 * to hundreds of kilobytes and compress about 25 to 1, while a short reply
 * gains little from compression.
 */
export const TRPC_GZIP_THRESHOLD = 16 * 1024;
