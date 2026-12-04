/**
 * Guest-safe agent turn & CodeAct surface (`@nodetool-ai/agents/guest`).
 *
 * Exposes `Tool`, image-injection/truncation helpers, and
 * `createGuestChatCodeActSession` without pulling in the Node sandbox worker,
 * server capability registry, capability loaders, or server tool catalog.
 */

export { Tool } from "./tools/base-tool.js";
export {
  extractInjectableImages,
  stripImagePayload
} from "./tools/image-injection.js";
export { truncateToolResult } from "./constants.js";
export {
  createGuestChatCodeActSession,
  type GuestChatCodeActSession,
  type GuestChatCodeActSessionOptions,
  type GuestChatCodeActToolCall,
  type GuestRunSandbox,
  type GuestSandboxOptions,
  type GuestSandboxResult
} from "./codeact/guest-chat-codeact.js";
export {
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME
} from "./codeact/execute-code-schema.js";
