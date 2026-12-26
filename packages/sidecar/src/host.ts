/**
 * The loopback HTTP host of the sidecar (contract D). `GET /health` needs no
 * token. Everything else needs `Authorization: Bearer <token>`: a `/ws`
 * upgrade without it, or with another token, gets HTTP 401 and no upgrade,
 * and another request gets 401. The feature routes (routes/) answer the
 * authorized requests they name.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocketServer, type WebSocket } from "ws";

/** The largest frame a client may send, as the full server's default. */
const MAX_FRAME_BYTES = 256 * 1024 * 1024;

export const HEALTH_BODY = { ok: true, service: "nodetool-sidecar" } as const;

export interface HostOptions {
  port: number;
  token: string;
  /** Whether the sidecar serves: connected to the daemon. */
  healthy(): boolean;
  /** A new authorized `/ws` connection. The host closes it in {@link SidecarHost.close}. */
  onConnection(socket: WebSocket): void;
  /**
   * An authorized HTTP request other than `/health`. Returns true when it
   * answers the request, false for a 404.
   */
  serveHttp?(request: IncomingMessage, response: ServerResponse, url: URL): boolean;
  log(message: string): void;
}

export interface SidecarHost {
  /** The port the host listens on. */
  readonly port: number;
  /** Stop listening and close every socket. Requests in flight are not waited for. */
  close(): Promise<void>;
}

/** Whether a request carries the bearer token, compared in constant time. */
export function hasToken(header: string | string[] | undefined, token: string): boolean {
  if (typeof header !== "string") return false;
  const trimmed = header.trim();
  if (
    trimmed.length < 7 ||
    trimmed.slice(0, 6).toLowerCase() !== "bearer" ||
    trimmed.charCodeAt(6) !== 32
  ) {
    return false;
  }
  let start = 7;
  while (start < trimmed.length && trimmed.charCodeAt(start) === 32) {
    start += 1;
  }
  const candidate = trimmed.slice(start);
  if (!candidate) return false;
  const given = Buffer.from(candidate, "utf8");
  const expected = Buffer.from(token, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function urlOf(request: IncomingMessage): URL | null {
  try {
    return new URL(request.url ?? "/", "http://127.0.0.1");
  } catch {
    return null;
  }
}

function answer(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store"
  });
  response.end(text);
}

function refuseUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.on("error", () => undefined);
  if (socket.destroyed) return;
  const body = JSON.stringify({ error: reason });
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\nconnection: close\r\ncontent-type: application/json\r\n` +
      `content-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
  );
}

/** Listen on `127.0.0.1:<port>` only. Rejects when the port is taken. */
export function startHost(options: HostOptions): Promise<SidecarHost> {
  const sockets = new Set<WebSocket>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  wss.on("error", (error) => {
    options.log(`WebSocket server error: ${error.message}`);
  });

  const server: Server = createServer((request, response) => {
    const url = urlOf(request);
    if (url === null) {
      answer(response, 400, { error: "Bad Request" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/health") {
      if (options.healthy()) {
        answer(response, 200, HEALTH_BODY);
      } else {
        answer(response, 503, { ok: false, service: "nodetool-sidecar" });
      }
      return;
    }
    if (!hasToken(request.headers.authorization, options.token)) {
      answer(response, 401, { error: "Unauthorized" });
      return;
    }
    if (options.serveHttp?.(request, response, url)) return;
    answer(response, 404, { error: "Not found" });
  });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!hasToken(request.headers.authorization, options.token)) {
      options.log("Refused a WebSocket upgrade without a valid token");
      refuseUpgrade(socket, 401, "Unauthorized");
      return;
    }
    const url = urlOf(request);
    if (url === null) {
      refuseUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (url.pathname !== "/ws") {
      refuseUpgrade(socket, 404, "Not Found");
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      sockets.add(ws);
      ws.on("error", (error) => {
        options.log(`WebSocket error: ${error.message}`);
      });
      ws.on("close", () => sockets.delete(ws));
      options.onConnection(ws);
    });
  });

  return new Promise<SidecarHost>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : options.port;
      resolve({
        port,
        close: async () => {
          for (const ws of sockets) ws.terminate();
          sockets.clear();
          wss.close();
          server.closeAllConnections();
          await new Promise<void>((done) => server.close(() => done()));
        }
      });
    });
  });
}
