// The frame headers of daemon.md 4.3 to 4.7 that a tier 1 client sends and
// reads, the TypeScript twin of native/daemon/wire/src/messages.cpp. A parse
// function throws a WireShapeError for a header of the wrong shape.

import { MAX_PAYLOAD_BYTES_LIMIT } from "./frame.js";

export const WIRE_VERSION = 1;

export interface ProtocolRange {
  min: number;
  max: number;
}

export interface TrustedApp {
  kind: "trusted";
  name: string;
}

/** The `hello` header. The field set of toJson(Hello) in messages.cpp. */
export interface Hello {
  protocol: ProtocolRange;
  client: { name: string; version: string; pid: number; daemonVersion: string };
  database: string;
  /** 32 lowercase hex characters. */
  instance: string;
  userId: string;
  app: TrustedApp;
  projectId?: string;
  want: string[];
}

export interface Limits {
  maxPayloadBytes: number;
  maxRequests: number;
  maxInboundBytes: number;
  maxOutboundBytes: number;
  eventQueue: number;
}

export interface Welcome {
  protocol: number;
  daemon: { version: string; pid: number; instanceId: string };
  database: string;
  dataDir: string;
  session: number;
  schemaVersion: string | null;
  capabilities: string[];
  grants: Record<string, unknown>;
  limits: Limits;
  idleTimeoutMs: number;
}

export type Priority = 0 | 1 | 2;

/** The `error` object of a response, also carried flat by goodbye. */
export interface WireError {
  code: string;
  message: string;
  retryable: boolean;
  data?: unknown;
}

export type Response = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: WireError };

export interface Goodbye {
  reason?: string;
  error?: WireError;
}

/** A header that does not have the shape of its message. */
export class WireShapeError extends Error {
  constructor(field: string, what: string) {
    super(`${field}: ${what}`);
    this.name = "WireShapeError";
  }
}

// The retryable column of 4.5, for an error object without `retryable`.
const RETRYABLE: Record<string, boolean> = {
  shutting_down: true,
  busy: true,
  manifest_mismatch: true
};

// Every code of 4.5. An unknown code reads as `internal`, as parseErrorCode does.
const KNOWN_CODES = new Set([
  "grant_denied",
  "unauthorized",
  "conflict",
  "validation",
  "schema_downgrade",
  "attach_denied",
  "not_found",
  "in_use",
  "schema_too_new",
  "wrong_database",
  "shutting_down",
  "busy",
  "too_large",
  "unsupported",
  "cancelled",
  "manifest_mismatch",
  "incompatible",
  "protocol",
  "corrupt",
  "unavailable",
  "internal"
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!isObject(value)) {
    throw new WireShapeError(field, "expected an object");
  }
  return value;
}

function need(header: Record<string, unknown>, field: string): unknown {
  if (!(field in header)) {
    throw new WireShapeError(field, "missing");
  }
  return header[field];
}

function str(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new WireShapeError(field, "expected a string");
  }
  return value;
}

function uint(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new WireShapeError(field, "expected an unsigned integer");
  }
  return value;
}

function int(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new WireShapeError(field, "expected an integer");
  }
  return value;
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new WireShapeError(field, "expected an array of strings");
  }
  return value as string[];
}

/** The highest version in both ranges, or null when they do not overlap. */
export function negotiate(a: ProtocolRange, b: ProtocolRange): number | null {
  const lo = Math.max(a.min, b.min);
  const hi = Math.min(a.max, b.max);
  return lo > hi ? null : hi;
}

/**
 * maxPayloadBytes fits the u32 frame bound, and maxInboundBytes is never below
 * it (4.7), as validate(Limits) of messages.cpp. Null: the limits are valid.
 */
export function limitsProblem(limits: Limits): string | null {
  if (limits.maxPayloadBytes > MAX_PAYLOAD_BYTES_LIMIT) {
    return "limits.maxPayloadBytes is above the u32 frame bound";
  }
  if (limits.maxInboundBytes < limits.maxPayloadBytes) {
    return "limits.maxInboundBytes is below limits.maxPayloadBytes";
  }
  if (limits.maxRequests === 0) {
    return "limits.maxRequests is 0";
  }
  return null;
}

export function helloHeader(hello: Hello): Record<string, unknown> {
  const out: Record<string, unknown> = {
    protocol: { min: hello.protocol.min, max: hello.protocol.max },
    client: {
      name: hello.client.name,
      version: hello.client.version,
      pid: hello.client.pid,
      daemonVersion: hello.client.daemonVersion
    },
    database: hello.database,
    instance: hello.instance,
    userId: hello.userId,
    app: { kind: hello.app.kind, name: hello.app.name },
    want: [...hello.want]
  };
  if (hello.projectId !== undefined) {
    out.projectId = hello.projectId;
  }
  return out;
}

/**
 * The compact text of a `request` header. `paramsText` comes from
 * headerText, which checked it once at the call, so a request that waits for
 * credit is not serialized again.
 */
export function requestText(id: number, method: string, priority: Priority, paramsText: string): string {
  return `{"id":${id},"method":${JSON.stringify(method)},"priority":${priority},"params":${paramsText}}`;
}

export function cancelHeader(id: number): Record<string, unknown> {
  return { id };
}

export function goodbyeHeader(reason: string): Record<string, unknown> {
  return { reason };
}

function readLimits(value: unknown): Limits {
  const limits = object(value, "limits");
  return {
    maxPayloadBytes: uint(need(limits, "maxPayloadBytes"), "limits.maxPayloadBytes"),
    maxRequests: uint(need(limits, "maxRequests"), "limits.maxRequests"),
    maxInboundBytes: uint(need(limits, "maxInboundBytes"), "limits.maxInboundBytes"),
    maxOutboundBytes: uint(need(limits, "maxOutboundBytes"), "limits.maxOutboundBytes"),
    eventQueue: uint(need(limits, "eventQueue"), "limits.eventQueue")
  };
}

export function parseWelcome(value: unknown): Welcome {
  const header = object(value, "welcome");
  const daemon = object(need(header, "daemon"), "daemon");
  const schemaVersion = need(header, "schemaVersion");
  return {
    protocol: uint(need(header, "protocol"), "protocol"),
    daemon: {
      version: str(need(daemon, "version"), "daemon.version"),
      pid: int(need(daemon, "pid"), "daemon.pid"),
      instanceId: str(need(daemon, "instanceId"), "daemon.instanceId")
    },
    database: str(need(header, "database"), "database"),
    dataDir: str(need(header, "dataDir"), "dataDir"),
    session: uint(need(header, "session"), "session"),
    // Q11: null before the first migration is recorded.
    schemaVersion: schemaVersion === null ? null : str(schemaVersion, "schemaVersion"),
    capabilities: strings(need(header, "capabilities"), "capabilities"),
    grants: object(need(header, "grants"), "grants"),
    limits: readLimits(need(header, "limits")),
    idleTimeoutMs: "idleTimeoutMs" in header ? uint(header.idleTimeoutMs, "idleTimeoutMs") : 0
  };
}

export function parseWireError(value: unknown): WireError {
  const error = object(value, "error");
  const text = str(need(error, "code"), "error.code");
  const code = KNOWN_CODES.has(text) ? text : "internal";
  const out: WireError = {
    code,
    message: "message" in error ? str(error.message, "error.message") : "",
    retryable: RETRYABLE[code] ?? false
  };
  if ("retryable" in error) {
    if (typeof error.retryable !== "boolean") {
      throw new WireShapeError("error.retryable", "expected a boolean");
    }
    out.retryable = error.retryable;
  }
  if ("data" in error && error.data !== null) {
    out.data = error.data;
  }
  return out;
}

export function parseResponse(value: unknown): Response {
  const header = object(value, "response");
  const id = uint(need(header, "id"), "id");
  const ok = need(header, "ok");
  if (typeof ok !== "boolean") {
    throw new WireShapeError("ok", "expected a boolean");
  }
  if (ok) {
    return { id, ok: true, result: "result" in header ? header.result : null };
  }
  return { id, ok: false, error: parseWireError(need(header, "error")) };
}

/** A goodbye that carries an error has its fields flat (Q8). */
export function parseGoodbye(value: unknown): Goodbye {
  const header = object(value, "goodbye");
  const out: Goodbye = {};
  if ("reason" in header && header.reason !== null) {
    out.reason = str(header.reason, "reason");
  }
  if ("code" in header) {
    out.error = parseWireError(header);
  }
  return out;
}
