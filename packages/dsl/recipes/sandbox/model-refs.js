// Model refs on AI nodes, in the sandbox dialect. See ../model-refs.ts for the
// notes. In an action, take the ref from `find_model` (its `ref`) instead of
// writing one.
import { workflow, t } from "@nodetool-ai/sandbox-dsl";
import { summarizer } from "@nodetool-ai/sandbox-dsl/nodetool.agents";

const SUMMARY_MODEL = {
  type: "language_model",
  provider: "openai",
  id: "gpt-4.1-mini",
  name: "GPT-4.1 mini"
};

const definition = workflow({ text: t.string() }, ({ text }) => {
  const summary = summarizer({ model: SUMMARY_MODEL, text, max_sentences: 2 });
  return { summary: summary.outputs.text };
});

// A typed definition is a function, which an action cannot return. Its
// graph is plain data.
return definition.toJSON();
