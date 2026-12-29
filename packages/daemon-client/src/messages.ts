// The frame headers of daemon.md 4.3 to 4.7 that a tier 1 client sends and
// reads, the TypeScript twin of native/daemon/wire/src/messages.cpp. A parse
// function throws a WireShapeError for a header of the wrong shape.

import { MAX_PAYLOAD_BYTES_LIMIT } from "./frame.js";

export const WIRE_VERSION = 2;
/** Shipped daemon version for section 6.5 upgrade handoff (`retire` frame). */
export const SHIPPED_DAEMON_VERSION = "0.2.2";

export const DaemonCapability = {
  documentsCore: "documents.core.v1",
  documentsVersions: "documents.versions.v1",
  documentsVersionsWrite: "documents.versions.v2",
  rowsRead: "rows.read.v1",
  settings: "settings.v1",
  changes: "changes.v1",
  secrets: "secrets.v1",
  secretsIfAbsent: "secrets.if_absent.v1",
  mutations: "mutations.v1",
  documentsLifecycle: "documents.lifecycle.v1",
  documentsOps: "documents.ops.v1",
  documentsLive: "documents.live.v1",
  projectsCreate: "projects.create.v1",
  projectsWrite: "projects.write.v1",
  assetsWrite: "assets.write.v1",
  assetsDiscard: "assets.discard.v1",
  assetsLocalPath: "assets.localPath.v1",
  assetsManage: "assets.manage.v1",
  assetsUnified: "assets.unified.v1",
  rowsWrite: "rows.write.v1",
  rowsGeneric: "rows.generic.v1",
  storeGeneric: "store.generic.v1",
  rowsReplaceRefs: "rows.replace_refs.v1",
  sql: "sql.v1",
  sqlVectors: "sql.vectors.v1",
  workflowExamples: "workflows.examples.v1",
  runTraces: "runs.traces.v1",
  triggers: "triggers.v1"
} as const;

export type DaemonCapability = (typeof DaemonCapability)[keyof typeof DaemonCapability];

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
  /** Canonical path to the opened vectorstore database, present when `sql.vectors.v1` is advertised. */
  vectorDatabase?: string;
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
  successorVersion?: string;
  error?: WireError;
}

export interface Retire {
  reason: string;
  successorVersion: string;
}

export type WriteChangeKind = "created" | "updated" | "deleted" | "resync" | "revoked";
export type ChangeKind = WriteChangeKind | "ui_hint";

export interface ChangeRevision {
  updatedAt: string;
  schemaVersion?: number | null;
  rev?: number | null;
}

export interface ChangeUiHint {
  hintType: string;
  payload: Record<string, unknown>;
}

/** Shared write-event envelope sent on `rows.write`, `sql.exec`, `sql.batch` and `sql.tx.commit`. */
export interface WriteEvent {
  kind: string;
  id: string;
  projectId?: string | null;
  change: WriteChangeKind;
  revision?: ChangeRevision | null;
  ops?: unknown[];
}

/** Event delivered by the daemon over `FrameType.event` (wire ChangeEvent). */
export interface ChangeEvent {
  kind: string;
  id: string;
  projectId: string | null;
  change: ChangeKind;
  revision: ChangeRevision | null;
  writerInstance: string;
  ownerId: string;
  ops?: unknown[];
  baseRev?: number;
  mutationId?: string;
  transitionType?: "apply" | "undo" | "redo" | "legacy_save";
  deltaJson?: string;
  history?: Record<string, unknown>;
  deltaOmitted?: boolean;
  uiHint?: ChangeUiHint;
}

export interface FeedCursor {
  epoch: string;
  seq: number;
}

export interface SubscribeParams {
  kinds: string[];
  projectId?: string;
  id?: string;
  since?: FeedCursor;
}

export interface SubscribeResult {
  sub: number;
  epoch: string;
  head: number;
  resync: boolean;
}

/** FrameType.event header. `event === null` is a mark moving the applied cursor to `seq`. */
export interface EventFrame {
  sub: number;
  seq: number;
  prev: number;
  event: ChangeEvent | null;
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
  "file_changed",
  "sql_error",
  "internal"
]);

const CHANGE_KINDS = new Set<ChangeKind>(["created", "updated", "deleted", "resync", "revoked", "ui_hint"]);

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

export function retireHeader(successorVersion: string, reason = "upgrade"): Record<string, unknown> {
  return { reason, successorVersion };
}

interface SemverPrereleaseId {
  readonly text: string;
  readonly numeric: boolean;
}

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly SemverPrereleaseId[];
}

const SEMVER_ASCII_DIGITS = /^[0-9]+$/;
const SEMVER_IDENTIFIER = /^[0-9A-Za-z-]+$/;

function parseSemver(raw: string): ParsedSemver | null {
  if (!raw || raw !== raw.trim()) {
    return null;
  }
  let rest = raw;
  const plus = rest.indexOf("+");
  if (plus !== -1) {
    const build = rest.slice(plus + 1);
    if (!build) {
      return null;
    }
    for (const seg of build.split(".")) {
      if (!seg || !SEMVER_IDENTIFIER.test(seg)) {
        return null;
      }
    }
    rest = rest.slice(0, plus);
  }

  let corePart = rest;
  const prerelease: SemverPrereleaseId[] = [];
  const dash = rest.indexOf("-");
  if (dash !== -1) {
    corePart = rest.slice(0, dash);
    const prePart = rest.slice(dash + 1);
    if (!prePart) {
      return null;
    }
    for (const seg of prePart.split(".")) {
      if (!seg || !SEMVER_IDENTIFIER.test(seg)) {
        return null;
      }
      const numeric = SEMVER_ASCII_DIGITS.test(seg);
      if (numeric && seg.length > 1 && seg.startsWith("0")) {
        return null;
      }
      prerelease.push({ text: seg, numeric });
    }
  }

  const coreParts = corePart.split(".");
  if (coreParts.length !== 3) {
    return null;
  }
  const coreNums: number[] = [];
  for (const part of coreParts) {
    if (!part || !SEMVER_ASCII_DIGITS.test(part) || (part.length > 1 && part.startsWith("0"))) {
      return null;
    }
    const n = Number(part);
    if (!Number.isSafeInteger(n)) {
      return null;
    }
    coreNums.push(n);
  }
  return { major: coreNums[0], minor: coreNums[1], patch: coreNums[2], prerelease };
}

function compareNumericIdentifiers(a: string, b: string): number {
  if (a.length !== b.length) {
    return a.length > b.length ? 1 : -1;
  }
  if (a === b) {
    return 0;
  }
  return a > b ? 1 : -1;
}

/**
 * Strict SemVer 2.0.0 comparison matching `daemon.cpp` and `discovery.cpp`
 * `isVersionNewer`: true iff both inputs are valid 3-part SemVer 2.0.0 strings
 * and `candidate` > `current` (ignoring `+build` metadata and comparing
 * all-digit prerelease identifiers numerically, `ASTRA2-17`).
 */
export function isVersionNewer(candidate: string, current: string): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) {
    return false;
  }
  if (a.major !== b.major) {
    return a.major > b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor > b.minor;
  }
  if (a.patch !== b.patch) {
    return a.patch > b.patch;
  }
  const aHasPre = a.prerelease.length > 0;
  const bHasPre = b.prerelease.length > 0;
  if (!aHasPre && !bHasPre) {
    return false;
  }
  if (!aHasPre) {
    return true;
  }
  if (!bHasPre) {
    return false;
  }
  const shared = Math.min(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < shared; i += 1) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai.text === bi.text) {
      continue;
    }
    if (ai.numeric && bi.numeric) {
      return compareNumericIdentifiers(ai.text, bi.text) > 0;
    }
    if (ai.numeric !== bi.numeric) {
      // SemVer 2.0.0 §11.4.3: numeric identifiers always have lower precedence than non-numeric.
      return !ai.numeric;
    }
    return ai.text > bi.text;
  }
  // SemVer 2.0.0 §11.4.4: a larger set of pre-release fields has higher precedence.
  return a.prerelease.length > b.prerelease.length;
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
  const out: Welcome = {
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
  if ("vectorDatabase" in header && header.vectorDatabase !== null && header.vectorDatabase !== undefined) {
    out.vectorDatabase = str(header.vectorDatabase, "vectorDatabase");
  }
  return out;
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
  if ("successorVersion" in header && header.successorVersion !== null) {
    out.successorVersion = str(header.successorVersion, "successorVersion");
  }
  if ("code" in header) {
    out.error = parseWireError(header);
  }
  return out;
}

export function subscribeParamsHeader(params: SubscribeParams): Record<string, unknown> {
  const out: Record<string, unknown> = { kinds: [...params.kinds] };
  if (params.projectId !== undefined) {
    out.projectId = params.projectId;
  }
  if (params.id !== undefined) {
    out.id = params.id;
  }
  if (params.since !== undefined) {
    out.since = { epoch: params.since.epoch, seq: params.since.seq };
  }
  return out;
}

export function parseSubscribeResult(value: unknown): SubscribeResult {
  const result = object(value, "result");
  const resync = need(result, "resync");
  if (typeof resync !== "boolean") {
    throw new WireShapeError("resync", "expected a boolean");
  }
  return {
    sub: uint(need(result, "sub"), "sub"),
    epoch: str(need(result, "epoch"), "epoch"),
    head: uint(need(result, "head"), "head"),
    resync
  };
}

export function parseChangeEvent(value: unknown): ChangeEvent {
  const event = object(value, "event");
  const kind = str(need(event, "kind"), "event.kind");
  const id = str(need(event, "id"), "event.id");
  const changeText = str(need(event, "change"), "event.change");
  if (!CHANGE_KINDS.has(changeText as ChangeKind)) {
    throw new WireShapeError("event.change", "unknown change");
  }
  let projectId: string | null = null;
  if ("projectId" in event && event.projectId !== null && event.projectId !== undefined) {
    projectId = str(event.projectId, "event.projectId");
  }
  let revision: ChangeRevision | null = null;
  if ("revision" in event && event.revision !== null && event.revision !== undefined) {
    const rev = object(event.revision, "event.revision");
    const updatedAt = str(need(rev, "updatedAt"), "revision.updatedAt");
    const parsedRev: ChangeRevision = { updatedAt };
    if ("schemaVersion" in rev) {
      parsedRev.schemaVersion =
        rev.schemaVersion === null || rev.schemaVersion === undefined
          ? null
          : int(rev.schemaVersion, "revision.schemaVersion");
    }
    if ("rev" in rev) {
      parsedRev.rev =
        rev.rev === null || rev.rev === undefined
          ? null
          : int(rev.rev, "revision.rev");
    }
    revision = parsedRev;
  }
  const writerInstance =
    "writerInstance" in event && event.writerInstance !== null && event.writerInstance !== undefined
      ? str(event.writerInstance, "event.writerInstance")
      : "";
  const ownerId =
    "ownerId" in event && event.ownerId !== null && event.ownerId !== undefined
      ? str(event.ownerId, "event.ownerId")
      : "";
  const out: ChangeEvent = {
    kind,
    id,
    projectId,
    change: changeText as ChangeKind,
    revision,
    writerInstance,
    ownerId
  };
  if ("ops" in event && event.ops !== null && event.ops !== undefined) {
    if (!Array.isArray(event.ops)) {
      throw new WireShapeError("event.ops", "must be a list");
    }
    out.ops = event.ops;
  }
  if ("baseRev" in event && event.baseRev !== null && event.baseRev !== undefined) {
    out.baseRev = int(event.baseRev, "event.baseRev");
  }
  if ("mutationId" in event && event.mutationId !== null && event.mutationId !== undefined) {
    out.mutationId = str(event.mutationId, "event.mutationId");
  }
  if ("transitionType" in event && event.transitionType !== null && event.transitionType !== undefined) {
    const rawTransition = str(event.transitionType, "event.transitionType");
    if (
      rawTransition !== "apply" &&
      rawTransition !== "undo" &&
      rawTransition !== "redo" &&
      rawTransition !== "legacy_save"
    ) {
      throw new WireShapeError(
        "event.transitionType",
        `expected one of apply, undo, redo, legacy_save (got ${rawTransition})`
      );
    }
    out.transitionType = rawTransition;
  }
  if ("deltaJson" in event && event.deltaJson !== null && event.deltaJson !== undefined) {
    out.deltaJson = str(event.deltaJson, "event.deltaJson");
  }
  if ("history" in event && event.history !== null && event.history !== undefined) {
    out.history = object(event.history, "event.history");
  }
  if ("deltaOmitted" in event && event.deltaOmitted !== null && event.deltaOmitted !== undefined) {
    if (typeof event.deltaOmitted !== "boolean") {
      throw new WireShapeError("event.deltaOmitted", "expected a boolean");
    }
    out.deltaOmitted = event.deltaOmitted;
  }
  if ("uiHint" in event && event.uiHint !== null && event.uiHint !== undefined) {
    const rawHint = object(event.uiHint, "event.uiHint");
    out.uiHint = {
      hintType: str(need(rawHint, "hintType"), "event.uiHint.hintType"),
      payload: object(need(rawHint, "payload"), "event.uiHint.payload")
    };
  }
  return out;
}

export function parseEventFrame(value: unknown): EventFrame {
  const header = object(value, "event frame");
  const rawEvent = need(header, "event");
  return {
    sub: uint(need(header, "sub"), "sub"),
    seq: uint(need(header, "seq"), "seq"),
    prev: uint(need(header, "prev"), "prev"),
    event: rawEvent === null ? null : parseChangeEvent(rawEvent)
  };
}
