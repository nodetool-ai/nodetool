/**
 * Guest-safe agent turn & CodeAct surface (`@nodetool-ai/agents/guest`).
 *
 * Exposes `Tool`, image-injection/truncation helpers, and the shared
 * guest-safe `createChatCodeActSession` implementation without pulling in the
 * Node sandbox worker, server capability registry, capability loaders, or
 * server tool catalog.
 */

export { Tool } from "./tools/base-tool.js";
export {
  extractInjectableImages,
  stripImagePayload
} from "./tools/image-injection.js";
export { truncateToolResult } from "./constants.js";
export {
  completedCallsNote,
  createChatCodeActSessionCore,
  createGuestChatCodeActSession,
  createGuestChatCodeActSession as createChatCodeActSession,
  type ChatCodeActCoreOptions,
  type ChatCodeActInSessionTool,
  type ChatCodeActPackageMount,
  type ChatCodeActRunSandbox,
  type ChatCodeActRunSandbox as GuestRunSandbox,
  type ChatCodeActRuntimeAdapter,
  type ChatCodeActSandboxOptions,
  type ChatCodeActSandboxOptions as GuestSandboxOptions,
  type ChatCodeActSandboxResult,
  type ChatCodeActSandboxResult as GuestSandboxResult,
  type ChatCodeActSession,
  type ChatCodeActSession as GuestChatCodeActSession,
  type ChatCodeActToolCall,
  type ChatCodeActToolCall as GuestChatCodeActToolCall,
  type GuestChatCodeActSessionOptions
} from "./codeact/chat-codeact-core.js";
export {
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME
} from "./codeact/execute-code-schema.js";
