import { createHost, type MemoryHost, type MemoryHostOptions } from "./host.js";
import * as mutations from "./wasm.js";

export type {
  MemoryDocumentSeed, MemoryDraftInput, MemoryDraftResult, MemoryHost, MemoryHostOptions, MemoryMediaSeed
} from "./host.js";

/** Mount sibling editors with one host to share history. Each host owns its own resources. */
export function createMemoryHost(options: MemoryHostOptions = {}): MemoryHost {
  return createHost(options, mutations);
}
