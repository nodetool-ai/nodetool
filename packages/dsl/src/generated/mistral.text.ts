// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Chat Complete — mistral.text.ChatComplete
export type ChatCompleteInputs = {
  /** The Mistral model to use for generation */
  model?: Connectable<ModelRef<"language_model">>;
  /** The prompt for text generation */
  prompt?: Connectable<string>;
  /** Optional system prompt to guide the model's behavior */
  system_prompt?: Connectable<string>;
  /** Sampling temperature. Higher values make output more random. */
  temperature?: Connectable<number>;
  /** Maximum number of tokens to generate */
  max_tokens?: Connectable<number>;
};

export interface ChatCompleteOutputs {
  output: string;
}

/**
 * Generate text using Mistral AI's chat completion models.
 * mistral, chat, ai, text generation, llm, completion
 *
 * Uses Mistral AI's chat models to generate responses from prompts.
 * Requires a Mistral API key.
 *
 * Use cases:
 * - Generate text responses to prompts
 * - Build conversational AI applications
 * - Code generation with Codestral
 * - Multi-modal understanding with Pixtral
 */
export function chatComplete(inputs: ChatCompleteInputs, options?: NodeOptions): NodeWithOutputs<ChatCompleteOutputs, "output"> {
  return createNode("mistral.text.ChatComplete", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Code Complete — mistral.text.CodeComplete
export type CodeCompleteInputs = {
  /** The prompt or code prefix for generation */
  prompt?: Connectable<string>;
  /** Optional suffix for fill-in-the-middle completion */
  suffix?: Connectable<string>;
  /** Sampling temperature. Lower values for code generation. */
  temperature?: Connectable<number>;
  /** Maximum number of tokens to generate */
  max_tokens?: Connectable<number>;
};

export interface CodeCompleteOutputs {
  output: string;
}

/**
 * Generate code using Mistral AI's Codestral model.
 * mistral, code, codestral, ai, programming, completion
 *
 * Uses Mistral AI's Codestral model specifically designed for code generation.
 * Supports fill-in-the-middle (FIM) for code completion tasks.
 * Requires a Mistral API key.
 *
 * Use cases:
 * - Generate code from natural language descriptions
 * - Complete partial code snippets
 * - Fill in code between prefix and suffix
 * - Automated code generation for various programming languages
 */
export function codeComplete(inputs: CodeCompleteInputs, options?: NodeOptions): NodeWithOutputs<CodeCompleteOutputs, "output"> {
  return createNode("mistral.text.CodeComplete", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}
