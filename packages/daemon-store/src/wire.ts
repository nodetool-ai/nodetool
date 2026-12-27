/**
 * The transport the store runs on, and the readers of what the daemon
 * answers. The store knows the daemon only through {@link DaemonCall}, so the
 * graph-runner guest (the host function `models.call`) and Node (a
 * `DaemonClient`) run the same mapping.
 */
import { isRecord } from "@nodetool-ai/protocol";

/** What one daemon request answers: the result header and the parsed payload. */
export interface DaemonReply {
  result?: unknown;
  /** The response payload parsed as JSON. Null or absent when it was empty. */
  payload?: unknown;
}

/** Optional per-call requirements forwarded to the underlying daemon client. */
export interface DaemonCallOptions {
  /** Capabilities that the active daemon connection must advertise right before sending. */
  requireCapabilities?: readonly string[];
}

/**
 * One daemon request (daemon.md section 4). `payload` is a JSON value that
 * the transport sends as the request payload, absent for none. A refusal
 * rejects with an error whose `code` is the daemon's wire code, such as
 * `conflict` or `not_found` (daemon.md 4.5).
 */
export type DaemonCall = (
  method: string,
  params?: Record<string, unknown>,
  payload?: unknown,
  options?: DaemonCallOptions
) => Promise<DaemonReply>;

/** A row of the daemon, as JSON. */
export type Row = Record<string, unknown>;

/** The wire code of a daemon refusal, or undefined for another error. */
export function codeOf(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** The wire details/data object of a daemon refusal, or null. */
export function detailsOf(error: unknown): Row | null {
  if (!isRecord(error)) return null;
  if (isRecord(error.details)) return error.details;
  if (isRecord(error.data)) return error.data;
  return null;
}

/** Resolves to null when the daemon answers `not_found`. */
export async function orNull<T>(pending: Promise<T>): Promise<T | null> {
  try {
    return await pending;
  } catch (error) {
    if (codeOf(error) === "not_found") return null;
    throw error;
  }
}

/** Resolves to true when the call succeeds and false on `not_found`. */
export async function removed(pending: Promise<unknown>): Promise<boolean> {
  try {
    await pending;
    return true;
  } catch (error) {
    if (codeOf(error) === "not_found") return false;
    throw error;
  }
}

/**
 * The value of a row the daemon answered, as the row type of the port. The
 * daemon answers the row JSON of the server's routers (daemon.md 7.2), so the
 * boundary trusts its shape, as the guest's model service always did.
 */
export function trusted<T>(value: unknown): T {
  // SAFETY: see the function comment. The daemon validates every row it
  // stores and answers the server's row shapes.
  return value as T;
}

export function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

export function textOrNull(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

export function integer(row: Row, key: string): number {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function numberOrNull(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function recordOrNull(row: Row, key: string): Record<string, unknown> | null {
  const value = row[key];
  return isRecord(value) ? value : null;
}

export function stringsOrNull(row: Row, key: string): string[] | null {
  const value = row[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : null;
}

/** The members of `reply.result`, or an empty object. */
export function resultOf(reply: DaemonReply): Row {
  return isRecord(reply.result) ? reply.result : {};
}

/** The response payload when it is an object, else null. */
export function payloadRow(reply: DaemonReply): Row | null {
  return isRecord(reply.payload) ? reply.payload : null;
}

/** `value` with its undefined members removed, so it can travel as JSON. */
export function defined(value: Record<string, unknown>): Row {
  const out: Row = {};
  for (const [key, member] of Object.entries(value)) {
    if (member !== undefined) out[key] = member;
  }
  return out;
}

/** Return an ISO timestamp strictly greater than `previous` (for monotonic thread ordering). */
export function nextIsoAfter(previous: string, now: () => Date): string {
  const nowMs = now().getTime();
  const prevMs = Date.parse(previous);
  let nextMs = Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs;
  let iso = new Date(nextMs).toISOString();
  if (previous && Number.isFinite(prevMs) && iso <= previous) {
    nextMs = Math.max(nextMs, Math.floor(prevMs / 1000) * 1000 + 1000);
    iso = new Date(nextMs).toISOString();
  }
  return iso;
}
