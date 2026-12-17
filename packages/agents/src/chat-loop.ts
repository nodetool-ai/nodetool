/**
 * The names `processChat` (packages/chat) needs, without the package index,
 * which loads the server tool catalog. A guest bundle imports this subpath.
 */
export { Tool } from "./tools/base-tool.js";
export {
  extractInjectableImages,
  stripImagePayload
} from "./tools/image-injection.js";
export { truncateToolResult } from "./constants.js";
