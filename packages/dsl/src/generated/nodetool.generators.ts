// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, DataframeRef, ModelRef } from "../types.js";

// Structured Output Generator — nodetool.generators.StructuredOutputGenerator
export type StructuredOutputGeneratorInputs = {
  /** The system prompt guiding JSON generation. */
  system_prompt?: Connectable<string>;
  /** Model to use for structured generation. */
  model?: Connectable<ModelRef<"language_model">>;
  /** Detailed instructions for the structured output. */
  instructions?: Connectable<string>;
  /** Optional context to ground the generation. */
  context?: Connectable<string>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
  /** Optional images to include in the generation request. Accepts a list, or a single Image (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  image?: Connectable<ImageRef[]>;
  /** Optional audio to include in the generation request. Accepts a list, or a single Audio (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  audio?: Connectable<AudioRef[]>;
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
export function structuredOutputGenerator(inputs: StructuredOutputGeneratorInputs, options?: NodeOptions): NodeWithOutputs<StructuredOutputGeneratorOutputs> {
  return createNode("nodetool.generators.StructuredOutputGenerator", inputs, { id: options?.id, outputNames: [], outputTypes: {}, supportsDynamicOutputs: true });
}

// Data Generator — nodetool.generators.DataGenerator
export type DataGeneratorInputs = {
  /** The model to use for data generation. */
  model?: Connectable<ModelRef<"language_model">>;
  /** The user prompt */
  prompt?: Connectable<string>;
  /** The input text to be analyzed by the agent. */
  input_text?: Connectable<string>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
  /** The columns to use in the dataframe. */
  columns?: Connectable<unknown>;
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
export function dataGenerator(inputs: DataGeneratorInputs, options?: NodeOptions): NodeWithOutputs<DataGeneratorOutputs> {
  return createNode("nodetool.generators.DataGenerator", inputs, { id: options?.id, outputNames: ["record", "dataframe", "index"], outputTypes: {"record":"dict","dataframe":"dataframe","index":"int"}, streaming: true, inputMode: "buffered", outputCorrelation: {"record":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"},"dataframe":{"kind":"single","source":"__execution__"}} });
}

// List Generator — nodetool.generators.ListGenerator
export type ListGeneratorInputs = {
  /** The model to use for string generation. */
  model?: Connectable<ModelRef<"language_model">>;
  /** The user prompt */
  prompt?: Connectable<string>;
  /** The input text to be analyzed by the agent. */
  input_text?: Connectable<string>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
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
export function listGenerator(inputs: ListGeneratorInputs, options?: NodeOptions): NodeWithOutputs<ListGeneratorOutputs> {
  return createNode("nodetool.generators.ListGenerator", inputs, { id: options?.id, outputNames: ["item", "index", "output"], outputTypes: {"item":"str","index":"int","output":"list[str]"}, streaming: true, inputMode: "buffered", outputCorrelation: {"item":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"},"output":{"kind":"single","source":"__execution__"}} });
}

// Chart Generator — nodetool.generators.ChartGenerator
export type ChartGeneratorInputs = {
  /** The model to use for chart generation. */
  model?: Connectable<ModelRef<"language_model">>;
  /** Natural language description of the desired chart */
  prompt?: Connectable<string>;
  /** The data to visualize */
  data?: Connectable<DataframeRef>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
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
export function chartGenerator(inputs: ChartGeneratorInputs, options?: NodeOptions): NodeWithOutputs<ChartGeneratorOutputs, "output"> {
  return createNode("nodetool.generators.ChartGenerator", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"chart_config"}, defaultOutput: "output" });
}

// SVGGenerator — nodetool.generators.SVGGenerator
export type SVGGeneratorInputs = {
  /** The language model to use for SVG generation. */
  model?: Connectable<ModelRef<"language_model">>;
  /** The user prompt for SVG generation */
  prompt?: Connectable<string>;
  /** Images to use for generation. Accepts a list, or a single Image (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  image?: Connectable<ImageRef[]>;
  /** Audio to use for generation. Accepts a list, or a single Audio (auto-wrapped). Each becomes a separate block in the message sent to the provider. */
  audio?: Connectable<AudioRef[]>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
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
export function svgGenerator(inputs: SVGGeneratorInputs, options?: NodeOptions): NodeWithOutputs<SVGGeneratorOutputs, "output"> {
  return createNode("nodetool.generators.SVGGenerator", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[svg_element]"}, defaultOutput: "output" });
}
