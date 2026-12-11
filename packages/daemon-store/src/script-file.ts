/**
 * Shared script project-file placement, validation, and 3-way external-edit
 * merge rules for `rows.write` (daemon-generic-store.md §3.5 and T4).
 *
 * Mirrors `native/documents/src/script_writer.cpp` and
 * `packages/project-services/src/document-file-sync.ts` so native and Node
 * writers allocate identical filenames and apply identical merge/conflict rules.
 */
import { isRecord } from "@nodetool-ai/protocol";
import { scriptDocument } from "@nodetool-ai/protocol/schema-checks/scripts.js";

export const SCRIPT_FILE_DIRECTORY = "Scripts";
export const SCRIPT_FILE_SUFFIX = ".script.json";
export const SCRIPT_FILE_FORMAT = "nodetool.script";
const MAX_FILE_STEM = 100;
const MAX_FILE_SUFFIX = 100_000;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,127}$/;
// Control characters, DEL, and filesystem-reserved characters.
// eslint-disable-next-line no-control-regex -- intentionally strips ASCII control characters from filenames
const REFUSED_IN_NAME = /[\x00-\x1f\x7f<>:"/\\|?*\s]+/g;
const ID_KEYED_ARRAY_KEYS = new Set(["cast", "sections", "lines", "takes"]);

/** Split a folder-relative path into safe path segments, or null if invalid. */
export function safeRelativeKeyPath(key: string): string[] | null {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("\0")) return null;
  const parts = key.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") return null;
  }
  return parts;
}

/**
 * Derive a filesystem-safe stem for a script file name (matching
 * `save_files.cpp::fileStem` and `script_writer.cpp::scriptFileStem`).
 */
export function scriptFileStem(name: string, untitled = "Untitled script"): string {
  let cleaned = name.replace(REFUSED_IN_NAME, " ").trim();
  cleaned = cleaned.replace(/^\.+/, "");
  const codePoints = [...cleaned];
  let stem = codePoints.slice(0, MAX_FILE_STEM).join("");
  stem = stem.replace(/[. ]+$/, "").replace(/^ +/, "");
  if (!stem) return untitled;
  return WINDOWS_RESERVED.test(stem) ? `${stem}-file` : stem;
}

/**
 * Allocate the first free `Scripts/<stem>[-N].script.json` path not taken on
 * disk or recorded by another script row in the same project.
 */
export function allocateScriptFilePath(
  name: string,
  takenFileNamesLower: ReadonlySet<string>,
  recordedPathsLower: ReadonlySet<string>
): string {
  const stem = scriptFileStem(name);
  for (let n = 1; n <= MAX_FILE_SUFFIX; n += 1) {
    const fileName = `${n === 1 ? stem : `${stem}-${n}`}${SCRIPT_FILE_SUFFIX}`;
    const candidate = `${SCRIPT_FILE_DIRECTORY}/${fileName}`;
    if (!safeRelativeKeyPath(candidate)) {
      throw Object.assign(new Error(`the script file name ${candidate} is not valid`), {
        code: "validation",
        details: { field: "file_path" }
      });
    }
    if (takenFileNamesLower.has(fileName.toLowerCase())) continue;
    if (recordedPathsLower.has(candidate.toLowerCase())) continue;
    return candidate;
  }
  throw Object.assign(new Error(`No free file name for "${stem}${SCRIPT_FILE_SUFFIX}"`), {
    code: "conflict",
    details: { field: "file_path" }
  });
}

export type ParsedScriptProjectFile =
  | { ok: true; id: string | null; document: Record<string, unknown> }
  | { ok: false; error: string };

/** Parse and validate an on-disk `.script.json` project file. */
export function parseAndValidateScriptProjectFile(
  fileText: string,
  expectedId: string
): ParsedScriptProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    return { ok: false, error: "The script file on disk is not valid JSON" };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: "The script file on disk is not a JSON object" };
  }
  if (parsed.format !== SCRIPT_FILE_FORMAT) {
    return { ok: false, error: `The script file's "format" must be "${SCRIPT_FILE_FORMAT}"` };
  }
  if (parsed.version !== 1) {
    return { ok: false, error: 'The script file\'s "version" must be 1' };
  }
  let fileId: string | null = null;
  if (parsed.id !== undefined && parsed.id !== null) {
    if (typeof parsed.id !== "string" || !DOCUMENT_ID_PATTERN.test(parsed.id)) {
      return { ok: false, error: 'The script file\'s "id" is invalid' };
    }
    fileId = parsed.id;
    if (expectedId && fileId !== expectedId) {
      return { ok: false, error: `The script file on disk belongs to another script (${fileId})` };
    }
  }
  if (!isRecord(parsed.document)) {
    return { ok: false, error: 'The script file\'s "document" must be a JSON object' };
  }
  const checked = scriptDocument.safeParse(parsed.document);
  if (!checked.success) {
    const first = checked.error.issues[0];
    const path = first && first.path.length > 0 ? first.path.join(".") : "document";
    const suffix = first ? `: ${path} ${first.message}` : "";
    return { ok: false, error: `"document" on disk is not a valid script document${suffix}` };
  }
  return { ok: true, id: fileId, document: checked.data as Record<string, unknown> };
}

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

interface IndexedArray {
  valid: boolean;
  order: string[];
  byId: Map<string, Record<string, unknown>>;
}

function indexById(arr: readonly unknown[]): IndexedArray {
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
      mergedItems.set(id, mergeObjects(b, d!, i!, `${path}[${id}]`, conflicts));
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

function mergeObjects(
  base: Record<string, unknown>,
  disk: Record<string, unknown>,
  incoming: Record<string, unknown>,
  path: string,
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
        out[k] = mergeObjects(isRecord(b) ? b : {}, d, i, childPath, conflicts);
      } else if (
        ID_KEYED_ARRAY_KEYS.has(k) &&
        Array.isArray(d) &&
        Array.isArray(i) &&
        (b === undefined || Array.isArray(b))
      ) {
        out[k] = mergeIdArray(Array.isArray(b) ? b : [], d, i, childPath, conflicts);
      } else {
        conflicts.push(childPath);
      }
    }
  }
  return out;
}

export type ScriptMergeResult =
  | { ok: true; document: Record<string, unknown> }
  | { ok: false; conflicts: string[] };

/**
 * 3-way merge of an external on-disk script edit (`disk`) with an incoming
 * update (`incoming`, or `undefined` for metadata-only saves) against `base`.
 */
export function mergeScriptDocuments(
  base: Record<string, unknown>,
  disk: Record<string, unknown>,
  incoming: Record<string, unknown> | undefined
): ScriptMergeResult {
  // Formatting-only external difference (R2): keep incoming (or disk if metadata-only).
  if (sameJsonValue(disk, base)) {
    return { ok: true, document: incoming ?? disk };
  }
  // Metadata-only save or incoming did not change document: adopt validated disk edit.
  if (incoming === undefined || sameJsonValue(incoming, base)) {
    return { ok: true, document: disk };
  }
  // Identical semantic edits on both sides.
  if (sameJsonValue(disk, incoming)) {
    return { ok: true, document: incoming };
  }

  const conflicts: string[] = [];
  const merged = mergeObjects(base, disk, incoming, "document", conflicts);
  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }
  const checked = scriptDocument.safeParse(merged);
  if (!checked.success) {
    return { ok: false, conflicts: ["document"] };
  }
  return { ok: true, document: checked.data as Record<string, unknown> };
}
