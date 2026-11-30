// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";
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
export declare function collection(inputs: CollectionInputs, options?: NodeOptions): NodeWithOutputs<CollectionOutputs, "output">;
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
export declare function count(inputs: CountInputs, options?: NodeOptions): NodeWithOutputs<CountOutputs, "output">;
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
export declare function getDocuments(inputs: GetDocumentsInputs, options?: NodeOptions): NodeWithOutputs<GetDocumentsOutputs, "output">;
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
export declare function peek(inputs: PeekInputs, options?: NodeOptions): NodeWithOutputs<PeekOutputs, "output">;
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
export declare function indexImage(inputs: IndexImageInputs, options?: NodeOptions): NodeWithOutputs<IndexImageOutputs, "output">;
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
export declare function indexEmbedding(inputs: IndexEmbeddingInputs, options?: NodeOptions): NodeWithOutputs<IndexEmbeddingOutputs, "output">;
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
export declare function indexTextChunk(inputs: IndexTextChunkInputs, options?: NodeOptions): NodeWithOutputs<IndexTextChunkOutputs, "output">;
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
export declare function indexAggregatedText(inputs: IndexAggregatedTextInputs, options?: NodeOptions): NodeWithOutputs<IndexAggregatedTextOutputs, "output">;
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
export declare function indexString(inputs: IndexStringInputs, options?: NodeOptions): NodeWithOutputs<IndexStringOutputs, "output">;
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
export declare function queryImage(inputs: QueryImageInputs, options?: NodeOptions): NodeWithOutputs<QueryImageOutputs>;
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
export declare function queryText(inputs: QueryTextInputs, options?: NodeOptions): NodeWithOutputs<QueryTextOutputs>;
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
export declare function removeOverlap(inputs: RemoveOverlapInputs, options?: NodeOptions): NodeWithOutputs<RemoveOverlapOutputs, "documents">;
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
export declare function hybridSearch(inputs: HybridSearchInputs, options?: NodeOptions): NodeWithOutputs<HybridSearchOutputs>;
