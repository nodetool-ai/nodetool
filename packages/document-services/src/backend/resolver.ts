/**
 * Process-level `DocumentBackend` resolver and R8 single-user daemon routing
 * predicate (D2 §1, Testing Decisions §5).
 */
import { LOCAL_DAEMON_OWNER_ID } from "./daemon-backend.js";
import type { DocumentBackend } from "./types.js";

/** Resolves the active `DocumentBackend` for a given `userId`. */
export type DocumentBackendResolver = (userId: string) => DocumentBackend;

let installedResolver: DocumentBackendResolver | null = null;

/** Install a process-level `DocumentBackend` resolver, or `null` to clear it. */
export function setDocumentBackendResolver(
  resolver: DocumentBackendResolver | null
): void {
  installedResolver = resolver;
}

/** Return the installed `DocumentBackend` resolver, or `null` if none is set. */
export function getInstalledDocumentBackendResolver(): DocumentBackendResolver | null {
  return installedResolver;
}

/** Return whether a host or test has installed a `DocumentBackend` resolver. */
export function hasDocumentBackendResolver(): boolean {
  return installedResolver !== null;
}

/** Resolve the active `DocumentBackend` for `userId`. Throws if no resolver is installed. */
export function resolveDocumentBackend(userId: string): DocumentBackend {
  if (!installedResolver) {
    throw new Error(
      "No DocumentBackend resolver is installed. Call setDocumentBackendResolver(...) during host startup."
    );
  }
  return installedResolver(userId);
}

/** Clear the installed resolver (for tests and shutdown). */
export function clearDocumentBackendResolver(): void {
  installedResolver = null;
}

export interface DocumentBackendRoutingContext {
  /** Active database backend selected by host (e.g. `"daemon"`, `"sqlite"`, `"postgres"`, `"supabase"`). */
  readonly databaseBackend: string;
  readonly userId: string;
  readonly daemonDisabled?: boolean;
  readonly enforceAuth?: boolean;
  readonly isMultiTenant?: boolean;
  readonly authProvider?: string;
}

/**
 * Enforce rule R8: `DaemonDocumentBackend` may only be selected on single-user
 * local daemon hosts for `LOCAL_DAEMON_OWNER_ID` (`"1"`). Postgres, Supabase,
 * OIDC, `enforceAuth`, multi-tenant, `NODETOOL_DAEMON=0`, or any other userId
 * always routes to `WorkspaceDocumentBackend`.
 */
export function shouldUseDaemonDocumentBackend(
  ctx: DocumentBackendRoutingContext
): boolean {
  if (ctx.databaseBackend !== "daemon") {
    return false;
  }
  if (ctx.userId !== LOCAL_DAEMON_OWNER_ID) {
    return false;
  }
  if (ctx.daemonDisabled === true) {
    return false;
  }
  if (ctx.enforceAuth === true || ctx.isMultiTenant === true) {
    return false;
  }
  if (ctx.authProvider === "supabase" || ctx.authProvider === "oidc") {
    return false;
  }
  return true;
}
