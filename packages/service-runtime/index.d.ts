/**
 * `@nodetool-ai/service-runtime` — lightweight daemon connector and native
 * runtime platform package name helper.
 *
 * Live document sessions (`timeline`, `script`, `storyboard`, `workflow`) now
 * run directly through `nodetool-daemon` `documents.live.v1` and
 * `WorkspaceDocumentBackend` (`@nodetool-ai/document-services/backend`).
 */

/** Connect to the local `nodetool-daemon` via `@nodetool-ai/daemon-client`. */
export function connectDaemon(options: Record<string, unknown>): Promise<unknown>;

/** Return the `@nodetool-ai/native-runtime-<platform>-<arch>` package name for a supported target. */
export function binaryName(platform?: NodeJS.Platform, arch?: string): string;
