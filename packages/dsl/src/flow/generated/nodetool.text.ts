// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { AudioRef, TextRef, FolderRef, ModelRef } from "../../types.js";

// Automatic Speech Recognition — nodetool.text.AutomaticSpeechRecognition
export type AutomaticSpeechRecognitionInputs = {
  /** Model */
  model?: ModelRef<"asr_model">;
  /** The audio to transcribe */
  audio: AudioRef;
  /** Language of the audio (ISO 639-1 code, empty for auto-detect) */
  language?: string;
  /** Optional prompt to guide the transcription */
  prompt?: string;
  /** Sampling temperature for the transcription model */
  temperature?: number;
};

export interface AutomaticSpeechRecognitionOutputs {
  text: string;
}

/**
 * Transcribe audio to text using automatic speech recognition models.
 * audio, speech, recognition, transcription, ASR, whisper
 */
export function automaticSpeechRecognition(inputs: AutomaticSpeechRecognitionInputs): Promise<AutomaticSpeechRecognitionOutputs> {
  return callNode<AutomaticSpeechRecognitionOutputs>("nodetool.text.AutomaticSpeechRecognition", inputs);
}

// Embedding — nodetool.text.Embedding
export type EmbeddingInputs = {
  /** The embedding model to use */
  model?: ModelRef<"embedding_model">;
  /** The text to embed */
  input?: string;
  /** Size of text chunks for embedding (used when input exceeds model limits) */
  chunk_size?: number;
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
export function embedding(inputs: EmbeddingInputs): Promise<EmbeddingOutputs> {
  return callNode<EmbeddingOutputs>("nodetool.text.Embedding", inputs);
}

// Rerank — nodetool.text.Rerank
export type RerankInputs = {
  /** The reranking model to use */
  model?: ModelRef<"rerank_model">;
  /** The question or search text to rank against */
  query?: string;
  /** The texts to rank */
  documents?: string[];
  /** Keep only the best this many documents. 0 keeps all. */
  top_k?: number;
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
export function rerank(inputs: RerankInputs): Promise<RerankOutputs> {
  return callNode<RerankOutputs>("nodetool.text.Rerank", inputs);
}

// Save Text — nodetool.text.SaveText
export type SaveTextInputs = {
  /** Text */
  text?: string;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: boolean;
  /** Path to the output folder. */
  folder?: string;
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
  filename?: string;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: boolean;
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
export function saveText(inputs: SaveTextInputs): Promise<SaveTextOutputs> {
  return callNode<SaveTextOutputs>("nodetool.text.SaveText", inputs);
}

// Load Text Folder — nodetool.text.LoadTextFolder
export type LoadTextFolderInputs = {
  /** Folder to scan for text files */
  folder?: string;
  /** Include text files in subfolders */
  include_subdirectories?: boolean;
  /** Text file extensions to include */
  extensions?: string[];
  /** Pattern to match text files */
  pattern?: string;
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
export function loadTextFolder(inputs: LoadTextFolderInputs): Promise<LoadTextFolderOutputs> {
  return callNode<LoadTextFolderOutputs>("nodetool.text.LoadTextFolder", inputs);
}

loadTextFolder.stream = function (inputs: LoadTextFolderInputs): AsyncIterable<Partial<LoadTextFolderOutputs>> {
  return streamNode<Partial<LoadTextFolderOutputs>>("nodetool.text.LoadTextFolder", inputs);
};

// Load Text Assets — nodetool.text.LoadTextAssets
export type LoadTextAssetsInputs = {
  /** The asset folder to load the text files from. */
  folder?: FolderRef;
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
export function loadTextAssets(inputs: LoadTextAssetsInputs): Promise<LoadTextAssetsOutputs> {
  return callNode<LoadTextAssetsOutputs>("nodetool.text.LoadTextAssets", inputs);
}

loadTextAssets.stream = function (inputs: LoadTextAssetsInputs): AsyncIterable<Partial<LoadTextAssetsOutputs>> {
  return streamNode<Partial<LoadTextAssetsOutputs>>("nodetool.text.LoadTextAssets", inputs);
};

// Filter String — nodetool.text.FilterString
export type FilterStringInputs = {
  /** Input string stream */
  value?: string;
  /** The type of filter to apply */
  filter_type?: "contains" | "starts_with" | "ends_with" | "length_greater" | "length_less" | "exact_length";
  /** The filtering criteria (text to match or length as string) */
  criteria?: string;
};

export interface FilterStringOutputs {
  output: string;
}

/**
 * Filters a stream of strings based on various criteria.
 * filter, strings, text, stream
 */
export function filterString(inputs: FilterStringInputs): Promise<FilterStringOutputs> {
  return callNode<FilterStringOutputs>("nodetool.text.FilterString", inputs);
}

filterString.stream = function (inputs: FilterStringInputs): AsyncIterable<Partial<FilterStringOutputs>> {
  return streamNode<Partial<FilterStringOutputs>>("nodetool.text.FilterString", inputs);
};

// Filter Regex String — nodetool.text.FilterRegexString
export type FilterRegexStringInputs = {
  /** Input string stream */
  value?: string;
  /** The regular expression pattern to match against. */
  pattern?: string;
  /** Whether to match the entire string or find pattern anywhere in string */
  full_match?: boolean;
};

export interface FilterRegexStringOutputs {
  output: string;
}

/**
 * Filters a stream of strings using regular expressions.
 * filter, regex, pattern, text, stream
 */
export function filterRegexString(inputs: FilterRegexStringInputs): Promise<FilterRegexStringOutputs> {
  return callNode<FilterRegexStringOutputs>("nodetool.text.FilterRegexString", inputs);
}

filterRegexString.stream = function (inputs: FilterRegexStringInputs): AsyncIterable<Partial<FilterRegexStringOutputs>> {
  return streamNode<Partial<FilterRegexStringOutputs>>("nodetool.text.FilterRegexString", inputs);
};

// Concat — nodetool.text.Concat
export type ConcatInputs = {
};

export interface ConcatOutputs {
  output: string;
}

/**
 * Concatenates text inputs into a single output. Add inputs dynamically with the “add text input” button, or wire a list of strings into a single input.
 * +, text, combine, add, concatenate, merge, join, append
 */
export function concat(inputs?: ConcatInputs): Promise<ConcatOutputs> {
  return callNode<ConcatOutputs>("nodetool.text.Concat", inputs ?? {});
}

// Collect Text — nodetool.text.Collect
export type CollectInputs = {
  /** Text to collect. */
  input_item?: string;
  /** Separator between collected items. */
  separator?: string;
};

export interface CollectOutputs {
  output: string;
}

/**
 * Collects streaming text inputs into a single concatenated string.
 * text, collect, stream, aggregate
 */
export function collect(inputs: CollectInputs): Promise<CollectOutputs> {
  return callNode<CollectOutputs>("nodetool.text.Collect", inputs);
}

// Prompt — nodetool.text.Prompt
export type PromptInputs = {
  /** Prompt text. Reference variables with {{ name }} or {name}. */
  prompt?: string;
};

export interface PromptOutputs {
  output: string;
  [name: string]: any;
}

/**
 * Compose a prompt string with named variables. Add variables via the Add Variable button; reference them in the prompt as {{ variable }} (or {variable}). Supports filters: {{ var|upper }}, {{ var|lower }}, {{ var|capitalize }}, {{ var|title }}, {{ var|trim }}, {{ var|truncate(n) }}, {{ var|default(val) }}.
 * prompt, text, template, variable, llm, agent
 */
export function prompt(inputs: PromptInputs): Promise<PromptOutputs> {
  return callNode<PromptOutputs>("nodetool.text.Prompt", inputs);
}

// Template — nodetool.text.Template
export type TemplateInputs = {
  /** Template string with {{ variable }} or {variable} placeholders. */
  string?: string;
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
export function template(inputs: TemplateInputs): Promise<TemplateOutputs> {
  return callNode<TemplateOutputs>("nodetool.text.Template", inputs);
}
