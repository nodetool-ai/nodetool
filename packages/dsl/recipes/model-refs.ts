/**
 * Model refs on AI nodes.
 *
 * An AI node's `model` input takes a model ref object, not a model name:
 * `{ type, provider, id }`. `type` names the capability: `language_model`,
 * `image_model`, `video_model`, `tts_model`, `asr_model`. `provider` is the
 * NodeTool provider id (`openai`, `anthropic`, `gemini`, `fal_ai`, ...) and
 * `id` the provider's model id.
 *
 * - Find a model the user has keys for with the NodeTool MCP `find_model`
 *   tool or `npx nodetool models list`. Do not guess ids.
 * - Keep the ref in one constant and pass it to every node that uses it.
 * - A workflow that leaves the model to the person running it takes it as a
 *   parameter: `t.value()`.
 */
import { workflow, t, agents } from "@nodetool-ai/dsl";

export const SUMMARY_MODEL = {
  type: "language_model",
  provider: "openai",
  id: "gpt-4.1-mini",
  name: "GPT-4.1 mini"
} as const;

export const summarize = workflow(
  { text: t.string() },
  ({ text }) => {
    const summary = agents.summarizer({
      model: SUMMARY_MODEL,
      text,
      max_sentences: 2
    });
    return { summary: summary.outputs.text };
  }
);
