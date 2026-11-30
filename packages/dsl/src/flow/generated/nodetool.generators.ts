// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, AudioRef, DataframeRef, ModelRef } from "../../types.js";

// Structured Output Generator — nodetool.generators.StructuredOutputGenerator
export type StructuredOutputGeneratorInputs = {
  /** The system prompt guiding JSON generation. */
  system_prompt?: string;
  /** Model to use for structured generation. */
  model?: ModelRef<"language_model">;
  /** Detailed instructions for the structured output. */
  instructions?: string;
  /** Optional context to ground the generation. */
  context?: string;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
  /** Optional images to include in the generation request. Accepts a list, or a single Image (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  image?: ImageRef[];
  /** Optional audio to include in the generation request. Accepts a list, or a single Audio (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  audio?: AudioRef[];
};

export interface StructuredOutputGeneratorOutputs {
  [name: string]: any;
}

/**
 * Generate structured JSON objects from instructions using LLM providers.
 * data-generation, structured-data, json, synthesis
 *
 * Specialized for creating structured information:
 * - Generating JSON that follows dynamic schemas
 * - Fabricating records from requirements and guidance
 * - Simulating sample data for downstream workflows
 * - Producing consistent structured outputs for testing
 */
export function structuredOutputGenerator(inputs: StructuredOutputGeneratorInputs): Promise<StructuredOutputGeneratorOutputs> {
  return callNode<StructuredOutputGeneratorOutputs>("nodetool.generators.StructuredOutputGenerator", inputs);
}

// Data Generator — nodetool.generators.DataGenerator
export type DataGeneratorInputs = {
  /** The model to use for data generation. */
  model?: ModelRef<"language_model">;
  /** The user prompt */
  prompt?: string;
  /** The input text to be analyzed by the agent. */
  input_text?: string;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
  /** The columns to use in the dataframe. */
  columns?: unknown;
};

export interface DataGeneratorOutputs {
  record: Record<string, any>;
  dataframe: DataframeRef;
  index: number;
}

/**
 * LLM Agent to create a dataframe based on a user prompt.
 * llm, dataframe creation, data structuring
 *
 * Use cases:
 * - Generating structured data from natural language descriptions
 * - Creating sample datasets for testing or demonstration
 * - Converting unstructured text into tabular format
 */
export function dataGenerator(inputs: DataGeneratorInputs): Promise<DataGeneratorOutputs> {
  return callNode<DataGeneratorOutputs>("nodetool.generators.DataGenerator", inputs);
}

dataGenerator.stream = function (inputs: DataGeneratorInputs): AsyncIterable<Partial<DataGeneratorOutputs>> {
  return streamNode<Partial<DataGeneratorOutputs>>("nodetool.generators.DataGenerator", inputs);
};

// List Generator — nodetool.generators.ListGenerator
export type ListGeneratorInputs = {
  /** The model to use for string generation. */
  model?: ModelRef<"language_model">;
  /** The user prompt */
  prompt?: string;
  /** The input text to be analyzed by the agent. */
  input_text?: string;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
};

export interface ListGeneratorOutputs {
  item: string;
  index: number;
  output: string[];
}

/**
 * LLM Agent to create a stream of strings based on a user prompt.
 * llm, text streaming
 *
 * Use cases:
 * - Generating text from natural language descriptions
 * - Streaming responses from an LLM
 */
export function listGenerator(inputs: ListGeneratorInputs): Promise<ListGeneratorOutputs> {
  return callNode<ListGeneratorOutputs>("nodetool.generators.ListGenerator", inputs);
}

listGenerator.stream = function (inputs: ListGeneratorInputs): AsyncIterable<Partial<ListGeneratorOutputs>> {
  return streamNode<Partial<ListGeneratorOutputs>>("nodetool.generators.ListGenerator", inputs);
};

// Chart Generator — nodetool.generators.ChartGenerator
export type ChartGeneratorInputs = {
  /** The model to use for chart generation. */
  model?: ModelRef<"language_model">;
  /** Natural language description of the desired chart */
  prompt?: string;
  /** The data to visualize */
  data?: DataframeRef;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
};

export interface ChartGeneratorOutputs {
  output: any;
}

/**
 * LLM Agent to create Plotly Express charts based on natural language descriptions.
 * llm, data visualization, charts
 *
 * Use cases:
 * - Generating interactive charts from natural language descriptions
 * - Creating data visualizations with minimal configuration
 * - Converting data analysis requirements into visual representations
 */
export function chartGenerator(inputs: ChartGeneratorInputs): Promise<ChartGeneratorOutputs> {
  return callNode<ChartGeneratorOutputs>("nodetool.generators.ChartGenerator", inputs);
}

// SVGGenerator — nodetool.generators.SVGGenerator
export type SVGGeneratorInputs = {
  /** The language model to use for SVG generation. */
  model?: ModelRef<"language_model">;
  /** The user prompt for SVG generation */
  prompt?: string;
  /** Images to use for generation. Accepts a list, or a single Image (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  image?: ImageRef[];
  /** Audio to use for generation. Accepts a list, or a single Audio (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  audio?: AudioRef[];
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
};

export interface SVGGeneratorOutputs {
  output: any[];
}

/**
 * LLM Agent to create SVG elements based on user prompts.
 * svg, generator, vector, graphics
 *
 * Use cases:
 * - Creating vector graphics from text descriptions
 * - Generating scalable illustrations
 * - Creating custom icons and diagrams
 */
export function svgGenerator(inputs: SVGGeneratorInputs): Promise<SVGGeneratorOutputs> {
  return callNode<SVGGeneratorOutputs>("nodetool.generators.SVGGenerator", inputs);
}
