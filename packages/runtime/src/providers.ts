/**
 * Side-effect-free HTTP chat providers and provider contracts
 * (`@nodetool-ai/runtime/providers`).
 *
 * Unlike `src/providers/index.ts`, importing this entry point does not
 * register built-in providers or pull in Node-only local runtimes, Python
 * bridges, or browser automation packages.
 */

export {
  BaseProvider,
  estimatePromptTokens,
  splitToolResultImages
} from "./providers/base-provider.js";
export type { ProviderCapability } from "./providers/base-provider.js";
export { OpenAIProvider } from "./providers/openai-provider.js";
export { AnthropicProvider } from "./providers/anthropic-provider.js";
export { GeminiProvider } from "./providers/gemini-provider.js";
export { GroqProvider } from "./providers/groq-provider.js";
export { DIRECT_TOOL_NAMES } from "./providers/core-tools.js";
export { getProviderStreamTrace } from "./providers/loop-tracing.js";
export * from "./providers/types.js";
