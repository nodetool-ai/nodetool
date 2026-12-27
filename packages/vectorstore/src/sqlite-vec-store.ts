/**
 * SQLite-backed vector store using sqlite-vec extension.
 *
 * Replaces ChromaDB with a zero-dependency embedded vector database.
 * Uses node:sqlite + sqlite-vec locally, or delegates over `nodetool-daemon`'s
 * `sql.vectors.v1` (`database: "vectors"`) when a daemon client advertising
 * that capability is active (Q6).
 */

import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { createLogger, getDefaultVectorstoreDbPath } from "@nodetool-ai/config";
import { UnsupportedFilterError } from "./provider.js";

const log = createLogger("nodetool.vectorstore.sqlite-vec");

/** Daemon capability required to route local vectorstore SQL to `database: "vectors"`. */
export const SQL_VECTORS_CAPABILITY = "sql.vectors.v1";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type VectorSqlValue = null | boolean | number | bigint | string | Uint8Array;

export interface VectorDaemonWelcome {
  readonly capabilities?: readonly string[];
  readonly vectorDatabase?: string;
}

export interface VectorDaemonCallOptions {
  readonly database?: "main" | "vectors";
  readonly txId?: string;
  readonly assertWelcome?: (welcome: VectorDaemonWelcome) => void;
}

export interface VectorDaemonTx {
  query(
    sql: string,
    params?: readonly VectorSqlValue[],
    options?: { assertWelcome?: (welcome: VectorDaemonWelcome) => void }
  ): Promise<{ columns: string[]; rows: VectorSqlValue[][] }>;
  exec(
    sql: string,
    params?: readonly VectorSqlValue[],
    options?: { assertWelcome?: (welcome: VectorDaemonWelcome) => void }
  ): Promise<{ changes: number; lastInsertRowid: number | bigint }>;
}

/**
 * Structural subset of `DaemonClient` (`@nodetool-ai/daemon-client`) used when
 * delegating vector queries and writes to `nodetool-daemon` (`database: "vectors"`).
 */
export interface VectorDaemonClient {
  readonly capabilities?: ReadonlySet<string>;
  readonly vectorDatabase?: string;
  readonly welcome?: VectorDaemonWelcome;
  sqlQuery(
    sql: string,
    params?: readonly VectorSqlValue[],
    options?: VectorDaemonCallOptions
  ): Promise<{ columns: string[]; rows: VectorSqlValue[][] }>;
  sqlExec(
    sql: string,
    params?: readonly VectorSqlValue[],
    options?: VectorDaemonCallOptions
  ): Promise<{ changes: number; lastInsertRowid: number | bigint }>;
  withSqlTransaction<T>(
    fn: (tx: VectorDaemonTx) => Promise<T>,
    options?: VectorDaemonCallOptions
  ): Promise<T>;
}

export interface SqliteVecStoreOptions {
  /** Delegate all vector SQL to this daemon client with `database: "vectors"`. */
  readonly daemonClient?: VectorDaemonClient | null;
  /**
   * Optional dynamic guard evaluated before every daemon SQL call (e.g. W2-15
   * path parity check across daemon reconnects). Returning false refuses daemon
   * delegation rather than silently reading/writing a different vector DB.
   */
  readonly validateDaemon?: ((client: VectorDaemonClient) => boolean) | null;
}

export interface DefaultVectorDaemonOptions {
  /** Dynamic predicate checked on singleton creation and before every daemon SQL call. */
  readonly validateDaemon?: ((client: VectorDaemonClient) => boolean) | null;
}

export interface CollectionMetadata {
  [key: string]: string | number | boolean | undefined;
}

export interface CollectionInfo {
  name: string;
  metadata: CollectionMetadata;
}

export interface DocumentRecord {
  id: string;
  document: string | null;
  embedding: number[] | null;
  uri: string | null;
  metadata: Record<string, string | number | boolean>;
}

export interface QueryResult {
  ids: string[][];
  documents: (string | null)[][];
  metadatas: (Record<string, unknown> | null)[][];
  uris: (string | null)[][];
  distances: number[][];
}

export interface GetResult {
  ids: string[];
  documents: (string | null)[];
  metadatas: (Record<string, unknown> | null)[];
  uris: (string | null)[];
  /** Stored vectors, present only when `includeEmbeddings` was asked for. */
  embeddings?: (number[] | null)[];
}

/** Collection metadata key naming the record metadata key that partitions the index. */
export const PARTITION_KEY_METADATA_KEY = "partition_key";
/** Collection metadata key recording the vector dimension once known. */
export const DIMENSION_METADATA_KEY = "dimension";

interface SqlRunner {
  queryAll<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly VectorSqlValue[]
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly VectorSqlValue[]
  ): Promise<T | undefined>;
  exec(
    sql: string,
    params?: readonly VectorSqlValue[]
  ): Promise<{ changes: number; lastInsertRowid: number | bigint }>;
}

function rowsToObjects<T extends Record<string, unknown>>(result: {
  columns: string[];
  rows: VectorSqlValue[][];
}): T[] {
  return result.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < result.columns.length; i += 1) {
      obj[result.columns[i]!] = row[i];
    }
    return obj as T;
  });
}

function toLocalSqliteParams(params: readonly VectorSqlValue[]): SQLInputValue[] {
  return params.map((value) => {
    if (typeof value === "boolean") {
      return value ? 1 : 0;
    }
    return value;
  });
}

function createLocalRunner(db: DatabaseSync): SqlRunner {
  return {
    async queryAll<T extends Record<string, unknown>>(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<T[]> {
      return db.prepare(sql).all(...toLocalSqliteParams(params)) as T[];
    },
    async queryOne<T extends Record<string, unknown>>(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<T | undefined> {
      return db.prepare(sql).get(...toLocalSqliteParams(params)) as T | undefined;
    },
    async exec(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<{ changes: number; lastInsertRowid: number | bigint }> {
      if (params.length === 0) {
        const stmt = db.prepare(sql);
        const info = stmt.run();
        return {
          changes: Number(info.changes),
          lastInsertRowid: info.lastInsertRowid
        };
      }
      const info = db.prepare(sql).run(...toLocalSqliteParams(params));
      return {
        changes: Number(info.changes),
        lastInsertRowid: info.lastInsertRowid
      };
    }
  };
}

function buildAssertWelcomeGuard(
  client: VectorDaemonClient,
  validateDaemon: ((client: VectorDaemonClient) => boolean) | null
): ((welcome: VectorDaemonWelcome) => void) | undefined {
  if (!validateDaemon) {
    return undefined;
  }
  return (welcome: VectorDaemonWelcome): void => {
    const capabilities =
      welcome.capabilities !== undefined
        ? new Set(welcome.capabilities)
        : client.capabilities;
    if (capabilities && !capabilities.has(SQL_VECTORS_CAPABILITY)) {
      throw new Error(
        `Daemon no longer advertises ${SQL_VECTORS_CAPABILITY}; refusing vector SQL delegation`
      );
    }
    const snapshot: VectorDaemonClient = {
      ...client,
      capabilities,
      welcome,
      vectorDatabase: welcome.vectorDatabase
    };
    if (!validateDaemon(snapshot)) {
      throw new Error(
        "Daemon vector database no longer matches expected VECTORSTORE_DB_PATH; refusing vector SQL delegation"
      );
    }
  };
}

function createDaemonRunner(
  client: VectorDaemonClient,
  assertWelcome?: (welcome: VectorDaemonWelcome) => void
): SqlRunner {
  const callOptions: VectorDaemonCallOptions = assertWelcome
    ? { database: "vectors", assertWelcome }
    : { database: "vectors" };
  return {
    async queryAll<T extends Record<string, unknown>>(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<T[]> {
      const result = await client.sqlQuery(
        sql,
        params.length > 0 ? params : undefined,
        callOptions
      );
      return rowsToObjects<T>(result);
    },
    async queryOne<T extends Record<string, unknown>>(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<T | undefined> {
      const result = await client.sqlQuery(
        sql,
        params.length > 0 ? params : undefined,
        callOptions
      );
      return rowsToObjects<T>(result)[0];
    },
    async exec(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<{ changes: number; lastInsertRowid: number | bigint }> {
      return client.sqlExec(
        sql,
        params.length > 0 ? params : undefined,
        callOptions
      );
    }
  };
}

function createDaemonTxRunner(
  tx: VectorDaemonTx,
  assertWelcome?: (welcome: VectorDaemonWelcome) => void
): SqlRunner {
  const txOptions = assertWelcome ? { assertWelcome } : undefined;
  return {
    async queryAll<T extends Record<string, unknown>>(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<T[]> {
      const result = await tx.query(
        sql,
        params.length > 0 ? params : undefined,
        txOptions
      );
      return rowsToObjects<T>(result);
    },
    async queryOne<T extends Record<string, unknown>>(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<T | undefined> {
      const result = await tx.query(
        sql,
        params.length > 0 ? params : undefined,
        txOptions
      );
      return rowsToObjects<T>(result)[0];
    },
    async exec(
      sql: string,
      params: readonly VectorSqlValue[] = []
    ): Promise<{ changes: number; lastInsertRowid: number | bigint }> {
      return tx.exec(sql, params.length > 0 ? params : undefined, txOptions);
    }
  };
}

/** Read a float32 little-endian buffer written by `serializeEmbedding`. */
function deserializeEmbedding(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];
  for (let offset = 0; offset + 4 <= bytes.byteLength; offset += 4) {
    out.push(view.getFloat32(offset, true));
  }
  return out;
}

function parseMetadata(raw: string | null): Record<string, unknown> {
  try {
    return JSON.parse(raw ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

function escapeLikePattern(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function emptyQueryResult(): QueryResult {
  return {
    ids: [[]],
    documents: [[]],
    metadatas: [[]],
    uris: [[]],
    distances: [[]]
  };
}

// ---------------------------------------------------------------------------
// Embedding function interface (standalone, no ChromaDB dependency)
// ---------------------------------------------------------------------------

export interface EmbeddingFunction {
  generate(texts: string[]): Promise<number[][]>;
}

// ---------------------------------------------------------------------------
// Collection handle
// ---------------------------------------------------------------------------

export class VecCollection {
  name: string;
  metadata: CollectionMetadata;
  private store: SqliteVecStore;
  private collectionId: number;
  private embeddingFunction: EmbeddingFunction | null;

  constructor(
    name: string,
    metadata: CollectionMetadata,
    store: SqliteVecStore,
    collectionId: number,
    embeddingFunction: EmbeddingFunction | null = null
  ) {
    this.name = name;
    this.metadata = metadata;
    this.store = store;
    this.collectionId = collectionId;
    this.embeddingFunction = embeddingFunction;
  }

  get db(): DatabaseSync {
    return this.store.db;
  }

  private get docsTable(): string {
    return `vec_docs_${this.collectionId}`;
  }

  private get idxTable(): string {
    return `vec_idx_${this.collectionId}`;
  }

  /** The record metadata key whose value partitions the index, if any. */
  private get partitionKey(): string | null {
    const key = this.metadata[PARTITION_KEY_METADATA_KEY];
    return typeof key === "string" && key ? key : null;
  }

  /** The partition value of one record: its metadata value as text, or "". */
  private partitionOf(metadata: Record<string, unknown> | null | undefined): string {
    const key = this.partitionKey;
    const value = key ? metadata?.[key] : undefined;
    return value === undefined || value === null ? "" : String(value);
  }

  /** Get the vector dimension for this collection (recorded, else from the first stored doc, else 0). */
  private async getDimension(): Promise<number> {
    const recorded = this.metadata[DIMENSION_METADATA_KEY];
    if (typeof recorded === "number" && recorded > 0) return recorded;
    const row = await this.store._queryOne<{ embedding: Uint8Array }>(
      `SELECT embedding FROM "${this.docsTable}" WHERE embedding IS NOT NULL LIMIT 1`
    );
    if (!row || !(row.embedding instanceof Uint8Array)) return 0;
    // Each float32 = 4 bytes
    return row.embedding.byteLength / 4;
  }

  /** Ensure the vec0 virtual table exists with the right dimensions. */
  private async ensureIndex(dimension: number): Promise<void> {
    if (dimension <= 0) return;

    const exists = await this.store._queryOne<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
      [this.idxTable]
    );

    if (!exists) {
      // A partitioned index keeps one partition per value of the key, so a
      // query that names a partition scans only its vectors.
      const columns = this.partitionKey
        ? `partition text partition key, embedding float[${dimension}]`
        : `embedding float[${dimension}]`;
      await this.store._exec(
        `CREATE VIRTUAL TABLE IF NOT EXISTS "${this.idxTable}" USING vec0(${columns})`
      );

      // Backfill any existing docs that have embeddings but no vec_rowid
      const docs = await this.store._queryAll<{
        rowid: number;
        embedding: Uint8Array;
        metadata: string;
      }>(
        `SELECT rowid, embedding, metadata FROM "${this.docsTable}" WHERE embedding IS NOT NULL AND vec_rowid IS NULL`
      );

      if (docs.length > 0) {
        await this.store._runTransaction(async (tx) => {
          for (const doc of docs) {
            const info = await this.insertIndexRow(
              tx,
              doc.embedding,
              parseMetadata(doc.metadata)
            );
            await tx.exec(
              `UPDATE "${this.docsTable}" SET vec_rowid = ? WHERE rowid = ?`,
              [info.lastInsertRowid, doc.rowid]
            );
          }
        });
      }
    }
    await this.recordDimension(dimension);
  }

  private async insertIndexRow(
    runner: SqlRunner,
    embedding: Uint8Array,
    metadata: Record<string, unknown> | null | undefined
  ): Promise<{ lastInsertRowid: number | bigint }> {
    if (this.partitionKey) {
      return runner.exec(
        `INSERT INTO "${this.idxTable}"(partition, embedding) VALUES (?, ?)`,
        [this.partitionOf(metadata), embedding]
      );
    }
    return runner.exec(`INSERT INTO "${this.idxTable}"(embedding) VALUES (?)`, [
      embedding
    ]);
  }

  /** Write the dimension into the collection metadata the first time it is known. */
  private async recordDimension(dimension: number): Promise<void> {
    if (this.metadata[DIMENSION_METADATA_KEY] === dimension) return;
    this.metadata = { ...this.metadata, [DIMENSION_METADATA_KEY]: dimension };
    await this.store._exec(
      `UPDATE vec_collections SET metadata = ? WHERE id = ?`,
      [JSON.stringify(this.metadata), this.collectionId]
    );
  }

  /** Serialize a float32 array to a Buffer for sqlite-vec. */
  private serializeEmbedding(embedding: number[]): Buffer {
    const buf = Buffer.alloc(embedding.length * 4);
    for (let i = 0; i < embedding.length; i++) {
      buf.writeFloatLE(embedding[i], i * 4);
    }
    return buf;
  }

  async count(): Promise<number> {
    const row = await this.store._queryOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM "${this.docsTable}"`
    );
    return Number(row?.cnt ?? 0);
  }

  private async prepareWrite(opts: {
    ids: string[];
    documents?: (string | null)[];
    embeddings?: number[][];
    uris?: (string | null)[];
    metadatas?: (Record<string, string | number | boolean> | null)[];
  }): Promise<{ embeddings: number[][] | undefined; dimension: number }> {
    let embeddings = opts.embeddings;

    // Auto-embed documents if we have an embedding function and no embeddings provided
    if (!embeddings && opts.documents && this.embeddingFunction) {
      const textsToEmbed = opts.documents.map((d) => d ?? "");
      embeddings = await this.embeddingFunction.generate(textsToEmbed);
    }

    // Determine dimension from first embedding
    let dimension = 0;
    if (embeddings) {
      for (const emb of embeddings) {
        if (emb && emb.length > 0) {
          dimension = emb.length;
          break;
        }
      }
    }

    // Validate dimensions and ensure vec0 index exists before mutating rows
    if (dimension > 0) {
      const existing = await this.getDimension();
      if (existing > 0 && existing !== dimension) {
        throw new Error(
          `Collection '${this.name}' holds ${existing}-dimension vectors, got ${dimension}.`
        );
      }
      for (const emb of embeddings ?? []) {
        if (emb && emb.length > 0 && emb.length !== dimension) {
          throw new Error(
            `Embeddings in one call to '${this.name}' differ in dimension: ${dimension} and ${emb.length}.`
          );
        }
      }
      await this.ensureIndex(dimension);
    }

    return { embeddings, dimension };
  }

  private async insertInTx(
    tx: SqlRunner,
    opts: {
      ids: string[];
      documents?: (string | null)[];
      uris?: (string | null)[];
      metadatas?: (Record<string, string | number | boolean> | null)[];
    },
    embeddings: number[][] | undefined,
    dimension: number
  ): Promise<void> {
    for (let i = 0; i < opts.ids.length; i++) {
      const emb = embeddings?.[i];
      const embBuf =
        emb && emb.length > 0 ? this.serializeEmbedding(emb) : null;

      const info = await tx.exec(
        `INSERT INTO "${this.docsTable}" (doc_id, document, embedding, uri, metadata) VALUES (?, ?, ?, ?, ?)`,
        [
          opts.ids[i],
          opts.documents?.[i] ?? null,
          embBuf,
          opts.uris?.[i] ?? null,
          JSON.stringify(opts.metadatas?.[i] ?? {})
        ]
      );

      // Insert into vec0 index and record the mapping
      if (embBuf && dimension > 0) {
        const idxInfo = await this.insertIndexRow(
          tx,
          embBuf,
          opts.metadatas?.[i]
        );
        await tx.exec(
          `UPDATE "${this.docsTable}" SET vec_rowid = ? WHERE rowid = ?`,
          [idxInfo.lastInsertRowid, info.lastInsertRowid]
        );
      }
    }
  }

  private async deleteInTx(tx: SqlRunner, ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    const placeholders = ids.map(() => "?").join(",");
    // Get vec_rowids first for index cleanup
    const rows = await tx.queryAll<{ vec_rowid: number }>(
      `SELECT vec_rowid FROM "${this.docsTable}" WHERE doc_id IN (${placeholders}) AND vec_rowid IS NOT NULL`,
      ids
    );

    // Delete from vec0 index if it exists
    const idxExists = await tx.queryOne<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
      [this.idxTable]
    );
    if (idxExists && rows.length > 0) {
      const vecRowids = rows.map((r) => r.vec_rowid);
      const idxPlaceholders = vecRowids.map(() => "?").join(",");
      await tx.exec(
        `DELETE FROM "${this.idxTable}" WHERE rowid IN (${idxPlaceholders})`,
        vecRowids
      );
    }

    // Delete from docs table
    await tx.exec(
      `DELETE FROM "${this.docsTable}" WHERE doc_id IN (${placeholders})`,
      ids
    );
  }

  async add(opts: {
    ids: string[];
    documents?: (string | null)[];
    embeddings?: number[][];
    uris?: (string | null)[];
    metadatas?: (Record<string, string | number | boolean> | null)[];
  }): Promise<void> {
    if (opts.ids.length === 0) return;
    const { embeddings, dimension } = await this.prepareWrite(opts);
    await this.store._runTransaction(async (tx) => {
      await this.insertInTx(tx, opts, embeddings, dimension);
    });
  }

  async upsert(opts: {
    ids: string[];
    documents?: (string | null)[];
    embeddings?: number[][];
    uris?: (string | null)[];
    metadatas?: (Record<string, string | number | boolean> | null)[];
  }): Promise<void> {
    if (opts.ids.length === 0) return;
    // Generate embeddings and validate before deleting existing rows so failures
    // never leave the collection with deleted records.
    const { embeddings, dimension } = await this.prepareWrite(opts);
    await this.store._runTransaction(async (tx) => {
      await this.deleteInTx(tx, opts.ids);
      await this.insertInTx(tx, opts, embeddings, dimension);
    });
  }

  async get(opts?: {
    ids?: string[];
    limit?: number;
    offset?: number;
    includeEmbeddings?: boolean;
  }): Promise<GetResult> {
    const columns = opts?.includeEmbeddings
      ? "doc_id, document, uri, metadata, embedding"
      : "doc_id, document, uri, metadata";
    let sql = `SELECT ${columns} FROM "${this.docsTable}"`;
    const params: VectorSqlValue[] = [];

    if (opts?.ids && opts.ids.length > 0) {
      sql += ` WHERE doc_id IN (${opts.ids.map(() => "?").join(",")})`;
      params.push(...opts.ids);
    }

    sql += ` ORDER BY rowid`;

    if (opts?.limit) {
      sql += ` LIMIT ?`;
      params.push(opts.limit);
    }
    if (opts?.offset) {
      sql += ` OFFSET ?`;
      params.push(opts.offset);
    }

    const rows = await this.store._queryAll<{
      doc_id: string;
      document: string | null;
      uri: string | null;
      metadata: string;
      embedding?: Uint8Array | null;
    }>(sql, params);

    const result: GetResult = {
      ids: rows.map((r) => r.doc_id),
      documents: rows.map((r) => r.document),
      uris: rows.map((r) => r.uri ?? null),
      metadatas: rows.map((r) => parseMetadata(r.metadata))
    };
    if (opts?.includeEmbeddings) {
      result.embeddings = rows.map((r) =>
        r.embedding instanceof Uint8Array
          ? deserializeEmbedding(r.embedding)
          : null
      );
    }
    return result;
  }

  async peek(opts?: { limit?: number }): Promise<GetResult> {
    return this.get({ limit: opts?.limit ?? 10 });
  }

  async delete(opts: { ids: string[] }): Promise<void> {
    if (opts.ids.length === 0) return;
    await this.store._runTransaction(async (tx) => {
      await this.deleteInTx(tx, opts.ids);
    });
  }

  async query(opts: {
    queryTexts?: string[];
    queryEmbeddings?: number[][];
    queryURIs?: string[];
    nResults?: number;
    whereDocument?: Record<string, unknown>;
    include?: string[];
    /** Only records whose partition key value is this. Needs a partitioned collection. */
    partition?: string;
  }): Promise<QueryResult> {
    if (opts.partition !== undefined && !this.partitionKey) {
      throw new Error(`Collection '${this.name}' has no partition key.`);
    }
    const docConditions = opts.whereDocument
      ? this.buildWhereDocumentConditions(opts.whereDocument)
      : { sql: "", params: [] };
    const nResults = opts.nResults ?? 10;
    let queryEmbeddings = opts.queryEmbeddings;

    // Generate embeddings for query texts
    if (!queryEmbeddings && opts.queryTexts && this.embeddingFunction) {
      queryEmbeddings = await this.embeddingFunction.generate(opts.queryTexts);
    }

    // If we still don't have embeddings, fall back to keyword search
    if (!queryEmbeddings && opts.queryTexts) {
      return this.keywordSearch(
        opts.queryTexts,
        nResults,
        docConditions,
        opts.partition
      );
    }

    // URI-based query — fall back to metadata search
    if (!queryEmbeddings && opts.queryURIs) {
      return this.uriSearch(
        opts.queryURIs,
        nResults,
        docConditions,
        opts.partition
      );
    }

    if (!queryEmbeddings || queryEmbeddings.length === 0) {
      return emptyQueryResult();
    }

    const dimension = await this.getDimension();
    if (dimension === 0) {
      // No embeddings stored, return empty
      return emptyQueryResult();
    }

    await this.ensureIndex(dimension);

    const allIds: string[][] = [];
    const allDocs: (string | null)[][] = [];
    const allMetas: (Record<string, unknown> | null)[][] = [];
    const allUris: (string | null)[][] = [];
    const allDistances: number[][] = [];

    for (const queryEmb of queryEmbeddings) {
      const queryBuf = this.serializeEmbedding(queryEmb);

      const docFilter = docConditions.sql;
      const filterParams = docConditions.params;

      let sql: string;
      let params: VectorSqlValue[];
      const partitionSql =
        opts.partition !== undefined ? "AND v.partition = ?" : "";
      const partitionParams: VectorSqlValue[] =
        opts.partition !== undefined ? [opts.partition] : [];

      if (docFilter) {
        // Filter first, then rank by distance
        sql = `
          SELECT d.doc_id, d.document, d.uri, d.metadata, v.distance
          FROM "${this.idxTable}" v
          JOIN "${this.docsTable}" d ON d.vec_rowid = v.rowid
          WHERE v.embedding MATCH ? AND k = ? ${partitionSql}
            AND ${docFilter}
          ORDER BY v.distance
        `;
        params = [queryBuf, nResults * 3, ...partitionParams, ...filterParams]; // over-fetch then limit
      } else {
        sql = `
          SELECT d.doc_id, d.document, d.uri, d.metadata, v.distance
          FROM "${this.idxTable}" v
          JOIN "${this.docsTable}" d ON d.vec_rowid = v.rowid
          WHERE v.embedding MATCH ? AND k = ? ${partitionSql}
          ORDER BY v.distance
        `;
        params = [queryBuf, nResults, ...partitionParams];
      }

      const rows = await this.store._queryAll<{
        doc_id: string;
        document: string | null;
        uri: string | null;
        metadata: string;
        distance: number;
      }>(sql, params);

      const limited = docFilter ? rows.slice(0, nResults) : rows;

      allIds.push(limited.map((r) => r.doc_id));
      allDocs.push(limited.map((r) => r.document));
      allUris.push(limited.map((r) => r.uri ?? null));
      allMetas.push(limited.map((r) => parseMetadata(r.metadata)));
      allDistances.push(limited.map((r) => Number(r.distance)));
    }

    return {
      ids: allIds,
      documents: allDocs,
      metadatas: allMetas,
      uris: allUris,
      distances: allDistances
    };
  }

  /**
   * Build a SQL condition matching `partitionOf(metadata) === partition` for
   * queries that scan `docsTable` directly without the `vec0` index.
   */
  private buildPartitionCondition(partition: string | undefined): {
    sql: string;
    params: VectorSqlValue[];
  } {
    if (partition === undefined || !this.partitionKey) {
      return { sql: "", params: [] };
    }
    const jsonPath = `$.${JSON.stringify(this.partitionKey)}`;
    return {
      sql: `(CASE WHEN json_valid(metadata) THEN CASE COALESCE(json_type(metadata, ?), 'null') WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN '' ELSE CAST(json_extract(metadata, ?) AS TEXT) END ELSE '' END) = ?`,
      params: [jsonPath, jsonPath, partition]
    };
  }

  /** Keyword-based search fallback when no embedding function is available. */
  private async keywordSearch(
    queryTexts: string[],
    nResults: number,
    docConditions: { sql: string; params: VectorSqlValue[] },
    partition?: string
  ): Promise<QueryResult> {
    const allIds: string[][] = [];
    const allDocs: (string | null)[][] = [];
    const allMetas: (Record<string, unknown> | null)[][] = [];
    const allUris: (string | null)[][] = [];
    const allDistances: number[][] = [];
    const partitionCond = this.buildPartitionCondition(partition);

    for (const queryText of queryTexts) {
      let sql = `SELECT doc_id, document, uri, metadata FROM "${this.docsTable}" WHERE document LIKE ? ESCAPE '\\'`;
      const escapedQuery = escapeLikePattern(queryText);
      const params: VectorSqlValue[] = [`%${escapedQuery}%`];

      if (partitionCond.sql) {
        sql += ` AND ${partitionCond.sql}`;
        params.push(...partitionCond.params);
      }

      if (docConditions.sql) {
        sql += ` AND ${docConditions.sql}`;
        params.push(...docConditions.params);
      }

      sql += ` LIMIT ?`;
      params.push(nResults);

      const rows = await this.store._queryAll<{
        doc_id: string;
        document: string | null;
        uri: string | null;
        metadata: string;
      }>(sql, params);

      allIds.push(rows.map((r) => r.doc_id));
      allDocs.push(rows.map((r) => r.document));
      allUris.push(rows.map((r) => r.uri ?? null));
      allMetas.push(rows.map((r) => parseMetadata(r.metadata)));
      allDistances.push(rows.map(() => 0)); // no distance for keyword search
    }

    return {
      ids: allIds,
      documents: allDocs,
      metadatas: allMetas,
      uris: allUris,
      distances: allDistances
    };
  }

  /** URI-based search. */
  private async uriSearch(
    queryURIs: string[],
    nResults: number,
    docConditions: { sql: string; params: VectorSqlValue[] },
    partition?: string
  ): Promise<QueryResult> {
    const allIds: string[][] = [];
    const allDocs: (string | null)[][] = [];
    const allMetas: (Record<string, unknown> | null)[][] = [];
    const allUris: (string | null)[][] = [];
    const allDistances: number[][] = [];
    const partitionCond = this.buildPartitionCondition(partition);

    for (const uri of queryURIs) {
      const escapedUri = escapeLikePattern(uri);
      let sql = `SELECT doc_id, document, uri, metadata FROM "${this.docsTable}" WHERE uri LIKE ? ESCAPE '\\'`;
      const params: VectorSqlValue[] = [`%${escapedUri}%`];

      if (partitionCond.sql) {
        sql += ` AND ${partitionCond.sql}`;
        params.push(...partitionCond.params);
      }

      if (docConditions.sql) {
        sql += ` AND ${docConditions.sql}`;
        params.push(...docConditions.params);
      }

      sql += ` LIMIT ?`;
      params.push(nResults);

      const rows = await this.store._queryAll<{
        doc_id: string;
        document: string | null;
        uri: string | null;
        metadata: string;
      }>(sql, params);

      allIds.push(rows.map((r) => r.doc_id));
      allDocs.push(rows.map((r) => r.document));
      allUris.push(rows.map((r) => r.uri ?? null));
      allMetas.push(rows.map((r) => parseMetadata(r.metadata)));
      allDistances.push(rows.map(() => 0));
    }

    return {
      ids: allIds,
      documents: allDocs,
      metadatas: allMetas,
      uris: allUris,
      distances: allDistances
    };
  }

  /** Build SQL conditions from ChromaDB-style whereDocument filter. */
  private buildWhereDocumentConditions(where: Record<string, unknown>): {
    sql: string;
    params: VectorSqlValue[];
  } {
    const entries = Object.entries(where);
    if (entries.length === 0) {
      return { sql: "", params: [] };
    }

    const parts: string[] = [];
    const params: VectorSqlValue[] = [];

    for (const [key, value] of entries) {
      if (key === "$contains") {
        if (typeof value !== "string") {
          throw new UnsupportedFilterError(
            "whereDocument.$contains requires a string"
          );
        }
        parts.push(`document LIKE ? ESCAPE '\\'`);
        params.push(`%${escapeLikePattern(value)}%`);
        continue;
      }

      if (key === "$or" || key === "$and") {
        if (!Array.isArray(value) || value.length === 0) {
          throw new UnsupportedFilterError(
            `whereDocument.${key} requires a non-empty array`
          );
        }
        const joiner = key === "$or" ? " OR " : " AND ";
        const subParts: string[] = [];
        for (const condition of value) {
          if (!isPlainObject(condition)) {
            throw new UnsupportedFilterError(
              `whereDocument.${key} entries must be filter objects`
            );
          }
          const sub = this.buildWhereDocumentConditions(condition);
          if (!sub.sql) {
            throw new UnsupportedFilterError(
              `whereDocument.${key} entries must be non-empty conditions`
            );
          }
          subParts.push(sub.sql);
          params.push(...sub.params);
        }
        parts.push(`(${subParts.join(joiner)})`);
        continue;
      }

      throw new UnsupportedFilterError(
        `Unsupported whereDocument operator '${key}'. Supported: $contains, $and, $or.`
      );
    }

    return {
      sql: parts.length === 1 ? parts[0]! : `(${parts.join(" AND ")})`,
      params
    };
  }

  async modify(opts: {
    name?: string;
    metadata?: CollectionMetadata;
  }): Promise<void> {
    if (opts.name !== undefined) {
      await this.store._exec(
        `UPDATE vec_collections SET name = ? WHERE id = ?`,
        [opts.name, this.collectionId]
      );
      this.name = opts.name;
    }
    if (opts.metadata !== undefined) {
      await this.store._exec(
        `UPDATE vec_collections SET metadata = ? WHERE id = ?`,
        [JSON.stringify(opts.metadata), this.collectionId]
      );
      this.metadata = { ...opts.metadata };
    }
  }
}

// ---------------------------------------------------------------------------
// Store (manages the database and collections)
// ---------------------------------------------------------------------------

let _defaultStore: SqliteVecStore | null = null;
let _defaultDaemonClient: VectorDaemonClient | null = null;
let _defaultDaemonValidator: ((client: VectorDaemonClient) => boolean) | null =
  null;

function daemonSupportsVectors(
  client: VectorDaemonClient | null | undefined,
  validateDaemon?: ((client: VectorDaemonClient) => boolean) | null
): client is VectorDaemonClient {
  if (!client) return false;
  if (client.capabilities && !client.capabilities.has(SQL_VECTORS_CAPABILITY)) {
    return false;
  }
  if (validateDaemon && !validateDaemon(client)) {
    return false;
  }
  return true;
}

/**
 * Register the process's active `nodetool-daemon` client for vectorstore
 * delegation (Q6). Passing `null` clears it and falls back to local SQLite.
 */
export function setDefaultVectorDaemonClient(
  client: VectorDaemonClient | null,
  options?: DefaultVectorDaemonOptions
): void {
  _defaultDaemonClient = client;
  _defaultDaemonValidator = client ? (options?.validateDaemon ?? null) : null;
  if (_defaultStore) {
    _defaultStore.close();
    _defaultStore = null;
  }
}

export function getDefaultVectorDaemonClient(): VectorDaemonClient | null {
  return _defaultDaemonClient;
}

const CREATE_COLLECTIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS vec_collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    metadata TEXT NOT NULL DEFAULT '{}'
  )
`;

export class SqliteVecStore {
  private readonly _db: DatabaseSync | null;
  private readonly _daemon: VectorDaemonClient | null;
  private readonly _validateDaemon:
    | ((client: VectorDaemonClient) => boolean)
    | null;
  private readonly _assertWelcome:
    | ((welcome: VectorDaemonWelcome) => void)
    | undefined;
  private readonly _runner: SqlRunner;
  private _schemaReady: Promise<void> | null = null;
  private _localTxChain: Promise<void> = Promise.resolve();

  constructor(dbPath?: string, options?: SqliteVecStoreOptions) {
    const daemonClient = options?.daemonClient ?? null;
    if (daemonClient) {
      this._db = null;
      this._daemon = daemonClient;
      this._validateDaemon = options?.validateDaemon ?? null;
      this._assertWelcome = buildAssertWelcomeGuard(
        daemonClient,
        this._validateDaemon
      );
      this._runner = createDaemonRunner(daemonClient, this._assertWelcome);
      log.info("Configured daemon-backed vector store (database: vectors)");
      return;
    }

    const resolvedPath = dbPath ?? getDefaultVectorstoreDbPath();

    // Ensure parent directory exists
    mkdirSync(dirname(resolvedPath), { recursive: true });

    const localDb = new DatabaseSync(resolvedPath, {
      allowExtension: true,
      timeout: 5000
    });
    // The library indexer writes from its own process (R1).
    localDb.exec("PRAGMA journal_mode = WAL");

    // Load sqlite-vec extension
    sqliteVec.load(localDb);

    // Create collections registry table
    localDb.exec(CREATE_COLLECTIONS_TABLE_SQL);

    this._db = localDb;
    this._daemon = null;
    this._validateDaemon = null;
    this._assertWelcome = undefined;
    this._runner = createLocalRunner(localDb);
    this._schemaReady = Promise.resolve();

    log.info(`Opened vector store at ${resolvedPath}`);
  }

  private assertDaemonValid(): void {
    if (!this._daemon) return;
    if (
      this._daemon.capabilities &&
      !this._daemon.capabilities.has(SQL_VECTORS_CAPABILITY)
    ) {
      throw new Error(
        `Daemon no longer advertises ${SQL_VECTORS_CAPABILITY}; refusing vector SQL delegation`
      );
    }
    if (this._validateDaemon && !this._validateDaemon(this._daemon)) {
      throw new Error(
        "Daemon vector database no longer matches expected VECTORSTORE_DB_PATH; refusing vector SQL delegation"
      );
    }
  }

  /** Whether this store routes SQL to `nodetool-daemon` (`database: "vectors"`). */
  get isDaemonBacked(): boolean {
    return this._daemon !== null;
  }

  /** Whether this store's underlying handle is still open. */
  get isOpen(): boolean {
    return this._daemon !== null || Boolean(this._db?.isOpen);
  }

  get db(): DatabaseSync {
    if (!this._db) {
      throw new Error(
        "Direct DatabaseSync access is unavailable on a daemon-backed SqliteVecStore"
      );
    }
    return this._db;
  }

  private ensureSchema(): Promise<void> {
    this.assertDaemonValid();
    if (!this._schemaReady) {
      this._schemaReady = this._runner
        .exec(CREATE_COLLECTIONS_TABLE_SQL)
        .then(() => undefined)
        .catch((err) => {
          this._schemaReady = null;
          throw err;
        });
    }
    return this._schemaReady;
  }

  /** @internal */
  async _queryAll<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly VectorSqlValue[]
  ): Promise<T[]> {
    await this.ensureSchema();
    this.assertDaemonValid();
    return this._runner.queryAll<T>(sql, params);
  }

  /** @internal */
  async _queryOne<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly VectorSqlValue[]
  ): Promise<T | undefined> {
    await this.ensureSchema();
    this.assertDaemonValid();
    return this._runner.queryOne<T>(sql, params);
  }

  /** @internal */
  async _exec(
    sql: string,
    params?: readonly VectorSqlValue[]
  ): Promise<{ changes: number; lastInsertRowid: number | bigint }> {
    await this.ensureSchema();
    this.assertDaemonValid();
    return this._runner.exec(sql, params);
  }

  /** @internal */
  async _runTransaction<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T> {
    await this.ensureSchema();
    this.assertDaemonValid();
    if (this._daemon) {
      return this._daemon.withSqlTransaction(
        (tx) => fn(createDaemonTxRunner(tx, this._assertWelcome)),
        this._assertWelcome
          ? { database: "vectors", assertWelcome: this._assertWelcome }
          : { database: "vectors" }
      );
    }
    const localDb = this._db!;
    const run = async (): Promise<T> => {
      localDb.exec("BEGIN");
      try {
        const value = await fn(this._runner);
        localDb.exec("COMMIT");
        return value;
      } catch (err) {
        try {
          localDb.exec("ROLLBACK");
        } catch {
          // Ignore if SQLite already rolled back the transaction.
        }
        throw err;
      }
    };
    const next = this._localTxChain.then(run, run);
    this._localTxChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /** Ensure the document table for a collection exists. */
  private async ensureDocsTable(collectionId: number): Promise<void> {
    await this._exec(`
      CREATE TABLE IF NOT EXISTS "vec_docs_${collectionId}" (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id TEXT NOT NULL UNIQUE,
        document TEXT,
        embedding BLOB,
        uri TEXT,
        metadata TEXT NOT NULL DEFAULT '{}',
        vec_rowid INTEGER
      )
    `);
  }

  async createCollection(opts: {
    name: string;
    metadata?: CollectionMetadata;
    embeddingFunction?: EmbeddingFunction | null;
  }): Promise<VecCollection> {
    const meta = JSON.stringify(opts.metadata ?? {});
    await this._exec(
      `INSERT INTO vec_collections (name, metadata) VALUES (?, ?)`,
      [opts.name, meta]
    );

    const row = await this._queryOne<{ id: number; metadata: string }>(
      `SELECT id, metadata FROM vec_collections WHERE name = ?`,
      [opts.name]
    );
    if (!row) {
      throw new Error(`Failed to read created collection '${opts.name}'`);
    }

    await this.ensureDocsTable(row.id);

    return new VecCollection(
      opts.name,
      JSON.parse(row.metadata),
      this,
      row.id,
      opts.embeddingFunction ?? null
    );
  }

  async getCollection(opts: {
    name: string;
    embeddingFunction?: EmbeddingFunction | null;
  }): Promise<VecCollection> {
    const row = await this._queryOne<{ id: number; metadata: string }>(
      `SELECT id, metadata FROM vec_collections WHERE name = ?`,
      [opts.name]
    );

    if (!row) {
      throw new VecNotFoundError(`Collection '${opts.name}' not found`);
    }

    await this.ensureDocsTable(row.id);

    return new VecCollection(
      opts.name,
      JSON.parse(row.metadata),
      this,
      row.id,
      opts.embeddingFunction ?? null
    );
  }

  async getOrCreateCollection(opts: {
    name: string;
    metadata?: CollectionMetadata;
    embeddingFunction?: EmbeddingFunction | null;
  }): Promise<VecCollection> {
    try {
      return await this.getCollection({
        name: opts.name,
        embeddingFunction: opts.embeddingFunction
      });
    } catch (e) {
      if (e instanceof VecNotFoundError) {
        return this.createCollection(opts);
      }
      throw e;
    }
  }

  async listCollections(): Promise<VecCollection[]> {
    const rows = await this._queryAll<{
      id: number;
      name: string;
      metadata: string;
    }>(`SELECT id, name, metadata FROM vec_collections ORDER BY name`);

    return rows.map(
      (r) => new VecCollection(r.name, JSON.parse(r.metadata), this, r.id)
    );
  }

  async deleteCollection(opts: { name: string }): Promise<void> {
    const row = await this._queryOne<{ id: number }>(
      `SELECT id FROM vec_collections WHERE name = ?`,
      [opts.name]
    );

    if (!row) {
      throw new VecNotFoundError(`Collection '${opts.name}' not found`);
    }

    // Drop the docs and index tables, then remove from registry
    await this._exec(`DROP TABLE IF EXISTS "vec_idx_${row.id}"`);
    await this._exec(`DROP TABLE IF EXISTS "vec_docs_${row.id}"`);
    await this._exec(`DELETE FROM vec_collections WHERE id = ?`, [row.id]);
  }

  close(): void {
    if (this._db?.isOpen) {
      this._db.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Error type (replaces ChromaNotFoundError)
// ---------------------------------------------------------------------------

export class VecNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VecNotFoundError";
  }
}

// ---------------------------------------------------------------------------
// Default store singleton
// ---------------------------------------------------------------------------

export function getDefaultStore(): SqliteVecStore {
  if (
    _defaultStore?.isDaemonBacked &&
    !daemonSupportsVectors(_defaultDaemonClient, _defaultDaemonValidator)
  ) {
    _defaultStore.close();
    _defaultStore = null;
  } else if (_defaultStore && !_defaultStore.isOpen) {
    _defaultStore = null;
  }
  if (!_defaultStore) {
    if (daemonSupportsVectors(_defaultDaemonClient, _defaultDaemonValidator)) {
      _defaultStore = new SqliteVecStore(undefined, {
        daemonClient: _defaultDaemonClient,
        validateDaemon: _defaultDaemonValidator
      });
    } else {
      _defaultStore = new SqliteVecStore();
    }
  }
  return _defaultStore;
}

/** Reset the default store (for testing). */
export function resetDefaultStore(): void {
  if (_defaultStore) {
    _defaultStore.close();
    _defaultStore = null;
  }
}
