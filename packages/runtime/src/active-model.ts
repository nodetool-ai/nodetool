/**
 * Context names of the agent loop that need no Node built-in, so a guest
 * bundle can import them without the full ProcessingContext.
 */
import { isCallable } from "@nodetool-ai/protocol/guest";
import type { Message } from "./providers/types.js";

/**
 * ProcessingContext variable key carrying the provider/model the currently
 * running agent loop is itself talking to. Every loop that executes tools
 * (chat turns, `StepExecutor` sub-agents) stamps it, so a tool that launches
 * another harness inherits the caller's model by default instead of demanding
 * one or falling back to a server env default.
 */
export const ACTIVE_MODEL_CONTEXT_KEY = "active_agent_model";

/** The value stored under {@link ACTIVE_MODEL_CONTEXT_KEY}. */
export interface ActiveModelSelection {
  provider: string;
  model: string;
}

/**
 * The media resolver to hand `BaseProvider.generateLoop`, or undefined when
 * this context cannot dereference one.
 *
 * `view_image` answers with an `asset://` reference and the loop turns it into
 * pixels for the one request that needs them, so every host that drives a tool
 * loop passes this. A partial context — a test double, a host object built
 * from a subset of the interface — has no method to call, and the loop then
 * sends the reference through untouched rather than throwing mid-turn.
 */
export function mediaResolverFor(
  context:
    | { resolveMessageMediaUris(messages: Message[]): Promise<Message[]> }
    | undefined
    | null
): ((messages: Message[]) => Promise<Message[]>) | undefined {
  if (!context || !isCallable(context.resolveMessageMediaUris))
    return undefined;
  return (messages) => context.resolveMessageMediaUris(messages);
}
