/**
 * One `/ws` connection: the frame rules of the full server's
 * `WebSocketClientSession` for the commands the sidecar serves. A connection
 * starts in binary mode (MsgPack); `set_mode` switches it. Heartbeats go out
 * every 25 s, and a `ping` gets a `pong`.
 */
import { Packr, unpack } from "msgpackr";
import {
  commandDataSchemas,
  webSocketCommandEnvelopeSchema,
  type WebSocketMode
} from "@nodetool-ai/protocol";
import type { RawData, WebSocket } from "ws";

import type { Tier1Commands } from "./commands.js";
import type { ProviderWsBridge } from "./provider-bridge.js";

const HEARTBEAT_MS = 25_000;

const PROVIDER_BRIDGE_COMMANDS: ReadonlySet<string> = new Set([
  "provider_open",
  "provider_close",
  "provider_call",
  "provider_cancel"
]);

// The encoder of the full server (packages/websocket/src/messagepack.ts):
// no records, and `undefined` as nil for other MessagePack implementations.
const packr = new Packr({ useRecords: false, encodeUndefinedAsNil: true });

type JsonSafe = string | number | boolean | null | JsonSafe[] | { [key: string]: JsonSafe };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text-mode form of a frame, as the full server's `serializeForJson`. */
export function jsonSafe(value: unknown): JsonSafe {
  if (value instanceof Uint8Array) return Array.from(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (isRecord(value)) {
    const out: { [key: string]: JsonSafe } = {};
    for (const [key, entry] of Object.entries(value)) out[key] = jsonSafe(entry);
    return out;
  }
  // SAFETY: bytes, dates, arrays and objects are handled above. What is left
  // is a JSON scalar.
  return value as JsonSafe;
}

function issues(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
}

/**
 * Single-threaded: every method runs on the event loop. The session does not
 * own the socket; the host closes it.
 */
export class SidecarSession {
  private mode: WebSocketMode = "binary";
  private sendLock: Promise<void> = Promise.resolve();
  private heartbeat: NodeJS.Timeout | undefined;
  private queue: Promise<void> = Promise.resolve();
  private commands: Tier1Commands | null = null;
  private commandsPromise: Promise<Tier1Commands> | null = null;
  private providerBridge: ProviderWsBridge | null = null;
  private providerBridgePromise: Promise<ProviderWsBridge> | null = null;

  constructor(
    private readonly socket: WebSocket,
    private readonly makeCommands: (session: SidecarSession) => Tier1Commands | Promise<Tier1Commands>,
    private readonly logError: (message: string, error: unknown) => void,
    private readonly makeProviderBridge?: (session: SidecarSession) => ProviderWsBridge | Promise<ProviderWsBridge>
  ) {}

  private getCommands(): Promise<Tier1Commands> {
    if (this.commands) return Promise.resolve(this.commands);
    this.commandsPromise ??= Promise.resolve(this.makeCommands(this)).then((commands) => {
      this.commands = commands;
      return commands;
    });
    return this.commandsPromise;
  }

  private getProviderBridge(): Promise<ProviderWsBridge | null> {
    if (!this.makeProviderBridge) return Promise.resolve(null);
    if (this.providerBridge) return Promise.resolve(this.providerBridge);
    this.providerBridgePromise ??= Promise.resolve(this.makeProviderBridge(this)).then((bridge) => {
      this.providerBridge = bridge;
      return bridge;
    });
    return this.providerBridgePromise;
  }

  /** Start reading frames. Resolves when the socket has closed and every detached reply settled. */
  run(): Promise<void> {
    this.heartbeat = setInterval(() => {
      this.send({ type: "ping", ts: Date.now() / 1000 }).catch((error: unknown) => {
        this.logError("Failed to send heartbeat ping", error);
      });
    }, HEARTBEAT_MS);
    return new Promise<void>((resolve) => {
      this.socket.on("message", (raw, isBinary) => {
        // Frames are handled in arrival order, as the server's receive loop does.
        this.queue = this.queue.then(() => this.receive(raw, isBinary));
      });
      this.socket.on("close", () => {
        clearInterval(this.heartbeat);
        void this.queue
          .then(() => Promise.allSettled([this.commands?.settled(), this.providerBridge?.closeAll()]))
          .finally(resolve);
      });
    });
  }

  setMode(mode: WebSocketMode): void {
    this.mode = mode;
  }

  /** Send one frame in the current mode. Dropped when the socket has closed. */
  async send(message: Record<string, unknown>): Promise<void> {
    // The mode is read once per frame: a `set_mode` that lands while the frame
    // waits for the lock must not change how it is encoded.
    const mode = this.mode;
    const previous = this.sendLock;
    let release!: () => void;
    this.sendLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (this.socket.readyState !== this.socket.OPEN) return;
      const frame = mode === "binary" ? packr.pack(message) : JSON.stringify(jsonSafe(message));
      await new Promise<void>((resolve, reject) => {
        this.socket.send(frame, { binary: mode === "binary" }, (error) => (error ? reject(error) : resolve()));
      });
    } finally {
      release();
    }
  }

  private decode(raw: RawData, isBinary: boolean): Record<string, unknown> {
    const bytes = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer);
    const value: unknown = isBinary ? unpack(bytes) : JSON.parse(bytes.toString("utf8"));
    if (!isRecord(value)) throw new Error("A frame must be an object");
    return value;
  }

  private async receive(raw: RawData, isBinary: boolean): Promise<void> {
    let data: Record<string, unknown>;
    try {
      data = this.decode(raw, isBinary);
    } catch (error) {
      await this.reply({ error: "invalid_frame", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (data.type === "ping") {
      await this.reply({ type: "pong", ts: Date.now() / 1000 });
      return;
    }
    if (data.type === "pong") return;
    if (typeof data.command !== "string") {
      await this.reply({
        error: "invalid_message",
        message: "All messages must include a 'command' field. Use 'chat_message' command for chat."
      });
      return;
    }
    if (this.makeProviderBridge && PROVIDER_BRIDGE_COMMANDS.has(data.command)) {
      try {
        const bridge = await this.getProviderBridge();
        bridge?.handle(data);
      } catch (error) {
        this.logError("Provider bridge failed to load", error);
        await this.reply({ error: "provider_error", message: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const envelope = webSocketCommandEnvelopeSchema.safeParse(data);
    if (!envelope.success) {
      await this.reply({ error: "invalid_command", details: `Malformed command envelope: ${issues(envelope.error)}` });
      return;
    }
    const command = envelope.data.command;
    const schema = Object.hasOwn(commandDataSchemas, command)
      ? commandDataSchemas[command as keyof typeof commandDataSchemas]
      : undefined;
    if (schema) {
      const parsed = schema.safeParse(envelope.data.data ?? {});
      if (!parsed.success) {
        await this.reply({ error: "invalid_command", details: `Malformed '${command}' data: ${issues(parsed.error)}` });
        return;
      }
    }
    try {
      const commands = await this.getCommands();
      const response = await commands.handle(
        command,
        envelope.data.data ?? {},
        envelope.data.request_id ?? undefined
      );
      if (response) await this.send(response);
    } catch (error) {
      this.logError("Command failed", error);
      await this.reply({ error: "invalid_command", details: error instanceof Error ? error.message : String(error) });
    }
  }

  private async reply(message: Record<string, unknown>): Promise<void> {
    await this.send(message).catch((error: unknown) => this.logError("Failed to send a reply", error));
  }
}
