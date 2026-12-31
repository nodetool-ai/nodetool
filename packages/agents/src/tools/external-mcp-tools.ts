/**
 * External MCP servers on the toolbelt.
 *
 * A user configures a server (Blender, Hugging Face, a local script) and its
 * tools become ordinary {@link Tool}s named `mcp_<server>_<tool>`. Because
 * they are plain belt tools, every loop reaches them the same way: the base
 * provider loop and the Responses loop dispatch through the harness
 * `executeTool`, the Claude Agent SDK wraps the belt in its in-process MCP
 * server, and a CodeAct guest imports them from
 * `@nodetool-ai/sandbox-nodetool/mcp`.
 *
 * Connections live in an {@link McpClientPool}: one client per server config,
 * opened on first use, replaced when the config changes, and closed when the
 * server is removed. Discovery (`listTools`) is cached per connection so a
 * belt can be assembled synchronously from the last-known list after the
 * first turn has awaited it.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createLogger } from "@nodetool-ai/config";
import type { JsonSchema, ProcessingContext } from "@nodetool-ai/runtime";
import {
  mcpToolName,
  parseWwwAuthenticateChallenge,
  resolveSecretReferences,
  type McpServerConfig
} from "@nodetool-ai/protocol";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { Tool } from "./base-tool.js";
import { IMAGE_CONTENTS_FIELD } from "./image-injection.js";
import { isRecord, isString } from "../utils/type-guards.js";

const log = createLogger("nodetool.agents.external-mcp");

/** Longest stderr line kept in a log record. */
const MAX_STDERR_CHARS = 500;

/**
 * How long one server has to finish opening. `Client.connect` awaits
 * `transport.start()` before it sends the timed `initialize` request, so a
 * server that accepts the socket and then says nothing — an HTTP server that
 * refuses the Streamable POST and opens an SSE stream with no `endpoint`
 * event — leaves that first await pending forever. Discovery holds the pool's
 * queue while it waits, and every later save or delete queues behind it.
 */
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

/**
 * Values shorter than this are not redacted. A one- or two-character secret
 * would blank unrelated text everywhere it happened to occur, and nothing a
 * server authenticates with is that short.
 */
const MIN_REDACTABLE_SECRET_CHARS = 4;

/** How a pool answers `${SECRET}` references in env vars and headers. */
export type McpSecretResolver = (
  name: string
) => Promise<string | null | undefined>;

/** One remote tool as the server advertised it. */
export interface McpRemoteTool {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  /** The server's `readOnlyHint` annotation: a hint from the server, not a guarantee. */
  readOnly?: boolean;
}

/**
 * Expected connection binding enforced at the OAuth transport boundary (F61/F87)
 * so a connection/account replacement or consent revocation between approval
 * and tool dispatch cannot spend credits under a different account, while
 * routine token refreshes (same `signInAt`, advancing `rowVersion`) continue
 * uninterrupted.
 */
export interface McpExpectedConnection {
  readonly connectionId?: string;
  readonly accountRef?: string | null;
  /** Immutable sign-in identity timestamp (`McpConnection.created_at`). */
  readonly signInAt?: string;
  readonly rowVersion?: number;
  readonly requireGenerationEnabled?: boolean;
}

const expectedConnectionStorage = new AsyncLocalStorage<McpExpectedConnection>();

/** What a belt tool needs from a connection: the pool, or a host's access wrapper. */
export interface McpCaller {
  call(
    serverId: string,
    remoteName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
    expectedConnection?: McpExpectedConnection
  ): Promise<McpCallResult>;
}

interface PoolEntry {
  config: McpServerConfig;
  fingerprint: string;
  client: Promise<Client>;
  tools: McpRemoteTool[] | null;
  /**
   * The header/env values this connection resolved, so a log line or an
   * error handed back about it can have them blanked out. Per entry, never
   * shared: one user's values are no oracle for another's text.
   */
  secrets: Set<string>;
  /**
   * Cancels a connection still opening. Aborting closes the transport, which
   * is what settles a startup nobody can finish — so dropping this server
   * never waits on it.
   */
  cancel: AbortController;
}

/** Remember one value to blank out of anything this connection reports. */
function rememberSecret(secrets: Set<string>, value: string): void {
  if (value.length >= MIN_REDACTABLE_SECRET_CHARS) secrets.add(value);
}

/** Replace every value in `secrets` found in `text` with a marker. */
function redact(text: string, secrets: ReadonlySet<string>): string {
  let out = text;
  for (const value of secrets) {
    out = out.split(value).join("[redacted]");
  }
  return out;
}

/** Blank the entry's secrets out of every string in a value a tool returned. */
function redactValue(value: unknown, secrets: ReadonlySet<string>): unknown {
  if (typeof value === "string") return redact(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, secrets));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactValue(v, secrets)])
    );
  }
  return value;
}

/** A tool's answer with the entry's secrets blanked: tool output is untrusted data. */
function redactResult(
  result: McpCallResult,
  secrets: ReadonlySet<string>
): McpCallResult {
  if (secrets.size === 0) return result;
  const out: McpCallResult = {
    ...result,
    text: redact(result.text, secrets),
    links: redactValue(result.links, secrets) as McpResourceLink[]
  };
  if (result.structured !== undefined) {
    out.structured = redactValue(result.structured, secrets);
  }
  return out;
}

/**
 * An error's first line, bounded and with the entry's secrets blanked, so a
 * response body never floods a log or carries a token into one. Redaction
 * runs before the cut, so a token straddling the cut cannot survive it.
 */
function describeError(err: unknown, secrets: ReadonlySet<string>): string {
  const message = err instanceof Error ? err.message : String(err);
  return redact(message, secrets).split("\n")[0].slice(0, 200);
}

/** The same error, with its message redacted, for a caller's callback. */
function redactedError(err: unknown, secrets: ReadonlySet<string>): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(redact(message, secrets));
}

/** Callback the pool takes to report a server that could not be reached. */
export type McpConnectError = (serverId: string, error: Error) => void;

/**
 * OAuth bearer token provider for external HTTP MCP servers configured with
 * `transport.auth.type === "oauth"`.
 *
 * Tokens are injected only on requests targeting the exact origin of the
 * configured MCP URL, added to the connection's redaction set, refreshed and
 * retried once on HTTP 401, and converted into a reconnect prompt on HTTP 403
 * `insufficient_scope`.
 */
export interface McpTokenSource {
  getAccessToken(
    serverId: string,
    expectedConnection?: McpExpectedConnection
  ): Promise<string | null>;
  refreshToken(
    serverId: string,
    failedAccessToken?: string,
    expectedConnection?: McpExpectedConnection
  ): Promise<string | null>;
  markInsufficientScope?(
    serverId: string,
    requiredScope?: string
  ): Promise<void>;
}

class McpOAuthReconnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpOAuthReconnectError";
  }
}

function extractRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function buildAuthedFetchArgs(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
  token: string
): [Parameters<typeof fetch>[0], RequestInit] {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );
  headers.set("authorization", `Bearer ${token}`);
  if (input instanceof Request) {
    return [input.clone(), { ...init, headers }];
  }
  return [input, { ...init, headers }];
}

export function createOAuthFetch(
  serverId: string,
  expectedOrigin: string,
  tokenSource: McpTokenSource,
  secrets: Set<string>,
  baseFetch: typeof fetch
): typeof fetch {
  return async (input, init) => {
    const rawUrl = extractRequestUrl(input);
    let targetOrigin: string;
    try {
      targetOrigin = new URL(rawUrl).origin;
    } catch {
      return baseFetch(input, init);
    }

    // Origin check: never attach bearer tokens to any origin other than the
    // configured MCP resource origin.
    if (targetOrigin !== expectedOrigin) {
      return baseFetch(input, init);
    }

    const expectedConnection = expectedConnectionStorage.getStore();
    const token = await tokenSource.getAccessToken(
      serverId,
      expectedConnection
    );
    if (!token) {
      throw new McpOAuthReconnectError(
        `MCP server "${serverId}" is not connected. Reconnect to grant access.`
      );
    }
    rememberSecret(secrets, token);
    rememberSecret(secrets, `Bearer ${token}`);

    const [firstInput, firstInit] = buildAuthedFetchArgs(input, init, token);
    let response = await baseFetch(firstInput, firstInit);

    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      const refreshed = await tokenSource.refreshToken(
        serverId,
        token,
        expectedConnection
      );
      if (!refreshed) {
        throw new McpOAuthReconnectError(
          `MCP server "${serverId}" session expired. Reconnect to grant access.`
        );
      }
      rememberSecret(secrets, refreshed);
      rememberSecret(secrets, `Bearer ${refreshed}`);
      const [retryInput, retryInit] = buildAuthedFetchArgs(
        input,
        init,
        refreshed
      );
      response = await baseFetch(retryInput, retryInit);
    }

    if (response.status === 403) {
      const wwwAuth = response.headers.get("www-authenticate");
      const challenge = parseWwwAuthenticateChallenge(wwwAuth);
      const isInsufficientScope =
        challenge?.error === "insufficient_scope" ||
        (wwwAuth !== null && /\binsufficient_scope\b/i.test(wwwAuth));
      if (isInsufficientScope) {
        await response.body?.cancel().catch(() => undefined);
        await tokenSource.markInsufficientScope?.(serverId, challenge?.scope);
        throw new McpOAuthReconnectError(
          `MCP server "${serverId}" requires additional permissions. Reconnect to grant access.`
        );
      }
    }

    return response;
  };
}

export interface McpClientPoolOptions {
  getSecret?: McpSecretResolver;
  /**
   * Token source for HTTP MCP servers with `transport.auth.type === "oauth"`.
   */
  tokenSource?: McpTokenSource;
  /**
   * The fetch HTTP transports use. A host that must not reach private
   * networks passes its guarded fetch here; the default is the global one,
   * for a machine that belongs to its user.
   */
  fetch?: typeof fetch;
  /**
   * Inject the connection (tests: an in-memory transport). Values the
   * connection resolved may be added to `secrets` for redaction, and
   * `signal` aborts when the entry is dropped or its deadline expires.
   */
  connect?: (
    config: McpServerConfig,
    secrets: Set<string>,
    signal: AbortSignal
  ) => Promise<Client>;
  /** How long one connection has to open. Default 30s. */
  connectTimeoutMs?: number;
  /** How long paginated `tools/list` discovery has to finish. Defaults to `connectTimeoutMs`. */
  discoverTimeoutMs?: number;
}

/**
 * Keeps one live MCP client per configured server.
 *
 * `sync` is idempotent on the config list: unchanged servers keep their
 * connection, changed ones reconnect, removed ones close. Nothing connects
 * until `discover()` or a call needs it. Reconciliation is serialized so a
 * `sync` cannot interleave with a `discover` that is dropping a dead entry.
 */
export class McpClientPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly getSecret: McpSecretResolver;
  private readonly tokenSource: McpTokenSource | undefined;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly connectFn: (
    config: McpServerConfig,
    secrets: Set<string>,
    signal: AbortSignal
  ) => Promise<Client>;
  private readonly connectTimeoutMs: number;
  private readonly discoverTimeoutMs: number;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: McpClientPoolOptions = {}) {
    this.getSecret = options.getSecret ?? (async () => undefined);
    this.tokenSource = options.tokenSource;
    this.fetchImpl = options.fetch;
    this.connectFn =
      options.connect ??
      ((config, secrets, signal) => this.connect(config, secrets, signal));
    this.connectTimeoutMs =
      options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.discoverTimeoutMs =
      options.discoverTimeoutMs ?? this.connectTimeoutMs;
  }

  /** Run `fn` after every queued reconciliation, and before the next. */
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Reconcile the pool with the current config list. */
  sync(configs: readonly McpServerConfig[]): Promise<void> {
    const wanted = new Map(
      configs.filter((c) => c.enabled).map((c) => [c.id, c] as const)
    );
    // Cancel what this list drops *before* queueing. A discovery waiting on a
    // server that never answers holds the queue for the whole deadline, and
    // disabling that server is exactly how the user recovers from it — so the
    // cancellation must not be behind the discovery it ends.
    for (const [id, entry] of this.entries) {
      const next = wanted.get(id);
      if (next === undefined || fingerprintOf(next) !== entry.fingerprint) {
        entry.cancel.abort(cancelledError(entry.config.id));
      }
    }
    return this.serialized(async () => {
      for (const [id, entry] of this.entries) {
        const next = wanted.get(id);
        if (next === undefined || fingerprintOf(next) !== entry.fingerprint) {
          this.entries.delete(id);
          await closeEntry(entry);
        }
      }
      for (const [id, config] of wanted) {
        if (!this.entries.has(id)) {
          this.entries.set(id, this.openEntry(config));
        }
      }
    });
  }

  /**
   * Start one connection under its deadline. The timer aborts the entry's
   * signal, which the transport is closed by, so an expired startup rejects
   * here instead of pending inside the SDK.
   */
  private openEntry(config: McpServerConfig): PoolEntry {
    const secrets = new Set<string>();
    const cancel = new AbortController();
    const timer = setTimeout(() => {
      cancel.abort(
        new Error(
          `MCP server "${config.id}" did not answer within ${this.connectTimeoutMs}ms`
        )
      );
    }, this.connectTimeoutMs);
    timer.unref?.();
    const started = this.connectFn(config, secrets, cancel.signal);
    // A connection that lands after its deadline has no owner: close it
    // rather than leave a socket or a child process behind.
    void started.then(
      (client) => {
        if (cancel.signal.aborted) void client.close().catch(() => undefined);
      },
      () => undefined
    );
    const client = Promise.race([
      started,
      abortRejection(cancel.signal)
    ]).finally(() => clearTimeout(timer));
    // The rejection is observed by whoever awaits the entry; without this a
    // server that refuses between `sync` and `discover` is an unhandled
    // rejection.
    client.catch(() => undefined);
    return {
      config,
      fingerprint: fingerprintOf(config),
      client,
      tools: null,
      secrets,
      cancel
    };
  }

  /** Every configured server id with a live or pending connection. */
  serverIds(): string[] {
    return [...this.entries.keys()];
  }

  /**
   * Discover the tools of every server, connecting where needed. A server
   * that fails to connect is reported through `onError`, closed, and dropped
   * so the next `sync` retries it; it does not sink the belt. `only` limits
   * the walk to one server, so a caller that needs one is not held by another
   * that never answers.
   */
  discover(
    onError?: McpConnectError,
    only?: string
  ): Promise<Map<string, McpRemoteTool[]>> {
    return this.serialized(async () => {
      const out = new Map<string, McpRemoteTool[]>();
      const wanted = [...this.entries.values()].filter(
        (entry) => only === undefined || entry.config.id === only
      );
      await Promise.all(
        wanted.map(async (entry) => {
          try {
            if (entry.tools === null) {
              const client = await entry.client;
              entry.tools = await this.discoverEntryTools(entry, client);
            }
            out.set(entry.config.id, entry.tools);
          } catch (err) {
            log.warn("MCP server unavailable", {
              server: entry.config.id,
              error: describeError(err, entry.secrets)
            });
            await this.evict(entry);
            onError?.(entry.config.id, redactedError(err, entry.secrets));
          }
        })
      );
      return out;
    });
  }

  /**
   * Run paginated tool discovery under a cancellation-aware deadline linked to
   * the entry's lifecycle signal so `sync()`/`close()` or a hung server cannot
   * wedge the serialized pool queue.
   */
  private async discoverEntryTools(
    entry: PoolEntry,
    client: Client
  ): Promise<McpRemoteTool[]> {
    const discoveryCancel = new AbortController();
    const onEntryCancel = () => {
      discoveryCancel.abort(
        entry.cancel.signal.reason ?? cancelledError(entry.config.id)
      );
    };
    if (entry.cancel.signal.aborted) {
      onEntryCancel();
    } else {
      entry.cancel.signal.addEventListener("abort", onEntryCancel, {
        once: true
      });
    }
    const deadline = Date.now() + this.discoverTimeoutMs;
    const timer = setTimeout(() => {
      discoveryCancel.abort(
        new Error(
          `MCP server "${entry.config.id}" did not finish tool discovery within ${this.discoverTimeoutMs}ms`
        )
      );
    }, this.discoverTimeoutMs);
    timer.unref?.();
    try {
      return await listAllTools(
        client,
        entry.config.id,
        discoveryCancel.signal,
        deadline
      );
    } finally {
      clearTimeout(timer);
      entry.cancel.signal.removeEventListener("abort", onEntryCancel);
    }
  }

  /** The last discovered tool list, without connecting. */
  cachedTools(): Map<string, McpRemoteTool[]> {
    const out = new Map<string, McpRemoteTool[]>();
    for (const entry of this.entries.values()) {
      if (entry.tools !== null) out.set(entry.config.id, entry.tools);
    }
    return out;
  }

  /**
   * Invoke one remote tool. A transport failure evicts the connection so the
   * next turn reconnects; a tool that answered `isError` or a JSON-RPC
   * application error leaves the healthy connection intact for sibling calls.
   */
  async call(
    serverId: string,
    remoteName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
    expectedConnection?: McpExpectedConnection
  ): Promise<McpCallResult> {
    const entry = this.entries.get(serverId);
    if (entry === undefined) {
      throw new Error(`MCP server "${serverId}" is not configured or enabled`);
    }
    let client: Client;
    try {
      client = await entry.client;
    } catch (err) {
      if (signal?.aborted !== true) {
        await this.serialized(() => this.evict(entry));
      }
      throw redactedError(err, entry.secrets);
    }
    const validTimeout =
      timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : undefined;
    const timeoutSignal =
      validTimeout !== undefined
        ? AbortSignal.timeout(validTimeout)
        : undefined;
    const effectiveSignal =
      signal !== undefined && timeoutSignal !== undefined
        ? AbortSignal.any([signal, timeoutSignal])
        : (signal ?? timeoutSignal);
    const callOptions: { signal?: AbortSignal; timeout?: number } = {};
    if (effectiveSignal !== undefined) {
      callOptions.signal = effectiveSignal;
    }
    if (validTimeout !== undefined) {
      callOptions.timeout = validTimeout;
    }
    const invoke = () =>
      client.callTool(
        { name: remoteName, arguments: args },
        undefined,
        callOptions
      );
    try {
      const result = expectedConnection
        ? await expectedConnectionStorage.run(expectedConnection, invoke)
        : await invoke();
      return redactResult(normalizeCallResult(result), entry.secrets);
    } catch (err) {
      if (
        signal?.aborted !== true &&
        timeoutSignal?.aborted !== true &&
        isConnectionFailure(err)
      ) {
        await this.serialized(() => this.evict(entry));
      }
      throw redactedError(err, entry.secrets);
    }
  }

  /** Close every connection. */
  close(): Promise<void> {
    for (const entry of this.entries.values()) {
      entry.cancel.abort(cancelledError(entry.config.id));
    }
    return this.serialized(async () => {
      const entries = [...this.entries.values()];
      this.entries.clear();
      await Promise.all(entries.map(closeEntry));
    });
  }

  /**
   * Drop one entry — only if it is still the one the map holds, so a stale
   * failure cannot remove a replacement a later `sync` installed. The close
   * runs under the queue, so no reconnect starts before it finishes.
   */
  private evict(entry: PoolEntry): Promise<void> {
    if (this.entries.get(entry.config.id) === entry) {
      this.entries.delete(entry.config.id);
    }
    return closeEntry(entry);
  }

  private async connect(
    config: McpServerConfig,
    secrets: Set<string>,
    signal: AbortSignal
  ): Promise<Client> {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const client = new Client({ name: "nodetool", version: "1.0.0" });
    const transport = config.transport;
    if (transport.type === "stdio") {
      const { StdioClientTransport } = await import(
        "@modelcontextprotocol/sdk/client/stdio.js"
      );
      const env = await resolveSecretReferences(
        transport.env,
        this.getSecret,
        (value) => rememberSecret(secrets, value)
      );
      rememberResolved(transport.env, env, secrets);
      const stdio = new StdioClientTransport({
        command: transport.command,
        args: transport.args,
        env: { ...inheritedChildEnv(), ...env },
        cwd: transport.cwd,
        stderr: "pipe"
      });
      // Drain the child's stderr before the handshake: an undrained pipe
      // fills and blocks a server that logs before it answers `initialize`.
      // Only a bounded line reaches the log, never the environment.
      stdio.stderr?.on("data", (chunk: Buffer | string) => {
        const text = redact(chunk.toString(), secrets)
          .trim()
          .slice(0, MAX_STDERR_CHARS);
        if (text) log.debug("MCP server stderr", { server: config.id, text });
      });
      await startTransport(client, stdio, signal, config.id);
      return client;
    }
    const headers = await resolveSecretReferences(
      transport.headers,
      this.getSecret,
      (value) => rememberSecret(secrets, value)
    );
    rememberResolved(transport.headers, headers, secrets);
    const url = new URL(transport.url);
    const isOAuth = transport.auth?.type === "oauth";
    let transportFetch: typeof fetch | undefined = this.fetchImpl;
    if (isOAuth) {
      if (!this.tokenSource) {
        throw new McpOAuthReconnectError(
          `MCP server "${config.id}" requires OAuth authentication. Reconnect to grant access.`
        );
      }
      // Strip any static authorization header before attaching the OAuth token source.
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === "authorization") {
          delete headers[key];
        }
      }
      transportFetch = createOAuthFetch(
        config.id,
        url.origin,
        this.tokenSource,
        secrets,
        this.fetchImpl ?? globalThis.fetch
      );
    }
    const fetchOpt =
      transportFetch === undefined ? {} : { fetch: transportFetch };
    const { StreamableHTTPClientTransport } = await import(
      "@modelcontextprotocol/sdk/client/streamableHttp.js"
    );
    try {
      const streamable = new StreamableHTTPClientTransport(url, {
        requestInit: { headers },
        ...fetchOpt
      });
      await startTransport(client, streamable, signal, config.id);
      return client;
    } catch (err) {
      await client.close().catch(() => undefined);
      // A cancelled entry or an explicit OAuth reconnect error must not fall
      // through and open a second transport.
      if (signal.aborted) throw cancelledError(config.id);
      if (err instanceof McpOAuthReconnectError) throw err;
      log.debug("Streamable HTTP failed, trying SSE", {
        server: config.id,
        error: describeError(err, secrets)
      });
    }
    const { SSEClientTransport } = await import(
      "@modelcontextprotocol/sdk/client/sse.js"
    );
    const sseClient = new Client({ name: "nodetool", version: "1.0.0" });
    const sse = new SSEClientTransport(url, {
      requestInit: { headers },
      ...fetchOpt
    });
    await startTransport(sseClient, sse, signal, config.id);
    return sseClient;
  }
}

const EVICT_HTTP_STATUSES = new Set([401, 403, 404, 502, 503, 504]);

/**
 * True when a `callTool` error means the transport or session is broken and
 * should be evicted; false for valid JSON-RPC application errors (such as
 * `InvalidParams`, `MethodNotFound`, `InternalError`, or `RequestTimeout`)
 * and response validation errors on a healthy connection.
 */
function isConnectionFailure(err: unknown): boolean {
  if (err instanceof McpError) {
    return err.code === ErrorCode.ConnectionClosed;
  }
  if (
    err instanceof Error &&
    err.name === "McpError" &&
    "code" in err &&
    typeof err.code === "number"
  ) {
    return err.code === ErrorCode.ConnectionClosed;
  }
  if (err instanceof StreamableHTTPError) {
    return (
      err.code === undefined ||
      err.code < 0 ||
      EVICT_HTTP_STATUSES.has(err.code)
    );
  }
  if (err instanceof Error && err.name === "ZodError") {
    return false;
  }
  return true;
}

/** The error a dropped or expired entry rejects its pending connection with. */
function cancelledError(serverId: string): Error {
  return new Error(`MCP server "${serverId}" connection cancelled`);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("MCP connection cancelled");
}

/** A promise that rejects when `signal` aborts, and never resolves. */
function abortRejection(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const fail = () => {
      reject(abortReason(signal));
    };
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Close a transport when its entry is cancelled. `Client.connect` awaits
 * `transport.start()` before the timed `initialize` request, so closing the
 * transport is the only thing that ends a startup nobody can finish.
 */
function closeOnAbort(
  signal: AbortSignal,
  transport: { close(): Promise<void> }
): void {
  const close = () => void transport.close().catch(() => undefined);
  if (signal.aborted) close();
  else signal.addEventListener("abort", close, { once: true });
}

/**
 * Start one transport, refusing a startup its entry has already dropped.
 *
 * Everything before this point is awaited — resolving `${SECRET}` references,
 * importing the SDK's transport module — so the user can disable the server,
 * or the deadline can expire, while this connection is still being prepared.
 * Closing an unstarted stdio transport does not mark it closed, so a
 * `closeOnAbort` that fired during those awaits would not stop the `start()`
 * below from spawning the command afterwards. The check and the start share
 * one tick: `Client.connect` reaches `transport.start()` before its first
 * await, so nothing can abort between them.
 */
async function startTransport(
  client: Client,
  transport: Parameters<Client["connect"]>[0],
  signal: AbortSignal,
  serverId: string
): Promise<void> {
  if (signal.aborted) throw cancelledError(serverId);
  closeOnAbort(signal, transport);
  await client.connect(transport);
}

/** Every page of `tools/list`, with cycle detection and a shared deadline. */
async function listAllTools(
  client: Client,
  serverId: string,
  signal: AbortSignal,
  deadline: number
): Promise<McpRemoteTool[]> {
  const tools: McpRemoteTool[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (signal.aborted) {
      throw abortReason(signal);
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(
        `MCP server "${serverId}" tool discovery deadline exceeded`
      );
    }
    const page = await raceWithAbort(
      client.listTools(cursor === undefined ? undefined : { cursor }, {
        signal,
        timeout: remainingMs
      }),
      signal
    );
    if (signal.aborted) {
      throw abortReason(signal);
    }
    const nextCursor = page.nextCursor;
    if (nextCursor !== undefined) {
      if (seenCursors.has(nextCursor)) {
        throw new Error(
          `MCP server "${serverId}" repeated a tools/list pagination cursor`
        );
      }
      seenCursors.add(nextCursor);
    }
    for (const t of page.tools) {
      tools.push({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema ?? {
          type: "object",
          properties: {}
        }) as JsonSchema,
        readOnly: t.annotations?.readOnlyHint === true
      });
    }
    cursor = nextCursor;
  } while (cursor !== undefined);
  return tools;
}

async function closeEntry(entry: PoolEntry): Promise<void> {
  // Cancel first: a connection still opening is closed through its transport
  // and rejects, rather than being waited on until its deadline.
  entry.cancel.abort(cancelledError(entry.config.id));
  try {
    const client = await entry.client;
    await client.close();
  } catch {
    // A connection that never opened has nothing to close.
  }
}

/**
 * Record the finished values, beside the individual secrets the resolver
 * already reported. Both are needed: an upstream error quotes the token
 * (`Invalid token <tok>`) as readily as the header it arrived in
 * (`Bearer <tok>`), and neither substring covers the other. Only what came
 * out of a secret counts — a literal the user typed into the config is not a
 * secret to blank.
 */
function rememberResolved(
  raw: Record<string, string>,
  resolved: Record<string, string>,
  secrets: Set<string>
): void {
  for (const [key, value] of Object.entries(resolved)) {
    if (value !== raw[key]) rememberSecret(secrets, value);
  }
}

/**
 * Variable names that carry the server's own credentials: provider API keys,
 * `SERVER_AUTH_TOKEN`, `SECRETS_MASTER_KEY`, Supabase and cloud keys, the
 * database URLs. A stdio server is third-party code, and it gets only the
 * credentials its config declares.
 */
const CREDENTIAL_ENV_NAME =
  /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|^SUPABASE_|^AWS_|^AZURE_|^GOOGLE_APPLICATION|^DATABASE_URL$|^DIRECT_URL$/i;

/**
 * The parent's env without its credentials. The SDK's default env is a short
 * allowlist that breaks `npx`/`uvx` launchers (proxies, toolchain paths), so
 * everything else is kept.
 */
export function inheritedChildEnv(
  env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && !CREDENTIAL_ENV_NAME.test(k)) out[k] = v;
  }
  return out;
}

function fingerprintOf(config: McpServerConfig): string {
  return JSON.stringify(config);
}

/** A file a tool produced but did not inline: an MCP `resource_link` block. */
export interface McpResourceLink {
  uri: string;
  name?: string;
  mimeType?: string;
  description?: string;
}

/** A remote tool's answer, flattened into what a belt tool returns. */
export interface McpCallResult {
  text: string;
  isError: boolean;
  images: Array<{ data: string; mimeType: string }>;
  /** Files the tool produced by reference. */
  links: McpResourceLink[];
  /** Structured content when the server returned any. */
  structured?: unknown;
}

export function normalizeCallResult(result: unknown): McpCallResult {
  const out: McpCallResult = {
    text: "",
    isError: false,
    images: [],
    links: []
  };
  if (!isRecord(result)) return out;
  out.isError = result.isError === true;
  if (result.structuredContent !== undefined) {
    out.structured = result.structuredContent;
  }
  const parts: string[] = [];
  const content = Array.isArray(result.content) ? result.content : [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && isString(block.text)) {
      parts.push(block.text);
    } else if (block.type === "image" && isString(block.data)) {
      out.images.push({
        data: block.data,
        mimeType: isString(block.mimeType) ? block.mimeType : "image/png"
      });
    } else if (block.type === "resource" && isRecord(block.resource)) {
      const res = block.resource;
      if (isString(res.text)) parts.push(res.text);
      else if (isString(res.uri)) parts.push(`[resource ${res.uri}]`);
    } else if (block.type === "resource_link" && isString(block.uri)) {
      // A file the tool produced rather than inlined — the render it was
      // asked for. Dropping it left a successful call with nothing to use.
      const link: McpResourceLink = { uri: block.uri };
      if (isString(block.name)) link.name = block.name;
      if (isString(block.mimeType)) link.mimeType = block.mimeType;
      if (isString(block.description)) link.description = block.description;
      out.links.push(link);
      parts.push(
        link.name === undefined
          ? `[resource ${link.uri}]`
          : `[resource ${link.name}: ${link.uri}]`
      );
    }
  }
  out.text = parts.join("\n");
  return out;
}

/** One remote MCP tool, as a belt tool. */
export class ExternalMcpTool extends Tool {
  readonly name: string;
  readonly description: string;
  protected override readonly jsonSchema: JsonSchema;

  constructor(
    private readonly pool: McpCaller,
    readonly serverId: string,
    readonly remote: McpRemoteTool,
    name: string = mcpToolName(serverId, remote.name)
  ) {
    super();
    this.name = name;
    this.description =
      remote.description?.trim() ||
      `Tool "${remote.name}" from the MCP server "${serverId}".`;
    this.jsonSchema = remote.inputSchema;
  }

  async process(
    context: ProcessingContext,
    params: Record<string, unknown>
  ): Promise<unknown> {
    let result: McpCallResult;
    try {
      result = await this.pool.call(
        this.serverId,
        this.remote.name,
        params,
        context.signal
      );
    } catch (err) {
      // `call` already redacted the message against the entry's secrets.
      const message = err instanceof Error ? err.message : String(err);
      return { error: "mcp_server_error", message: message.slice(0, 200) };
    }
    if (result.isError) {
      return { error: "mcp_tool_error", message: result.text || "tool failed" };
    }
    const out: Record<string, unknown> = {};
    if (result.structured !== undefined) out.result = result.structured;
    if (result.text) out.text = result.text;
    if (result.links.length > 0) out.resource_links = result.links;
    if (result.images.length > 0) {
      out[IMAGE_CONTENTS_FIELD] = result.images.map((img) => ({
        data: img.data,
        mimeType: img.mimeType
      }));
    }
    return out;
  }
}

/**
 * The belt contribution of every reachable server: one {@link ExternalMcpTool}
 * per remote tool. Connects and discovers where needed.
 */
export async function getExternalMcpTools(
  pool: McpClientPool,
  onError?: McpConnectError
): Promise<Tool[]> {
  const discovered = await pool.discover(onError);
  return toolsFrom(pool, discovered);
}

/** The belt tools for tools a host already discovered, calling through `caller`. */
export function externalMcpBeltTools(
  caller: McpCaller,
  byServer: Map<string, McpRemoteTool[]>
): ExternalMcpTool[] {
  return toolsFrom(caller, byServer);
}

/** Same as {@link getExternalMcpTools} from the cached discovery, no I/O. */
export function getCachedExternalMcpTools(pool: McpClientPool): Tool[] {
  return toolsFrom(pool, pool.cachedTools());
}

/**
 * Two remote names that normalize to one belt name (`render.scene` and
 * `render_scene`) get numbered suffixes, so neither is silently dropped by
 * the belt's first-wins dedup. Servers and tools are walked in sorted order,
 * so the same name maps to the same tool on every turn, whatever order
 * discovery answered in.
 */
function toolsFrom(
  pool: McpCaller,
  byServer: Map<string, McpRemoteTool[]>
): ExternalMcpTool[] {
  const tools: ExternalMcpTool[] = [];
  const taken = new Set<string>();
  const servers = [...byServer.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [serverId, unsorted] of servers) {
    const remotes = [...unsorted].sort((a, b) => a.name.localeCompare(b.name));
    for (const remote of remotes) {
      const base = mcpToolName(serverId, remote.name);
      let name = base;
      for (let n = 2; taken.has(name); n += 1) {
        const suffix = `_${n}`;
        name = `${base.slice(0, 64 - suffix.length)}${suffix}`;
      }
      taken.add(name);
      tools.push(new ExternalMcpTool(pool, serverId, remote, name));
    }
  }
  return tools;
}
