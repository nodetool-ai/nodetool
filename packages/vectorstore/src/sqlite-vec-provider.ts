/**
 * SQLite-vec implementation of the VectorProvider interface.
 *
 * Wraps the existing low-level `SqliteVecStore` / `VecCollection` so callers
 * coding against the abstract interface get an embedded zero-config backend.
 */

import {
  SqliteVecStore,
  VecCollection,
  VecNotFoundError,
  DIMENSION_METADATA_KEY,
  PARTITION_KEY_METADATA_KEY,
  type EmbeddingFunction
} from "./sqlite-vec-store.js";
import {
  CollectionNotFoundError,
  UnsupportedFilterError,
  type CollectionInfo,
  type CollectionMetadata,
  type CreateCollectionOptions,
  type GetCollectionOptions,
  type RecordMetadata,
  type VectorCollection,
  type VectorFilter,
  type VectorMatch,
  type VectorProvider,
  type VectorQuery,
  type VectorRecord
} from "./provider.js";

// ---------------------------------------------------------------------------
// Filter translation: VectorFilter → ChromaDB-style whereDocument used by
// the existing SqliteVecStore. Only document-text predicates are translated;
// metadata predicates would require a schema upgrade and are rejected loudly.
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function translateFilter(
  filter: VectorFilter | undefined,
  inDocument = false
): Record<string, unknown> | undefined {
  if (!filter) return undefined;
  const entries = Object.entries(filter);
  if (entries.length === 0) return undefined;

  const clauses: Record<string, unknown>[] = [];
  for (const [key, value] of entries) {
    if (key === "$document" && !inDocument) {
      if (!isPlainObject(value)) {
        throw new UnsupportedFilterError("$document requires an object");
      }
      const translated = translateFilter(value, true);
      if (!translated) {
        throw new UnsupportedFilterError(
          "$document requires a non-empty document-text filter"
        );
      }
      clauses.push(translated);
      continue;
    }

    if (key === "$contains") {
      if (typeof value !== "string") {
        throw new UnsupportedFilterError("$contains requires a string");
      }
      clauses.push({ $contains: value });
      continue;
    }

    if (key === "$or" || key === "$and") {
      if (!Array.isArray(value) || value.length === 0) {
        throw new UnsupportedFilterError(`${key} requires a non-empty array`);
      }
      const subClauses = value.map((item) => {
        if (!isPlainObject(item)) {
          throw new UnsupportedFilterError(
            `${key} entries must be filter objects`
          );
        }
        const translated = translateFilter(item, inDocument);
        if (!translated) {
          throw new UnsupportedFilterError(
            `${key} entries must be non-empty document-text filters`
          );
        }
        return translated;
      });
      clauses.push({ [key]: subClauses });
      continue;
    }

    throw new UnsupportedFilterError(
      `sqlite-vec adapter currently supports only document-text filters ` +
        `($document.$contains / $and / $or). Got keys: ${Object.keys(filter).join(", ")}`
    );
  }

  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

function toRecordMetadata(raw: Record<string, unknown> | null): RecordMetadata {
  if (!raw) return {};
  const out: RecordMetadata = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      v === null ||
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      out[k] = v;
    } else {
      out[k] = JSON.stringify(v);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Collection adapter
// ---------------------------------------------------------------------------

class SqliteVecCollectionAdapter implements VectorCollection {
  constructor(private inner: VecCollection) {}

  // `name` / `metadata` proxy through to the inner VecCollection so that
  // `modify()` (which mutates the inner state) is observable on this handle.
  get name(): string {
    return this.inner.name;
  }

  get metadata(): CollectionMetadata {
    return this.inner.metadata;
  }

  count(): Promise<number> {
    return this.inner.count();
  }

  async upsert(records: VectorRecord[]): Promise<void> {
    if (records.length === 0) return;

    const ids: string[] = [];
    const documents: (string | null)[] = [];
    const embeddings: number[][] = [];
    const uris: (string | null)[] = [];
    const metadatas: (Record<string, string | number | boolean> | null)[] = [];

    let withEmbedding = 0;
    for (const r of records) {
      ids.push(r.id);
      documents.push(r.document ?? null);
      uris.push(r.uri ?? null);
      metadatas.push(stripNulls(r.metadata));
      if (r.embedding && r.embedding.length > 0) {
        embeddings.push(r.embedding);
        withEmbedding++;
      } else {
        embeddings.push([]);
      }
    }

    if (withEmbedding > 0 && withEmbedding < records.length) {
      throw new Error(
        "SqliteVecProvider.upsert requires either every record to provide " +
          "an embedding, or none (so the collection's embeddingFunction can " +
          "embed all documents in one batch)."
      );
    }

    await this.inner.upsert({
      ids,
      documents,
      embeddings: withEmbedding > 0 ? embeddings : undefined,
      uris,
      metadatas
    });
  }

  delete(ids: string[]): Promise<void> {
    return this.inner.delete({ ids });
  }

  async get(opts?: {
    ids?: string[];
    limit?: number;
    offset?: number;
    includeEmbeddings?: boolean;
  }): Promise<VectorRecord[]> {
    const r = await this.inner.get(opts);
    return r.ids.map((id, i) => {
      const record: VectorRecord = {
        id,
        document: r.documents[i] ?? null,
        uri: r.uris[i] ?? null,
        metadata: toRecordMetadata(r.metadatas[i] ?? null)
      };
      if (r.embeddings) record.embedding = r.embeddings[i] ?? null;
      return record;
    });
  }

  async query(query: VectorQuery): Promise<VectorMatch[]> {
    const whereDocument = translateFilter(query.filter);
    const r = await this.inner.query({
      queryTexts: query.text ? [query.text] : undefined,
      queryEmbeddings: query.embedding ? [query.embedding] : undefined,
      queryURIs: query.uri ? [query.uri] : undefined,
      nResults: query.topK ?? 10,
      whereDocument,
      partition: query.partition
    });

    const ids = r.ids[0] ?? [];
    const docs = r.documents[0] ?? [];
    const metas = r.metadatas[0] ?? [];
    const uris = r.uris[0] ?? [];
    const dists = r.distances[0] ?? [];

    return ids.map((id, i) => ({
      id,
      document: docs[i] ?? null,
      metadata: toRecordMetadata(metas[i] ?? null),
      uri: uris[i] ?? null,
      distance: dists[i] ?? 0
    }));
  }

  modify(opts: { name?: string; metadata?: CollectionMetadata }): Promise<void> {
    return this.inner.modify({
      name: opts.name,
      metadata: opts.metadata as Record<string, string | number | boolean>
    });
  }
}

function stripNulls(
  m: RecordMetadata | undefined
): Record<string, string | number | boolean> | null {
  if (!m) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(m)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface SqliteVecProviderOptions {
  /** Path to the SQLite database file. Defaults to NodeTool's config path. */
  dbPath?: string;
  /**
   * Re-use an existing store instance instead of creating one. Useful in tests
   * and when sharing the underlying connection with code that uses the
   * lower-level `SqliteVecStore` API directly.
   */
  store?: SqliteVecStore;
  /**
   * Dynamically resolve the underlying store on each operation (for example
   * `getDefaultStore`). Takes precedence over `store` and `dbPath` so callers
   * track default-store resets and daemon/local failovers.
   */
  getStore?: () => SqliteVecStore;
  /**
   * Default embedding function applied to collections fetched without one.
   */
  defaultEmbeddingFunction?: EmbeddingFunction;
}

export class SqliteVecProvider implements VectorProvider {
  readonly name = "sqlite-vec";
  private readonly _store: SqliteVecStore | null;
  private readonly _getStore?: () => SqliteVecStore;
  private readonly ownsStore: boolean;
  private readonly defaultEf?: EmbeddingFunction;

  constructor(opts: SqliteVecProviderOptions = {}) {
    if (opts.getStore) {
      this._store = null;
      this._getStore = opts.getStore;
      this.ownsStore = false;
    } else {
      this._store = opts.store ?? new SqliteVecStore(opts.dbPath);
      this.ownsStore = !opts.store;
    }
    this.defaultEf = opts.defaultEmbeddingFunction;
  }

  /** Escape hatch for callers that need the underlying store. */
  get rawStore(): SqliteVecStore {
    return this._getStore ? this._getStore() : this._store!;
  }

  async listCollections(): Promise<CollectionInfo[]> {
    const cols = await this.rawStore.listCollections();
    return cols.map((c) => {
      const info: CollectionInfo = { name: c.name, metadata: c.metadata };
      const dimension = c.metadata[DIMENSION_METADATA_KEY];
      if (typeof dimension === "number") info.dimension = dimension;
      return info;
    });
  }

  async getCollection(opts: GetCollectionOptions): Promise<VectorCollection> {
    try {
      const inner = await this.rawStore.getCollection({
        name: opts.name,
        embeddingFunction: opts.embeddingFunction ?? this.defaultEf ?? null
      });
      return new SqliteVecCollectionAdapter(inner);
    } catch (e) {
      if (e instanceof VecNotFoundError) {
        throw new CollectionNotFoundError(opts.name);
      }
      throw e;
    }
  }

  async createCollection(
    opts: CreateCollectionOptions
  ): Promise<VectorCollection> {
    const metadata: Record<string, string | number | boolean> = opts.metadata
      ? (Object.fromEntries(
          Object.entries(opts.metadata).filter(([, v]) => v !== null && v !== undefined)
        ) as Record<string, string | number | boolean>)
      : {};
    if (opts.partitionKey) metadata[PARTITION_KEY_METADATA_KEY] = opts.partitionKey;
    if (opts.dimension && opts.dimension > 0) metadata[DIMENSION_METADATA_KEY] = opts.dimension;
    const inner = await this.rawStore.createCollection({
      name: opts.name,
      metadata,
      embeddingFunction: opts.embeddingFunction ?? this.defaultEf ?? null
    });
    return new SqliteVecCollectionAdapter(inner);
  }

  async getOrCreateCollection(
    opts: CreateCollectionOptions
  ): Promise<VectorCollection> {
    try {
      return await this.getCollection(opts);
    } catch (e) {
      if (e instanceof CollectionNotFoundError) {
        return this.createCollection(opts);
      }
      throw e;
    }
  }

  async deleteCollection(name: string): Promise<void> {
    try {
      await this.rawStore.deleteCollection({ name });
    } catch (e) {
      if (e instanceof VecNotFoundError) {
        throw new CollectionNotFoundError(name);
      }
      throw e;
    }
  }

  close(): void {
    if (this.ownsStore && this._store) this._store.close();
  }
}
