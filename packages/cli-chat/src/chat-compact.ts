/**
 * `/compact` for local chat: summarize the conversation with the session's
 * model and keep only the summary. The interactive chat and piped stdin mode
 * share it.
 */
import type { BaseProvider, Message } from "@nodetool-ai/runtime";
import { isString } from "@nodetool-ai/cli-common/predicates";

/**
 * The history that replaces `history`: an empty system message, which the next
 * turn's `applySystemPrompt` fills, then the summary. Resolves to null when the
 * signal aborts. Throws when the model returns an empty summary, so the caller
 * keeps the old history.
 */
export async function compactHistory(options: {
  provider: BaseProvider;
  model: string;
  history: readonly Message[];
  instructions: string;
  signal?: AbortSignal;
}): Promise<Message[] | null> {
  const { provider, model, history, instructions, signal } = options;
  let summary = "";
  for await (const item of provider.generateMessagesTraced({
    model,
    signal,
    messages: [
      {
        role: "user",
        content: `Summarize decisions, files, tool results and outstanding work to continue this conversation. ${instructions}\n\n${JSON.stringify(history)}`
      }
    ]
  })) {
    if (signal?.aborted) {
      return null;
    }
    if ("type" in item && item.type === "chunk" && isString(item.content)) {
      summary += item.content;
    }
  }
  if (!summary.trim()) {
    throw new Error("The model returned an empty summary. Context was kept.");
  }
  return [
    { role: "system", content: "" },
    { role: "system", content: `Retained conversation context:\n${summary}` }
  ];
}
