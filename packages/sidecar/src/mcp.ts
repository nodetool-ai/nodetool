/**
 * The MCP endpoint of the sidecar: `POST /mcp` serves the provider tools of
 * the server's MCP mount (`find_model`, `list_providers`, `list_models`,
 * `generate_text`, `transcribe_audio`) on the daemon store and the sidecar's
 * provider resolver. The tool definitions and handlers are the server's, from
 * `@nodetool-ai/agents/provider-tools`, so a native app lists and calls the
 * same tools on a local project as on a server.
 *
 * The endpoint is stateless: each request gets its own MCP server and
 * transport, and answers JSON. The host checks the bearer token first, as for
 * /trpc. A tool call runs on its own processing context, whose generations go
 * to the store's ledger.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  PROVIDER_MCP_TOOLS,
  PROVIDER_TOOL_ANNOTATIONS,
  jsonSchemaToZodShape,
  providerToolRun,
  toToolErrorResponse,
  toToolResponse
} from "@nodetool-ai/agents/provider-tools";
import { createLogger } from "@nodetool-ai/config";
import { ClientErrorCode, DaemonError } from "@nodetool-ai/daemon-client";
import { attachRunCostLedger, generationStoreOf } from "@nodetool-ai/generation-services";
import {
  ProcessingContext,
  isProviderConfigured,
  listRegisteredProviderIds,
  type BaseProvider,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { KEYCHAIN_WAIT_MESSAGE } from "./routes/models.js";

const log = createLogger("nodetool.sidecar.mcp");

export const MCP_PATH = "/mcp";

/** The largest request body: a tool call's arguments, never media. */
const MAX_BODY_BYTES = 1024 * 1024;

/** The tools that read the configured providers. */
const PROVIDER_LIST_TOOLS: ReadonlySet<string> = new Set(["find_model", "list_providers", "list_models"]);

/** What a tool call runs on, once the daemon connection serves. */
export interface McpContext {
  store: ProcessingContextModelInterfaces;
  userId: string;
  /** A key of the user from the daemon's secrets, or null. */
  secret(key: string): Promise<string | null>;
  resolveProvider(providerId: string, userId: string): Promise<BaseProvider>;
}

/** Whether `url` names the MCP endpoint. */
export function isMcpPath(url: URL): boolean {
  return url.pathname === MCP_PATH;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isKeychainWait(error: unknown): boolean {
  return error instanceof DaemonError && error.code === ClientErrorCode.timeout;
}

/**
 * Every registered provider whose keys resolve, keyed by id, as the server's
 * `loadConfiguredProviders`. A provider that fails to build is left out. A
 * secret read that waits for the macOS keychain fails the whole read, so the
 * caller learns why the list is short.
 */
export async function configuredProviders(context: McpContext): Promise<Record<string, BaseProvider>> {
  const providers: Record<string, BaseProvider> = {};
  let keychainWait = false;
  await Promise.all(
    listRegisteredProviderIds().map(async (id) => {
      try {
        if (await isProviderConfigured(id, context.secret)) {
          providers[id] = await context.resolveProvider(id, context.userId);
        }
      } catch (error) {
        if (isKeychainWait(error)) keychainWait = true;
        log.debug("Skipping provider without usable credentials", { provider: id, error: messageOf(error) });
      }
    })
  );
  if (keychainWait) throw new Error(KEYCHAIN_WAIT_MESSAGE);
  return providers;
}

/** The asset id of an `asset://<id>[.ext]` reference or a bare id. */
export function assetIdOf(reference: string): string {
  const path = reference.trim().replace(/^asset:\/\//, "").split(/[?#]/)[0] ?? "";
  const name = path.split("/").pop() ?? path;
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** The processing context of one tool call: the store, its keys, its assets and the sidecar's providers. */
function callContext(context: McpContext): ProcessingContext {
  const { store, userId } = context;
  const processing = new ProcessingContext({
    jobId: randomUUID(),
    userId,
    secretResolver: (key) => context.secret(key),
    assetBytesResolver: async (reference) => {
      const entry = await store.readAssetBytes?.({ userId, id: assetIdOf(reference) });
      return entry?.bytes ?? null;
    }
  });
  processing.setModelInterfaces(store);
  processing.setProviderResolver((providerId) => context.resolveProvider(providerId, userId));
  return processing;
}

/** Run one tool on its own context, and wait for its ledger rows. */
async function runTool(name: string, args: Record<string, unknown>, context: McpContext, signal: AbortSignal) {
  const processing = callContext(context);
  const ledger = attachRunCostLedger(processing, {
    store: generationStoreOf(context.store),
    userId: context.userId,
    workflowId: null,
    resolveSecret: (key) => context.secret(key)
  });
  try {
    const providers = PROVIDER_LIST_TOOLS.has(name) ? await configuredProviders(context) : {};
    const run = providerToolRun({ context: processing, providers, signal, host: "MCP" });
    return await run.invoke(name, args);
  } finally {
    await ledger.settled();
    ledger();
  }
}

/** The MCP server of one request, with the provider tools on `context`. */
function mcpServer(context: McpContext, dropped: AbortSignal): McpServer {
  const server = new McpServer({ name: "NodeTool Sidecar", version: "1.0.0" });
  for (const { spec } of PROVIDER_MCP_TOOLS) {
    server.registerTool(
      spec.name,
      {
        description: spec.description,
        inputSchema: jsonSchemaToZodShape(spec.inputSchema),
        annotations: { ...PROVIDER_TOOL_ANNOTATIONS[spec.name] }
      },
      async (args: Record<string, unknown>, extra: { signal: AbortSignal }) => {
        try {
          const signal = AbortSignal.any([extra.signal, dropped]);
          return toToolResponse(await runTool(spec.name, { ...args }, context, signal));
        } catch (error) {
          return toToolErrorResponse(error);
        }
      }
    );
  }
  return server;
}

function answerJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    ...headers,
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store"
  });
  response.end(text);
}

function rpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

/** The body, or null when it passes `MAX_BODY_BYTES`. */
async function readBody(request: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function webHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) for (const item of value) headers.append(name, item);
  }
  return headers;
}

/**
 * Serve one authorized request to {@link MCP_PATH}. `context` is null while
 * the sidecar is not connected to the daemon, which answers 503.
 */
export async function serveMcp(
  request: IncomingMessage,
  response: ServerResponse,
  context: McpContext | null,
  logError: (message: string, error: unknown) => void
): Promise<void> {
  if (request.method !== "POST") {
    answerJson(response, 405, rpcError(-32000, "Method not allowed: the sidecar's MCP endpoint takes POST only."), { allow: "POST" });
    return;
  }
  if (context === null) {
    answerJson(response, 503, rpcError(-32000, "The sidecar is not connected to the NodeTool daemon yet."));
    return;
  }
  const body = await readBody(request);
  if (body === null) {
    answerJson(response, 413, rpcError(-32000, "The request is larger than the sidecar's MCP endpoint takes."));
    return;
  }
  // A client that drops the request stops the call, as on the server.
  const dropped = new AbortController();
  response.on("close", () => {
    if (!response.writableFinished) dropped.abort();
  });
  const server = mcpServer(context, dropped.signal);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const answer = await transport.handleRequest(
      new Request(`http://127.0.0.1${MCP_PATH}`, { method: "POST", headers: webHeaders(request), body: body.toString("utf8") })
    );
    const text = Buffer.from(await answer.arrayBuffer());
    const headers: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      headers[name] = value;
    });
    headers["content-length"] = String(text.length);
    response.writeHead(answer.status, headers);
    response.end(text);
  } catch (error) {
    logError("MCP request failed", error);
    if (!response.headersSent) answerJson(response, 500, rpcError(-32603, "The sidecar could not answer this MCP request."));
  } finally {
    await server.close().catch(() => undefined);
  }
}
