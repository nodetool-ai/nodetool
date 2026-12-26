/**
 * `@nodetool-ai/document-services/backend` — unified `DocumentBackend` contract,
 * DI interfaces, `WorkspaceDocumentBackend`, `DaemonDocumentBackend`, and
 * process-level resolver.
 */
export * from "./errors.js";
export * from "./types.js";
export * from "./workspace-backend.js";
export * from "./in-memory-persistence.js";
export * from "./daemon-backend.js";
export * from "./resolver.js";
