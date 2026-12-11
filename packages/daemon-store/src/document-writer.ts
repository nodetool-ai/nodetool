/**
 * Generic `rows.write` + `replaceRefs` + project-file sync document writers for
 * `packages/daemon-store` (daemon-generic-store.md T4 & T5).
 *
 * Mirrors `native/daemon/server/save_kinds.cpp` and
 * `native/daemon/client/src/documents.cpp` so Node callers get identical
 * schema validation, derived columns, asset reference materialization,
 * project-file placement, `file_changed` 3-way merge recovery, and
 * reconnect-downgrade fallback to legacy `documents.save`.
 */
import { isRecord, refsOf, type RefDocumentKind } from "@nodetool-ai/protocol";
import type { WorkflowCreate, WorkflowPatch, WorkflowRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import { unknownFieldPaths } from "@nodetool-ai/protocol/api-schemas/strict-schema.js";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { scriptUpdateInput } from "@nodetool-ai/protocol/schema-checks/scripts.js";
import { imageDocumentData, imageDocumentUpdateInput } from "@nodetool-ai/protocol/schema-checks/sketch.js";
import { storyboardDocument, storyboardUpdateInput } from "@nodetool-ai/protocol/schema-checks/storyboards.js";
import { timelineDocument, timelineUpdateInput } from "@nodetool-ai/protocol/schema-checks/timeline.js";
import { graph as workflowGraphCheck } from "@nodetool-ai/protocol/schema-checks/workflows.js";
import type {
  DocumentChangeOp,
  PersistedRecordLike,
  TimelineSaveResult
} from "@nodetool-ai/runtime-core";

import type { DaemonStoreFiles } from "./assets.js";
import {
  mergeScriptDocuments,
  parseAndValidateScriptProjectFile,
  safeRelativeKeyPath,
  scriptFileStem
} from "./script-file.js";
import { defaultSketchOraCodec } from "./sketch-ora.js";
import { refused } from "./rows.js";
import {
  codeOf,
  detailsOf,
  integer,
  orNull,
  payloadRow,
  removed,
  resultOf,
  text,
  textOrNull,
  trusted,
  type DaemonCall,
  type DaemonReply,
  type Row
} from "./wire.js";

export const STORE_GENERIC_CAPABILITY = "store.generic.v1";
export const ROWS_REPLACE_REFS_CAPABILITY = "rows.replace_refs.v1";
export const DOCUMENT_WRITE_CAPABILITIES = [
  STORE_GENERIC_CAPABILITY,
  ROWS_REPLACE_REFS_CAPABILITY
] as const;

const DOCUMENT_SCHEMA_VERSION = 1;
const MAX_FILE_CHANGED_ATTEMPTS = 3;
const MAX_FILE_SUFFIX = 100_000;
const MAX_EVENT_OPS_BYTES = 256 * 1024;
const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,127}$/;

const TIMELINE_MERGE_KEYS = [
  "workingColorSpaceVersion",
  "dropFrame",
  "tracks",
  "trackFolders",
  "clips",
  "markers",
  "storyboardMaterializations",
  "transcript",
  "scriptEnabled",
  "tempo",
  "master",
  "music",
  "camera2d",
  "setup",
  "mediaTracks"
] as const;

const STORYBOARD_ID_ARRAY_KEYS = new Set(["shots", "scenes", "acts", "elements"]);
const TIMELINE_ID_ARRAY_KEYS = new Set(["tracks", "trackFolders", "clips", "markers", "mediaTracks"]);
const WORKFLOW_ID_ARRAY_KEYS = new Set(["nodes", "edges", "links"]);
const SKETCH_ID_ARRAY_KEYS = new Set(["layers", "layerBindings", "guides"]);

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Optional OpenRaster `.sketch.ora` codec supplied by hosts that write sketch
 * project files on disk. Keeps `@nodetool-ai/daemon-store` guest-safe without
 * depending on ZIP/image libraries.
 */
export interface SketchFileCodec {
  encode(jsonText: string): Promise<Uint8Array>;
  decode(bytes: Uint8Array): Promise<string>;
}

export interface DocumentWriterContext {
  call: DaemonCall;
  ownerId: string;
  newId: () => string;
  now: () => Date;
  files?: DaemonStoreFiles;
  sketchFile?: SketchFileCodec;
  /** Default 32-hex writer instance id used when an update omits `editingInstance` (W2-10). */
  writerInstance?: string;
  supports: (capability: string) => boolean;
  pageOf: (reply: DaemonReply) => { rows: Row[]; next: string | null };
  loadLegacy: (kind: string, id: string) => Promise<PersistedRecordLike | null>;
  saveLegacy: (
    kind: string,
    id: string,
    baseUpdatedAt: string | undefined,
    body: Record<string, unknown>
  ) => Promise<PersistedRecordLike | null>;
  workflowRow: (id: string) => Promise<WorkflowRow | null>;
}

// ── Shared pure helpers ──────────────────────────────────────────────────────

function answeredProject(ownerId: string, projectId: string): string {
  if (!projectId || projectId === "default") return `personal:${ownerId}`;
  return projectId;
}

function nextIsoAfter(previous: string, now: () => Date): string {
  const nowMs = now().getTime();
  const prevMs = Date.parse(previous);
  let nextMs = Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs;
  let iso = new Date(nextMs).toISOString();
  if (previous && iso <= previous) {
    nextMs = Math.floor(prevMs / 1000) * 1000 + 1000;
    iso = new Date(nextMs).toISOString();
  }
  return iso;
}

function isAbsoluteFolderPath(rawPath: string): boolean {
  if (!rawPath) return false;
  if (rawPath.startsWith("/")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(rawPath)) return true;
  if (rawPath.startsWith("\\\\")) return true;
  return false;
}

function joinFolderPath(folder: string, parts: readonly string[]): string {
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  const trimmed = folder.replace(/[\\/]+$/, "");
  return `${trimmed}${sep}${parts.join(sep)}`;
}

function unavailableFolderError(message: string): Error {
  return Object.assign(new Error(message), { code: "not_found", details: { subject: "folder" } });
}

function validationError(message: string, details?: Row): Error {
  const props: { code: string; details?: Row } = { code: "validation" };
  if (details) {
    props.details = details;
  }
  return Object.assign(new Error(message), props);
}

function fileChangedConflictError(message: string, details: Row): Error {
  return Object.assign(new Error(message), {
    code: "conflict",
    details: { reason: "file_changed", ...details }
  });
}

function schemaDowngradeError(kindName: string, stored: number, sent: number): Error {
  return Object.assign(
    new Error(
      `This ${kindName} was saved in schema version ${stored}, and the save is in version ${sent}. Update the app to save it.`
    ),
    { code: "schema_downgrade", details: { stored, sent } }
  );
}

function acceptedSchemaVersion(kindName: string, storedRaw: unknown, requestedRaw: unknown): number {
  const stored = typeof storedRaw === "number" && Number.isFinite(storedRaw) ? Math.trunc(storedRaw) : 1;
  const requested =
    typeof requestedRaw === "number" && Number.isInteger(requestedRaw)
      ? requestedRaw
      : DOCUMENT_SCHEMA_VERSION;
  if (requested > DOCUMENT_SCHEMA_VERSION) {
    throw validationError(
      `INVALID_INPUT: This server writes ${kindName} schema version ${DOCUMENT_SCHEMA_VERSION}, not ${requested}`
    );
  }
  if (requested < stored) {
    throw schemaDowngradeError(kindName, stored, requested);
  }
  return requested;
}

interface IssueLikeShape {
  code: string;
  path: readonly PropertyKey[];
  keys?: readonly string[];
  errors?: readonly (readonly IssueLikeShape[])[];
}

function toIssueLike(issue: Record<string, unknown>): IssueLikeShape {
  const path: PropertyKey[] = [];
  if (Array.isArray(issue.path)) {
    for (const part of issue.path) {
      if (typeof part === "string" || typeof part === "number" || typeof part === "symbol") {
        path.push(part);
      }
    }
  }
  const out: IssueLikeShape = {
    code: typeof issue.code === "string" ? issue.code : "",
    path
  };
  if (Array.isArray(issue.keys) && issue.keys.every((k): k is string => typeof k === "string")) {
    out.keys = issue.keys;
  }
  if (Array.isArray(issue.errors)) {
    out.errors = issue.errors
      .filter((branch): branch is unknown[] => Array.isArray(branch))
      .map((branch) => branch.filter(isRecord).map(toIssueLike));
  }
  return out;
}

function formatValidationIssues(
  issues: readonly ({ path: readonly PropertyKey[]; message: string; code?: string } & Record<string, unknown>)[]
): Error {
  const unknown = unknownFieldPaths(issues.map(toIssueLike));
  const message = unknown
    ? `UNKNOWN_FIELDS: ${unknown.join(" ")}`
    : `INVALID_INPUT: ${issues
        .map((issue) => {
          const path = issue.path.map(String).join(".");
          return `${path ? `${path}: ` : ""}${issue.message}`;
        })
        .join("; ")}`;
  return validationError(message, unknown ? { unknownFields: unknown } : { issues });
}

async function* singleChunk(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return isRecord(value) ? value : null;
}

function parseJsonArray(value: unknown): unknown[] | null {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return Array.isArray(value) ? value : null;
}

function validateEventOps(ops: unknown): DocumentChangeOp[] | undefined {
  if (!Array.isArray(ops) || ops.length === 0) return undefined;
  const normalized: DocumentChangeOp[] = [];
  for (const op of ops) {
    if (!isRecord(op) || typeof op.tool !== "string" || op.tool.length === 0 || !isRecord(op.input)) {
      throw validationError("INVALID_INPUT: each op must have a tool name and an input object");
    }
    normalized.push({ tool: op.tool, input: op.input });
  }
  if (utf8Encoder.encode(JSON.stringify(normalized)).byteLength > MAX_EVENT_OPS_BYTES) {
    return undefined;
  }
  return normalized;
}

function allocateDocumentFilePath(
  directory: string,
  suffix: string,
  untitled: string,
  name: string,
  takenFileNamesLower: ReadonlySet<string>,
  recordedPathsLower: ReadonlySet<string>
): string {
  const stem = scriptFileStem(name, untitled);
  for (let n = 1; n <= MAX_FILE_SUFFIX; n += 1) {
    const fileName = `${n === 1 ? stem : `${stem}-${n}`}${suffix}`;
    const candidate = `${directory}/${fileName}`;
    if (!safeRelativeKeyPath(candidate)) {
      throw validationError(`the file name ${candidate} is not valid`, { field: "file_path" });
    }
    if (takenFileNamesLower.has(fileName.toLowerCase())) continue;
    if (recordedPathsLower.has(candidate.toLowerCase())) continue;
    return candidate;
  }
  throw Object.assign(new Error(`No free file name for "${stem}${suffix}"`), {
    code: "conflict",
    details: { field: "file_path" }
  });
}

function projectFolderPathOf(proj: Row): string {
  if (isRecord(proj.folder)) {
    const rawPath = typeof proj.folder.path === "string" ? proj.folder.path : "";
    if (!rawPath || !isAbsoluteFolderPath(rawPath)) {
      return "";
    }
    if (proj.folder.is_accessible !== true) {
      throw unavailableFolderError(`the folder of the project is not available: ${rawPath}`);
    }
    return rawPath;
  }
  const workspaceId = text(proj, "workspace_id");
  if (workspaceId) {
    throw unavailableFolderError("the folder of the project is not available: workspace row missing");
  }
  return "";
}

async function buildReplaceRefsOp(
  refKind: RefDocumentKind,
  documentId: string,
  contentForRefs: unknown,
  contentText: string,
  writtenAt: string
): Promise<Row> {
  const contentHash = await sha256Hex(utf8Encoder.encode(contentText));
  const refs = refsOf(refKind, contentForRefs);
  return {
    replaceRefs: refKind,
    documentId,
    versionId: `current:${contentHash}`,
    contentHash,
    writtenAt,
    refs,
    scopes: ["viewer", "editor"]
  };
}

// ── Generic 3-way merge for JSON document trees ──────────────────────────────

function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameJsonValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!sameJsonValue(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function indexById(arr: readonly unknown[]): {
  valid: boolean;
  order: string[];
  byId: Map<string, Record<string, unknown>>;
} {
  const order: string[] = [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of arr) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0 || byId.has(item.id)) {
      return { valid: false, order: [], byId: new Map() };
    }
    order.push(item.id);
    byId.set(item.id, item);
  }
  return { valid: true, order, byId };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function mergeIdArray(
  baseArr: readonly unknown[],
  diskArr: readonly unknown[],
  incomingArr: readonly unknown[],
  path: string,
  idArrayKeys: ReadonlySet<string>,
  conflicts: string[]
): unknown[] {
  const base = indexById(baseArr);
  const disk = indexById(diskArr);
  const incoming = indexById(incomingArr);
  if (!base.valid || !disk.valid || !incoming.valid) {
    conflicts.push(path);
    return [];
  }
  const baseShared = base.order.filter((id) => disk.byId.has(id) && incoming.byId.has(id));
  const diskShared = disk.order.filter((id) => base.byId.has(id) && incoming.byId.has(id));
  const incomingShared = incoming.order.filter((id) => base.byId.has(id) && disk.byId.has(id));
  const diskReordered = !sameStringList(diskShared, baseShared);
  const incomingReordered = !sameStringList(incomingShared, baseShared);
  if (diskReordered && incomingReordered && !sameStringList(diskShared, incomingShared)) {
    conflicts.push(`${path}.order`);
    return [];
  }

  const keptIds = new Set<string>();
  const mergedItems = new Map<string, Record<string, unknown>>();
  for (const id of base.order) {
    const b = base.byId.get(id)!;
    const d = disk.byId.get(id);
    const i = incoming.byId.get(id);
    if (!d && !i) continue;
    if (!d && i) {
      if (!sameJsonValue(i, b)) conflicts.push(`${path}[${id}]`);
      continue;
    }
    if (d && !i) {
      if (!sameJsonValue(d, b)) conflicts.push(`${path}[${id}]`);
      continue;
    }
    keptIds.add(id);
    if (sameJsonValue(d, i) || sameJsonValue(d, b)) {
      mergedItems.set(id, i!);
    } else if (sameJsonValue(i, b)) {
      mergedItems.set(id, d!);
    } else {
      mergedItems.set(id, mergeObjectTrees(b, d!, i!, `${path}[${id}]`, idArrayKeys, conflicts));
    }
  }
  for (const id of incoming.order) {
    if (base.byId.has(id)) continue;
    const d = disk.byId.get(id);
    const i = incoming.byId.get(id)!;
    if (d && !sameJsonValue(d, i)) {
      conflicts.push(`${path}[${id}]`);
      continue;
    }
    keptIds.add(id);
    mergedItems.set(id, i);
  }
  for (const id of disk.order) {
    if (base.byId.has(id) || incoming.byId.has(id)) continue;
    keptIds.add(id);
    mergedItems.set(id, disk.byId.get(id)!);
  }

  const out: Record<string, unknown>[] = [];
  const emitted = new Set<string>();
  const primary = diskReordered ? disk.order : incoming.order;
  const secondary = diskReordered ? incoming.order : disk.order;
  for (const id of primary) {
    if (keptIds.has(id) && !emitted.has(id)) {
      emitted.add(id);
      out.push(mergedItems.get(id)!);
    }
  }
  for (const id of secondary) {
    if (keptIds.has(id) && !emitted.has(id)) {
      emitted.add(id);
      out.push(mergedItems.get(id)!);
    }
  }
  return out;
}

function mergeObjectTrees(
  base: Record<string, unknown>,
  disk: Record<string, unknown>,
  incoming: Record<string, unknown>,
  path: string,
  idArrayKeys: ReadonlySet<string>,
  conflicts: string[]
): Record<string, unknown> {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const obj of [incoming, disk, base]) {
    for (const k of Object.keys(obj)) {
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const b = base[k];
    const d = disk[k];
    const i = incoming[k];
    if (sameJsonValue(d, i)) {
      if (i !== undefined) out[k] = i;
    } else if (sameJsonValue(d, b)) {
      if (i !== undefined) out[k] = i;
    } else if (sameJsonValue(i, b)) {
      if (d !== undefined) out[k] = d;
    } else {
      const childPath = path ? `${path}.${k}` : k;
      if (isRecord(d) && isRecord(i) && (b === undefined || isRecord(b))) {
        out[k] = mergeObjectTrees(isRecord(b) ? b : {}, d, i, childPath, idArrayKeys, conflicts);
      } else if (
        idArrayKeys.has(k) &&
        Array.isArray(d) &&
        Array.isArray(i) &&
        (b === undefined || Array.isArray(b))
      ) {
        out[k] = mergeIdArray(Array.isArray(b) ? b : [], d, i, childPath, idArrayKeys, conflicts);
      } else {
        conflicts.push(childPath);
      }
    }
  }
  return out;
}

function mergeField3Way<T>(
  baseVal: T,
  diskVal: T | undefined,
  incomingVal: T | undefined,
  field: string,
  conflicts: string[]
): T {
  const diskChanged = diskVal !== undefined && !sameJsonValue(diskVal, baseVal);
  const incomingChanged = incomingVal !== undefined && !sameJsonValue(incomingVal, baseVal);
  if (diskChanged && incomingChanged && !sameJsonValue(diskVal, incomingVal)) {
    conflicts.push(field);
    return baseVal;
  }
  if (incomingChanged && incomingVal !== undefined) return incomingVal;
  if (diskChanged && diskVal !== undefined) return diskVal;
  return incomingVal !== undefined ? incomingVal : baseVal;
}

function mergeDocuments(
  base: Record<string, unknown>,
  disk: Record<string, unknown>,
  incoming: Record<string, unknown> | undefined,
  idArrayKeys: ReadonlySet<string>,
  rootPath = "document"
): { ok: true; document: Record<string, unknown> } | { ok: false; conflicts: string[] } {
  if (sameJsonValue(disk, base)) {
    return { ok: true, document: incoming ?? disk };
  }
  if (incoming === undefined || sameJsonValue(incoming, base)) {
    return { ok: true, document: disk };
  }
  if (sameJsonValue(disk, incoming)) {
    return { ok: true, document: incoming };
  }
  const conflicts: string[] = [];
  const merged = mergeObjectTrees(base, disk, incoming, rootPath, idArrayKeys, conflicts);
  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }
  return { ok: true, document: merged };
}

function parseEnvelopeHeader(
  fileText: string,
  expectedFormat: string,
  expectedId: string,
  label: string
): { ok: true; envelope: Row } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    return { ok: false, error: `The ${label} file on disk is not valid JSON` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: `The ${label} file on disk is not a JSON object` };
  }
  if (parsed.format !== expectedFormat) {
    return { ok: false, error: `The ${label} file's "format" must be "${expectedFormat}"` };
  }
  if (parsed.version !== 1) {
    return { ok: false, error: `The ${label} file's "version" must be 1` };
  }
  if (parsed.id !== undefined && parsed.id !== null) {
    if (typeof parsed.id !== "string" || !DOCUMENT_ID_PATTERN.test(parsed.id)) {
      return { ok: false, error: `The ${label} file's "id" is invalid` };
    }
    if (expectedId && parsed.id !== expectedId) {
      return { ok: false, error: `The ${label} file on disk belongs to another ${label} (${parsed.id})` };
    }
  }
  return { ok: true, envelope: parsed };
}

// ── Timeline-specific helpers ────────────────────────────────────────────────

function mergedTimelineDocument(
  stored: Record<string, unknown>,
  sent: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const key of TIMELINE_MERGE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(sent, key) && (sent[key] !== null || key === "camera2d")) {
      merged[key] = sent[key];
    } else if (Object.prototype.hasOwnProperty.call(stored, key)) {
      merged[key] = stored[key];
    }
  }
  if (Object.prototype.hasOwnProperty.call(stored, "templateId")) merged.templateId = stored.templateId;
  if (Object.prototype.hasOwnProperty.call(stored, "source")) merged.source = stored.source;
  return merged;
}

function timelineDurationMs(document: Record<string, unknown>): number {
  const clips = document.clips;
  if (!Array.isArray(clips)) return 0;
  let end = 0;
  for (const clip of clips) {
    if (!isRecord(clip)) continue;
    const startMs = typeof clip.startMs === "number" && Number.isFinite(clip.startMs) ? clip.startMs : 0;
    const durMs = typeof clip.durationMs === "number" && Number.isFinite(clip.durationMs) ? clip.durationMs : 0;
    end = Math.max(end, startMs + durMs);
  }
  return Math.round(end);
}

// ── Response builders ────────────────────────────────────────────────────────

function scriptResponseFromRow(row: Row, ownerId: string): PersistedRecordLike {
  const parsedDoc = parseJsonObject(row.document) ?? {};
  const document: Record<string, unknown> = {
    ...parsedDoc,
    cast: Array.isArray(parsedDoc.cast) ? parsedDoc.cast : [],
    sections: Array.isArray(parsedDoc.sections) ? parsedDoc.sections : []
  };
  const out: Record<string, unknown> = {
    id: text(row, "id"),
    projectId: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    document,
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at")
  };
  const timelineId = textOrNull(row, "timeline_id");
  if (timelineId) out.timelineId = timelineId;
  const storyboardId = textOrNull(row, "storyboard_id");
  if (storyboardId) out.storyboardId = storyboardId;
  return trusted<PersistedRecordLike>(out);
}

function storyboardResponseFromRow(row: Row, ownerId: string): PersistedRecordLike {
  const parsedDoc = parseJsonObject(row.document) ?? {};
  const document: Record<string, unknown> = {
    ...parsedDoc,
    entityIds: Array.isArray(parsedDoc.entityIds) ? parsedDoc.entityIds : [],
    look_preset_ids: Array.isArray(parsedDoc.look_preset_ids) ? parsedDoc.look_preset_ids : []
  };
  const out: Record<string, unknown> = {
    id: text(row, "id"),
    projectId: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    document,
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at")
  };
  const timelineId = textOrNull(row, "timeline_id");
  if (timelineId) out.timelineId = timelineId;
  return trusted<PersistedRecordLike>(out);
}

function timelineResponseFromRow(row: Row, ownerId: string): PersistedRecordLike {
  const parsedDoc = parseJsonObject(row.document) ?? {};
  const out: Record<string, unknown> = {
    id: text(row, "id"),
    projectId: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    fps: integer(row, "fps"),
    width: integer(row, "width"),
    height: integer(row, "height"),
    durationMs: integer(row, "duration_ms"),
    schemaVersion: integer(row, "schema_version") || DOCUMENT_SCHEMA_VERSION,
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    tracks: Array.isArray(parsedDoc.tracks) ? parsedDoc.tracks : [],
    clips: Array.isArray(parsedDoc.clips) ? parsedDoc.clips : [],
    markers: Array.isArray(parsedDoc.markers) ? parsedDoc.markers : [],
    ...parsedDoc
  };
  return trusted<PersistedRecordLike>(out);
}

function imageDocumentResponseFromRow(row: Row, ownerId: string): PersistedRecordLike {
  const parsedDoc = parseJsonObject(row.document) ?? {};
  const out: Record<string, unknown> = {
    id: text(row, "id"),
    projectId: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    width: integer(row, "width"),
    height: integer(row, "height"),
    backgroundColor: text(row, "background_color") || "#ffffff",
    document: parsedDoc,
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at")
  };
  const thumb = textOrNull(row, "thumbnail_asset_id");
  if (thumb !== null) out.thumbnailAssetId = thumb;
  return trusted<PersistedRecordLike>(out);
}

function jsScriptResponseFromRow(row: Row, ownerId: string): PersistedRecordLike {
  const parsedDoc = parseJsonObject(row.document) ?? {};
  return trusted<PersistedRecordLike>({
    id: text(row, "id"),
    projectId: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    document: parsedDoc,
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at")
  });
}

function applicationResponseFromRow(row: Row, ownerId: string): PersistedRecordLike {
  const parsedDoc = parseJsonObject(row.document) ?? {};
  return trusted<PersistedRecordLike>({
    id: text(row, "id"),
    projectId: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    description: text(row, "description"),
    document: parsedDoc,
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at")
  });
}

function workflowRowFromWritten(row: Row, ownerId: string): WorkflowRow {
  const tags = parseJsonArray(row.tags) ?? [];
  const graph = parseJsonObject(row.graph) ?? { nodes: [], edges: [] };
  const settings = row.settings === null || row.settings === undefined ? null : (parseJsonObject(row.settings) ?? null);
  const appDoc = row.app_doc === null || row.app_doc === undefined ? null : (parseJsonObject(row.app_doc) ?? null);
  return trusted<WorkflowRow>({
    ...row,
    id: text(row, "id"),
    project_id: answeredProject(ownerId, text(row, "project_id")),
    name: text(row, "name"),
    description: text(row, "description"),
    tags,
    graph,
    settings,
    app_doc: appDoc,
    receive_clipboard:
      row.receive_clipboard === null || row.receive_clipboard === undefined
        ? null
        : Boolean(row.receive_clipboard)
  });
}

// ── Document writer factory ──────────────────────────────────────────────────

export interface GenericDocumentWriters {
  canUseGenericWrite: () => boolean;
  createScript: (args: Record<string, unknown>) => Promise<PersistedRecordLike>;
  updateScript: (args: Record<string, unknown>) => Promise<PersistedRecordLike | null>;
  deleteScript: (args: { id: string }) => Promise<boolean>;
  createStoryboard: (args: Record<string, unknown>) => Promise<PersistedRecordLike>;
  updateStoryboard: (args: Record<string, unknown>) => Promise<PersistedRecordLike | null>;
  deleteStoryboard: (args: { id: string }) => Promise<boolean>;
  createTimelineSequence: (args: { sequence: unknown }) => Promise<PersistedRecordLike>;
  updateTimelineSequence: (args: {
    id: string;
    sequence: unknown;
    baseUpdatedAt?: string;
  }) => Promise<PersistedRecordLike | null>;
  deleteTimelineSequence: (args: { id: string }) => Promise<boolean>;
  saveTimelineDocument: (args: {
    id: string;
    baseUpdatedAt: string;
    document: TimelineDocument | Record<string, unknown>;
    ops?: readonly DocumentChangeOp[];
  }) => Promise<TimelineSaveResult>;
  createWorkflow: (args: { projectId?: string | null; input: WorkflowCreate }) => Promise<WorkflowRow>;
  updateWorkflow: (args: { id: string; patch: WorkflowPatch }) => Promise<WorkflowRow | null>;
  deleteWorkflow: (args: { id: string }) => Promise<boolean>;
  createImageDocument: (args: Record<string, unknown>) => Promise<PersistedRecordLike>;
  updateImageDocument: (args: Record<string, unknown>) => Promise<PersistedRecordLike | null>;
  deleteImageDocument: (args: { id: string }) => Promise<boolean>;
  createJsScript: (args: Record<string, unknown>) => Promise<PersistedRecordLike>;
  updateJsScript: (args: Record<string, unknown>) => Promise<PersistedRecordLike | null>;
  deleteJsScript: (args: { id: string }) => Promise<boolean>;
  createApplication: (args: Record<string, unknown>) => Promise<PersistedRecordLike>;
  updateApplication: (args: Record<string, unknown>) => Promise<PersistedRecordLike | null>;
  deleteApplication: (args: { id: string }) => Promise<boolean>;
}

export function createDocumentWriters(ctx: DocumentWriterContext): GenericDocumentWriters {
  const { call, ownerId, newId, now, files, sketchFile, writerInstance, supports, pageOf, loadLegacy, saveLegacy, workflowRow } = ctx;

  const canUseGenericWrite = (): boolean =>
    supports(STORE_GENERIC_CAPABILITY) && supports(ROWS_REPLACE_REFS_CAPABILITY);
  const activeSketchCodec = (): SketchFileCodec | undefined =>
    sketchFile ?? (!supports("documents.core.v1") ? defaultSketchOraCodec : undefined);

  const discardQuietly = async (handle: string): Promise<void> => {
    try {
      await call("assets.discard", { handle });
    } catch {
      // Swept on connection close.
    }
  };

  const resolveProjectFolderPath = async (targetProjectId: string): Promise<string> => {
    const projReply = await call("rows.get", { kind: "project", id: targetProjectId });
    let proj: Row | null;
    if (projReply.payload === null || projReply.payload === undefined) {
      proj = null;
    } else if (isRecord(projReply.payload)) {
      proj = projReply.payload;
    } else {
      throw Object.assign(new Error("rows.get project reply is not a JSON object"), { code: "corrupt" });
    }
    if (!proj && targetProjectId === `personal:${ownerId}`) {
      const page = pageOf(await call("rows.list", { kind: "project" }));
      proj = page.rows.find((entry) => text(entry, "kind") === "personal") ?? null;
    }
    if (!proj) return "";
    return projectFolderPathOf(proj);
  };

  const listProjectDocumentPathsLower = async (
    kind: string,
    targetProjectId: string,
    excludeId: string
  ): Promise<Set<string>> => {
    const recorded = new Set<string>();
    let cursor: string | null = null;
    do {
      const params: Row = {
        kind,
        where: [],
        columns: ["id", "project_id", "file_path"],
        limit: 1000
      };
      if (cursor) params.cursor = cursor;
      const page = pageOf(await call("rows.list", params));
      for (const entry of page.rows) {
        if (text(entry, "id") === excludeId) continue;
        if (answeredProject(ownerId, text(entry, "project_id")) !== targetProjectId) continue;
        const fp = text(entry, "file_path");
        if (fp) recorded.add(fp.toLowerCase());
      }
      cursor = page.next;
    } while (cursor);
    return recorded;
  };

  const resolveTargetFile = async (
    kind: string,
    directory: string,
    suffix: string,
    untitled: string,
    projectId: string,
    id: string,
    effectiveName: string,
    currentRow: Row
  ): Promise<{ folderPath: string; targetFilePath: string; targetRelParts: string[] | null; expectedFileHash: string | null }> => {
    const existingFilePath = text(currentRow, "file_path");
    const existingFileHash = text(currentRow, "file_hash");
    const existingRelParts = safeRelativeKeyPath(existingFilePath);

    let targetFilePath = existingRelParts ? existingFilePath : "";
    let targetRelParts = existingRelParts;
    let expectedFileHash: string | null = existingRelParts && existingFileHash ? existingFileHash : null;

    const folderPath = await resolveProjectFolderPath(projectId);
    if (folderPath && !targetRelParts) {
      const recordedPathsLower = await listProjectDocumentPathsLower(kind, projectId, id);
      const takenFileNamesLower = new Set<string>();
      if (files?.listDir) {
        const dirEntries = await files.listDir(joinFolderPath(folderPath, [directory]));
        for (const entryName of dirEntries) {
          takenFileNamesLower.add(entryName.toLowerCase());
        }
      }
      targetFilePath = allocateDocumentFilePath(
        directory,
        suffix,
        untitled,
        effectiveName,
        takenFileNamesLower,
        recordedPathsLower
      );
      targetRelParts = safeRelativeKeyPath(targetFilePath);
      expectedFileHash = null;
    }
    return { folderPath, targetFilePath, targetRelParts, expectedFileHash };
  };

  const stageFileBytes = async (
    projectId: string,
    stageName: string,
    contentType: string,
    bytes: Uint8Array
  ): Promise<{ handle: string; hash: string }> => {
    if (!files) throw new Error("host files are required to stage project files");
    const stageResult = resultOf(
      await call("assets.stage", { projectId, name: stageName, contentType })
    );
    const handle = text(stageResult, "handle");
    const stagePath = text(stageResult, "path");
    if (!handle || !stagePath) {
      throw new Error("assets.stage answered no handle and staging file");
    }
    try {
      await files.writeStream(stagePath, singleChunk(bytes));
      const hash = await sha256Hex(bytes);
      return { handle, hash };
    } catch (error) {
      await discardQuietly(handle);
      throw error;
    }
  };

  const loadGenericRowById = async (
    kind: string,
    id: string,
    columns: readonly string[]
  ): Promise<Row | null> => {
    const directReply = await orNull(call("rows.get", { kind, id, columns: [...columns] }));
    const directRaw = directReply ? payloadRow(directReply) : null;
    const direct =
      kind === "workflow" && directRaw && isRecord(directRaw.workflow) ? directRaw.workflow : directRaw;
    if (direct) return direct;
    if (/^[0-9a-f]{12}$/.test(id)) {
      const upper = id.slice(0, -1) + String.fromCharCode(id.charCodeAt(id.length - 1) + 1);
      const listed = pageOf(
        await call("rows.list", {
          kind,
          where: [
            { column: "id", op: ">", value: id },
            { column: "id", op: "<", value: upper }
          ],
          columns: [...columns],
          limit: 2
        })
      );
      if (listed.rows.length > 1) {
        throw Object.assign(new Error(`ambiguous 12-character ${kind} id prefix`), { code: "conflict" });
      }
      if (listed.rows.length === 1) {
        const matched = listed.rows[0]!;
        return kind === "workflow" && isRecord(matched.workflow) ? matched.workflow : matched;
      }
    }
    return null;
  };

  // ── 1. Script ──────────────────────────────────────────────────────────────

  const updateScriptLegacy = (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: _ops, ...body } = args;
    const base =
      typeof baseUpdatedAt === "string"
        ? baseUpdatedAt
        : typeof expectedUpdatedAt === "string"
          ? expectedUpdatedAt
          : undefined;
    return saveLegacy("script", String(id), base, body);
  };

  const updateScript = async (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    if (!canUseGenericWrite()) return updateScriptLegacy(args);

    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: _ops, ...body } = args;
    const base =
      typeof baseUpdatedAt === "string"
        ? baseUpdatedAt
        : typeof expectedUpdatedAt === "string"
          ? expectedUpdatedAt
          : undefined;
    const candidate: Record<string, unknown> = { id: typeof id === "string" ? id : String(id ?? ""), ...body };
    if (base !== undefined) candidate.baseUpdatedAt = base;
    const parsed = scriptUpdateInput.safeParse(candidate);
    if (!parsed.success) throw formatValidationIssues(parsed.error.issues);
    const validated = parsed.data;

    const currentRow = await loadGenericRowById("script", validated.id, [
      "id",
      "project_id",
      "name",
      "document",
      "file_path",
      "file_hash",
      "updated_at"
    ]);
    if (!currentRow) return null;
    const scriptId = text(currentRow, "id") || validated.id;

    const projectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue = validated.baseUpdatedAt ?? storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseDoc = parseJsonObject(currentRow.document);
    let workingDoc: Record<string, unknown> | null =
      validated.document !== undefined ? validated.document : baseDoc;

    const baseSetFields: Row = { updated_at: nextIso };
    if (validated.name !== undefined) baseSetFields.name = validated.name;
    if (validated.document !== undefined) baseSetFields.document = JSON.stringify(validated.document);
    if (validated.timelineId !== undefined) baseSetFields.timeline_id = validated.timelineId;
    if (validated.storyboardId !== undefined) baseSetFields.storyboard_id = validated.storyboardId;

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;

    if (files && storedUpdatedAt === expectedUpdatedAtValue && workingDoc) {
      const resolved = await resolveTargetFile(
        "script",
        "Scripts",
        ".script.json",
        "Untitled script",
        projectId,
        scriptId,
        validated.name ?? text(currentRow, "name"),
        currentRow
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;
    }

    const mutationId = validated.mutationId ?? newId();
    const shouldPublishFile = Boolean(files && folderPath && targetRelParts && workingDoc);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      const writeDocument = Boolean(workingDoc && (validated.document !== undefined || attempt > 0));
      if (writeDocument && workingDoc) {
        setFields.document = JSON.stringify(workingDoc);
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && targetRelParts && workingDoc) {
        const fileText = `${JSON.stringify({ format: "nodetool.script", version: 1, id: scriptId, document: workingDoc }, null, 2)}\n`;
        const staged = await stageFileBytes(
          projectId,
          targetRelParts[targetRelParts.length - 1] || "script.json",
          "application/json",
          utf8Encoder.encode(fileText)
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }

      const ops: Row[] = [
        { patch: "script", id: scriptId, expect: { updated_at: expectedUpdatedAtValue }, set: setFields }
      ];
      if (workingDoc && (writeDocument || shouldPublishFile)) {
        const docText = typeof setFields.document === "string" ? setFields.document : JSON.stringify(workingDoc);
        ops.push(await buildReplaceRefsOp("script", scriptId, workingDoc, docText, nextIso));
      }

      const writeBody: Row = {
        mutationId,
        ops,
        events: [
          {
            kind: "script",
            id: scriptId,
            projectId,
            change: "updated",
            revision: { updatedAt: nextIso }
          }
        ]
      };
      if (validated.editingInstance) writeBody.writerId = validated.editingInstance;
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        if (!writtenRow) return loadLegacy("script", scriptId);
        return scriptResponseFromRow(writtenRow, ownerId);
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "missing_capability") {
          return updateScriptLegacy({ ...args, id: scriptId });
        }
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || !shouldPublishFile || !files) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The script file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          expectedFileHash = null;
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed script file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await sha256Hex(diskBytes);
        let diskText: string;
        try {
          diskText = utf8Decoder.decode(diskBytes);
        } catch {
          throw fileChangedConflictError("The script file on disk is not valid UTF-8", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const parsedDisk = parseAndValidateScriptProjectFile(diskText, scriptId);
        if (!parsedDisk.ok) {
          throw fileChangedConflictError(parsedDisk.error, { path: diskPath, actualHash: observedHash });
        }
        const merged = mergeScriptDocuments(
          baseDoc ?? { cast: [], sections: [] },
          parsedDisk.document,
          validated.document
        );
        if (!merged.ok) {
          throw fileChangedConflictError(
            `Script edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
          );
        }
        workingDoc = merged.document;
        expectedFileHash = observedHash;
      }
    }
    throw fileChangedConflictError("The script file on disk changed during save", { path: publishPath });
  };

  // ── 2. Storyboard ──────────────────────────────────────────────────────────

  const updateStoryboardLegacy = (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: _ops, ...body } = args;
    const base =
      typeof baseUpdatedAt === "string"
        ? baseUpdatedAt
        : typeof expectedUpdatedAt === "string"
          ? expectedUpdatedAt
          : undefined;
    return saveLegacy("storyboard", String(id), base, body);
  };

  const updateStoryboard = async (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    if (!canUseGenericWrite()) return updateStoryboardLegacy(args);

    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: rawOps, ...body } = args;
    const eventOps = validateEventOps(rawOps);
    const base =
      typeof baseUpdatedAt === "string"
        ? baseUpdatedAt
        : typeof expectedUpdatedAt === "string"
          ? expectedUpdatedAt
          : undefined;
    const candidate: Record<string, unknown> = { id: typeof id === "string" ? id : String(id ?? ""), ...body };
    if (base !== undefined) candidate.baseUpdatedAt = base;
    const parsed = storyboardUpdateInput.safeParse(candidate);
    if (!parsed.success) throw formatValidationIssues(parsed.error.issues);
    const validated = parsed.data;

    const currentRow = await loadGenericRowById("storyboard", validated.id, [
      "id",
      "project_id",
      "name",
      "document",
      "timeline_id",
      "file_path",
      "file_hash",
      "updated_at"
    ]);
    if (!currentRow) return null;
    const storyboardId = text(currentRow, "id") || validated.id;

    const projectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue = validated.baseUpdatedAt ?? storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseDoc = parseJsonObject(currentRow.document);
    let workingDoc: Record<string, unknown> | null =
      validated.document !== undefined ? validated.document : baseDoc;

    const baseSetFields: Row = { updated_at: nextIso };
    if (validated.name !== undefined) baseSetFields.name = validated.name;
    if (validated.document !== undefined) baseSetFields.document = JSON.stringify(validated.document);
    if (validated.timelineId !== undefined) baseSetFields.timeline_id = validated.timelineId;

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;

    if (files && storedUpdatedAt === expectedUpdatedAtValue && workingDoc) {
      const resolved = await resolveTargetFile(
        "storyboard",
        "Storyboards",
        ".storyboard.json",
        "Untitled storyboard",
        projectId,
        storyboardId,
        validated.name ?? text(currentRow, "name"),
        currentRow
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;
    }

    const mutationId = validated.mutationId ?? newId();
    const shouldPublishFile = Boolean(files && folderPath && targetRelParts && workingDoc);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      const writeDocument = Boolean(workingDoc && (validated.document !== undefined || attempt > 0));
      if (writeDocument && workingDoc) {
        setFields.document = JSON.stringify(workingDoc);
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && targetRelParts && workingDoc) {
        const fileText = `${JSON.stringify({ format: "nodetool.storyboard", version: 1, id: storyboardId, document: workingDoc }, null, 2)}\n`;
        const staged = await stageFileBytes(
          projectId,
          targetRelParts[targetRelParts.length - 1] || "storyboard.json",
          "application/json",
          utf8Encoder.encode(fileText)
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }

      const ops: Row[] = [
        { patch: "storyboard", id: storyboardId, expect: { updated_at: expectedUpdatedAtValue }, set: setFields }
      ];
      if (workingDoc && (writeDocument || shouldPublishFile)) {
        const docText = typeof setFields.document === "string" ? setFields.document : JSON.stringify(workingDoc);
        ops.push(await buildReplaceRefsOp("storyboard", storyboardId, workingDoc, docText, nextIso));
      }

      const event: Row = {
        kind: "storyboard",
        id: storyboardId,
        projectId,
        change: "updated",
        revision: { updatedAt: nextIso }
      };
      if (eventOps) event.ops = eventOps;
      const writeBody: Row = { mutationId, ops, events: [event] };
      if (validated.editingInstance) writeBody.writerId = validated.editingInstance;
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        if (!writtenRow) return loadLegacy("storyboard", storyboardId);
        return storyboardResponseFromRow(writtenRow, ownerId);
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "missing_capability") {
          return updateStoryboardLegacy({ ...args, id: storyboardId });
        }
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || !shouldPublishFile || !files) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The storyboard file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          expectedFileHash = null;
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed storyboard file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await sha256Hex(diskBytes);
        let diskText: string;
        try {
          diskText = utf8Decoder.decode(diskBytes);
        } catch {
          throw fileChangedConflictError("The storyboard file on disk is not valid UTF-8", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const env = parseEnvelopeHeader(diskText, "nodetool.storyboard", storyboardId, "storyboard");
        if (!env.ok) {
          throw fileChangedConflictError(env.error, { path: diskPath, actualHash: observedHash });
        }
        const checkedDisk = storyboardDocument.safeParse(env.envelope.document);
        if (!checkedDisk.success) {
          throw fileChangedConflictError("The storyboard document on disk failed schema validation", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const merged = mergeDocuments(
          baseDoc ?? {},
          checkedDisk.data,
          validated.document,
          STORYBOARD_ID_ARRAY_KEYS
        );
        if (!merged.ok) {
          throw fileChangedConflictError(
            `Storyboard edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
          );
        }
        const rechecked = storyboardDocument.safeParse(merged.document);
        if (!rechecked.success) {
          throw fileChangedConflictError("Merged storyboard document failed schema validation", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        workingDoc = rechecked.data;
        expectedFileHash = observedHash;
      }
    }
    throw fileChangedConflictError("The storyboard file on disk changed during save", { path: publishPath });
  };

  // ── 3. Timeline (shared by updateTimelineSequence & saveTimelineDocument) ──

  const saveTimelineCore = async (
    id: string,
    rawBody: Record<string, unknown>,
    baseUpdatedAt: string | undefined,
    opsInput: readonly unknown[] | undefined,
    onResolvedId?: (fullId: string) => void
  ): Promise<{ row: Row; updatedAt: string } | null> => {
    const eventOps = validateEventOps(opsInput);
    const { ops: _rawOps, ...bodyWithoutOps } = rawBody;
    const candidate: Record<string, unknown> = { id, ...bodyWithoutOps };
    if (baseUpdatedAt !== undefined) candidate.baseUpdatedAt = baseUpdatedAt;
    const parsed = timelineUpdateInput.safeParse(candidate);
    if (!parsed.success) throw formatValidationIssues(parsed.error.issues);
    const validated: Record<string, unknown> = parsed.data;

    const currentRow = await loadGenericRowById("timeline", id, [
      "id",
      "project_id",
      "name",
      "fps",
      "width",
      "height",
      "duration_ms",
      "document",
      "file_path",
      "file_hash",
      "last_writer_instance",
      "schema_version",
      "updated_at",
      "created_at"
    ]);
    if (!currentRow) return null;
    id = text(currentRow, "id") || id;
    onResolvedId?.(id);

    const projectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue =
      typeof validated.baseUpdatedAt === "string" ? validated.baseUpdatedAt : storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseDoc = parseJsonObject(currentRow.document) ?? {};
    const sentDoc = isRecord(validated.document) ? validated.document : undefined;
    const initialMergedDoc = sentDoc ? mergedTimelineDocument(baseDoc, sentDoc) : baseDoc;
    let workingDoc: Record<string, unknown> = initialMergedDoc;

    const baseFps = integer(currentRow, "fps") || 30;
    const baseWidth = integer(currentRow, "width") || 1920;
    const baseHeight = integer(currentRow, "height") || 1080;
    let fps = typeof validated.fps === "number" ? validated.fps : baseFps;
    let width = typeof validated.width === "number" ? validated.width : baseWidth;
    let height = typeof validated.height === "number" ? validated.height : baseHeight;
    const explicitDurationMs = typeof validated.durationMs === "number" ? validated.durationMs : undefined;
    let durationMs =
      explicitDurationMs ?? (sentDoc ? timelineDurationMs(workingDoc) : integer(currentRow, "duration_ms"));

    const baseSetFields: Row = { updated_at: nextIso };
    if (typeof validated.name === "string") baseSetFields.name = validated.name;
    if (typeof validated.fps === "number") baseSetFields.fps = validated.fps;
    if (typeof validated.width === "number") baseSetFields.width = validated.width;
    if (typeof validated.height === "number") baseSetFields.height = validated.height;
    if (explicitDurationMs !== undefined) baseSetFields.duration_ms = explicitDurationMs;

    const writerId =
      typeof validated.editingInstance === "string"
        ? validated.editingInstance
        : (writerInstance ?? "");
    let schemaVersion = integer(currentRow, "schema_version") || DOCUMENT_SCHEMA_VERSION;
    let keepPreviousMode: "other_writer" | "auto" | null = null;
    if (sentDoc) {
      schemaVersion = acceptedSchemaVersion("timeline", currentRow.schema_version, validated.schemaVersion);
      baseSetFields.schema_version = schemaVersion;
      const storedWriter = textOrNull(currentRow, "last_writer_instance");
      if (writerId) {
        baseSetFields.last_writer_instance = writerId;
        keepPreviousMode = storedWriter && storedWriter !== writerId ? "other_writer" : "auto";
      } else {
        keepPreviousMode = "auto";
      }
    }

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;

    if (files && storedUpdatedAt === expectedUpdatedAtValue) {
      const resolved = await resolveTargetFile(
        "timeline",
        "Timelines",
        ".timeline.json",
        "Untitled timeline",
        projectId,
        id,
        typeof validated.name === "string" ? validated.name : text(currentRow, "name"),
        currentRow
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;
    }

    const mutationId = typeof validated.mutationId === "string" ? validated.mutationId : newId();
    const shouldPublishFile = Boolean(files && folderPath && targetRelParts);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      const writeDocument = Boolean(sentDoc || attempt > 0);
      if (writeDocument) {
        setFields.document = JSON.stringify(workingDoc);
        if (explicitDurationMs === undefined || attempt > 0) {
          durationMs = timelineDurationMs(workingDoc);
          setFields.duration_ms = durationMs;
        }
        if (attempt > 0) {
          setFields.fps = fps;
          setFields.width = width;
          setFields.height = height;
        }
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && targetRelParts) {
        const fileObj = {
          format: "nodetool.timeline",
          version: 1,
          id,
          fps,
          width,
          height,
          duration_ms: durationMs,
          document: workingDoc
        };
        const fileText = `${JSON.stringify(fileObj, null, 2)}\n`;
        const staged = await stageFileBytes(
          projectId,
          targetRelParts[targetRelParts.length - 1] || "timeline.json",
          "application/json",
          utf8Encoder.encode(fileText)
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }

      const patchOp: Row = {
        patch: "timeline",
        id,
        expect: { updated_at: expectedUpdatedAtValue },
        set: setFields
      };
      if (keepPreviousMode) {
        patchOp.keepPrevious = keepPreviousMode;
      }

      const ops: Row[] = [patchOp];
      if (writeDocument || shouldPublishFile) {
        const docText = typeof setFields.document === "string" ? setFields.document : JSON.stringify(workingDoc);
        ops.push(await buildReplaceRefsOp("timeline", id, workingDoc, docText, nextIso));
      }

      const event: Row = {
        kind: "timeline",
        id,
        projectId,
        change: "updated",
        revision: { updatedAt: nextIso, schemaVersion }
      };
      if (eventOps) event.ops = eventOps;
      const writeBody: Row = { mutationId, ops, events: [event] };
      if (writerId) writeBody.writerId = writerId;
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        const finalRow = writtenRow ?? { ...currentRow, ...setFields, updated_at: nextIso };
        return { row: finalRow, updatedAt: text(finalRow, "updated_at") || nextIso };
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || !shouldPublishFile || !files) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The timeline file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          expectedFileHash = null;
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed timeline file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await sha256Hex(diskBytes);
        let diskText: string;
        try {
          diskText = utf8Decoder.decode(diskBytes);
        } catch {
          throw fileChangedConflictError("The timeline file on disk is not valid UTF-8", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const env = parseEnvelopeHeader(diskText, "nodetool.timeline", id, "timeline");
        if (!env.ok) {
          throw fileChangedConflictError(env.error, { path: diskPath, actualHash: observedHash });
        }
        const checkedDisk = timelineDocument.safeParse(env.envelope.document);
        if (!checkedDisk.success) {
          throw fileChangedConflictError("The timeline document on disk failed schema validation", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        for (const setting of ["fps", "width", "height"] as const) {
          const val = env.envelope[setting];
          if (val !== undefined && val !== null) {
            if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
              throw fileChangedConflictError(`"${setting}" on disk must be a positive number`, {
                path: diskPath,
                actualHash: observedHash
              });
            }
          }
        }
        const settingConflicts: string[] = [];
        const mergedFps = mergeField3Way(
          baseFps,
          typeof env.envelope.fps === "number" ? env.envelope.fps : undefined,
          typeof validated.fps === "number" ? validated.fps : undefined,
          "fps",
          settingConflicts
        );
        const mergedWidth = mergeField3Way(
          baseWidth,
          typeof env.envelope.width === "number" ? env.envelope.width : undefined,
          typeof validated.width === "number" ? validated.width : undefined,
          "width",
          settingConflicts
        );
        const mergedHeight = mergeField3Way(
          baseHeight,
          typeof env.envelope.height === "number" ? env.envelope.height : undefined,
          typeof validated.height === "number" ? validated.height : undefined,
          "height",
          settingConflicts
        );
        if (settingConflicts.length > 0) {
          throw fileChangedConflictError(
            `Timeline settings conflict with changes on disk (${settingConflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: settingConflicts }
          );
        }
        fps = mergedFps;
        width = mergedWidth;
        height = mergedHeight;

        const merged = mergeDocuments(
          baseDoc,
          checkedDisk.data,
          sentDoc ? initialMergedDoc : undefined,
          TIMELINE_ID_ARRAY_KEYS
        );
        if (!merged.ok) {
          throw fileChangedConflictError(
            `Timeline edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
          );
        }
        const rechecked = timelineDocument.safeParse(merged.document);
        if (!rechecked.success) {
          throw fileChangedConflictError("Merged timeline document failed schema validation", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        workingDoc = rechecked.data;
        expectedFileHash = observedHash;
      }
    }
    throw fileChangedConflictError("The timeline file on disk changed during save", { path: publishPath });
  };

  const updateTimelineSequence = async ({
    id,
    sequence,
    baseUpdatedAt
  }: {
    id: string;
    sequence: unknown;
    baseUpdatedAt?: string;
  }): Promise<PersistedRecordLike | null> => {
    const body = isRecord(sequence) ? sequence : {};
    if (!canUseGenericWrite()) {
      return saveLegacy("timeline", id, baseUpdatedAt, body);
    }
    let resolvedId = id;
    try {
      const saved = await saveTimelineCore(
        id,
        body,
        baseUpdatedAt,
        Array.isArray(body.ops) ? body.ops : undefined,
        (fullId) => {
          resolvedId = fullId;
        }
      );
      if (!saved) return null;
      return timelineResponseFromRow(saved.row, ownerId);
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return saveLegacy("timeline", resolvedId, baseUpdatedAt, body);
      }
      throw error;
    }
  };

  const saveTimelineDocument = async ({
    id,
    baseUpdatedAt,
    document,
    ops
  }: {
    id: string;
    baseUpdatedAt: string;
    document: TimelineDocument | Record<string, unknown>;
    ops?: readonly DocumentChangeOp[];
  }): Promise<TimelineSaveResult> => {
    let resolvedId = id;
    const fallbackLegacy = async (): Promise<TimelineSaveResult> => {
      const body = ops && ops.length > 0 ? { document, ops: [...ops] } : { document };
      try {
        let targetId = resolvedId;
        if (/^[0-9a-f]{12}$/.test(targetId)) {
          const foundReply = await orNull(call("rows.get", { kind: "timeline", id: targetId }));
          const found = foundReply ? payloadRow(foundReply) : null;
          if (!found) return refused("not_found");
          targetId = text(found, "id") || targetId;
        }
        const reply = await call(
          "documents.save",
          { kind: "timeline", id: targetId, mutationId: newId(), base: { updatedAt: baseUpdatedAt } },
          body
        );
        const revision = resultOf(reply).revision;
        const updatedAt = isRecord(revision) && typeof revision.updatedAt === "string" ? revision.updatedAt : "";
        return { ok: true, updatedAt };
      } catch (error) {
        const code = codeOf(error);
        if (code === "conflict" || code === "not_found") return refused(code);
        throw error;
      }
    };

    if (!canUseGenericWrite()) return fallbackLegacy();
    try {
      const saved = await saveTimelineCore(id, { document }, baseUpdatedAt, ops, (fullId) => {
        resolvedId = fullId;
      });
      if (!saved) return refused("not_found");
      return { ok: true, updatedAt: saved.updatedAt };
    } catch (error) {
      const code = codeOf(error);
      if (code === "missing_capability") return fallbackLegacy();
      if (code === "conflict" || code === "not_found") return refused(code);
      throw error;
    }
  };

  // ── 4. Workflow ────────────────────────────────────────────────────────────

  const updateWorkflowLegacy = async ({
    id,
    patch
  }: {
    id: string;
    patch: WorkflowPatch;
  }): Promise<WorkflowRow | null> => {
    const current = await workflowRow(id);
    if (!current) return null;
    const resolvedId = current.id || id;
    await call(
      "documents.save",
      { kind: "workflow", id: resolvedId, mutationId: newId(), base: { updatedAt: current.updated_at } },
      { name: current.name, graph: current.graph, ...patch }
    );
    return workflowRow(resolvedId);
  };

  const updateWorkflow = async ({
    id,
    patch
  }: {
    id: string;
    patch: WorkflowPatch;
  }): Promise<WorkflowRow | null> => {
    if (!canUseGenericWrite()) return updateWorkflowLegacy({ id, patch });

    const patchObj: Record<string, unknown> = { ...patch };
    if (patchObj.graph !== undefined && patchObj.graph !== null) {
      if (
        !isRecord(patchObj.graph) ||
        !Array.isArray(patchObj.graph.nodes) ||
        !Array.isArray(patchObj.graph.edges)
      ) {
        throw validationError("INVALID_INPUT: graph must be an object with nodes and edges lists");
      }
      const checkedGraph = workflowGraphCheck.safeParse(patchObj.graph);
      if (!checkedGraph.success) throw formatValidationIssues(checkedGraph.error.issues);
    }
    if (patchObj.access !== undefined && patchObj.access !== null) {
      if (patchObj.access !== "public" && patchObj.access !== "private") {
        throw validationError("INVALID_INPUT: access must be public or private");
      }
    }

    const currentRow = await loadGenericRowById("workflow", id, [
      "id",
      "user_id",
      "project_id",
      "name",
      "tool_name",
      "description",
      "tags",
      "thumbnail",
      "thumbnail_url",
      "graph",
      "settings",
      "package_name",
      "path",
      "run_mode",
      "workspace_id",
      "html_app",
      "app_doc",
      "receive_clipboard",
      "access",
      "file_path",
      "file_hash",
      "last_writer_instance",
      "schema_version",
      "created_at",
      "updated_at"
    ]);
    if (!currentRow) return null;
    id = text(currentRow, "id") || id;

    const currentProjectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const requestedProjectRaw = typeof patchObj.project_id === "string" ? patchObj.project_id : null;
    const targetProjectId = requestedProjectRaw ? answeredProject(ownerId, requestedProjectRaw) : currentProjectId;
    const isCrossProjectMove = targetProjectId !== currentProjectId;
    if (isCrossProjectMove && supports("documents.core.v1")) {
      // Legacy v1 daemons with documents.core.v1 keep legacy cross-project workflow move.
      return updateWorkflowLegacy({ id, patch });
    }
    if (isCrossProjectMove && requestedProjectRaw) {
      await guardCreateProject(requestedProjectRaw, "workflow");
    }

    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue =
      typeof patchObj.baseUpdatedAt === "string" ? patchObj.baseUpdatedAt : storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseGraph = parseJsonObject(currentRow.graph) ?? { nodes: [], edges: [] };
    const baseDescription = text(currentRow, "description");
    const baseTags = parseJsonArray(currentRow.tags) ?? [];
    const baseRunMode = textOrNull(currentRow, "run_mode");
    const baseSettingsRaw = parseJsonObject(currentRow.settings);
    // W2P2-NEW4: Workflow files serialize SQL `settings = NULL` as `{}`, so normalize
    // the base representation to match the file format before 3-way comparison.
    const baseSettingsForMerge: Record<string, unknown> = baseSettingsRaw ?? {};
    let workingGraph: Record<string, unknown> =
      isRecord(patchObj.graph) ? patchObj.graph : baseGraph;
    let description =
      typeof patchObj.description === "string" ? patchObj.description : baseDescription;
    let tags: unknown[] =
      Array.isArray(patchObj.tags) ? patchObj.tags : baseTags;
    let runMode: string | null =
      patchObj.run_mode !== undefined
        ? (typeof patchObj.run_mode === "string" ? patchObj.run_mode : null)
        : baseRunMode;
    let settings: Record<string, unknown> | null =
      patchObj.settings !== undefined
        ? (isRecord(patchObj.settings) ? patchObj.settings : null)
        : baseSettingsRaw;

    const schemaVersion = acceptedSchemaVersion("workflow", currentRow.schema_version, patchObj.schemaVersion);
    const writerId =
      typeof patchObj.editingInstance === "string"
        ? patchObj.editingInstance
        : (writerInstance ?? "");
    const storedWriter = textOrNull(currentRow, "last_writer_instance");
    const keepPreviousMode: "other_writer" | null =
      writerId && storedWriter && storedWriter !== writerId ? "other_writer" : null;

    const baseSetFields: Row = {
      updated_at: nextIso,
      schema_version: schemaVersion
    };
    if (writerId) baseSetFields.last_writer_instance = writerId;
    if (isCrossProjectMove && requestedProjectRaw) {
      baseSetFields.project_id = requestedProjectRaw;
    }

    const copyDirectColumns = [
      "name",
      "tool_name",
      "description",
      "tags",
      "thumbnail",
      "thumbnail_url",
      "graph",
      "settings",
      "package_name",
      "path",
      "run_mode",
      "workspace_id",
      "html_app",
      "app_doc",
      "receive_clipboard",
      "access"
    ] as const;
    for (const col of copyDirectColumns) {
      if (patchObj[col] !== undefined) {
        if (col === "graph" && patchObj.graph === null) continue;
        baseSetFields[col] = patchObj[col];
      }
    }

    const mergeWorkflowDiskBytes = async (
      diskBytes: Uint8Array,
      diskPath: string
    ): Promise<string> => {
      const observedHash = await sha256Hex(diskBytes);
      let diskText: string;
      try {
        diskText = utf8Decoder.decode(diskBytes);
      } catch {
        throw fileChangedConflictError("The workflow file on disk is not valid UTF-8", {
          path: diskPath,
          actualHash: observedHash
        });
      }
      const env = parseEnvelopeHeader(diskText, "nodetool.workflow", id, "workflow");
      if (!env.ok) {
        throw fileChangedConflictError(env.error, { path: diskPath, actualHash: observedHash });
      }
      if (!isRecord(env.envelope.graph) || !Array.isArray(env.envelope.graph.nodes) || !Array.isArray(env.envelope.graph.edges)) {
        throw fileChangedConflictError('The workflow file on disk must have a valid "graph"', {
          path: diskPath,
          actualHash: observedHash
        });
      }
      const checkedDiskGraph = workflowGraphCheck.safeParse(env.envelope.graph);
      if (!checkedDiskGraph.success) {
        throw fileChangedConflictError("The workflow graph on disk failed schema validation", {
          path: diskPath,
          actualHash: observedHash
        });
      }
      const merged = mergeDocuments(
        baseGraph,
        checkedDiskGraph.data,
        isRecord(patchObj.graph) ? patchObj.graph : undefined,
        WORKFLOW_ID_ARRAY_KEYS,
        "graph"
      );
      if (!merged.ok) {
        throw fileChangedConflictError(
          `Workflow edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
          { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
        );
      }
      const rechecked = workflowGraphCheck.safeParse(merged.document);
      if (!rechecked.success) {
        throw fileChangedConflictError("Merged workflow graph failed schema validation", {
          path: diskPath,
          actualHash: observedHash
        });
      }
      const metadataConflicts: string[] = [];
      const mergedDescription = mergeField3Way(
        baseDescription,
        typeof env.envelope.description === "string" ? env.envelope.description : undefined,
        typeof patchObj.description === "string" ? patchObj.description : undefined,
        "description",
        metadataConflicts
      );
      const mergedTags = mergeField3Way(
        baseTags,
        Array.isArray(env.envelope.tags) ? env.envelope.tags : undefined,
        Array.isArray(patchObj.tags) ? patchObj.tags : undefined,
        "tags",
        metadataConflicts
      );
      const mergedRunMode = mergeField3Way(
        baseRunMode,
        typeof env.envelope.run_mode === "string" || env.envelope.run_mode === null
          ? env.envelope.run_mode
          : undefined,
        patchObj.run_mode !== undefined
          ? (typeof patchObj.run_mode === "string" ? patchObj.run_mode : null)
          : undefined,
        "run_mode",
        metadataConflicts
      );
      const diskSettingsNormalized: Record<string, unknown> | undefined =
        isRecord(env.envelope.settings)
          ? env.envelope.settings
          : env.envelope.settings === null
            ? {}
            : undefined;
      const incomingSettingsNormalized: Record<string, unknown> | undefined =
        patchObj.settings !== undefined
          ? (isRecord(patchObj.settings) ? patchObj.settings : {})
          : undefined;
      const mergedSettingsNormalized = mergeField3Way(
        baseSettingsForMerge,
        diskSettingsNormalized,
        incomingSettingsNormalized,
        "settings",
        metadataConflicts
      );
      if (metadataConflicts.length > 0) {
        throw fileChangedConflictError(
          `Workflow metadata conflicts with changes on disk (${metadataConflicts.join(", ")})`,
          { path: diskPath, actualHash: observedHash, conflicts: metadataConflicts }
        );
      }
      workingGraph = rechecked.data;
      description = mergedDescription;
      tags = mergedTags;
      runMode = mergedRunMode;
      // Preserve SQL `settings = NULL` when neither side changed away from `{}` OR when
      // the caller explicitly sent `settings: null` to clear settings and disk did not diverge (F4).
      settings =
        (baseSettingsRaw === null &&
          patchObj.settings === undefined &&
          sameJsonValue(mergedSettingsNormalized, {})) ||
        (patchObj.settings === null && sameJsonValue(mergedSettingsNormalized, {}))
          ? null
          : mergedSettingsNormalized;
      return observedHash;
    };

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;
    let oldRemoveFileOp: Row | null = null;
    let oldMoveAbsPath = "";

    if (files && storedUpdatedAt === expectedUpdatedAtValue) {
      const targetRowForFile = isCrossProjectMove
        ? { ...currentRow, file_path: null, file_hash: null }
        : currentRow;
      const resolved = await resolveTargetFile(
        "workflow",
        "Workflows",
        ".workflow.json",
        "Untitled workflow",
        targetProjectId,
        id,
        typeof patchObj.name === "string" ? patchObj.name : text(currentRow, "name"),
        targetRowForFile
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;

      if (isCrossProjectMove) {
        if (!folderPath) {
          baseSetFields.file_path = null;
          baseSetFields.file_hash = null;
          baseSetFields.file_error = null;
        }
        const existingRelParts = safeRelativeKeyPath(text(currentRow, "file_path"));
        const storedFileHash = text(currentRow, "file_hash").toLowerCase();
        if (existingRelParts) {
          const oldFolderPath = await resolveProjectFolderPath(currentProjectId);
          if (oldFolderPath) {
            const oldAbsPath = joinFolderPath(oldFolderPath, existingRelParts);
            const newAbsPath = folderPath && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";
            if (oldAbsPath !== newAbsPath) {
              let rawBytes: Uint8Array | null = null;
              try {
                rawBytes = await files.readFile(oldAbsPath);
              } catch {
                // Old file already missing on disk: proceed with DB update + new file publish only.
              }
              if (rawBytes !== null) {
                const diskHash = await sha256Hex(rawBytes);
                let diskText: string | null = null;
                try {
                  diskText = utf8Decoder.decode(rawBytes);
                } catch {
                  // Invalid UTF-8 is rejected below by `mergeWorkflowDiskBytes` when the source
                  // file hash is unverified or changed.
                }
                const parsed = diskText !== null ? parseJsonObject(diskText) : null;
                const hasMatchingId = parsed !== null && typeof parsed.id === "string" && parsed.id === id;
                const hasLegacyHashMatch =
                  parsed !== null &&
                  typeof parsed.id !== "string" &&
                  storedFileHash.length > 0 &&
                  diskHash === storedFileHash;
                const isOtherTrackedWorkflow =
                  parsed !== null &&
                  parsed.format === "nodetool.workflow" &&
                  typeof parsed.id === "string" &&
                  parsed.id !== id;
                // T13-5 & T13P2-4: Whenever the tracked source file changed externally on disk
                // (hash differs from stored `file_hash`) OR stored `file_hash` is null/empty
                // (unverified source), validate and 3-way merge it BEFORE publishing/removing so
                // external edits are preserved (or rejected on conflict/corruption) rather than lost.
                const sourceVerifiedUnchanged = storedFileHash.length > 0 && diskHash === storedFileHash;
                if (!sourceVerifiedUnchanged && !isOtherTrackedWorkflow) {
                  const observedHash = await mergeWorkflowDiskBytes(rawBytes, oldAbsPath);
                  baseSetFields.graph = workingGraph;
                  baseSetFields.description = description;
                  baseSetFields.tags = tags;
                  baseSetFields.run_mode = runMode;
                  baseSetFields.settings = settings;
                  if (hasMatchingId || storedFileHash.length > 0) {
                    oldMoveAbsPath = oldAbsPath;
                    oldRemoveFileOp = { remove: oldAbsPath, expectHash: observedHash };
                  }
                } else if (parsed && parsed.format === "nodetool.workflow" && (hasMatchingId || hasLegacyHashMatch)) {
                  oldMoveAbsPath = oldAbsPath;
                  oldRemoveFileOp = { remove: oldAbsPath, expectHash: diskHash };
                }
              }
            }
          }
        }
      }
    }

    const mutationId = typeof patchObj.mutationId === "string" ? patchObj.mutationId : newId();
    const shouldPublishFile = Boolean(files && folderPath && targetRelParts);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      if (attempt > 0) {
        setFields.graph = workingGraph;
        setFields.description = description;
        setFields.tags = tags;
        setFields.run_mode = runMode;
        setFields.settings = settings;
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && targetRelParts) {
        const fileObj = {
          format: "nodetool.workflow",
          version: 1,
          id,
          description,
          tags,
          run_mode: runMode,
          settings: settings ?? {},
          graph: workingGraph
        };
        const fileText = `${JSON.stringify(fileObj, null, 2)}\n`;
        const staged = await stageFileBytes(
          targetProjectId,
          targetRelParts[targetRelParts.length - 1] || "workflow.json",
          "application/json",
          utf8Encoder.encode(fileText)
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }
      if (oldRemoveFileOp) {
        fileOps.push(oldRemoveFileOp);
      }

      const patchOp: Row = {
        patch: "workflow",
        id,
        expect: { updated_at: expectedUpdatedAtValue },
        set: setFields
      };
      if (keepPreviousMode) {
        patchOp.keepPrevious = keepPreviousMode;
      }
      const ops: Row[] = [patchOp];
      const graphText = JSON.stringify(workingGraph);
      ops.push(await buildReplaceRefsOp("workflow", id, workingGraph, graphText, nextIso));

      const writeBody: Row = {
        mutationId,
        ops,
        events: [
          {
            kind: "workflow",
            id,
            projectId: targetProjectId,
            change: "updated",
            revision: { updatedAt: nextIso, schemaVersion }
          }
        ]
      };
      if (writerId) writeBody.writerId = writerId;
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        if (!writtenRow) return workflowRow(id);
        return workflowRowFromWritten(writtenRow, ownerId);
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "missing_capability") {
          return updateWorkflowLegacy({ id, patch });
        }
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || (!shouldPublishFile && !oldRemoveFileOp) || !files) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath || oldMoveAbsPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        const isSourceRemoveConflict = Boolean(oldMoveAbsPath && diskPath === oldMoveAbsPath);
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The workflow file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          if (isSourceRemoveConflict) {
            oldRemoveFileOp = null;
          } else {
            expectedFileHash = null;
          }
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed workflow file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await mergeWorkflowDiskBytes(diskBytes, diskPath);
        if (isSourceRemoveConflict) {
          oldRemoveFileOp = { remove: oldMoveAbsPath, expectHash: observedHash };
        } else {
          expectedFileHash = observedHash;
        }
      }
    }
    throw fileChangedConflictError("The workflow file on disk changed during save", { path: publishPath });
  };

  // ── 5. Image document (sketch) ─────────────────────────────────────────────

  const updateImageDocumentLegacy = (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: _ops, ...body } = args;
    const base =
      typeof baseUpdatedAt === "string"
        ? baseUpdatedAt
        : typeof expectedUpdatedAt === "string"
          ? expectedUpdatedAt
          : undefined;
    return saveLegacy("image_document", String(id), base, body);
  };

  const updateImageDocument = async (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    if (!canUseGenericWrite()) return updateImageDocumentLegacy(args);

    const { userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ops: _ops, ...body } = args;
    const base =
      typeof baseUpdatedAt === "string"
        ? baseUpdatedAt
        : typeof expectedUpdatedAt === "string"
          ? expectedUpdatedAt
          : undefined;
    const candidate: Record<string, unknown> = { id: typeof id === "string" ? id : String(id ?? ""), ...body };
    if (base !== undefined) candidate.baseUpdatedAt = base;
    const parsed = imageDocumentUpdateInput.safeParse(candidate);
    if (!parsed.success) throw formatValidationIssues(parsed.error.issues);
    const validated = parsed.data;

    const currentRow = await loadGenericRowById("image_document", validated.id, [
      "id",
      "project_id",
      "workflow_id",
      "name",
      "width",
      "height",
      "background_color",
      "document",
      "thumbnail_asset_id",
      "file_path",
      "file_hash",
      "updated_at"
    ]);
    if (!currentRow) return null;
    const docId = text(currentRow, "id") || validated.id;

    const projectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue = validated.baseUpdatedAt ?? storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseDoc = parseJsonObject(currentRow.document);
    let workingDoc: Record<string, unknown> | null =
      validated.document !== undefined ? validated.document : baseDoc;

    let width = validated.width ?? (integer(currentRow, "width") || 1024);
    let height = validated.height ?? (integer(currentRow, "height") || 1024);
    let backgroundColor = validated.backgroundColor ?? (text(currentRow, "background_color") || "#ffffff");
    const thumbnailAssetId =
      validated.thumbnailAssetId !== undefined
        ? validated.thumbnailAssetId
        : textOrNull(currentRow, "thumbnail_asset_id");

    const baseSetFields: Row = { updated_at: nextIso };
    if (validated.name !== undefined) baseSetFields.name = validated.name;
    if (validated.width !== undefined) baseSetFields.width = validated.width;
    if (validated.height !== undefined) baseSetFields.height = validated.height;
    if (validated.backgroundColor !== undefined) baseSetFields.background_color = validated.backgroundColor;
    if (validated.thumbnailAssetId !== undefined) baseSetFields.thumbnail_asset_id = validated.thumbnailAssetId;
    if (validated.document !== undefined) baseSetFields.document = JSON.stringify(validated.document);

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;

    const resolvedSketchCodec = activeSketchCodec();
    if (files && storedUpdatedAt === expectedUpdatedAtValue && workingDoc) {
      const resolved = await resolveTargetFile(
        "image_document",
        "Sketches",
        ".sketch.ora",
        "Untitled sketch",
        projectId,
        docId,
        validated.name ?? text(currentRow, "name"),
        currentRow
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;
      // On legacy v1 daemons with documents.core.v1, delegate folder-backed sketches without a
      // host codec to documents.save; on v2 daemons `activeSketchCodec()` provides the built-in codec.
      if (folderPath && !resolvedSketchCodec) {
        return updateImageDocumentLegacy({ ...args, id: docId });
      }
    }

    const mutationId = validated.mutationId ?? newId();
    const shouldPublishFile = Boolean(files && resolvedSketchCodec && folderPath && targetRelParts && workingDoc);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      const writeDocument = Boolean(workingDoc && (validated.document !== undefined || attempt > 0));
      if (writeDocument && workingDoc) {
        setFields.document = JSON.stringify(workingDoc);
        if (attempt > 0) {
          setFields.width = width;
          setFields.height = height;
          setFields.background_color = backgroundColor;
        }
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && resolvedSketchCodec && targetRelParts && workingDoc) {
        const fileObj = {
          format: "nodetool.sketch",
          version: 1,
          id: docId,
          width,
          height,
          background_color: backgroundColor,
          workflow_id: textOrNull(currentRow, "workflow_id"),
          document: workingDoc
        };
        const oraBytes = await resolvedSketchCodec.encode(`${JSON.stringify(fileObj, null, 2)}\n`);
        const staged = await stageFileBytes(
          projectId,
          targetRelParts[targetRelParts.length - 1] || "sketch.ora",
          "application/octet-stream",
          oraBytes
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }

      const ops: Row[] = [
        { patch: "image_document", id: docId, expect: { updated_at: expectedUpdatedAtValue }, set: setFields }
      ];
      if (workingDoc && (writeDocument || validated.thumbnailAssetId !== undefined || shouldPublishFile)) {
        const refContent = { document: workingDoc, thumbnailAssetId };
        const docText = typeof setFields.document === "string" ? setFields.document : JSON.stringify(workingDoc);
        ops.push(await buildReplaceRefsOp("sketch", docId, refContent, docText, nextIso));
      }

      const writeBody: Row = {
        mutationId,
        ops,
        events: [
          {
            kind: "image_document",
            id: docId,
            projectId,
            change: "updated",
            revision: { updatedAt: nextIso }
          }
        ]
      };
      if (validated.editingInstance) writeBody.writerId = validated.editingInstance;
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        if (!writtenRow) return loadLegacy("image_document", docId);
        return imageDocumentResponseFromRow(writtenRow, ownerId);
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "missing_capability") {
          return updateImageDocumentLegacy({ ...args, id: docId });
        }
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || !shouldPublishFile || !files || !resolvedSketchCodec) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The sketch file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          expectedFileHash = null;
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed sketch file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await sha256Hex(diskBytes);
        let diskText: string;
        try {
          diskText = await resolvedSketchCodec.decode(diskBytes);
        } catch (decodeError) {
          throw fileChangedConflictError(
            `The sketch file on disk could not be decoded: ${decodeError instanceof Error ? decodeError.message : String(decodeError)}`,
            { path: diskPath, actualHash: observedHash }
          );
        }
        const env = parseEnvelopeHeader(diskText, "nodetool.sketch", docId, "sketch");
        if (!env.ok) {
          throw fileChangedConflictError(env.error, { path: diskPath, actualHash: observedHash });
        }
        const checkedDisk = imageDocumentData.safeParse(env.envelope.document);
        if (!checkedDisk.success) {
          throw fileChangedConflictError("The sketch document on disk failed schema validation", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const merged = mergeDocuments(
          baseDoc ?? {},
          checkedDisk.data,
          validated.document,
          SKETCH_ID_ARRAY_KEYS
        );
        if (!merged.ok) {
          throw fileChangedConflictError(
            `Sketch edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
          );
        }
        const rechecked = imageDocumentData.safeParse(merged.document);
        if (!rechecked.success) {
          throw fileChangedConflictError("Merged sketch document failed schema validation", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        workingDoc = rechecked.data;
        if (validated.width === undefined && typeof env.envelope.width === "number" && env.envelope.width > 0) {
          width = env.envelope.width;
        }
        if (validated.height === undefined && typeof env.envelope.height === "number" && env.envelope.height > 0) {
          height = env.envelope.height;
        }
        if (validated.backgroundColor === undefined && typeof env.envelope.background_color === "string") {
          backgroundColor = env.envelope.background_color;
        }
        expectedFileHash = observedHash;
      }
    }
    throw fileChangedConflictError("The sketch file on disk changed during save", { path: publishPath });
  };

  // ── 6. JS Script (`jsscript`) ──────────────────────────────────────────────

  const updateJsScriptLegacy = (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const { userId: _owner, id, baseUpdatedAt, ...body } = args;
    return saveLegacy("jsscript", String(id), typeof baseUpdatedAt === "string" ? baseUpdatedAt : undefined, body);
  };

  const updateJsScript = async (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    if (!canUseGenericWrite()) return updateJsScriptLegacy(args);
    const requestedId = typeof args.id === "string" ? args.id : "";
    if (!requestedId || !DOCUMENT_ID_PATTERN.test(requestedId)) {
      throw validationError("INVALID_INPUT: id must be a valid document id");
    }
    const nameArg = args.name !== undefined ? String(args.name) : undefined;
    if (nameArg !== undefined && nameArg.trim().length === 0) {
      throw validationError("INVALID_INPUT: name must be a non-empty string");
    }
    const rawDocArg = isRecord(args.document) ? args.document : undefined;
    if (args.document !== undefined && !rawDocArg) {
      throw validationError("INVALID_INPUT: document must be an object");
    }
    if (nameArg === undefined && rawDocArg === undefined && args.code === undefined && args.description === undefined) {
      throw validationError("INVALID_INPUT: updateJsScript requires at least one field to update");
    }

    const currentRow = await loadGenericRowById("jsscript", requestedId, [
      "id",
      "project_id",
      "name",
      "document",
      "file_path",
      "file_hash",
      "created_at",
      "updated_at"
    ]);
    if (!currentRow) return null;
    const docId = text(currentRow, "id") || requestedId;

    const projectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue = typeof args.baseUpdatedAt === "string" ? args.baseUpdatedAt : storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseDoc = parseJsonObject(currentRow.document) ?? {};
    let incomingDoc: Record<string, unknown> | undefined = rawDocArg ? { ...rawDocArg } : undefined;
    if (args.code !== undefined || args.description !== undefined) {
      incomingDoc = { ...(incomingDoc ?? baseDoc) };
      if (typeof args.code === "string") incomingDoc.code = args.code;
      if (typeof args.description === "string") incomingDoc.description = args.description;
    }
    let workingDoc: Record<string, unknown> = incomingDoc ?? baseDoc;

    const baseSetFields: Row = { updated_at: nextIso };
    if (nameArg !== undefined) baseSetFields.name = nameArg;

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;

    if (files && storedUpdatedAt === expectedUpdatedAtValue) {
      const resolved = await resolveTargetFile(
        "jsscript",
        "JsScripts",
        ".jsscript.json",
        "Untitled script",
        projectId,
        docId,
        nameArg ?? text(currentRow, "name"),
        currentRow
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;
    }

    const mutationId = typeof args.mutationId === "string" ? args.mutationId : newId();
    const shouldPublishFile = Boolean(files && folderPath && targetRelParts);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      const writeDocument = Boolean(incomingDoc !== undefined || attempt > 0);
      if (writeDocument) {
        setFields.document = JSON.stringify(workingDoc);
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && targetRelParts) {
        const fileObj = {
          format: "nodetool.jsscript",
          version: 1,
          id: docId,
          document: workingDoc
        };
        const fileText = `${JSON.stringify(fileObj, null, 2)}\n`;
        const staged = await stageFileBytes(
          projectId,
          targetRelParts[targetRelParts.length - 1] || "jsscript.json",
          "application/json",
          utf8Encoder.encode(fileText)
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }

      const patchOp: Row = {
        patch: "jsscript",
        id: docId,
        expect: { updated_at: expectedUpdatedAtValue },
        set: setFields
      };
      if (writeDocument) {
        patchOp.keepPrevious = "auto";
      }
      const ops: Row[] = [patchOp];
      if (writeDocument || shouldPublishFile) {
        const docText = typeof setFields.document === "string" ? setFields.document : JSON.stringify(workingDoc);
        ops.push(await buildReplaceRefsOp("jsscript", docId, workingDoc, docText, nextIso));
      }

      const event: Row = {
        kind: "jsscript",
        id: docId,
        projectId,
        change: "updated",
        revision: { updatedAt: nextIso }
      };
      const writeBody: Row = { mutationId, ops, events: [event] };
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        return jsScriptResponseFromRow(writtenRow ?? { ...currentRow, ...setFields, updated_at: nextIso }, ownerId);
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "missing_capability") return updateJsScriptLegacy({ ...args, id: docId });
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || !shouldPublishFile || !files) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The JS script file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          expectedFileHash = null;
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed JS script file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await sha256Hex(diskBytes);
        let diskText: string;
        try {
          diskText = utf8Decoder.decode(diskBytes);
        } catch {
          throw fileChangedConflictError("The JS script file on disk is not valid UTF-8", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const env = parseEnvelopeHeader(diskText, "nodetool.jsscript", docId, "JS script");
        if (!env.ok || !isRecord(env.envelope.document)) {
          throw fileChangedConflictError(env.ok ? "JS script file on disk must contain a document object" : env.error, {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const merged = mergeDocuments(baseDoc, env.envelope.document, incomingDoc, new Set());
        if (!merged.ok) {
          throw fileChangedConflictError(
            `JS script edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
          );
        }
        workingDoc = merged.document;
        expectedFileHash = observedHash;
      }
    }
    throw fileChangedConflictError("The JS script file on disk changed during save", { path: publishPath });
  };

  // ── 7. Application (`application`) ─────────────────────────────────────────

  const updateApplicationLegacy = (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    const { userId: _owner, id, baseUpdatedAt, ...body } = args;
    return saveLegacy("application", String(id), typeof baseUpdatedAt === "string" ? baseUpdatedAt : undefined, body);
  };

  const updateApplication = async (args: Record<string, unknown>): Promise<PersistedRecordLike | null> => {
    if (!canUseGenericWrite()) return updateApplicationLegacy(args);
    const requestedId = typeof args.id === "string" ? args.id : "";
    if (!requestedId || !DOCUMENT_ID_PATTERN.test(requestedId)) {
      throw validationError("INVALID_INPUT: id must be a valid document id");
    }
    const nameArg = args.name !== undefined ? String(args.name) : undefined;
    if (nameArg !== undefined && nameArg.trim().length === 0) {
      throw validationError("INVALID_INPUT: name must be a non-empty string");
    }
    const descArg = args.description !== undefined ? String(args.description) : undefined;
    const rawDocArg = isRecord(args.document) ? args.document : undefined;
    if (args.document !== undefined && !rawDocArg) {
      throw validationError("INVALID_INPUT: document must be an object");
    }
    if (nameArg === undefined && descArg === undefined && rawDocArg === undefined) {
      throw validationError("INVALID_INPUT: updateApplication requires at least one field to update");
    }

    const currentRow = await loadGenericRowById("application", requestedId, [
      "id",
      "project_id",
      "name",
      "description",
      "document",
      "file_path",
      "file_hash",
      "created_at",
      "updated_at"
    ]);
    if (!currentRow) return null;
    const docId = text(currentRow, "id") || requestedId;

    const baseDoc = parseJsonObject(currentRow.document) ?? {};
    if (rawDocArg !== undefined && "recipe" in baseDoc && !("recipe" in rawDocArg)) {
      throw validationError(
        "Recipe metadata cannot be removed by an ordinary Application document update. Use a Recipe-compatible client."
      );
    }

    const projectId = answeredProject(ownerId, text(currentRow, "project_id"));
    const storedUpdatedAt = text(currentRow, "updated_at");
    const expectedUpdatedAtValue = typeof args.baseUpdatedAt === "string" ? args.baseUpdatedAt : storedUpdatedAt;
    const nextIso = nextIsoAfter(expectedUpdatedAtValue, now);

    const baseDescription = text(currentRow, "description");
    let workingDescription = descArg ?? baseDescription;
    let workingDoc: Record<string, unknown> = rawDocArg ?? baseDoc;

    const baseSetFields: Row = { updated_at: nextIso };
    if (nameArg !== undefined) baseSetFields.name = nameArg;
    if (descArg !== undefined) baseSetFields.description = descArg;

    let folderPath = "";
    let targetFilePath = "";
    let targetRelParts: string[] | null = null;
    let expectedFileHash: string | null = null;

    if (files && storedUpdatedAt === expectedUpdatedAtValue) {
      const resolved = await resolveTargetFile(
        "application",
        "Apps",
        ".app.json",
        "Untitled app",
        projectId,
        docId,
        nameArg ?? text(currentRow, "name"),
        currentRow
      );
      folderPath = resolved.folderPath;
      targetFilePath = resolved.targetFilePath;
      targetRelParts = resolved.targetRelParts;
      expectedFileHash = resolved.expectedFileHash;
    }

    const mutationId = typeof args.mutationId === "string" ? args.mutationId : newId();
    const shouldPublishFile = Boolean(files && folderPath && targetRelParts);
    const publishPath = shouldPublishFile && targetRelParts ? joinFolderPath(folderPath, targetRelParts) : "";

    for (let attempt = 0; attempt < MAX_FILE_CHANGED_ATTEMPTS; attempt += 1) {
      const setFields: Row = { ...baseSetFields };
      const writeDocument = Boolean(rawDocArg !== undefined || attempt > 0);
      if (writeDocument) {
        setFields.document = JSON.stringify(workingDoc);
      }
      if (attempt > 0) {
        setFields.description = workingDescription;
      }

      let stagedHandle: string | null = null;
      const fileOps: Row[] = [];
      if (shouldPublishFile && targetRelParts) {
        const fileObj = {
          format: "nodetool.app",
          version: 1,
          id: docId,
          description: workingDescription,
          document: workingDoc
        };
        const fileText = `${JSON.stringify(fileObj, null, 2)}\n`;
        const staged = await stageFileBytes(
          projectId,
          targetRelParts[targetRelParts.length - 1] || "app.json",
          "application/json",
          utf8Encoder.encode(fileText)
        );
        stagedHandle = staged.handle;
        setFields.file_path = targetFilePath;
        setFields.file_hash = staged.hash;
        setFields.file_error = null;
        fileOps.push({ publish: publishPath, staged: staged.handle, expectHash: expectedFileHash });
      }

      const patchOp: Row = {
        patch: "application",
        id: docId,
        expect: { updated_at: expectedUpdatedAtValue },
        set: setFields
      };
      const ops: Row[] = [patchOp];
      if (writeDocument || shouldPublishFile) {
        const docText = typeof setFields.document === "string" ? setFields.document : JSON.stringify(workingDoc);
        ops.push(await buildReplaceRefsOp("application", docId, workingDoc, docText, nextIso));
      }

      const event: Row = {
        kind: "application",
        id: docId,
        projectId,
        change: "updated",
        revision: { updatedAt: nextIso }
      };
      const writeBody: Row = { mutationId, ops, events: [event] };
      if (fileOps.length > 0) writeBody.files = fileOps;

      try {
        const reply = await call("rows.write", { mutationId }, writeBody, {
          requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
        });
        const payload = payloadRow(reply);
        const results = payload && Array.isArray(payload.results) ? payload.results : null;
        const writtenRow = results && isRecord(results[0]) ? results[0] : null;
        return applicationResponseFromRow(writtenRow ?? { ...currentRow, ...setFields, updated_at: nextIso }, ownerId);
      } catch (error) {
        if (stagedHandle) await discardQuietly(stagedHandle);
        if (codeOf(error) === "missing_capability") return updateApplicationLegacy({ ...args, id: docId });
        if (codeOf(error) === "not_found") return null;
        if (codeOf(error) !== "file_changed" || !shouldPublishFile || !files) throw error;

        const errDetails = detailsOf(error);
        const diskPath = (errDetails && typeof errDetails.path === "string" && errDetails.path) || publishPath;
        const reportedActualHash = errDetails && "actualHash" in errDetails ? errDetails.actualHash : undefined;
        if (attempt + 1 >= MAX_FILE_CHANGED_ATTEMPTS) {
          throw fileChangedConflictError("The application file on disk changed repeatedly during save", {
            path: diskPath,
            actualHash: reportedActualHash ?? null
          });
        }
        if (reportedActualHash === null) {
          expectedFileHash = null;
          continue;
        }
        let diskBytes: Uint8Array;
        try {
          diskBytes = await files.readFile(diskPath);
        } catch (readError) {
          throw fileChangedConflictError(
            `Could not read changed application file on disk: ${readError instanceof Error ? readError.message : String(readError)}`,
            { path: diskPath, actualHash: reportedActualHash ?? null }
          );
        }
        const observedHash = await sha256Hex(diskBytes);
        let diskText: string;
        try {
          diskText = utf8Decoder.decode(diskBytes);
        } catch {
          throw fileChangedConflictError("The application file on disk is not valid UTF-8", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const env = parseEnvelopeHeader(diskText, "nodetool.app", docId, "application");
        if (!env.ok || !isRecord(env.envelope.document)) {
          throw fileChangedConflictError(env.ok ? "Application file on disk must contain a document object" : env.error, {
            path: diskPath,
            actualHash: observedHash
          });
        }
        const metaConflicts: string[] = [];
        const mergedDesc = mergeField3Way(
          baseDescription,
          typeof env.envelope.description === "string" ? env.envelope.description : undefined,
          descArg,
          "description",
          metaConflicts
        );
        if (metaConflicts.length > 0) {
          throw fileChangedConflictError(
            `Application metadata conflicts with changes on disk (${metaConflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: metaConflicts }
          );
        }
        const merged = mergeDocuments(baseDoc, env.envelope.document, rawDocArg, new Set(["widgets", "operations", "variables", "pages"]));
        if (!merged.ok) {
          throw fileChangedConflictError(
            `Application edits conflict with changes on disk (${merged.conflicts.join(", ")})`,
            { path: diskPath, actualHash: observedHash, conflicts: merged.conflicts }
          );
        }
        if ("recipe" in baseDoc && !("recipe" in merged.document)) {
          throw fileChangedConflictError("Merged application document removed protected recipe metadata", {
            path: diskPath,
            actualHash: observedHash
          });
        }
        workingDescription = mergedDesc;
        workingDoc = merged.document;
        expectedFileHash = observedHash;
      }
    }
    throw fileChangedConflictError("The application file on disk changed during save", { path: publishPath });
  };

  // ── 8. Document Lifecycle: Create & Delete (T6) ────────────────────────────

  const WORKFLOW_TRIGGER_TYPES = new Set([
    "nodetool.triggers.WebhookTrigger",
    "nodetool.triggers.IntervalTrigger",
    "nodetool.triggers.CronTrigger",
    "nodetool.triggers.FileWatchTrigger",
    "nodetool.triggers.ManualTrigger",
    "nodetool.triggers.EmailTrigger"
  ]);

  const legacyCreate = async (
    kind: string,
    projectId: string | undefined,
    body: Record<string, unknown>
  ): Promise<PersistedRecordLike> =>
    trusted<PersistedRecordLike>((await call("documents.create", { kind, projectId }, body)).payload);

  const ensurePersonalProject = async (): Promise<string> => {
    const personalId = `personal:${ownerId}`;
    const existing = await orNull(call("rows.get", { kind: "project", id: personalId }));
    if (existing && payloadRow(existing)) return personalId;
    const listed = pageOf(
      await call("rows.list", { kind: "project", where: [{ column: "kind", op: "=", value: "personal" }], limit: 1 }, undefined, {
        requireCapabilities: [STORE_GENERIC_CAPABILITY]
      })
    );
    if (listed.rows.length > 0) {
      return text(listed.rows[0]!, "id") || personalId;
    }
    const nowIso = now().toISOString();
    const mutationId = newId();
    try {
      await call(
        "rows.write",
        { mutationId },
        {
          mutationId,
          ops: [
            {
              put: "project",
              values: {
                id: personalId,
                user_id: ownerId,
                name: "Personal",
                kind: "personal",
                created_at: nowIso,
                updated_at: nowIso
              }
            }
          ],
          events: [
            {
              kind: "project",
              id: personalId,
              projectId: personalId,
              change: "created",
              revision: { updatedAt: nowIso }
            }
          ]
        },
        { requireCapabilities: [STORE_GENERIC_CAPABILITY] }
      );
    } catch (error) {
      if (codeOf(error) !== "conflict") throw error;
    }
    return personalId;
  };

  const guardCreateProject = async (projectId: string, kind: string): Promise<void> => {
    if (kind === "application") return;
    if (projectId === "default") {
      return;
    }
    if (projectId === `personal:${ownerId}`) {
      await ensurePersonalProject();
      return;
    }
    const projReply = await orNull(call("rows.get", { kind: "project", id: projectId }));
    const proj = projReply ? payloadRow(projReply) : null;
    if (!proj) {
      throw Object.assign(new Error("Project not found"), {
        code: kind === "script" ? "not_found" : "internal"
      });
    }
    if (textOrNull(proj, "deleted_at")) {
      throw Object.assign(new Error("Project has been deleted"), {
        code: kind === "script" ? "not_found" : "internal"
      });
    }
  };

  const emptySketchDocument = (args: Record<string, unknown>, nowIso: string): Record<string, unknown> => {
    const layerId = newId();
    const canvas: Record<string, unknown> = {};
    const contentBounds: Record<string, unknown> = { x: 0, y: 0 };
    if (typeof args.width === "number") {
      canvas.width = args.width;
      contentBounds.width = args.width;
    }
    if (typeof args.height === "number") {
      canvas.height = args.height;
      contentBounds.height = args.height;
    }
    if (typeof args.backgroundColor === "string") {
      canvas.backgroundColor = args.backgroundColor;
    }
    return {
      sketch: {
        version: 3,
        canvas,
        layers: [
          {
            id: layerId,
            name: "Layer 1",
            type: "raster",
            visible: true,
            opacity: 1,
            locked: false,
            alphaLock: false,
            blendMode: "normal",
            data: null,
            transform: { x: 0, y: 0 },
            contentBounds,
            effects: []
          }
        ],
        activeLayerId: layerId,
        maskLayerId: null,
        activeTool: "brush",
        viewport: { zoom: 1, pan: { x: 0, y: 0 } },
        history: [],
        historyIndex: -1,
        metadata: { createdAt: nowIso, updatedAt: nowIso }
      },
      layerBindings: []
    };
  };

  const emptyStoryboardDocument = (): Record<string, unknown> => ({
    screenplay: null,
    shots: [],
    brief: "",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: null
  });

  const stageOptionalProjectFile = async (
    kind: string,
    directory: string,
    suffix: string,
    untitled: string,
    projectId: string,
    id: string,
    name: string,
    encodeFile: () => Promise<{ contentType: string; bytes: Uint8Array } | null>
  ): Promise<
    | { kind: "none" }
    | { kind: "fallback" }
    | { kind: "staged"; filePath: string; hash: string; publishPath: string; handle: string }
  > => {
    const folderPath = await resolveProjectFolderPath(projectId);
    if (!folderPath) return { kind: "none" };
    if (!files) return { kind: "fallback" };
    const encoded = await encodeFile();
    if (!encoded) return { kind: "fallback" };
    const resolved = await resolveTargetFile(kind, directory, suffix, untitled, projectId, id, name, {});
    if (!resolved.folderPath || !resolved.targetRelParts) return { kind: "none" };
    const publishPath = joinFolderPath(resolved.folderPath, resolved.targetRelParts);
    const staged = await stageFileBytes(
      projectId,
      resolved.targetRelParts[resolved.targetRelParts.length - 1] || `${kind}.json`,
      encoded.contentType,
      encoded.bytes
    );
    return {
      kind: "staged",
      filePath: resolved.targetFilePath,
      hash: staged.hash,
      publishPath,
      handle: staged.handle
    };
  };

  const deleteDocumentGeneric = async (
    spec: { kind: string; format: string; isSketch?: boolean },
    id: string,
    legacyFallback: (targetId: string) => Promise<boolean>
  ): Promise<boolean> => {
    if (!supports(STORE_GENERIC_CAPABILITY)) return legacyFallback(id);
    let resolvedTargetId = id;
    try {
      const existing = await loadGenericRowById(spec.kind, id, [
        "id",
        "project_id",
        "updated_at",
        "file_path",
        "file_hash"
      ]);
      if (!existing) return false;
      const fullId = text(existing, "id") || id;
      resolvedTargetId = fullId;
      const projectId = answeredProject(ownerId, text(existing, "project_id"));
      const storedUpdatedAt = text(existing, "updated_at");
      const filePath = text(existing, "file_path");
      const storedFileHash = text(existing, "file_hash").toLowerCase();
      const relParts = safeRelativeKeyPath(filePath);

      let removeFilePath = "";
      let removeExpectHash: string | null = null;
      if (relParts) {
        const folderPath = await resolveProjectFolderPath(projectId);
        if (folderPath) {
          const resolvedSketchCodec = spec.isSketch ? activeSketchCodec() : undefined;
          if (!files || (spec.isSketch && !resolvedSketchCodec)) {
            return legacyFallback(fullId);
          }
          const absPath = joinFolderPath(folderPath, relParts);
          try {
            const rawBytes = await files.readFile(absPath);
            const diskHash = await sha256Hex(rawBytes);
            const textBody =
              spec.isSketch && resolvedSketchCodec
                ? await resolvedSketchCodec.decode(rawBytes)
                : utf8Decoder.decode(rawBytes);
            const parsed = parseJsonObject(textBody);
            const hasMatchingId = parsed !== null && typeof parsed.id === "string" && parsed.id === fullId;
            const hasLegacyHashMatch =
              parsed !== null &&
              typeof parsed.id !== "string" &&
              storedFileHash.length > 0 &&
              diskHash === storedFileHash;
            if (parsed && parsed.format === spec.format && (hasMatchingId || hasLegacyHashMatch)) {
              removeFilePath = absPath;
              removeExpectHash = diskHash;
            }
          } catch {
            // File already missing or not readable: remove DB row only.
          }
        }
      }

      const executeDelete = async (includeFile: boolean): Promise<boolean> => {
        const mutationId = newId();
        const body: Row = {
          mutationId,
          ops: [{ delete: spec.kind, id: fullId, expect: { updated_at: storedUpdatedAt } }],
          events: [{ kind: spec.kind, id: fullId, projectId, change: "deleted" }]
        };
        if (includeFile && removeFilePath) {
          const removeOp: Row = { remove: removeFilePath };
          if (removeExpectHash) {
            removeOp.expectHash = removeExpectHash;
          }
          body.files = [removeOp];
        }
        await call("rows.write", { mutationId }, body, {
          requireCapabilities: [STORE_GENERIC_CAPABILITY]
        });
        return true;
      };

      try {
        return await executeDelete(Boolean(removeFilePath));
      } catch (error) {
        if (removeFilePath && (codeOf(error) === "file_changed" || codeOf(error) === "not_found")) {
          return await executeDelete(false);
        }
        throw error;
      }
    } catch (error) {
      if (codeOf(error) === "missing_capability") return legacyFallback(resolvedTargetId);
      if (codeOf(error) === "not_found") return false;
      throw error;
    }
  };

  // -- Workflow create/delete --

  const createWorkflowLegacy = async (
    projectId: string | null | undefined,
    input: WorkflowCreate
  ): Promise<WorkflowRow> => {
    const given = "project_id" in input && typeof input.project_id === "string" ? input.project_id : undefined;
    const body = { ...input, project_id: projectId ?? given ?? "default" };
    return trusted<WorkflowRow>((await call("workflows.create", {}, body)).payload);
  };

  const createWorkflow = async ({
    projectId,
    input
  }: {
    projectId?: string | null;
    input: WorkflowCreate;
  }): Promise<WorkflowRow> => {
    if (!canUseGenericWrite()) return createWorkflowLegacy(projectId, input);
    const inputObj: Row = isRecord(input) ? input : {};
    const fromExampleName = typeof inputObj.from_example_name === "string" ? inputObj.from_example_name : "";
    const graphCandidate = isRecord(inputObj.graph) ? inputObj.graph : null;
    const graphNodes = graphCandidate && Array.isArray(graphCandidate.nodes) ? graphCandidate.nodes : [];
    // Bundled example seeding and trigger-registration sync stay on workflows.create.
    if (fromExampleName && graphNodes.length === 0) {
      return createWorkflowLegacy(projectId, input);
    }
    const hasTriggerNode = graphNodes.some(
      (node) => isRecord(node) && typeof node.type === "string" && WORKFLOW_TRIGGER_TYPES.has(node.type)
    );
    if (hasTriggerNode) {
      return createWorkflowLegacy(projectId, input);
    }
    const name = typeof inputObj.name === "string" ? inputObj.name : "";
    if (!name.trim()) throw validationError("INVALID_INPUT: workflow name is required");
    if (!graphCandidate) {
      throw validationError("graph is required and must have nodes and edges arrays");
    }
    const checkedGraph = workflowGraphCheck.safeParse(graphCandidate);
    if (!checkedGraph.success) {
      throw formatValidationIssues(checkedGraph.error.issues);
    }

    const givenProject = typeof inputObj.project_id === "string" ? inputObj.project_id : undefined;
    const targetProject = projectId ?? givenProject ?? "default";
    const answeredProj = answeredProject(ownerId, targetProject);
    const id = newId();
    const createdAt = now().toISOString();
    const updatedAt = nextIsoAfter(createdAt, now);
    const tags = Array.isArray(inputObj.tags) ? inputObj.tags.filter((t): t is string => typeof t === "string") : [];
    const description = typeof inputObj.description === "string" ? inputObj.description : "";
    const access = inputObj.access === "public" ? "public" : "private";
    const runMode = typeof inputObj.run_mode === "string" && inputObj.run_mode ? inputObj.run_mode : "workflow";
    const settingsVal = isRecord(inputObj.settings) ? inputObj.settings : null;
    const appDocVal = isRecord(inputObj.app_doc) ? inputObj.app_doc : null;

    let stagedHandle: string | null = null;
    try {
      await guardCreateProject(targetProject, "workflow");
      const stagedFile = await stageOptionalProjectFile(
        "workflow",
        "Workflows",
        ".workflow.json",
        "Untitled workflow",
        answeredProj,
        id,
        name,
        async () => {
          const fileObj = {
            format: "nodetool.workflow",
            version: 1,
            id,
            description,
            tags,
            run_mode: runMode,
            settings: settingsVal ?? {},
            graph: graphCandidate
          };
          return {
            contentType: "application/json",
            bytes: utf8Encoder.encode(`${JSON.stringify(fileObj, null, 2)}\n`)
          };
        }
      );
      if (stagedFile.kind === "fallback") return createWorkflowLegacy(projectId, input);

      const newRow: Row = {
        id,
        user_id: ownerId,
        name,
        tool_name: typeof inputObj.tool_name === "string" ? inputObj.tool_name : null,
        description,
        tags,
        thumbnail: typeof inputObj.thumbnail === "string" ? inputObj.thumbnail : null,
        thumbnail_url: typeof inputObj.thumbnail_url === "string" ? inputObj.thumbnail_url : null,
        graph: graphCandidate,
        settings: settingsVal,
        package_name: typeof inputObj.package_name === "string" ? inputObj.package_name : null,
        path: typeof inputObj.path === "string" ? inputObj.path : null,
        run_mode: runMode,
        workspace_id: typeof inputObj.workspace_id === "string" ? inputObj.workspace_id : null,
        project_id: targetProject,
        html_app: typeof inputObj.html_app === "string" ? inputObj.html_app : null,
        app_doc: appDocVal,
        access,
        schema_version: DOCUMENT_SCHEMA_VERSION,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      if (writerInstance) {
        newRow.last_writer_instance = writerInstance;
      }

      const mutationId = newId();
      const ops: Row[] = [
        { put: "workflow", values: newRow },
        await buildReplaceRefsOp("workflow", id, graphCandidate, JSON.stringify(graphCandidate), updatedAt)
      ];
      const writeBody: Row = {
        mutationId,
        ops,
        events: [
          {
            kind: "workflow",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt, schemaVersion: DOCUMENT_SCHEMA_VERSION }
          }
        ]
      };
      if (writerInstance) writeBody.writerId = writerInstance;
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      const written = results && isRecord(results[0]) ? results[0] : newRow;
      return workflowRowFromWritten(written, ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return createWorkflowLegacy(projectId, input);
      throw error;
    }
  };

  const deleteWorkflow = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "workflow", format: "nodetool.workflow" }, id, (targetId) =>
      removed(call("workflows.remove", {}, { id: targetId }))
    );

  // -- Script create/delete --

  const createScript = async (args: Record<string, unknown>): Promise<PersistedRecordLike> => {
    const { userId: _owner, ...body } = args;
    const rawProjectId = typeof body.projectId === "string" ? body.projectId : undefined;
    if (!canUseGenericWrite()) return legacyCreate("script", rawProjectId, body);
    const requestedId = typeof body.id === "string" && body.id ? body.id : undefined;
    let stagedHandle: string | null = null;
    try {
      if (requestedId) {
        const existing = await loadGenericRowById("script", requestedId, [
          "id",
          "project_id",
          "name",
          "document",
          "timeline_id",
          "storyboard_id",
          "created_at",
          "updated_at"
        ]);
        if (existing) return scriptResponseFromRow(existing, ownerId);
      }
      const targetProject =
        !rawProjectId || rawProjectId === "default" ? await ensurePersonalProject() : rawProjectId;
      await guardCreateProject(targetProject, "script");
      const answeredProj = answeredProject(ownerId, targetProject);
      const doc: Record<string, unknown> = isRecord(body.document)
        ? body.document
        : { cast: [], sections: [] };
      if (!Array.isArray(doc.cast) || !Array.isArray(doc.sections)) {
        throw validationError("script document must contain cast and sections arrays");
      }
      const id = requestedId ?? newId();
      const name = typeof body.name === "string" && body.name ? body.name : "Untitled script";
      const createdAt = now().toISOString();
      const updatedAt = nextIsoAfter(createdAt, now);
      const docText = JSON.stringify(doc);

      const stagedFile = await stageOptionalProjectFile(
        "script",
        "Scripts",
        ".script.json",
        "Untitled script",
        answeredProj,
        id,
        name,
        async () => ({
          contentType: "application/json",
          bytes: utf8Encoder.encode(
            `${JSON.stringify({ format: "nodetool.script", version: 1, id, document: doc }, null, 2)}\n`
          )
        })
      );
      if (stagedFile.kind === "fallback") return legacyCreate("script", rawProjectId, body);

      const newRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        name,
        document: docText,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      const mutationId = newId();
      const writeBody: Row = {
        mutationId,
        ops: [
          { put: "script", values: newRow },
          await buildReplaceRefsOp("script", id, doc, docText, updatedAt)
        ],
        events: [
          {
            kind: "script",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt }
          }
        ]
      };
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      return scriptResponseFromRow((results && isRecord(results[0]) ? results[0] : newRow), ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return legacyCreate("script", rawProjectId, body);
      throw error;
    }
  };

  const deleteScript = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "script", format: "nodetool.script" }, id, (targetId) =>
      removed(call("documents.remove", { kind: "script", id: targetId }))
    );

  // -- Storyboard create/delete --

  const createStoryboard = async (args: Record<string, unknown>): Promise<PersistedRecordLike> => {
    const { userId: _owner, ...body } = args;
    const rawProjectId = typeof body.projectId === "string" ? body.projectId : undefined;
    if (!canUseGenericWrite()) return legacyCreate("storyboard", rawProjectId, body);
    const requestedId = typeof body.id === "string" && body.id ? body.id : undefined;
    let stagedHandle: string | null = null;
    try {
      if (requestedId) {
        const existing = await loadGenericRowById("storyboard", requestedId, [
          "id",
          "project_id",
          "name",
          "document",
          "timeline_id",
          "created_at",
          "updated_at"
        ]);
        if (existing) return storyboardResponseFromRow(existing, ownerId);
      }
      const targetProject = rawProjectId ?? "default";
      await guardCreateProject(targetProject, "storyboard");
      const answeredProj = answeredProject(ownerId, targetProject);
      const doc: Record<string, unknown> = isRecord(body.document)
        ? body.document
        : emptyStoryboardDocument();
      if (!Array.isArray(doc.shots)) {
        throw validationError("storyboard document must contain a shots array");
      }
      const id = requestedId ?? newId();
      const name = typeof body.name === "string" && body.name ? body.name : "Untitled storyboard";
      const createdAt = now().toISOString();
      const updatedAt = nextIsoAfter(createdAt, now);
      const docText = JSON.stringify(doc);

      const stagedFile = await stageOptionalProjectFile(
        "storyboard",
        "Storyboards",
        ".storyboard.json",
        "Untitled storyboard",
        answeredProj,
        id,
        name,
        async () => ({
          contentType: "application/json",
          bytes: utf8Encoder.encode(
            `${JSON.stringify({ format: "nodetool.storyboard", version: 1, id, document: doc }, null, 2)}\n`
          )
        })
      );
      if (stagedFile.kind === "fallback") return legacyCreate("storyboard", rawProjectId, body);

      const newRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        name,
        document: docText,
        revision: 1,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      const mutationId = newId();
      const writeBody: Row = {
        mutationId,
        ops: [
          { put: "storyboard", values: newRow },
          await buildReplaceRefsOp("storyboard", id, doc, docText, updatedAt)
        ],
        events: [
          {
            kind: "storyboard",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt }
          }
        ]
      };
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      return storyboardResponseFromRow((results && isRecord(results[0]) ? results[0] : newRow), ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return legacyCreate("storyboard", rawProjectId, body);
      throw error;
    }
  };

  const deleteStoryboard = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "storyboard", format: "nodetool.storyboard" }, id, (targetId) =>
      removed(call("documents.remove", { kind: "storyboard", id: targetId }))
    );

  // -- Timeline create/delete --

  const createTimelineSequence = async ({ sequence }: { sequence: unknown }): Promise<PersistedRecordLike> => {
    const body = isRecord(sequence) ? sequence : {};
    const rawProjectId =
      typeof body.projectId === "string"
        ? body.projectId
        : typeof body.project_id === "string"
          ? body.project_id
          : undefined;
    if (!canUseGenericWrite()) return legacyCreate("timeline", rawProjectId, body);
    const requestedId = typeof body.id === "string" && body.id ? body.id : undefined;
    const name = typeof body.name === "string" && body.name ? body.name : "";
    if (!name) throw validationError("name is required");
    let stagedHandle: string | null = null;
    try {
      if (requestedId) {
        const existing = await loadGenericRowById("timeline", requestedId, [
          "id",
          "project_id",
          "name",
          "fps",
          "width",
          "height",
          "duration_ms",
          "document",
          "schema_version",
          "created_at",
          "updated_at"
        ]);
        if (existing) return timelineResponseFromRow(existing, ownerId);
      }
      const targetProject = rawProjectId ?? "default";
      await guardCreateProject(targetProject, "timeline");
      const answeredProj = answeredProject(ownerId, targetProject);

      let doc: Record<string, unknown>;
      if (isRecord(body.document)) {
        doc = { ...body.document };
      } else if (Array.isArray(body.tracks) || Array.isArray(body.clips) || Array.isArray(body.markers)) {
        const extracted: Record<string, unknown> = {
          tracks: Array.isArray(body.tracks) ? body.tracks : [],
          clips: Array.isArray(body.clips) ? body.clips : [],
          markers: Array.isArray(body.markers) ? body.markers : []
        };
        for (const key of TIMELINE_MERGE_KEYS) {
          if (key in body && body[key] !== undefined) extracted[key] = body[key];
        }
        doc = extracted;
      } else {
        doc = { tracks: [], clips: [], markers: [] };
      }

      const templateId = typeof body.templateId === "string" && body.templateId ? body.templateId : undefined;
      if (templateId) {
        const tmpl = await loadGenericRowById("timeline", templateId, ["id", "document"]);
        if (!tmpl) throw Object.assign(new Error("Timeline sequence not found"), { code: "not_found" });
        const tmplDoc = parseJsonObject(tmpl.document) ?? {};
        if (doc.workingColorSpaceVersion === undefined && tmplDoc.workingColorSpaceVersion !== undefined) {
          doc.workingColorSpaceVersion = tmplDoc.workingColorSpaceVersion;
        }
        doc.templateId = text(tmpl, "id") || templateId;
      }

      if (!Array.isArray(doc.tracks) || !Array.isArray(doc.clips) || !Array.isArray(doc.markers)) {
        throw validationError("document must contain tracks, clips, and markers arrays");
      }

      const id = requestedId ?? newId();
      const fps = typeof body.fps === "number" && Number.isFinite(body.fps) ? Math.trunc(body.fps) : 30;
      const width = typeof body.width === "number" && Number.isFinite(body.width) ? Math.trunc(body.width) : 1920;
      const height = typeof body.height === "number" && Number.isFinite(body.height) ? Math.trunc(body.height) : 1080;
      const durationMs = timelineDurationMs(doc);
      const createdAt = now().toISOString();
      const updatedAt = nextIsoAfter(createdAt, now);
      const docText = JSON.stringify(doc);

      const stagedFile = await stageOptionalProjectFile(
        "timeline",
        "Timelines",
        ".timeline.json",
        "Untitled timeline",
        answeredProj,
        id,
        name,
        async () => ({
          contentType: "application/json",
          bytes: utf8Encoder.encode(
            `${JSON.stringify(
              { format: "nodetool.timeline", version: 1, id, fps, width, height, duration_ms: durationMs, document: doc },
              null,
              2
            )}\n`
          )
        })
      );
      if (stagedFile.kind === "fallback") return legacyCreate("timeline", rawProjectId, body);

      const newRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        name,
        fps,
        width,
        height,
        duration_ms: durationMs,
        document: docText,
        revision: 1,
        schema_version: DOCUMENT_SCHEMA_VERSION,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      if (writerInstance) {
        newRow.last_writer_instance = writerInstance;
      }

      const mutationId = newId();
      const writeBody: Row = {
        mutationId,
        ops: [
          { put: "timeline", values: newRow },
          await buildReplaceRefsOp("timeline", id, doc, docText, updatedAt)
        ],
        events: [
          {
            kind: "timeline",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt, schemaVersion: DOCUMENT_SCHEMA_VERSION }
          }
        ]
      };
      if (writerInstance) writeBody.writerId = writerInstance;
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      return timelineResponseFromRow((results && isRecord(results[0]) ? results[0] : newRow), ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return legacyCreate("timeline", rawProjectId, body);
      throw error;
    }
  };

  const deleteTimelineSequence = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "timeline", format: "nodetool.timeline" }, id, (targetId) =>
      removed(call("documents.remove", { kind: "timeline", id: targetId }))
    );

  // -- ImageDocument (Sketch) create/delete --

  const createImageDocument = async (args: Record<string, unknown>): Promise<PersistedRecordLike> => {
    const { userId: _owner, ...body } = args;
    const rawProjectId = typeof body.projectId === "string" ? body.projectId : undefined;
    if (!canUseGenericWrite()) return legacyCreate("image_document", rawProjectId, body);
    const requestedId = typeof body.id === "string" && body.id ? body.id : undefined;
    const name = typeof body.name === "string" && body.name ? body.name : "";
    if (!name) throw validationError("name is required");
    let stagedHandle: string | null = null;
    try {
      if (requestedId) {
        const existing = await loadGenericRowById("image_document", requestedId, [
          "id",
          "project_id",
          "name",
          "width",
          "height",
          "background_color",
          "document",
          "thumbnail_asset_id",
          "created_at",
          "updated_at"
        ]);
        if (existing) return imageDocumentResponseFromRow(existing, ownerId);
      }
      const targetProject = rawProjectId ?? "default";
      await guardCreateProject(targetProject, "image_document");
      const answeredProj = answeredProject(ownerId, targetProject);

      const id = requestedId ?? newId();
      const width = typeof body.width === "number" && Number.isFinite(body.width) ? Math.trunc(body.width) : 1024;
      const height = typeof body.height === "number" && Number.isFinite(body.height) ? Math.trunc(body.height) : 1024;
      const backgroundColor =
        typeof body.backgroundColor === "string" && body.backgroundColor ? body.backgroundColor : "#ffffff";
      const createdAt = now().toISOString();
      const updatedAt = nextIsoAfter(createdAt, now);
      const doc: Record<string, unknown> = isRecord(body.document)
        ? body.document
        : emptySketchDocument(body, createdAt);
      if (!isRecord(doc.sketch) || !Array.isArray(doc.layerBindings)) {
        throw validationError("document must contain sketch and layerBindings");
      }
      const docText = JSON.stringify(doc);

      const resolvedSketchCodec = activeSketchCodec();
      const stagedFile = await stageOptionalProjectFile(
        "image_document",
        "Sketches",
        ".sketch.ora",
        "Untitled sketch",
        answeredProj,
        id,
        name,
        async () => {
          if (!resolvedSketchCodec) return null;
          const fileObj = {
            format: "nodetool.sketch",
            version: 1,
            id,
            width,
            height,
            background_color: backgroundColor,
            workflow_id: typeof body.workflowId === "string" ? body.workflowId : null,
            document: doc
          };
          return {
            contentType: "image/openraster",
            bytes: await resolvedSketchCodec.encode(`${JSON.stringify(fileObj, null, 2)}\n`)
          };
        }
      );
      if (stagedFile.kind === "fallback") return legacyCreate("image_document", rawProjectId, body);

      const newRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        workflow_id: typeof body.workflowId === "string" ? body.workflowId : null,
        name,
        width,
        height,
        background_color: backgroundColor,
        document: docText,
        revision: 1,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      const mutationId = newId();
      const writeBody: Row = {
        mutationId,
        ops: [
          { put: "image_document", values: newRow },
          await buildReplaceRefsOp("sketch", id, doc, docText, updatedAt)
        ],
        events: [
          {
            kind: "image_document",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt }
          }
        ]
      };
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      return imageDocumentResponseFromRow((results && isRecord(results[0]) ? results[0] : newRow), ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return legacyCreate("image_document", rawProjectId, body);
      throw error;
    }
  };

  const deleteImageDocument = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "image_document", format: "nodetool.sketch", isSketch: true }, id, (targetId) =>
      removed(call("documents.remove", { kind: "image_document", id: targetId }))
    );

  // -- JsScript create/delete --

  const createJsScript = async (args: Record<string, unknown>): Promise<PersistedRecordLike> => {
    const { userId: _owner, ...body } = args;
    const rawProjectId = typeof body.projectId === "string" ? body.projectId : undefined;
    if (!canUseGenericWrite()) return legacyCreate("jsscript", rawProjectId, body);
    const requestedId = typeof body.id === "string" && body.id ? body.id : undefined;
    let stagedHandle: string | null = null;
    try {
      if (requestedId) {
        const existing = await loadGenericRowById("jsscript", requestedId, [
          "id",
          "project_id",
          "name",
          "document",
          "created_at",
          "updated_at"
        ]);
        if (existing) return jsScriptResponseFromRow(existing, ownerId);
      }
      const targetProject = rawProjectId ?? "default";
      await guardCreateProject(targetProject, "jsscript");
      const answeredProj = answeredProject(ownerId, targetProject);
      const baseDoc: Record<string, unknown> = isRecord(body.document)
        ? { ...body.document }
        : {
            schemaVersion: 1,
            description: typeof body.description === "string" ? body.description : "",
            code: typeof body.code === "string" ? body.code : "",
            inputs: [],
            outputs: [],
            secrets: [],
            timeoutSeconds: 30,
            tests: []
          };
      if (typeof body.description === "string" && baseDoc.description === undefined) {
        baseDoc.description = body.description;
      }
      if (typeof body.code === "string" && baseDoc.code === undefined) {
        baseDoc.code = body.code;
      }
      const id = requestedId ?? newId();
      const name = typeof body.name === "string" && body.name ? body.name : "Untitled script";
      const createdAt = now().toISOString();
      const updatedAt = nextIsoAfter(createdAt, now);
      const docText = JSON.stringify(baseDoc);

      const stagedFile = await stageOptionalProjectFile(
        "jsscript",
        "JsScripts",
        ".jsscript.json",
        "Untitled script",
        answeredProj,
        id,
        name,
        async () => ({
          contentType: "application/json",
          bytes: utf8Encoder.encode(
            `${JSON.stringify({ format: "nodetool.jsscript", version: 1, id, document: baseDoc }, null, 2)}\n`
          )
        })
      );
      if (stagedFile.kind === "fallback") return legacyCreate("jsscript", rawProjectId, body);

      const newRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        name,
        document: docText,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      const mutationId = newId();
      const writeBody: Row = {
        mutationId,
        ops: [
          { put: "jsscript", values: newRow },
          await buildReplaceRefsOp("jsscript", id, baseDoc, docText, updatedAt)
        ],
        events: [
          {
            kind: "jsscript",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt }
          }
        ]
      };
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      return jsScriptResponseFromRow((results && isRecord(results[0]) ? results[0] : newRow), ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return legacyCreate("jsscript", rawProjectId, body);
      throw error;
    }
  };

  const deleteJsScript = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "jsscript", format: "nodetool.jsscript" }, id, (targetId) =>
      removed(call("documents.remove", { kind: "jsscript", id: targetId }))
    );

  // -- Application create/delete --

  const createApplication = async (args: Record<string, unknown>): Promise<PersistedRecordLike> => {
    const { userId: _owner, ...body } = args;
    const rawProjectId = typeof body.projectId === "string" ? body.projectId : undefined;
    if (!canUseGenericWrite()) return legacyCreate("application", rawProjectId, body);
    const requestedId = typeof body.id === "string" ? body.id.trim() : undefined;
    if (requestedId !== undefined) {
      if (
        !requestedId ||
        requestedId.length > 128 ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(requestedId)
      ) {
        throw validationError("Invalid application id");
      }
    }
    if (!isRecord(body.document)) {
      throw validationError("INVALID_INPUT: document is required");
    }
    let stagedHandle: string | null = null;
    try {
      if (requestedId) {
        const existing = await loadGenericRowById("application", requestedId, [
          "id",
          "project_id",
          "name",
          "description",
          "document",
          "created_at",
          "updated_at"
        ]);
        if (existing) return applicationResponseFromRow(existing, ownerId);
      }
      const targetProject = rawProjectId ?? "default";
      const answeredProj = answeredProject(ownerId, targetProject);
      const id = requestedId ?? newId();
      const name = typeof body.name === "string" && body.name ? body.name : "Untitled app";
      const description = typeof body.description === "string" ? body.description : "";
      const doc = body.document;
      const createdAt = now().toISOString();
      const updatedAt = nextIsoAfter(createdAt, now);
      const docText = JSON.stringify(doc);

      const stagedFile = await stageOptionalProjectFile(
        "application",
        "Apps",
        ".app.json",
        "Untitled app",
        answeredProj,
        id,
        name,
        async () => ({
          contentType: "application/json",
          bytes: utf8Encoder.encode(
            `${JSON.stringify({ format: "nodetool.app", version: 1, id, description, document: doc }, null, 2)}\n`
          )
        })
      );
      if (stagedFile.kind === "fallback") return legacyCreate("application", rawProjectId, body);

      const newRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        name,
        description,
        document: docText,
        created_at: createdAt,
        updated_at: updatedAt
      };
      const fileOps: Row[] = [];
      if (stagedFile.kind === "staged") {
        stagedHandle = stagedFile.handle;
        newRow.file_path = stagedFile.filePath;
        newRow.file_hash = stagedFile.hash;
        newRow.file_error = null;
        fileOps.push({ publish: stagedFile.publishPath, staged: stagedFile.handle, expectHash: null });
      }
      const mutationId = newId();
      const writeBody: Row = {
        mutationId,
        ops: [
          { put: "application", values: newRow },
          await buildReplaceRefsOp("application", id, doc, docText, updatedAt)
        ],
        events: [
          {
            kind: "application",
            id,
            projectId: answeredProj,
            change: "created",
            revision: { updatedAt }
          }
        ]
      };
      if (fileOps.length > 0) writeBody.files = fileOps;

      const reply = await call("rows.write", { mutationId }, writeBody, {
        requireCapabilities: DOCUMENT_WRITE_CAPABILITIES
      });
      const payload = payloadRow(reply);
      const results = payload && Array.isArray(payload.results) ? payload.results : null;
      return applicationResponseFromRow((results && isRecord(results[0]) ? results[0] : newRow), ownerId);
    } catch (error) {
      if (stagedHandle) await discardQuietly(stagedHandle);
      if (codeOf(error) === "missing_capability") return legacyCreate("application", rawProjectId, body);
      throw error;
    }
  };

  const deleteApplication = ({ id }: { id: string }): Promise<boolean> =>
    deleteDocumentGeneric({ kind: "application", format: "nodetool.app" }, id, (targetId) =>
      removed(call("documents.remove", { kind: "application", id: targetId }))
    );

  return {
    canUseGenericWrite,
    createScript,
    updateScript,
    deleteScript,
    createStoryboard,
    updateStoryboard,
    deleteStoryboard,
    createTimelineSequence,
    updateTimelineSequence,
    deleteTimelineSequence,
    saveTimelineDocument,
    createWorkflow,
    updateWorkflow,
    deleteWorkflow,
    createImageDocument,
    updateImageDocument,
    deleteImageDocument,
    createJsScript,
    updateJsScript,
    deleteJsScript,
    createApplication,
    updateApplication,
    deleteApplication
  };
}
