// A daemon stand-in on the real endpoint of a temporary data folder. It
// speaks the frames of the TypeScript codec, which the fixture oracle checks
// against the C++ codec.

import { mkdir, mkdtemp, rm, unlink } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { endpointFor, type Endpoint } from "../src/endpoint.js";
import { boundsAfterWelcome, encodeFrame, FrameDecoder, FrameType, type Frame } from "../src/frame.js";
import { WIRE_VERSION } from "../src/messages.js";

export interface FakeRequest {
  id: number;
  method: string;
  priority: number;
  params: Record<string, unknown>;
  payload: Uint8Array;
}

export interface FakeConnection {
  socket: Socket;
  frames: Frame[];
  reply(header: Record<string, unknown>, payload?: Uint8Array, type?: FrameType): void;
  respond(id: number, result: unknown, payload?: Uint8Array): void;
  refuse(id: number, code: string, message: string, data?: unknown, retryable?: boolean): void;
}

export interface FakeOptions {
  capabilities?: string[];
  limits?: Partial<Record<string, number>>;
  /** Overrides of the welcome header, such as another dataDir. */
  welcome?: Record<string, unknown>;
  /** A goodbye header that answers hello in place of welcome. */
  goodbye?: Record<string, unknown>;
  /** Frames sent in one write with the welcome of the first connection. */
  welcomeTail?: { type: FrameType; header: Record<string, unknown> }[];
  /** Serve this data folder, so a second fake can take over the endpoint of the first. */
  dataDir?: string;
  /** Called when a client sends a `retire` frame before or after welcome. */
  onRetire?: (header: Record<string, unknown>, connection: FakeConnection) => void;
  /** Default: answer `{echo: method}` with the request payload. */
  onRequest?: (request: FakeRequest, connection: FakeConnection) => void;
}

export interface FakeDaemon {
  dataDir: string;
  endpoint: Endpoint;
  connections: FakeConnection[];
  /** Every frame the clients sent after hello, in arrival order. */
  frames: () => Frame[];
  /** Ends every connection and stops listening. Keeps the data folder. */
  stop(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_LIMITS = {
  maxPayloadBytes: 64 * 1024 * 1024,
  maxRequests: 64,
  maxInboundBytes: 96 * 1024 * 1024,
  maxOutboundBytes: 96 * 1024 * 1024,
  eventQueue: 1024
};

export async function makeDataDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `${prefix}-`));
}

export async function startFakeDaemon(options: FakeOptions = {}): Promise<FakeDaemon> {
  const dataDir = options.dataDir ?? (await makeDataDir("daemon-client-fake"));
  const endpoint = await endpointFor(dataDir);
  // Windows named pipes have no socket file or parent directory.
  if (endpoint.socketDir) {
    await mkdir(endpoint.socketDir, { recursive: true, mode: 0o700 });
    await unlink(endpoint.socket).catch(() => undefined);
  }
  const connections: FakeConnection[] = [];
  const limits = { ...DEFAULT_LIMITS, ...options.limits };

  const server: Server = createServer((socket) => {
    const decoder = new FrameDecoder();
    let welcomed = false;
    const encode = (type: FrameType, header: Record<string, unknown>, payload: Uint8Array = new Uint8Array()): Buffer =>
      encodeFrame({ type, header, payload }, boundsAfterWelcome(limits.maxPayloadBytes));
    const write = (type: FrameType, header: Record<string, unknown>, payload?: Uint8Array): void => {
      if (!socket.destroyed) {
        socket.write(encode(type, header, payload));
      }
    };
    const connection: FakeConnection = {
      socket,
      frames: [],
      reply: (header, payload, type = FrameType.response) => write(type, header, payload),
      respond: (id, result, payload) => write(FrameType.response, { id, ok: true, result }, payload),
      refuse: (id, code, message, data, retryable = false) =>
        write(FrameType.response, { id, ok: false, error: { code, message, retryable, ...(data === undefined ? {} : { data }) } })
    };
    connections.push(connection);
    socket.on("error", () => undefined);
    socket.on("data", (chunk: Buffer) => {
      let frames: Frame[];
      try {
        frames = decoder.feed(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const frame of frames) {
        if (frame.type === FrameType.retire) {
          connection.frames.push(frame);
          if (options.onRetire) {
            options.onRetire(frame.header, connection);
          } else {
            socket.end();
          }
          return;
        }
        if (!welcomed) {
          welcomed = true;
          if (options.goodbye) {
            write(FrameType.goodbye, options.goodbye);
            socket.end();
            return;
          }
          decoder.setBounds(boundsAfterWelcome(limits.maxPayloadBytes));
          const welcome = encode(FrameType.welcome, {
            protocol: WIRE_VERSION,
            daemon: { version: "0.9.0", pid: process.pid, instanceId: "c0ffee00c0ffee00c0ffee00c0ffee00" },
            database: endpoint.database,
            dataDir: endpoint.dbDir,
            session: connections.length,
            schemaVersion: "20261211_000001",
            capabilities: options.capabilities ?? ["rows.read.v1", "documents.core.v1"],
            grants: { trusted: true },
            limits,
            idleTimeoutMs: 30000,
            ...options.welcome
          });
          const tail = connections.length === 1 ? (options.welcomeTail ?? []) : [];
          socket.write(Buffer.concat([welcome, ...tail.map((frame) => encode(frame.type, frame.header))]));
          continue;
        }
        connection.frames.push(frame);
        if (frame.type !== FrameType.request) {
          continue;
        }
        const request: FakeRequest = {
          id: frame.header.id as number,
          method: frame.header.method as string,
          priority: frame.header.priority as number,
          params: frame.header.params as Record<string, unknown>,
          payload: frame.payload
        };
        if (options.onRequest) {
          options.onRequest(request, connection);
        } else {
          connection.respond(request.id, { echo: request.method }, request.payload);
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint.socket, () => resolve());
  });

  return {
    dataDir,
    endpoint,
    connections,
    frames: () => connections.flatMap((c) => c.frames),
    async stop(): Promise<void> {
      for (const connection of connections) {
        connection.socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (endpoint.socketDir) { await unlink(endpoint.socket).catch(() => undefined); }
    },
    async close(): Promise<void> {
      await this.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  };
}
