// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";

// Collection — vector.Collection
export type CollectionInputs = {
  /** The name of the collection to create */
  name?: Connectable<string>;
  /** Model to use for embedding, search for nomic-embed-text and download it */
  embedding_model?: Connectable<ModelRef<"llama_model">>;
};

export interface CollectionOutputs {
  output: any;
}

/**
 * Get or create a named vector database collection for storing embeddings.
 * vector, embedding, collection, RAG, get, create
 */
export function collection(inputs: CollectionInputs, options?: NodeOptions): NodeWithOutputs<CollectionOutputs, "output"> {
  return createNode("vector.Collection", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"collection"}, defaultOutput: "output" });
}

// Count Documents — vector.Count
export type CountInputs = {
  /** The collection to count */
  collection?: Connectable<unknown>;
};

export interface CountOutputs {
  output: number;
}

/**
 * Count the number of documents in a collection.
 * vector, embedding, collection, RAG
 */
export function count(inputs: CountInputs, options?: NodeOptions): NodeWithOutputs<CountOutputs, "output"> {
  return createNode("vector.Count", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"int"}, defaultOutput: "output" });
}

// Get Documents — vector.GetDocuments
export type GetDocumentsInputs = {
  /** The collection to get */
  collection?: Connectable<unknown>;
  /** The ids of the documents to get */
  ids?: Connectable<string[]>;
  /** The limit of the documents to get */
  limit?: Connectable<number>;
  /** The offset of the documents to get */
  offset?: Connectable<number>;
};

export interface GetDocumentsOutputs {
  output: string[];
}

/**
 * Get documents from a collection.
 * vector, embedding, collection, RAG, retrieve
 */
export function getDocuments(inputs: GetDocumentsInputs, options?: NodeOptions): NodeWithOutputs<GetDocumentsOutputs, "output"> {
  return createNode("vector.GetDocuments", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[str]"}, defaultOutput: "output" });
}

// Peek — vector.Peek
export type PeekInputs = {
  /** The collection to peek */
  collection?: Connectable<unknown>;
  /** The limit of the documents to peek */
  limit?: Connectable<number>;
};

export interface PeekOutputs {
  output: string[];
}

/**
 * Peek at the documents in a collection.
 * vector, embedding, collection, RAG, preview
 */
export function peek(inputs: PeekInputs, options?: NodeOptions): NodeWithOutputs<PeekOutputs, "output"> {
  return createNode("vector.Peek", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[str]"}, defaultOutput: "output" });
}

// Index Image — vector.IndexImage
export type IndexImageInputs = {
  /** The collection to index */
  collection?: Connectable<unknown>;
  /** The image asset to index */
  image: Connectable<ImageRef>;
  /** The ID to associate with the image, defaults to the URI of the image */
  index_id?: Connectable<string>;
  /** The metadata to associate with the image */
  metadata?: Connectable<Record<string, unknown>>;
  /** Whether to upsert the images */
  upsert?: Connectable<boolean>;
};

export interface IndexImageOutputs {
  output: any;
}

/**
 * Index a list of image assets or files. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, image, batch
 */
export function indexImage(inputs: IndexImageInputs, options?: NodeOptions): NodeWithOutputs<IndexImageOutputs, "output"> {
  return createNode("vector.IndexImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"collection"}, defaultOutput: "output" });
}

// Index Embedding — vector.IndexEmbedding
export type IndexEmbeddingInputs = {
  /** The collection to index */
  collection?: Connectable<unknown>;
  /** The embedding to index */
  embedding?: Connectable<unknown[]>;
  /** The ID to associate with the embedding */
  index_id?: Connectable<string | string[]>;
  /** The metadata to associate with the embedding */
  metadata?: Connectable<Record<string, unknown> | Record<string, unknown>[]>;
};

export interface IndexEmbeddingOutputs {
  output: any;
}

/**
 * Index a single embedding vector into a collection with optional metadata. Creates a searchable entry that can be queried for similarity matching. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, index, embedding, storage, RAG
 */
export function indexEmbedding(inputs: IndexEmbeddingInputs, options?: NodeOptions): NodeWithOutputs<IndexEmbeddingOutputs, "output"> {
  return createNode("vector.IndexEmbedding", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"collection"}, defaultOutput: "output" });
}

// Index Text Chunk — vector.IndexTextChunk
export type IndexTextChunkInputs = {
  /** The collection to index */
  collection?: Connectable<unknown>;
  /** The document ID to associate with the text chunk */
  document_id?: Connectable<string>;
  /** The text to index */
  text?: Connectable<string>;
  /** The metadata to associate with the text chunk */
  metadata?: Connectable<Record<string, unknown>>;
};

export interface IndexTextChunkOutputs {
  output: any;
}

/**
 * Index a single text chunk. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, text, chunk
 */
export function indexTextChunk(inputs: IndexTextChunkInputs, options?: NodeOptions): NodeWithOutputs<IndexTextChunkOutputs, "output"> {
  return createNode("vector.IndexTextChunk", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"collection"}, defaultOutput: "output" });
}

// Index Aggregated Text — vector.IndexAggregatedText
export type IndexAggregatedTextInputs = {
  /** The collection to index */
  collection?: Connectable<unknown>;
  /** The document to index */
  document?: Connectable<string>;
  /** The document ID to associate with the text */
  document_id?: Connectable<string>;
  /** The metadata to associate with the text */
  metadata?: Connectable<Record<string, unknown>>;
  /** List of text chunks to index */
  text_chunks?: Connectable<(unknown | string)[]>;
  /** The aggregation method to use for the embeddings. */
  aggregation?: Connectable<"mean" | "max" | "min" | "sum">;
};

export interface IndexAggregatedTextOutputs {
  output: any;
}

/**
 * Index multiple text chunks at once with aggregated embeddings from Ollama. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, text, chunk, batch, ollama
 */
export function indexAggregatedText(inputs: IndexAggregatedTextInputs, options?: NodeOptions): NodeWithOutputs<IndexAggregatedTextOutputs, "output"> {
  return createNode("vector.IndexAggregatedText", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"collection"}, defaultOutput: "output" });
}

// Index String — vector.IndexString
export type IndexStringInputs = {
  /** The collection to index */
  collection?: Connectable<unknown>;
  /** Text content to index */
  text?: Connectable<string>;
  /** Document ID to associate with the text content */
  document_id?: Connectable<string>;
  /** The metadata to associate with the text */
  metadata?: Connectable<Record<string, unknown>>;
};

export interface IndexStringOutputs {
  output: any;
}

/**
 * Index a string with a Document ID to a collection. Outputs the collection once indexing finishes, so a query can wait for it.
 * vector, embedding, collection, RAG, index, text, string
 */
export function indexString(inputs: IndexStringInputs, options?: NodeOptions): NodeWithOutputs<IndexStringOutputs, "output"> {
  return createNode("vector.IndexString", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"collection"}, defaultOutput: "output" });
}

// Query Image — vector.QueryImage
export type QueryImageInputs = {
  /** The collection to query */
  collection?: Connectable<unknown>;
  /** The image to query */
  image: Connectable<ImageRef>;
  /** The number of results to return */
  n_results?: Connectable<number>;
};

export interface QueryImageOutputs {
  ids: string[];
  documents: string[];
  metadatas: Record<string, any>[];
  distances: number[];
}

/**
 * Query the index for similar images.
 * vector, RAG, query, image, search, similarity
 */
export function queryImage(inputs: QueryImageInputs, options?: NodeOptions): NodeWithOutputs<QueryImageOutputs> {
  return createNode("vector.QueryImage", inputs, { id: options?.id, outputNames: ["ids", "documents", "metadatas", "distances"], outputTypes: {"ids":"list[str]","documents":"list[str]","metadatas":"list[dict]","distances":"list[float]"} });
}

// Query Text — vector.QueryText
export type QueryTextInputs = {
  /** The collection to query */
  collection?: Connectable<unknown>;
  /** The text to query */
  text?: Connectable<string>;
  /** The number of results to return */
  n_results?: Connectable<number>;
};

export interface QueryTextOutputs {
  ids: string[];
  documents: string[];
  metadatas: Record<string, any>[];
  distances: number[];
}

/**
 * Query the index for similar text.
 * vector, RAG, query, text, search, similarity
 */
export function queryText(inputs: QueryTextInputs, options?: NodeOptions): NodeWithOutputs<QueryTextOutputs> {
  return createNode("vector.QueryText", inputs, { id: options?.id, outputNames: ["ids", "documents", "metadatas", "distances"], outputTypes: {"ids":"list[str]","documents":"list[str]","metadatas":"list[dict]","distances":"list[float]"} });
}

// Remove Overlap — vector.RemoveOverlap
export type RemoveOverlapInputs = {
  /** List of strings to process for overlap removal */
  documents?: Connectable<string[]>;
  /** Minimum number of words that must overlap to be considered */
  min_overlap_words?: Connectable<number>;
};

export interface RemoveOverlapOutputs {
  documents: string[];
}

/**
 * Removes overlapping words between consecutive strings in a list. Splits text into words and matches word sequences for more accurate overlap detection.
 * vector, RAG, query, text, processing, overlap, deduplication
 */
export function removeOverlap(inputs: RemoveOverlapInputs, options?: NodeOptions): NodeWithOutputs<RemoveOverlapOutputs, "documents"> {
  return createNode("vector.RemoveOverlap", inputs, { id: options?.id, outputNames: ["documents"], outputTypes: {"documents":"list[str]"}, defaultOutput: "documents" });
}

// Hybrid Search — vector.HybridSearch
export type HybridSearchInputs = {
  /** The collection to query */
  collection?: Connectable<unknown>;
  /** The text to query */
  text?: Connectable<string>;
  /** The number of final results to return */
  n_results?: Connectable<number>;
  /** Constant for reciprocal rank fusion (default: 60.0) */
  k_constant?: Connectable<number>;
  /** Minimum length for keyword tokens */
  min_keyword_length?: Connectable<number>;
};

export interface HybridSearchOutputs {
  ids: string[];
  documents: string[];
  metadatas: Record<string, any>[];
  distances: number[];
  scores: number[];
}

/**
 * Fuse a semantic ranking with a keyword-filtered semantic ranking via reciprocal rank fusion. The keyword leg runs the same semantic query constrained to documents containing the query tokens, so documents matching on both legs rank higher.
 * vector, RAG, query, semantic, text, similarity
 */
export function hybridSearch(inputs: HybridSearchInputs, options?: NodeOptions): NodeWithOutputs<HybridSearchOutputs> {
  return createNode("vector.HybridSearch", inputs, { id: options?.id, outputNames: ["ids", "documents", "metadatas", "distances", "scores"], outputTypes: {"ids":"list[str]","documents":"list[str]","metadatas":"list[dict]","distances":"list[float]","scores":"list[float]"} });
}
