// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef, TextRef, FolderRef, ModelRef } from "../types.js";
export type AutomaticSpeechRecognitionInputs = {
    /** Model */
    model?: Connectable<ModelRef<"asr_model">>;
    /** The audio to transcribe */
    audio: Connectable<AudioRef>;
    /** Language of the audio (ISO 639-1 code, empty for auto-detect) */
    language?: Connectable<string>;
    /** Optional prompt to guide the transcription */
    prompt?: Connectable<string>;
    /** Sampling temperature for the transcription model */
    temperature?: Connectable<number>;
};
export interface AutomaticSpeechRecognitionOutputs {
    text: string;
}
/**
 * Transcribe audio to text using automatic speech recognition models.
 * audio, speech, recognition, transcription, ASR, whisper
 */
export declare function automaticSpeechRecognition(inputs: AutomaticSpeechRecognitionInputs, options?: NodeOptions): NodeWithOutputs<AutomaticSpeechRecognitionOutputs, "text">;
export type EmbeddingInputs = {
    /** The embedding model to use */
    model?: Connectable<ModelRef<"embedding_model">>;
    /** The text to embed */
    input?: Connectable<string>;
    /** Size of text chunks for embedding (used when input exceeds model limits) */
    chunk_size?: Connectable<number>;
};
export interface EmbeddingOutputs {
    output: any[];
}
/**
 * Generate vector representations of text using any supported embedding provider (OpenAI, Gemini, Mistral).
 * embeddings, similarity, search, clustering, classification, vectors, semantic
 *
 * Use cases:
 * - Semantic search and recommendation
 * - Text clustering and classification
 * - Anomaly detection
 * - Measuring text similarity and diversity
 */
export declare function embedding(inputs: EmbeddingInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingOutputs, "output">;
export type RerankInputs = {
    /** The reranking model to use */
    model?: Connectable<ModelRef<"rerank_model">>;
    /** The question or search text to rank against */
    query?: Connectable<string>;
    /** The texts to rank */
    documents?: Connectable<string[]>;
    /** Keep only the best this many documents. 0 keeps all. */
    top_k?: Connectable<number>;
};
export interface RerankOutputs {
    documents: string[];
    scores: number[];
    indices: number[];
}
/**
 * Sort documents by how relevant they are to a query, using a reranking model.
 * rerank, retrieval, search, relevance, RAG, cross-encoder
 *
 * Use cases:
 * - Reorder vector search results before they reach an LLM
 * - Keep the best few passages for a question
 * - Score candidate answers against a query
 */
export declare function rerank(inputs: RerankInputs, options?: NodeOptions): NodeWithOutputs<RerankOutputs>;
export type SaveTextInputs = {
    /** Text */
    text?: Connectable<string>;
    /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
    save_to_workspace?: Connectable<boolean>;
    /** Path to the output folder. */
    folder?: Connectable<string>;
    /**
     * Name of the output file.
     * You can use time and date variables to create unique names:
     * %Y - Year
     * %m - Month
     * %d - Day
     * %H - Hour
     * %M - Minute
     * %S - Second
     */
    filename?: Connectable<string>;
    /** Overwrite the file if it already exists, otherwise file will be renamed */
    overwrite?: Connectable<boolean>;
};
export interface SaveTextOutputs {
    output: TextRef;
    path: string;
}
/**
 * Save text to a file in the project folder, or to a folder on disk.
 * text, save, file, output
 *
 * Use cases:
 * - Persisting processed text results
 * - Creating text files for downstream nodes or external use
 * - Archiving text data within the workflow
 */
export declare function saveText(inputs: SaveTextInputs, options?: NodeOptions): NodeWithOutputs<SaveTextOutputs>;
export type LoadTextFolderInputs = {
    /** Folder to scan for text files */
    folder?: Connectable<string>;
    /** Include text files in subfolders */
    include_subdirectories?: Connectable<boolean>;
    /** Text file extensions to include */
    extensions?: Connectable<string[]>;
    /** Pattern to match text files */
    pattern?: Connectable<string>;
};
export interface LoadTextFolderOutputs {
    text: string;
    path: string;
    texts: any[];
    paths: any[];
}
/**
 * Load all text files from a folder, optionally including subfolders.
 * text, load, folder, files
 */
export declare function loadTextFolder(inputs: LoadTextFolderInputs, options?: NodeOptions): NodeWithOutputs<LoadTextFolderOutputs>;
export type LoadTextAssetsInputs = {
    /** The asset folder to load the text files from. */
    folder?: Connectable<FolderRef>;
};
export interface LoadTextAssetsOutputs {
    text: TextRef;
    name: string;
    texts: any[];
    names: any[];
}
/**
 * Load text files from an asset folder.
 * load, text, file, import
 */
export declare function loadTextAssets(inputs: LoadTextAssetsInputs, options?: NodeOptions): NodeWithOutputs<LoadTextAssetsOutputs>;
export type FilterStringInputs = {
    /** Input string stream */
    value?: Connectable<string>;
    /** The type of filter to apply */
    filter_type?: Connectable<"contains" | "starts_with" | "ends_with" | "length_greater" | "length_less" | "exact_length">;
    /** The filtering criteria (text to match or length as string) */
    criteria?: Connectable<string>;
};
export interface FilterStringOutputs {
    output: string;
}
/**
 * Filters a stream of strings based on various criteria.
 * filter, strings, text, stream
 */
export declare function filterString(inputs: FilterStringInputs, options?: NodeOptions): NodeWithOutputs<FilterStringOutputs, "output">;
export type FilterRegexStringInputs = {
    /** Input string stream */
    value?: Connectable<string>;
    /** The regular expression pattern to match against. */
    pattern?: Connectable<string>;
    /** Whether to match the entire string or find pattern anywhere in string */
    full_match?: Connectable<boolean>;
};
export interface FilterRegexStringOutputs {
    output: string;
}
/**
 * Filters a stream of strings using regular expressions.
 * filter, regex, pattern, text, stream
 */
export declare function filterRegexString(inputs: FilterRegexStringInputs, options?: NodeOptions): NodeWithOutputs<FilterRegexStringOutputs, "output">;
export type ConcatInputs = {
    [name: string]: unknown;
};
export interface ConcatOutputs {
    output: string;
}
/**
 * Concatenates text inputs into a single output. Add inputs dynamically with the “add text input” button, or wire a list of strings into a single input.
 * +, text, combine, add, concatenate, merge, join, append
 */
export declare function concat(inputs?: ConcatInputs, options?: NodeOptions): NodeWithOutputs<ConcatOutputs, "output">;
export type CollectInputs = {
    /** Text to collect. */
    input_item?: Connectable<string>;
    /** Separator between collected items. */
    separator?: Connectable<string>;
};
export interface CollectOutputs {
    output: string;
}
/**
 * Collects streaming text inputs into a single concatenated string.
 * text, collect, stream, aggregate
 */
export declare function collect(inputs: CollectInputs, options?: NodeOptions): NodeWithOutputs<CollectOutputs, "output">;
export type PromptInputs = {
    /** Prompt text. Reference variables with {{ name }} or {name}. */
    prompt?: Connectable<string>;
    [name: string]: unknown;
};
export interface PromptOutputs {
    output: string;
    [name: string]: any;
}
/**
 * Compose a prompt string with named variables. Add variables via the Add Variable button; reference them in the prompt as {{ variable }} (or {variable}). Supports filters: {{ var|upper }}, {{ var|lower }}, {{ var|capitalize }}, {{ var|title }}, {{ var|trim }}, {{ var|truncate(n) }}, {{ var|default(val) }}.
 * prompt, text, template, variable, llm, agent
 */
export declare function prompt(inputs: PromptInputs, options?: NodeOptions): NodeWithOutputs<PromptOutputs, "output">;
export type TemplateInputs = {
    /** Template string with {{ variable }} or {variable} placeholders. */
    string?: Connectable<string>;
    [name: string]: unknown;
};
export interface TemplateOutputs {
    output: string;
}
/**
 * Uses template syntax to format strings with variables. Supports {{ variable }} and {variable} patterns.
 * text, template, formatting, format, combine, concatenate, variable, replace
 *
 * Use cases:
 * - Generating personalized messages
 * - Creating parameterized queries
 * - Formatting text with variable inputs
 */
export declare function template(inputs: TemplateInputs, options?: NodeOptions): NodeWithOutputs<TemplateOutputs, "output">;
