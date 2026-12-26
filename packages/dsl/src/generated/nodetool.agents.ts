// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, ModelRef } from "../types.js";

// Summarizer — nodetool.agents.Summarizer
export type SummarizerInputs = {
  /** The system prompt for the summarizer */
  system_prompt?: Connectable<string>;
  /** Model to use for summarization */
  model?: Connectable<ModelRef<"language_model">>;
  /** The text to summarize */
  text?: Connectable<string>;
  /** Optional image to condition the summary */
  image?: Connectable<ImageRef>;
  /** Optional audio to condition the summary */
  audio?: Connectable<AudioRef>;
  /** Approximate number of sentences for the summary. */
  max_sentences?: Connectable<number>;
};

export interface SummarizerOutputs {
  text: string;
  chunk: any;
}

/**
 * Generate concise summaries of text content using LLM providers with streaming output.
 * text, summarization, nlp, content, streaming
 *
 * Specialized for creating high-quality summaries with real-time streaming:
 * - Condensing long documents into key points
 * - Creating executive summaries with live output
 * - Extracting main ideas from text as they're generated
 * - Maintaining factual accuracy while reducing length
 */
export function summarizer(inputs: SummarizerInputs, options?: NodeOptions): NodeWithOutputs<SummarizerOutputs> {
  return createNode("nodetool.agents.Summarizer", inputs, { id: options?.id, outputNames: ["text", "chunk"], outputTypes: {"text":"str","chunk":"chunk"}, streaming: true, outputCorrelation: {"text":{"kind":"single","source":"__execution__"},"chunk":{"kind":"iteration","source":"__execution__","group":"stream"}} });
}

// Enhance Prompt — nodetool.agents.EnhancePrompt
export type EnhancePromptInputs = {
  /** The system prompt that guides how prompts are enhanced */
  system_prompt?: Connectable<string>;
  /** Model to use for enhancing the prompt */
  model?: Connectable<ModelRef<"language_model">>;
  /** The draft prompt to enhance */
  prompt?: Connectable<string>;
  /** What the enhanced prompt is for. Tailors the rewrite to the target model: general purpose, a text/LLM model, or an image, video, audio, or code generation model. */
  target?: Connectable<"general" | "text" | "image" | "video" | "audio" | "code">;
};

export interface EnhancePromptOutputs {
  text: string;
  chunk: any;
}

/**
 * Rewrite a rough draft into a clearer, more detailed prompt using an LLM, with streaming output.
 * text, prompt, prompt-engineering, llm, rewrite, streaming
 *
 * Turn a short or vague idea into an effective prompt:
 * - Add specificity, structure, and missing detail
 * - Tune the result for the target model (text, image, video, audio, code)
 * - Preserve the original intent while removing ambiguity
 * - Stream the improved prompt as it is written
 */
export function enhancePrompt(inputs: EnhancePromptInputs, options?: NodeOptions): NodeWithOutputs<EnhancePromptOutputs> {
  return createNode("nodetool.agents.EnhancePrompt", inputs, { id: options?.id, outputNames: ["text", "chunk"], outputTypes: {"text":"str","chunk":"chunk"}, streaming: true, outputCorrelation: {"text":{"kind":"single","source":"__execution__"},"chunk":{"kind":"iteration","source":"__execution__","group":"stream"}} });
}

// Create Thread — nodetool.agents.CreateThread
export type CreateThreadInputs = {
  /** Optional title for the new thread */
  title?: Connectable<string>;
  /** Optional custom thread ID. If provided and owned by the user, it will be reused; otherwise a new thread is created. */
  thread_id?: Connectable<string>;
};

export interface CreateThreadOutputs {
  thread_id: string;
}

/**
 * Create a new conversation thread and return its ID.
 * threads, chat, conversation, context
 *
 * Use this to seed a thread_id that downstream Agent nodes can reuse for
 * persistent history across the graph or multiple runs.
 */
export function createThread(inputs: CreateThreadInputs, options?: NodeOptions): NodeWithOutputs<CreateThreadOutputs, "thread_id"> {
  return createNode("nodetool.agents.CreateThread", inputs, { id: options?.id, outputNames: ["thread_id"], outputTypes: {"thread_id":"str"}, defaultOutput: "thread_id" });
}

// Extractor — nodetool.agents.Extractor
export type ExtractorInputs = {
  /** The system prompt for the data extractor */
  system_prompt?: Connectable<string>;
  /** Model to use for data extraction */
  model?: Connectable<ModelRef<"language_model">>;
  /** The text to extract data from */
  text?: Connectable<string>;
  /** Optional image to assist extraction */
  image?: Connectable<ImageRef>;
  /** Optional audio to assist extraction */
  audio?: Connectable<AudioRef>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
};

export interface ExtractorOutputs {
  [name: string]: any;
}

/**
 * Extract structured data from text content using LLM providers.
 * data-extraction, structured-data, nlp, parsing
 *
 * Specialized for extracting structured information:
 * - Converting unstructured text into structured data
 * - Identifying and extracting specific fields from documents
 * - Parsing text according to predefined schemas
 * - Creating structured records from natural language content
 */
export function extractor(inputs: ExtractorInputs, options?: NodeOptions): NodeWithOutputs<ExtractorOutputs> {
  return createNode("nodetool.agents.Extractor", inputs, { id: options?.id, outputNames: [], outputTypes: {}, supportsDynamicOutputs: true });
}

// Classifier — nodetool.agents.Classifier
export type ClassifierInputs = {
  /** The system prompt for the classifier */
  system_prompt?: Connectable<string>;
  /** Model to use for classification */
  model?: Connectable<ModelRef<"language_model">>;
  /** Text to classify */
  text?: Connectable<string>;
  /** Optional image to classify in context */
  image?: Connectable<ImageRef>;
  /** Optional audio to classify in context */
  audio?: Connectable<AudioRef>;
  /** List of possible categories. If empty, LLM will determine categories. */
  categories?: Connectable<string[]>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
};

export interface ClassifierOutputs {
  output: string;
}

/**
 * Classify text into predefined or dynamic categories using LLM.
 * classification, nlp, categorization
 *
 * Use cases:
 * - Sentiment analysis
 * - Topic classification
 * - Intent detection
 * - Content categorization
 */
export function classifier(inputs: ClassifierInputs, options?: NodeOptions): NodeWithOutputs<ClassifierOutputs, "output"> {
  return createNode("nodetool.agents.Classifier", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Decision — nodetool.agents.Decision
export type DecisionInputs = {
  /** Model that makes the decision */
  model?: Connectable<ModelRef<"language_model">>;
  /** The yes/no question to decide, e.g. "Does the draft answer every point in the brief?" */
  prompt?: Connectable<string>;
  /** The value the decision is about. Shown to the model and passed through on the taken branch. */
  value?: Connectable<unknown>;
  /** Instructions for how the model decides */
  system_prompt?: Connectable<string>;
  /** The maximum number of tokens to generate. */
  max_tokens?: Connectable<number>;
  [name: string]: unknown;
};

export interface DecisionOutputs {
  decision: boolean;
  reason: string;
  if_true: any;
  if_false: any;
}

/**
 * Let an LLM make a yes/no decision about the inputs, then route the value down the matching branch.
 * decision, judge, condition, branch, if, evaluate, approve, approval, review, check, brand, guidelines, compliance, quality, verify, gate, loop, agent
 *
 * Write the question in prompt. Wire the value to route into value, and any other context as extra inputs, such as brand guidelines. Images and audio are shown to the model, and a video is shown as evenly spaced frames. decision carries the answer as a bool, reason explains it, and only the taken branch (if_true or if_false) emits value.
 *
 * Use cases:
 * - Approve generated images or video against brand guidelines before they reach the output
 * - Judge whether a draft or generated image meets a brief
 * - Drive a Loop's condition from a model's judgement
 * - Route items to different branches by a natural-language rule
 */
export function decision(inputs: DecisionInputs, options?: NodeOptions): NodeWithOutputs<DecisionOutputs> {
  return createNode("nodetool.agents.Decision", inputs, { id: options?.id, outputNames: ["decision", "reason", "if_true", "if_false"], outputTypes: {"decision":"bool","reason":"str","if_true":"any","if_false":"any"}, outputCorrelation: {"decision":{"kind":"single","source":"__execution__"},"reason":{"kind":"single","source":"__execution__"},"if_true":{"kind":"single","source":"__execution__"},"if_false":{"kind":"single","source":"__execution__"}} });
}

// Agent — nodetool.agents.Agent
export type AgentInputs = {
  /** Model to use for execution */
  model?: Connectable<ModelRef<"language_model">>;
  /** Instructions that define the agent's persona, role, tone, and global behaviour. Sent to the model as the system message at the start of every run, before any history or user prompt. Use it for things that should always hold (e.g. "You are a senior Python reviewer. Reply in Markdown."). Leave the prompt itself for the per‑run task. */
  system?: Connectable<string>;
  /** The user message for this run — the actual question, task, or content the agent should act on. Appended after the system prompt and conversation history as the latest user turn. Any connected Image or Audio inputs are attached to this message. */
  prompt?: Connectable<string>;
  /** Tools to enable for the agent. Select workspace tools (read_file, write_file, list_directory) to enable file operations. */
  tools?: Connectable<unknown[]>;
  /** Images to attach to the prompt. Wire a list[image] source to send several at once, or a single Image (auto-wrapped into a one-item list). Each image becomes a separate block in the user message sent to the provider. */
  image?: Connectable<ImageRef[]>;
  /** Audio clips to attach to the prompt. Wire a list[audio] source to send several at once, or a single Audio (auto-wrapped into a one-item list). Each clip becomes a separate block in the user message sent to the provider. */
  audio?: Connectable<AudioRef[]>;
  /** Prior conversation turns to include before the current prompt, in chronological order (oldest first). Each item is a Message with a role (user/assistant/tool) and content. Use this to supply ad‑hoc context — for example, few‑shot examples, a previous chat transcript piped in from another node, or the messages output of an upstream Agent. Inserted between the system prompt and the new user prompt. If a Thread ID is also set, history loaded from the thread comes first, then this list, then the current prompt. */
  history?: Connectable<unknown[]>;
  /** Identifier for a persistent conversation thread. When set, the agent loads all earlier messages stored under this ID before this turn and saves the new user message, assistant reply, and any tool messages back to it — giving the agent long‑term memory across runs and across nodes that share the same ID. Leave empty for a stateless one‑shot call. Use the Create Thread node to mint a fresh ID, or wire in the same string from upstream to continue an existing conversation. */
  thread_id?: Connectable<string>;
  /** Upper bound on generated tokens per response, including visible output and any reasoning/thinking tokens used by reasoning models. Higher values allow longer answers and more thinking headroom but cost more and take longer; very low values may truncate reasoning or the final answer. Typical values: 1024 for short answers, 8192–16384 for normal agent use, 32k+ for long-form or heavy reasoning. Must be within the chosen model's context window. */
  max_tokens?: Connectable<number>;
  /** Upper bound on agentic turns — one turn is a model call plus any tool execution it triggers. Caps both the AgentNode tool-loop iteration count and the provider's internal multi-turn budget (e.g. Claude Agent SDK). Raise for long sandbox sessions; lower to fail fast on runaway loops. */
  max_turns?: Connectable<number>;
  /** Ceiling on provider spend for this run, in US dollars. A turn whose worst case (this prompt plus Max Tokens of output) would cross it is refused before the call is made, and the node fails with an error naming the cap — so the ceiling holds instead of being noticed after the money is gone. Zero or less means no cap, which is what a local-only install wants. Matches the install-wide default in NODETOOL_AGENT_TURN_COST_CAP_USD. Ignored when the node runs inside an agent run that already has a budget (a chat turn calling run_node): it reserves against that run's cap instead of opening a second allowance. */
  cost_cap_usd?: Connectable<number>;
  /** Wall-clock bound on this run, in seconds (default 1200, i.e. 20 minutes). Checked before every model turn, so a run stalled on a slow provider or a tool loop ends with an error naming the timeout instead of hanging until the workflow is cancelled. Ignored when the node runs inside an agent run that already has a budget — that run's deadline applies. */
  timeout_s?: Connectable<number>;
};

export interface AgentOutputs {
  text: string;
  chunk: any;
  thinking: any;
  audio: AudioRef;
  [name: string]: any;
}

/**
 * Chat with an LLM: send a prompt (plus optional images or audio), call tools, and stream back the response.
 * agent, llm, chat, text-generation, tools, streaming
 */
export function agent(inputs: AgentInputs, options?: NodeOptions): NodeWithOutputs<AgentOutputs> {
  return createNode("nodetool.agents.Agent", inputs, { id: options?.id, outputNames: ["text", "chunk", "thinking", "audio"], outputTypes: {"text":"str","chunk":"chunk","thinking":"chunk","audio":"audio"}, supportsDynamicOutputs: true, streaming: true, outputCorrelation: {"text":{"kind":"single","source":"__execution__"},"chunk":{"kind":"iteration","source":"__execution__","group":"stream"},"thinking":{"kind":"iteration","source":"__execution__","group":"stream"},"audio":{"kind":"iteration","source":"__execution__","group":"stream"}} });
}
