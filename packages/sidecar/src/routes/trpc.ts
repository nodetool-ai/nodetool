/**
 * The tRPC routes of the sidecar over HTTP (rule R5): the full server's
 * procedure names, input and output shapes and error shape, behind the bearer
 * token of the host. A query is `GET /trpc/<name>?input=<json>`, a mutation
 * `POST /trpc/<name>` with a JSON body. A success answers
 * `{"result":{"data":<value>}}`. A name with no route answers NOT_FOUND with
 * the text of a feature that needs a full server.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

/** The answer to a command or route the sidecar does not serve. */
export const NEEDS_SERVER_MESSAGE = "This needs a NodeTool server.";

/** What a route reads its data and keys through. */
export interface RouteContext {
  /** The store port on the daemon (rule R2). */
  store: ProcessingContextModelInterfaces;
  /** The daemon's owner: the user of every call. */
  userId: string;
  /** A key from the daemon's secret store, or null. Later log lines hide its value. */
  secret(key: string): Promise<string | null>;
}

/** One procedure of the full server that the sidecar serves. */
export interface TrpcRoute {
  /** The full server's procedure name, such as `models.providers`. */
  readonly name: string;
  readonly kind: "query" | "mutation";
  /** The procedure's output for `input` (undefined when the call has none). */
  handle(input: unknown, context: RouteContext): Promise<unknown>;
}

/** The tRPC error codes a route throws, with the JSON-RPC code and HTTP status of each. */
const ERROR_CODES = {
  BAD_REQUEST: { rpc: -32600, http: 400 },
  UNAUTHORIZED: { rpc: -32001, http: 401 },
  NOT_FOUND: { rpc: -32004, http: 404 },
  CONFLICT: { rpc: -32009, http: 409 },
  INTERNAL_SERVER_ERROR: { rpc: -32603, http: 500 },
  SERVICE_UNAVAILABLE: { rpc: -32603, http: 503 }
} as const;

export type TrpcErrorCode = keyof typeof ERROR_CODES;

/** An error a route throws to answer a tRPC error with `code`. */
export class TrpcRouteError extends Error {
  constructor(
    readonly code: TrpcErrorCode,
    message: string
  ) {
    super(message);
    this.name = "TrpcRouteError";
  }
}

const PREFIX = "/trpc/";

function answer(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent || response.writableEnded || response.destroyed) return;
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store"
  });
  response.end(text);
}

function answerError(response: ServerResponse, path: string, code: TrpcErrorCode, message: string): void {
  const { rpc, http } = ERROR_CODES[code];
  answer(response, http, { error: { message, code: rpc, data: { code, httpStatus: http, path } } });
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(chunks).toString("utf8");
}

function parseInput(text: string | null): unknown {
  if (text === null || text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new TrpcRouteError("BAD_REQUEST", "The input is not JSON.");
  }
}

/** Whether `url` names a tRPC procedure. */
export function isTrpcPath(url: URL): boolean {
  return url.pathname.startsWith(PREFIX) && url.pathname.length > PREFIX.length;
}

/**
 * Serve one tRPC request of `routes`. `context` is null while the sidecar is
 * not connected to the daemon, which answers SERVICE_UNAVAILABLE.
 */
export async function serveTrpc(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  routes: ReadonlyMap<string, TrpcRoute>,
  context: RouteContext | null,
  logError: (message: string, error: unknown) => void
): Promise<void> {
  const rawName = url.pathname.slice(PREFIX.length);
  let name: string;
  try {
    name = decodeURIComponent(rawName);
  } catch {
    answerError(response, rawName, "BAD_REQUEST", "The procedure name is not valid percent-encoding.");
    return;
  }
  const route = routes.get(name);
  const kind = request.method === "GET" ? "query" : request.method === "POST" ? "mutation" : null;
  if (!route || kind === null) {
    answerError(response, name, "NOT_FOUND", NEEDS_SERVER_MESSAGE);
    return;
  }
  if (route.kind !== kind) {
    answerError(response, name, "BAD_REQUEST", `${name} is a ${route.kind}.`);
    return;
  }
  if (context === null) {
    answerError(response, name, "SERVICE_UNAVAILABLE", "The sidecar is not connected to the NodeTool daemon yet.");
    return;
  }
  try {
    const input = parseInput(kind === "query" ? url.searchParams.get("input") : await readBody(request));
    const data = await route.handle(input, context);
    answer(response, 200, { result: { data: data ?? null } });
  } catch (error) {
    if (error instanceof TrpcRouteError) {
      answerError(response, name, error.code, error.message);
      return;
    }
    logError(`${name} failed`, error);
    answerError(response, name, "INTERNAL_SERVER_ERROR", "The sidecar could not answer this call.");
  }
}
