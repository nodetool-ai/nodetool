import { createHost, type MemoryHostOptions, type ReadOnlyMemoryHost } from "./host.js";

export type { MemoryDocumentSeed, MemoryMediaSeed, ReadOnlyMemoryHost } from "./host.js";

export type ReadOnlyMemoryHostOptions = Omit<MemoryHostOptions, "readOnly">;

/** Read seeded records and media without bundling the document editing engines. */
export function createReadOnlyMemoryHost(options: ReadOnlyMemoryHostOptions = {}): ReadOnlyMemoryHost {
  return createHost(options);
}
