// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, AudioRef, ModelRef } from "../../types.js";

// Summarizer — nodetool.agents.Summarizer
export type SummarizerInputs = {
  /** The system prompt for the summarizer */
  system_prompt?: string;
  /** Model to use for summarization */
  model?: ModelRef<"language_model">;
  /** The text to summarize */
  text?: string;
  /** Optional image to condition the summary */
  image?: ImageRef;
  /** Optional audio to condition the summary */
  audio?: AudioRef;
  /** Approximate number of sentences for the summary. */
  max_sentences?: number;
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
export function summarizer(inputs: SummarizerInputs): Promise<SummarizerOutputs> {
  return callNode<SummarizerOutputs>("nodetool.agents.Summarizer", inputs);
}

summarizer.stream = function (inputs: SummarizerInputs): AsyncIterable<Partial<SummarizerOutputs>> {
  return streamNode<Partial<SummarizerOutputs>>("nodetool.agents.Summarizer", inputs);
};

// Enhance Prompt — nodetool.agents.EnhancePrompt
export type EnhancePromptInputs = {
  /** The system prompt that guides how prompts are enhanced */
  system_prompt?: string;
  /** Model to use for enhancing the prompt */
  model?: ModelRef<"language_model">;
  /** The draft prompt to enhance */
  prompt?: string;
  /** What the enhanced prompt is for. Tailors the rewrite to the target model: general purpose, a text/LLM model, or an image, video, audio, or code generation model. */
  target?: "general" | "text" | "image" | "video" | "audio" | "code";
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
export function enhancePrompt(inputs: EnhancePromptInputs): Promise<EnhancePromptOutputs> {
  return callNode<EnhancePromptOutputs>("nodetool.agents.EnhancePrompt", inputs);
}

enhancePrompt.stream = function (inputs: EnhancePromptInputs): AsyncIterable<Partial<EnhancePromptOutputs>> {
  return streamNode<Partial<EnhancePromptOutputs>>("nodetool.agents.EnhancePrompt", inputs);
};

// Create Thread — nodetool.agents.CreateThread
export type CreateThreadInputs = {
  /** Optional title for the new thread */
  title?: string;
  /** Optional custom thread ID. If provided and owned by the user, it will be reused; otherwise a new thread is created. */
  thread_id?: string;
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
export function createThread(inputs: CreateThreadInputs): Promise<CreateThreadOutputs> {
  return callNode<CreateThreadOutputs>("nodetool.agents.CreateThread", inputs);
}

// Extractor — nodetool.agents.Extractor
export type ExtractorInputs = {
  /** The system prompt for the data extractor */
  system_prompt?: string;
  /** Model to use for data extraction */
  model?: ModelRef<"language_model">;
  /** The text to extract data from */
  text?: string;
  /** Optional image to assist extraction */
  image?: ImageRef;
  /** Optional audio to assist extraction */
  audio?: AudioRef;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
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
export function extractor(inputs: ExtractorInputs): Promise<ExtractorOutputs> {
  return callNode<ExtractorOutputs>("nodetool.agents.Extractor", inputs);
}

// Classifier — nodetool.agents.Classifier
export type ClassifierInputs = {
  /** The system prompt for the classifier */
  system_prompt?: string;
  /** Model to use for classification */
  model?: ModelRef<"language_model">;
  /** Text to classify */
  text?: string;
  /** Optional image to classify in context */
  image?: ImageRef;
  /** Optional audio to classify in context */
  audio?: AudioRef;
  /** List of possible categories. If empty, LLM will determine categories. */
  categories?: string[];
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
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
export function classifier(inputs: ClassifierInputs): Promise<ClassifierOutputs> {
  return callNode<ClassifierOutputs>("nodetool.agents.Classifier", inputs);
}

// Decision — nodetool.agents.Decision
export type DecisionInputs = {
  /** Model that makes the decision */
  model?: ModelRef<"language_model">;
  /** The yes/no question to decide, e.g. "Does the draft answer every point in the brief?" */
  prompt?: string;
  /** The value the decision is about. Shown to the model and passed through on the taken branch. */
  value?: unknown;
  /** Instructions for how the model decides */
  system_prompt?: string;
  /** The maximum number of tokens to generate. */
  max_tokens?: number;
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
export function decision(inputs: DecisionInputs): Promise<DecisionOutputs> {
  return callNode<DecisionOutputs>("nodetool.agents.Decision", inputs);
}

// Agent — nodetool.agents.Agent
export type AgentInputs = {
  /** Model to use for execution */
  model?: ModelRef<"language_model">;
  /** Instructions that define the agent's persona, role, tone, and global behaviour. Sent to the model as the system message at the start of every run, before any history or user prompt. Use it for things that should always hold (e.g. "You are a senior Python reviewer. Reply in Markdown."). Leave the prompt itself for the per‑run task. */
  system?: string;
  /** The user message for this run — the actual question, task, or content the agent should act on. Appended after the system prompt and conversation history as the latest user turn. Any connected Image or Audio inputs are attached to this message. */
  prompt?: string;
  /** Tools to enable for the agent. Select workspace tools (read_file, write_file, list_directory) to enable file operations. */
  tools?: unknown[];
  /** Images to attach to the prompt. Wire a list[image] source to send several at once, or a single Image (auto-wrapped into a one-item list). Each image becomes a separate block in the user message sent to the provider. */
  image?: ImageRef[];
  /** Audio clips to attach to the prompt. Wire a list[audio] source to send several at once, or a single Audio (auto-wrapped into a one-item list). Each clip becomes a separate block in the user message sent to the provider. */
  audio?: AudioRef[];
  /** Prior conversation turns to include before the current prompt, in chronological order (oldest first). Each item is a Message with a role (user/assistant/tool) and content. Use this to supply ad‑hoc context — for example, few‑shot examples, a previous chat transcript piped in from another node, or the messages output of an upstream Agent. Inserted between the system prompt and the new user prompt. If a Thread ID is also set, history loaded from the thread comes first, then this list, then the current prompt. */
  history?: unknown[];
  /** Identifier for a persistent conversation thread. When set, the agent loads all earlier messages stored under this ID before this turn and saves the new user message, assistant reply, and any tool messages back to it — giving the agent long‑term memory across runs and across nodes that share the same ID. Leave empty for a stateless one‑shot call. Use the Create Thread node to mint a fresh ID, or wire in the same string from upstream to continue an existing conversation. */
  thread_id?: string;
  /** Upper bound on generated tokens per response, including visible output and any reasoning/thinking tokens used by reasoning models. Higher values allow longer answers and more thinking headroom but cost more and take longer; very low values may truncate reasoning or the final answer. Typical values: 1024 for short answers, 8192–16384 for normal agent use, 32k+ for long-form or heavy reasoning. Must be within the chosen model's context window. */
  max_tokens?: number;
  /** Upper bound on agentic turns — one turn is a model call plus any tool execution it triggers. Caps both the AgentNode tool-loop iteration count and the provider's internal multi-turn budget (e.g. Claude Agent SDK). Raise for long sandbox sessions; lower to fail fast on runaway loops. */
  max_turns?: number;
  /** Ceiling on provider spend for this run, in US dollars. A turn whose worst case (this prompt plus Max Tokens of output) would cross it is refused before the call is made, and the node fails with an error naming the cap — so the ceiling holds instead of being noticed after the money is gone. Zero or less means no cap, which is what a local-only install wants. Matches the install-wide default in NODETOOL_AGENT_TURN_COST_CAP_USD. Ignored when the node runs inside an agent run that already has a budget (a chat turn calling run_node): it reserves against that run's cap instead of opening a second allowance. */
  cost_cap_usd?: number;
  /** Wall-clock bound on this run, in seconds (default 1200, i.e. 20 minutes). Checked before every model turn, so a run stalled on a slow provider or a tool loop ends with an error naming the timeout instead of hanging until the workflow is cancelled. Ignored when the node runs inside an agent run that already has a budget — that run's deadline applies. */
  timeout_s?: number;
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
export function agent(inputs: AgentInputs): Promise<AgentOutputs> {
  return callNode<AgentOutputs>("nodetool.agents.Agent", inputs);
}

agent.stream = function (inputs: AgentInputs): AsyncIterable<Partial<AgentOutputs>> {
  return streamNode<Partial<AgentOutputs>>("nodetool.agents.Agent", inputs);
};
