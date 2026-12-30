import type { JsonSchema } from "@nodetool-ai/protocol/zod-schema";
import { AsyncLocalStorage } from "./async-local-storage.js";

/**
 * A user's external MCP servers, as a workflow run sees them.
 *
 * The servers are configured per user and connected by the host that owns the
 * settings store and the SSRF and stdio policy (`@nodetool-ai/websocket`).
 * Nodes and the Code node cannot import that host, so it installs a resolver
 * here once, the same way it installs the sandbox module catalog. A host that
 * installs none (`nodetool run`, the lean server) offers no external tools, and
 * every consumer reports that instead of guessing.
 */

/** One remote tool as its server advertised it. */
export interface ExternalMcpToolInfo {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  /** The server's own `readOnlyHint` annotation. A hint, never a guarantee. */
  readOnly: boolean;
}

/** A remote tool's answer. `text` and `structured` are already redacted. */
export interface ExternalMcpCallResult {
  text: string;
  isError: boolean;
  images: Array<{ data: string; mimeType: string }>;
  links: Array<{ uri: string; name?: string; mimeType?: string }>;
  structured?: unknown;
}

export interface ExternalMcpServerInfo {
  id: string;
  name: string;
  /** Configured transport kind (`http` or `stdio`). */
  transport?: "http" | "stdio";
  /** Normalized endpoint URL for HTTP servers. */
  url?: string;
  /** Command arguments for legacy stdio bridge servers (e.g. `mcp-remote`). */
  stdioArgs?: readonly string[];
  /** Configured HTTP auth mode (`oauth` or `headers`). */
  authType?: "oauth" | "headers";
  /** True when an OAuth server currently has an active connected grant. */
  connected?: boolean;
  /** Persistent OAuth connection row ID when backed by `nodetool_mcp_connections`. */
  connectionId?: string;
  /** Immutable sign-in timestamp that advances only on replacement sign-in (not token refresh). */
  signInAt?: string;
  /** Monotonic connection row version from `nodetool_mcp_connections` (advances on token refresh). */
  rowVersion?: number;
  /** Stable service-side account identifier for the signed-in account. */
  accountRef?: string;
  /** Human-readable account label shown in pickers and spend notices. */
  accountLabel?: string;
  /** Whether the user opted in to media generation on this connection. */
  generationEnabled?: boolean;
  /** Whether the user opted in to unattended/background generation runs. */
  backgroundEnabled?: boolean;
  /** True when stored OAuth credentials require reauthentication. */
  reconnectRequired?: boolean;
}

/**
 * Expected persisted OAuth connection identity forwarded through
 * {@link ExternalMcpAccess.call} so the transport enforces the exact approved
 * sign-in/account before sending a billable submission or poll without
 * interrupting routine OAuth token refreshes.
 */
export interface ExpectedMcpConnection {
  readonly connectionId?: string;
  readonly accountRef?: string | null;
  readonly signInAt?: string;
}

/**
 * What one user's servers offer a run. Only servers that are enabled and that
 * this deployment lets the user connect to (no stdio on a cloud or multi-user
 * host) are visible, so a consumer cannot name a server the host refuses.
 */
export interface ExternalMcpAccess {
  servers(): Promise<ExternalMcpServerInfo[]>;
  /** Throws when the server is unknown, disabled or not answering. */
  tools(serverId: string): Promise<ExternalMcpToolInfo[]>;
  call(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
    expectedConnection?: ExpectedMcpConnection
  ): Promise<ExternalMcpCallResult>;
  /** Re-sync or reopen an evicted pooled connection before retrying a read-only poll. */
  reopen?(serverId: string): Promise<void>;
}

const boundMcpServerStore = new AsyncLocalStorage<ExternalMcpServerInfo>();

/**
 * Pin the exact {@link ExternalMcpServerInfo} selected during consent/approval
 * across provider dispatch so spend policy, catalog verification, submission,
 * and recovery all use the same connection.
 */
export function runWithBoundMcpServer<T>(
  server: ExternalMcpServerInfo,
  fn: () => Promise<T>
): Promise<T> {
  return boundMcpServerStore.run(server, fn);
}

/** Return the pinned MCP server for the active generation scope, if any. */
export function currentBoundMcpServer(): ExternalMcpServerInfo | null {
  return boundMcpServerStore.getStore() ?? null;
}

export type ExternalMcpResolver = (userId: string) => ExternalMcpAccess | null;

/** A context variable a host or a test may set to hand one run its own access. */
export const EXTERNAL_MCP_CONTEXT_KEY = "nodetool_external_mcp";

let processResolver: ExternalMcpResolver | null = null;

/** Install the process-wide resolver. `null` removes it. */
export function setExternalMcpResolver(
  resolver: ExternalMcpResolver | null
): void {
  processResolver = resolver;
}

interface ExternalMcpContext {
  userId?: string;
  get?<T = unknown>(key: string, defaultValue?: T): T;
}

/**
 * The access for this run's user, or `null` when the host offers none. A value
 * on the context wins over the process resolver. The user is the context's own,
 * never one a graph names, so a run can reach only its owner's servers.
 */
export function externalMcpAccessFor(
  context: ExternalMcpContext | undefined | null
): ExternalMcpAccess | null {
  const set = context?.get?.<ExternalMcpAccess | undefined>(
    EXTERNAL_MCP_CONTEXT_KEY
  );
  if (set !== undefined) return set;
  const userId = context?.userId;
  if (processResolver === null || !userId) return null;
  return processResolver(userId);
}
