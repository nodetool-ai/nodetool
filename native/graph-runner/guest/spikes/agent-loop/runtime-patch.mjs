// Runtime exports processChat needs that the module contract marks
// not-yet-ported. Copies of the two-line originals in
// packages/runtime/src/context.ts, so the full ProcessingContext stays out.
export const ACTIVE_MODEL_CONTEXT_KEY = "active_agent_model";
export function mediaResolverFor(context) {
  if (!context || typeof context.resolveMessageMediaUris !== "function") return undefined;
  return (messages) => context.resolveMessageMediaUris(messages);
}
export * from "../../host/runtime.mjs";
export { isProviderMessageEvent, isProviderSessionUpdate } from "guest-real:@nodetool-ai/runtime/providers/types.js";
export { countTokens, initializeTokenCounter } from "guest-real:@nodetool-ai/runtime/token-counter.js";
