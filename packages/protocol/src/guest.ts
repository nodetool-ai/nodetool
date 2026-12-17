/**
 * Guest-safe protocol surface (`@nodetool-ai/protocol/guest`).
 *
 * Exposes the protocol types, predicates, provider failure helpers, run-trace
 * constants, and sandbox capability helpers needed by guest bundles (such as
 * `native/providers/guest`) without re-exporting server/game/timeline schemas
 * from the package root index.
 */

export * from "./predicates.js";
export * from "./api-types.js";
export * from "./messages.js";
export * from "./provider-failure.js";
export * from "./reasoning-effort.js";
export * from "./gemini-models.js";
export * from "./run-trace.js";
export * from "./missing-runtime-package.js";
export * from "./cloud-profile.js";
export * from "./package-assets.js";
export * from "./sandbox-capability.js";
export * from "./sandbox-package.js";
export * from "./mcp-server-config.js";
export * from "./resource-id.js";
export {
  missingPackDetailsSchema,
  missingPackInstallSchema,
  missingPackDetailsOf,
  missingPackText,
  MissingPackError
} from "./missing-pack.js";
export type { MissingPackDetails, MissingPackInstall } from "./missing-pack.js";
