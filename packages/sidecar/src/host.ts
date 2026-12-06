/**
 * The loopback HTTP host of the sidecar (contract D). `GET /health` needs no
 * token. Everything else needs `Authorization: Bearer <token>`: a `/ws`
 * upgrade without it, or with another token, gets HTTP 401 and no upgrade.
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
  const match = /^Bearer[ ]+(.+)$/i.exec(header.trim());
  if (!match?.[1]) return false;
  const given = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(token, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function pathOf(request: IncomingMessage): string {
  return new URL(request.url ?? "/", "http://127.0.0.1").pathname;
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

  const server: Server = createServer((request, response) => {
    const path = pathOf(request);
    if (request.method === "GET" && path === "/health") {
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
    answer(response, 404, { error: "Not found" });
  });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!hasToken(request.headers.authorization, options.token)) {
      options.log("Refused a WebSocket upgrade without a valid token");
      refuseUpgrade(socket, 401, "Unauthorized");
      return;
    }
    if (pathOf(request) !== "/ws") {
      refuseUpgrade(socket, 404, "Not Found");
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      sockets.add(ws);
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
