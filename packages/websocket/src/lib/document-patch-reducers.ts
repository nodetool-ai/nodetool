/**
 * DI-registered Stage-A patch reducers for the six Phase 5 document kinds:
 * `image_document` (`sketch`), `application`, `jsscript`, `game`, `model3d`,
 * and `text-document` (D5 §1–2, D7 Phase 5).
 *
 * Registered exclusively in `@nodetool-ai/websocket` (and optional `cli-*`
 * features), keeping `@nodetool-ai/document-services` (`documents.bin`) 100%
 * free of `@nodetool-ai/image-editor`, `@nodetool-ai/game-runtime`,
 * `@nodetool-ai/app-runtime`, `@nodetool-ai/model3d`, and
 * `@nodetool-ai/document-cores*`.
 *
 * Every reducer produces daemon-applicable `'patch'` (RFC 6902 JSON Patch or
 * unified text diff) or `'snapshot_ref'` (content-addressed undo-blob SHA-256)
 * forward/inverse payloads so both `WorkspaceDocumentBackend` and C++
 * `nodetool-daemon` execute `undo` and `redo` natively without JS callbacks.
 */
import {
  InMemoryDocumentPatchReducerRegistry,
  type CommitDocumentPatchRequest,
  type DocumentCoreApplyPayloadArgs,
  type DocumentCoreBatchEvalArgs,
  type DocumentCoreOpEvalArgs,
  type DocumentCoreTransitionResult,
  type DocumentPatchReducer,
  type DocumentPatchReducerRegistry
} from "@nodetool-ai/document-services/backend";
import {
  SKETCH_LAYER_BLOB_REF_PATTERN,
  applicationOperationSchema,
  deriveDeterministicDocumentId,
  gameOperationSchema,
  isRecord,
  jsScriptOperationSchema,
  model3dOperationSchema,
  sketchOperationSchema,
  textDocumentOperationSchema,
  type ApplicationOperation,
  type DocumentDelta,
  type DocumentUndoPayloadFormat,
  type GameOperation,
  type JsScriptOperation,
  type Model3dOperation,
  type SketchOperation,
  type TextDocumentOperation
} from "@nodetool-ai/protocol";
import {
  UNDO_BLOB_SHA256_PATTERN,
  externalizeSketchLayerBlobs,
  sha256HexOfBytes,
  type UndoBlobStore
} from "./document-undo-blobs.js";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

// ── RFC 6902 JSON Patch ─────────────────────────────────────────────────────

export type JsonPatchOperation =
  | { readonly op: "add"; readonly path: string; readonly value: unknown }
  | { readonly op: "remove"; readonly path: string }
  | { readonly op: "replace"; readonly path: string; readonly value: unknown };

function escapeJsonPointerToken(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

function unescapeJsonPointerToken(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

function parseJsonPointer(pointer: string): string[] {
  if (pointer === "") {
    return [];
  }
  if (!pointer.startsWith("/")) {
    throw new Error(`Invalid JSON Pointer "${pointer}" (must start with "/")`);
  }
  return pointer.slice(1).split("/").map(unescapeJsonPointerToken);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

/**
 * Compute a deterministic RFC 6902 JSON Patch transforming `prev` into `next`.
 */
export function diffJsonPatch(
  prev: unknown,
  next: unknown,
  basePath = ""
): JsonPatchOperation[] {
  if (deepEqual(prev, next)) {
    return [];
  }
  if (isRecord(prev) && isRecord(next)) {
    const ops: JsonPatchOperation[] = [];
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(next);
    for (const key of prevKeys) {
      if (!Object.hasOwn(next, key) || next[key] === undefined) {
        ops.push({
          op: "remove",
          path: `${basePath}/${escapeJsonPointerToken(key)}`
        });
      }
    }
    for (const key of nextKeys) {
      const nextVal = next[key];
      if (nextVal === undefined) continue;
      const childPath = `${basePath}/${escapeJsonPointerToken(key)}`;
      if (!Object.hasOwn(prev, key) || prev[key] === undefined) {
        ops.push({ op: "add", path: childPath, value: structuredClone(nextVal) });
      } else {
        ops.push(...diffJsonPatch(prev[key], nextVal, childPath));
      }
    }
    return ops;
  }
  return [{ op: "replace", path: basePath, value: structuredClone(next) }];
}

/**
 * Apply an RFC 6902 JSON Patch array without mutating `doc`.
 */
export function applyJsonPatch(
  doc: unknown,
  patch: readonly JsonPatchOperation[]
): unknown {
  let current: unknown = structuredClone(doc);
  for (const step of patch) {
    const tokens = parseJsonPointer(step.path);
    if (tokens.length === 0) {
      if (step.op === "remove") {
        current = null;
      } else {
        current = structuredClone(step.value);
      }
      continue;
    }
    let parent: unknown = current;
    for (let i = 0; i < tokens.length - 1; i += 1) {
      const seg = tokens[i]!;
      if (Array.isArray(parent)) {
        const idx = Number(seg);
        if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
          throw new Error(`JSON Patch path "${step.path}" array index out of bounds`);
        }
        parent = parent[idx];
      } else if (isRecord(parent)) {
        parent = parent[seg];
      } else {
        throw new Error(`JSON Patch path "${step.path}" traverses non-container`);
      }
    }
    const leaf = tokens[tokens.length - 1]!;
    if (Array.isArray(parent)) {
      if (step.op === "add") {
        if (leaf === "-") {
          parent.push(structuredClone(step.value));
        } else {
          const idx = Number(leaf);
          if (!Number.isInteger(idx) || idx < 0 || idx > parent.length) {
            throw new Error(`JSON Patch add index out of bounds at "${step.path}"`);
          }
          parent.splice(idx, 0, structuredClone(step.value));
        }
      } else if (step.op === "remove") {
        const idx = Number(leaf);
        if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
          throw new Error(`JSON Patch remove index out of bounds at "${step.path}"`);
        }
        parent.splice(idx, 1);
      } else if (step.op === "replace") {
        const idx = Number(leaf);
        if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
          throw new Error(`JSON Patch replace index out of bounds at "${step.path}"`);
        }
        parent[idx] = structuredClone(step.value);
      }
    } else if (isRecord(parent)) {
      if (leaf === "__proto__" || leaf === "constructor" || leaf === "prototype") {
        throw new Error(`JSON Patch forbids prototype key "${leaf}"`);
      }
      if (step.op === "remove") {
        delete parent[leaf];
      } else {
        parent[leaf] = structuredClone(step.value);
      }
    } else {
      throw new Error(`JSON Patch target parent at "${step.path}" is not a container`);
    }
  }
  return current;
}

function parseJsonPatchPayload(payload: string): JsonPatchOperation[] {
  const parsed: unknown = JSON.parse(payload);
  if (!Array.isArray(parsed)) {
    throw new Error("Expected RFC 6902 JSON Patch array");
  }
  const ops: JsonPatchOperation[] = [];
  for (const item of parsed) {
    if (!isRecord(item) || typeof item["path"] !== "string") {
      throw new Error("Invalid RFC 6902 JSON Patch operation");
    }
    const op = item["op"];
    if (op === "remove") {
      ops.push({ op: "remove", path: item["path"] });
    } else if (op === "add" || op === "replace") {
      ops.push({ op, path: item["path"], value: item["value"] });
    } else {
      throw new Error(`Unsupported RFC 6902 op "${String(op)}"`);
    }
  }
  return ops;
}

// ── Unified Text Diff (for `text-document`) ─────────────────────────────────

function splitTextLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text.length === 0) {
    return { lines: [], trailingNewline: false };
  }
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), trailingNewline };
}

function joinTextLines(lines: readonly string[], trailingNewline: boolean): string {
  if (lines.length === 0) {
    return "";
  }
  return trailingNewline ? `${lines.join("\n")}\n` : lines.join("\n");
}

/**
 * Create a compact, lossless unified diff from `prevText` to `nextText`,
 * preserving exact trailing-newline state via `\\ No newline at end of file`.
 */
export function createUnifiedDiff(prevText: string, nextText: string): string {
  if (prevText === nextText) {
    return "";
  }
  const prev = splitTextLines(prevText);
  const next = splitTextLines(nextText);

  let prefix = 0;
  const minLen = Math.min(prev.lines.length, next.lines.length);
  while (prefix < minLen && prev.lines[prefix] === next.lines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < prev.lines.length - prefix &&
    suffix < next.lines.length - prefix &&
    prev.lines[prev.lines.length - 1 - suffix] ===
      next.lines[next.lines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  // If only trailing-newline changed, include the final line in the hunk.
  if (
    prefix + suffix === prev.lines.length &&
    prefix + suffix === next.lines.length &&
    prev.trailingNewline !== next.trailingNewline &&
    suffix > 0
  ) {
    suffix -= 1;
  }

  const context = 2;
  const hunkStart = Math.max(0, prefix - context);
  const prevEnd = Math.min(prev.lines.length, prev.lines.length - suffix + context);
  const nextEnd = Math.min(next.lines.length, next.lines.length - suffix + context);

  const oldCount = prevEnd - hunkStart;
  const newCount = nextEnd - hunkStart;
  const oldStart = oldCount === 0 ? hunkStart : hunkStart + 1;
  const newStart = newCount === 0 ? hunkStart : hunkStart + 1;

  const out: string[] = [
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`
  ];

  // Leading context
  for (let i = hunkStart; i < prefix; i += 1) {
    out.push(` ${prev.lines[i]!}`);
  }
  // Removed lines
  const prevChangedEnd = prev.lines.length - suffix;
  for (let i = prefix; i < prevChangedEnd; i += 1) {
    out.push(`-${prev.lines[i]!}`);
  }
  if (
    prevChangedEnd === prev.lines.length &&
    prev.lines.length > 0 &&
    !prev.trailingNewline &&
    suffix === 0
  ) {
    out.push("\\ No newline at end of file");
  }
  // Added lines
  const nextChangedEnd = next.lines.length - suffix;
  for (let i = prefix; i < nextChangedEnd; i += 1) {
    out.push(`+${next.lines[i]!}`);
  }
  if (
    nextChangedEnd === next.lines.length &&
    next.lines.length > 0 &&
    !next.trailingNewline &&
    suffix === 0
  ) {
    out.push("\\ No newline at end of file");
  }
  // Trailing context
  for (let i = prevChangedEnd; i < prevEnd; i += 1) {
    out.push(` ${prev.lines[i]!}`);
  }
  if (
    prevEnd === prev.lines.length &&
    nextEnd === next.lines.length &&
    suffix > 0 &&
    prev.lines.length > 0 &&
    !prev.trailingNewline &&
    !next.trailingNewline
  ) {
    out.push("\\ No newline at end of file");
  }

  return `${out.join("\n")}\n`;
}

const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Apply a unified diff produced by `createUnifiedDiff` (or standard `diff -u`)
 * to `baseText`, validating context and removed lines.
 */
export function applyUnifiedDiff(baseText: string, diffText: string): string {
  const trimmed = diffText.trimEnd();
  if (trimmed.length === 0) {
    return baseText;
  }
  const base = splitTextLines(baseText);
  const diffLines = trimmed.split("\n");
  const result: string[] = [];
  let cursor = 0;
  let resultTrailingNewline = base.trailingNewline;
  let i = 0;

  while (i < diffLines.length) {
    const line = diffLines[i]!;
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      i += 1;
      continue;
    }
    const header = HUNK_HEADER_PATTERN.exec(line);
    if (!header) {
      throw new Error(`Unexpected unified diff line: "${line}"`);
    }
    const oldStart = Number(header[1]);
    const oldCount = header[2] !== undefined ? Number(header[2]) : 1;
    const newCount = header[4] !== undefined ? Number(header[4]) : 1;
    const targetStart = oldCount === 0 ? oldStart : oldStart - 1;
    if (targetStart < cursor || targetStart > base.lines.length) {
      throw new Error(`Unified diff hunk start ${oldStart} out of range`);
    }
    while (cursor < targetStart) {
      result.push(base.lines[cursor]!);
      cursor += 1;
    }

    i += 1;
    let consumedOld = 0;
    let producedNew = 0;
    let lastKind: " " | "-" | "+" | null = null;
    let sawNoNewlineOnNew = false;
    let sawAddedOrContextAtEnd = false;

    while (i < diffLines.length && !HUNK_HEADER_PATTERN.test(diffLines[i]!)) {
      const entry = diffLines[i]!;
      if (entry === "\\ No newline at end of file") {
        if (lastKind === "+" || lastKind === " ") {
          sawNoNewlineOnNew = true;
        }
        i += 1;
        continue;
      }
      const prefixChar = entry[0];
      const text = entry.slice(1);
      if (prefixChar === " ") {
        if (base.lines[cursor] !== text) {
          throw new Error(
            `Unified diff context mismatch at line ${cursor + 1}`
          );
        }
        result.push(text);
        cursor += 1;
        consumedOld += 1;
        producedNew += 1;
        lastKind = " ";
        sawAddedOrContextAtEnd = true;
      } else if (prefixChar === "-") {
        if (base.lines[cursor] !== text) {
          throw new Error(
            `Unified diff deletion mismatch at line ${cursor + 1}`
          );
        }
        cursor += 1;
        consumedOld += 1;
        lastKind = "-";
      } else if (prefixChar === "+") {
        result.push(text);
        producedNew += 1;
        lastKind = "+";
        sawAddedOrContextAtEnd = true;
      } else {
        throw new Error(`Invalid unified diff line prefix "${entry}"`);
      }
      i += 1;
    }

    if (consumedOld !== oldCount || producedNew !== newCount) {
      throw new Error(
        `Unified diff hunk line count mismatch (expected -${oldCount}/+${newCount}, got -${consumedOld}/+${producedNew})`
      );
    }
    if (cursor === base.lines.length) {
      if (sawNoNewlineOnNew) {
        resultTrailingNewline = false;
      } else if (sawAddedOrContextAtEnd && lastKind === "+") {
        resultTrailingNewline = true;
      } else if (result.length === 0) {
        resultTrailingNewline = false;
      }
    }
  }

  while (cursor < base.lines.length) {
    result.push(base.lines[cursor]!);
    cursor += 1;
  }
  return joinTextLines(result, resultTrailingNewline);
}

// ── Snapshot Ref Helper ─────────────────────────────────────────────────────

export interface SnapshotRefEnvelope {
  readonly sha256: string;
  readonly contentType?: string;
  readonly metadata?: Record<string, unknown>;
}

export function parseSnapshotRefPayload(payload: string): SnapshotRefEnvelope {
  const trimmed = payload.trim();
  if (UNDO_BLOB_SHA256_PATTERN.test(trimmed)) {
    return { sha256: trimmed };
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!isRecord(parsed)) {
    throw new Error("snapshot_ref payload must be a sha256 hex string or JSON object");
  }
  const sha =
    typeof parsed["sha256"] === "string"
      ? parsed["sha256"]
      : typeof parsed["blobSha256"] === "string"
        ? parsed["blobSha256"]
        : null;
  if (!sha || !UNDO_BLOB_SHA256_PATTERN.test(sha)) {
    throw new Error("snapshot_ref payload is missing a valid 64-hex sha256");
  }
  return {
    sha256: sha,
    ...(typeof parsed["contentType"] === "string" && {
      contentType: parsed["contentType"]
    }),
    ...(isRecord(parsed["metadata"]) && { metadata: parsed["metadata"] })
  };
}

// ── Shared Batch Runner Helper ──────────────────────────────────────────────

async function runBatchTransition(
  kind: DocumentDelta["kind"],
  initialDoc: unknown,
  ops: readonly unknown[],
  applySingle: (
    doc: unknown,
    op: unknown,
    batchOpIndex: number
  ) => Promise<DocumentCoreTransitionResult>
): Promise<DocumentCoreTransitionResult> {
  let working = structuredClone(initialDoc);
  let anyChanged = false;
  let lastDelta: DocumentDelta | undefined;
  let lastFileBytes: Uint8Array | undefined;
  const mergedIdMap: Record<string, string> = {};
  let payloadFormat: DocumentUndoPayloadFormat = "patch";

  for (let i = 0; i < ops.length; i += 1) {
    const step = await applySingle(working, ops[i], i);
    if (!step.ok) {
      return {
        ok: false,
        errorCode: step.errorCode,
        message: step.message,
        failedIndex: i,
        details: step.details
      };
    }
    if (step.changed) {
      anyChanged = true;
    }
    working = step.nextDocument;
    payloadFormat = step.payloadFormat;
    if (step.delta !== undefined) lastDelta = step.delta;
    if (step.fileBytes !== undefined) lastFileBytes = step.fileBytes;
    if (step.idMap) {
      Object.assign(mergedIdMap, step.idMap);
    }
  }

  const nextDocumentJson = JSON.stringify(working);
  if (kind === "text-document") {
    const prevText = extractTextContent(initialDoc);
    const nextText = extractTextContent(working);
    const forwardDiff = createUnifiedDiff(prevText, nextText);
    const inverseDiff = createUnifiedDiff(nextText, prevText);
    const bytes = utf8Encoder.encode(nextText);
    return {
      ok: true,
      changed: anyChanged,
      nextDocument: working,
      nextDocumentJson,
      payloadFormat: "patch",
      forwardPayload: JSON.stringify({ format: "unified_diff", diff: forwardDiff }),
      inversePayload: JSON.stringify({ format: "unified_diff", diff: inverseDiff }),
      fileBytes: bytes,
      delta: {
        kind: "text-document",
        unifiedDiff: forwardDiff,
        lineCount: nextText.length === 0 ? 0 : nextText.split("\n").length,
        byteLength: bytes.byteLength,
        contentHash: sha256HexOfBytes(bytes)
      }
    };
  }

  const forwardPatch = diffJsonPatch(initialDoc, working);
  const inversePatch = diffJsonPatch(working, initialDoc);
  return {
    ok: true,
    changed: anyChanged,
    nextDocument: working,
    nextDocumentJson,
    payloadFormat,
    forwardPayload: JSON.stringify(forwardPatch),
    inversePayload: JSON.stringify(inversePatch),
    ...(lastDelta !== undefined && { delta: lastDelta }),
    ...(lastFileBytes !== undefined && { fileBytes: lastFileBytes }),
    ...(Object.keys(mergedIdMap).length > 0 && { idMap: mergedIdMap })
  };
}

// ── Shared Options ──────────────────────────────────────────────────────────

export interface StageAPatchReducerOptions {
  /**
   * Resolve the content-addressed `UndoBlobStore` for a document. Used by
   * `image_document` (base64 externalization), `model3d` (`.glb` snapshot_ref),
   * and `game` (optional `snapshot_ref` draft blobs).
   */
  readonly resolveUndoBlobStore?: (ctx: {
    readonly userId?: string;
    readonly projectId?: string;
  }) => Promise<UndoBlobStore | null> | UndoBlobStore | null;
}

async function getStoreForDoc(
  options: StageAPatchReducerOptions,
  doc: unknown
): Promise<UndoBlobStore | null> {
  if (!options.resolveUndoBlobStore) return null;
  const rec = isRecord(doc) ? doc : {};
  const userId =
    typeof rec["user_id"] === "string"
      ? rec["user_id"]
      : typeof rec["userId"] === "string"
        ? rec["userId"]
        : undefined;
  const projectId =
    typeof rec["project_id"] === "string"
      ? rec["project_id"]
      : typeof rec["projectId"] === "string"
        ? rec["projectId"]
        : undefined;
  return options.resolveUndoBlobStore({ userId, projectId });
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. SKETCH (`image_document`) REDUCER
// ═══════════════════════════════════════════════════════════════════════════

function ensureSketchStructure(doc: unknown): {
  envelope: Record<string, unknown>;
  sketch: Record<string, unknown>;
  layers: Array<Record<string, unknown>>;
  bindings: Array<Record<string, unknown>>;
} {
  const envelope: Record<string, unknown> = isRecord(doc)
    ? structuredClone(doc)
    : {};
  let sketch: Record<string, unknown>;
  if (isRecord(envelope["sketch"])) {
    sketch = envelope["sketch"];
  } else {
    sketch = {
      version: 1,
      canvas: { width: 1024, height: 1024, backgroundColor: "#ffffff" },
      layers: [],
      activeLayerId: ""
    };
    envelope["sketch"] = sketch;
  }
  if (!Array.isArray(sketch["layers"])) {
    sketch["layers"] = [];
  }
  if (!Array.isArray(envelope["layerBindings"])) {
    envelope["layerBindings"] = [];
  }
  return {
    envelope,
    sketch,
    layers: sketch["layers"] as Array<Record<string, unknown>>,
    bindings: envelope["layerBindings"] as Array<Record<string, unknown>>
  };
}

function createSketchPatchReducer(
  options: StageAPatchReducerOptions
): DocumentPatchReducer {
  const applySingle = async (
    document: unknown,
    rawOp: unknown,
    idSeed: string,
    batchOpIndex: number
  ): Promise<DocumentCoreTransitionResult> => {
    const parsed = sketchOperationSchema.safeParse(rawOp);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "validation",
        message: parsed.error.issues.map((i) => i.message).join("; ")
      };
    }
    const op: SketchOperation = parsed.data;
    const prev = structuredClone(document);
    const state = ensureSketchStructure(prev);
    const { envelope, sketch, layers, bindings } = state;
    const idMap: Record<string, string> = {};
    let delta: DocumentDelta = { kind: "image_document" };

    switch (op.op) {
      case "addLayer": {
        const layerId =
          op.layer.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        if (layers.some((l) => l["id"] === layerId)) {
          return {
            ok: false,
            errorCode: "validation",
            message: `Layer "${layerId}" already exists`
          };
        }
        const newLayer: Record<string, unknown> = { ...op.layer, id: layerId };
        const insertAt =
          op.index !== undefined ? Math.min(op.index, layers.length) : layers.length;
        layers.splice(insertAt, 0, newLayer);
        idMap["layer"] = layerId;
        delta = {
          kind: "image_document",
          layers: {
            upserted: [newLayer],
            order: layers.map((l) => String(l["id"] ?? ""))
          }
        };
        break;
      }
      case "removeLayer": {
        const idx = layers.findIndex((l) => l["id"] === op.layerId);
        if (idx < 0) {
          return {
            ok: false,
            errorCode: "validation",
            message: `Layer "${op.layerId}" not found`
          };
        }
        const removedIds = new Set<string>([op.layerId]);
        if (op.cascadeChildren) {
          let grew = true;
          while (grew) {
            grew = false;
            for (const l of layers) {
              const lid = String(l["id"] ?? "");
              const pid = typeof l["parentId"] === "string" ? l["parentId"] : null;
              if (pid && removedIds.has(pid) && !removedIds.has(lid)) {
                removedIds.add(lid);
                grew = true;
              }
            }
          }
        } else {
          for (const l of layers) {
            if (l["parentId"] === op.layerId) {
              l["parentId"] = null;
            }
          }
        }
        sketch["layers"] = layers.filter((l) => !removedIds.has(String(l["id"] ?? "")));
        if (typeof sketch["activeLayerId"] === "string" && removedIds.has(sketch["activeLayerId"])) {
          sketch["activeLayerId"] = "";
        }
        if (typeof sketch["maskLayerId"] === "string" && removedIds.has(sketch["maskLayerId"])) {
          sketch["maskLayerId"] = null;
        }
        delta = {
          kind: "image_document",
          layers: { removed: [...removedIds] }
        };
        break;
      }
      case "updateLayer": {
        const layer = layers.find((l) => l["id"] === op.layerId);
        if (!layer) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        Object.assign(layer, op.patch);
        delta = { kind: "image_document", layers: { upserted: [layer] } };
        break;
      }
      case "setLayerVisibility": {
        const layer = layers.find((l) => l["id"] === op.layerId);
        if (!layer) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        layer["visible"] = op.visible;
        delta = { kind: "image_document", layers: { upserted: [layer] } };
        break;
      }
      case "setLayerOpacity": {
        const layer = layers.find((l) => l["id"] === op.layerId);
        if (!layer) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        layer["opacity"] = op.opacity;
        delta = { kind: "image_document", layers: { upserted: [layer] } };
        break;
      }
      case "setLayerBlendMode": {
        const layer = layers.find((l) => l["id"] === op.layerId);
        if (!layer) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        layer["blendMode"] = op.blendMode;
        delta = { kind: "image_document", layers: { upserted: [layer] } };
        break;
      }
      case "setLayerTransform": {
        const layer = layers.find((l) => l["id"] === op.layerId);
        if (!layer) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        const prevTransform = isRecord(layer["transform"]) ? layer["transform"] : {};
        layer["transform"] = { ...prevTransform, ...op.transform };
        delta = { kind: "image_document", layers: { upserted: [layer] } };
        break;
      }
      case "setLayerBlobRef": {
        const layer = layers.find((l) => l["id"] === op.layerId);
        if (!layer) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        layer["blobRef"] = op.blobRef;
        layer["data"] = op.blobRef;
        if (op.contentBounds !== undefined) {
          layer["contentBounds"] = op.contentBounds;
        }
        delta = { kind: "image_document", layers: { upserted: [layer] } };
        break;
      }
      case "reorderLayers": {
        const byId = new Map(layers.map((l) => [String(l["id"] ?? ""), l]));
        const reordered: Array<Record<string, unknown>> = [];
        const seen = new Set<string>();
        for (const id of op.orderedLayerIds) {
          const found = byId.get(id);
          if (!found) {
            return { ok: false, errorCode: "validation", message: `Layer "${id}" not found` };
          }
          if (!seen.has(id)) {
            reordered.push(found);
            seen.add(id);
          }
        }
        for (const l of layers) {
          const id = String(l["id"] ?? "");
          if (!seen.has(id)) reordered.push(l);
        }
        sketch["layers"] = reordered;
        delta = {
          kind: "image_document",
          layers: { order: reordered.map((l) => String(l["id"] ?? "")) }
        };
        break;
      }
      case "moveLayer": {
        const idx = layers.findIndex((l) => l["id"] === op.layerId);
        if (idx < 0) {
          return { ok: false, errorCode: "validation", message: `Layer "${op.layerId}" not found` };
        }
        const [moved] = layers.splice(idx, 1);
        moved!["parentId"] = op.parentId;
        const targetIndex =
          op.index !== undefined ? Math.min(op.index, layers.length) : layers.length;
        layers.splice(targetIndex, 0, moved!);
        delta = {
          kind: "image_document",
          layers: {
            upserted: [moved!],
            order: layers.map((l) => String(l["id"] ?? ""))
          }
        };
        break;
      }
      case "setActiveLayer": {
        sketch["activeLayerId"] = op.layerId ?? "";
        delta = {
          kind: "image_document",
          meta: { set: { activeLayerId: op.layerId }, unset: [] }
        };
        break;
      }
      case "setMaskLayer": {
        sketch["maskLayerId"] = op.layerId;
        delta = {
          kind: "image_document",
          meta: { set: { maskLayerId: op.layerId }, unset: [] }
        };
        break;
      }
      case "setCanvas": {
        const prevCanvas = isRecord(sketch["canvas"])
          ? sketch["canvas"]
          : { width: 1024, height: 1024, backgroundColor: "#ffffff" };
        const nextCanvas = {
          ...prevCanvas,
          ...(op.width !== undefined && { width: op.width }),
          ...(op.height !== undefined && { height: op.height }),
          ...(op.backgroundColor !== undefined && {
            backgroundColor: op.backgroundColor
          })
        };
        sketch["canvas"] = nextCanvas;
        delta = {
          kind: "image_document",
          canvas: {
            ...(op.width !== undefined && { width: op.width }),
            ...(op.height !== undefined && { height: op.height }),
            ...(op.backgroundColor !== undefined && {
              backgroundColor: op.backgroundColor
            })
          }
        };
        break;
      }
      case "upsertLayerBinding": {
        const idx = bindings.findIndex((b) => b["layerId"] === op.binding.layerId);
        if (idx >= 0) {
          bindings[idx] = structuredClone(op.binding);
        } else {
          bindings.push(structuredClone(op.binding));
        }
        delta = {
          kind: "image_document",
          bindings: { upserted: [op.binding] }
        };
        break;
      }
      case "removeLayerBinding": {
        const beforeLen = bindings.length;
        envelope["layerBindings"] = bindings.filter(
          (b) => b["layerId"] !== op.layerId
        );
        if ((envelope["layerBindings"] as unknown[]).length === beforeLen) {
          return {
            ok: false,
            errorCode: "validation",
            message: `Layer binding "${op.layerId}" not found`
          };
        }
        delta = {
          kind: "image_document",
          bindings: { removed: [op.layerId] }
        };
        break;
      }
      case "setSketchSetup": {
        if (op.setup === null) {
          delete sketch["setup"];
          delta = { kind: "image_document", meta: { set: {}, unset: ["setup"] } };
        } else {
          sketch["setup"] = structuredClone(op.setup);
          delta = {
            kind: "image_document",
            meta: { set: { setup: op.setup }, unset: [] }
          };
        }
        break;
      }
      case "replaceSketch": {
        const replaced = structuredClone(op.document);
        for (const key of Object.keys(envelope)) {
          delete envelope[key];
        }
        Object.assign(envelope, replaced);
        delta = {
          kind: "image_document",
          meta: { set: { replaced: true }, unset: [] }
        };
        break;
      }
    }

    // Externalize any inline base64 raster payloads before persisting undo patch.
    let finalDoc: Record<string, unknown> = envelope;
    const store = await getStoreForDoc(options, prev);
    if (store) {
      const ext = await externalizeSketchLayerBlobs(envelope, store);
      finalDoc = ext.document;
    }

    const forwardPatch = diffJsonPatch(prev, finalDoc);
    const inversePatch = diffJsonPatch(finalDoc, prev);
    const nextDocumentJson = JSON.stringify(finalDoc);

    return {
      ok: true,
      changed: forwardPatch.length > 0,
      nextDocument: finalDoc,
      nextDocumentJson,
      payloadFormat: "patch",
      forwardPayload: JSON.stringify(forwardPatch),
      inversePayload: JSON.stringify(inversePatch),
      delta,
      ...(Object.keys(idMap).length > 0 && { idMap })
    };
  };

  return {
    kind: "image_document",
    applyOp: ({ document, op, idSeed, batchOpIndex = 0 }) =>
      applySingle(document, op, idSeed, batchOpIndex),
    applyBatch: ({ document, ops, idSeed }) =>
      runBatchTransition("image_document", document, ops, (doc, op, idx) =>
        applySingle(doc, op, idSeed, idx)
      ),
    async applyPayload({ document, payloadFormat, payload }) {
      try {
        if (payloadFormat === "snapshot_ref") {
          const ref = parseSnapshotRefPayload(payload);
          const store = await getStoreForDoc(options, document);
          if (!store) {
            return {
              ok: false,
              errorCode: "validation",
              message: "UndoBlobStore is required to apply snapshot_ref payload"
            };
          }
          const bytes = await store.readUndoBlob(ref.sha256);
          if (!bytes) {
            return {
              ok: false,
              errorCode: "validation",
              message: `Missing sketch undo blob "${ref.sha256}"`
            };
          }
          const nextJson = utf8Decoder.decode(bytes);
          const nextDoc: unknown = JSON.parse(nextJson);
          return {
            ok: true,
            nextDocument: nextDoc,
            nextDocumentJson: nextJson,
            delta: { kind: "image_document", meta: { set: { restored: true }, unset: [] } }
          };
        }
        const patchOps = parseJsonPatchPayload(payload);
        const nextDoc = applyJsonPatch(document, patchOps);
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: JSON.stringify(nextDoc),
          delta: { kind: "image_document" }
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: "validation",
          message: error instanceof Error ? error.message : String(error)
        };
      }
    },
    async validatePatch({ document, request }) {
      const baseJson = request.nextDocumentJson ?? JSON.stringify(document);
      let parsed: unknown;
      try {
        parsed = JSON.parse(baseJson);
      } catch {
        return { ok: false, message: "nextDocumentJson is not valid JSON" };
      }
      const store = await getStoreForDoc(options, document);
      if (store && isRecord(parsed)) {
        const ext = await externalizeSketchLayerBlobs(parsed, store);
        return {
          ok: true,
          nextDocument: ext.document,
          nextDocumentJson: JSON.stringify(ext.document)
        };
      }
      return { ok: true, nextDocument: parsed, nextDocumentJson: baseJson };
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. APPLICATION (`application`) REDUCER
// ═══════════════════════════════════════════════════════════════════════════

function ensureApplicationDoc(doc: unknown): Record<string, unknown> {
  const next: Record<string, unknown> = isRecord(doc) ? structuredClone(doc) : {};
  if (typeof next["schemaVersion"] !== "number") next["schemaVersion"] = 1;
  if (!isRecord(next["ui"])) {
    next["ui"] = { root: { props: {} }, content: [], zones: {} };
  }
  const ui = next["ui"] as Record<string, unknown>;
  if (!isRecord(ui["root"])) ui["root"] = { props: {} };
  if (!Array.isArray(ui["content"])) ui["content"] = [];
  if (!Array.isArray(next["operations"])) next["operations"] = [];
  if (!Array.isArray(next["resources"])) next["resources"] = [];
  if (!Array.isArray(next["variables"])) next["variables"] = [];
  return next;
}

function getUiZoneList(
  ui: Record<string, unknown>,
  zone?: string
): Array<Record<string, unknown>> {
  if (!zone) {
    if (!Array.isArray(ui["content"])) ui["content"] = [];
    return ui["content"] as Array<Record<string, unknown>>;
  }
  if (!isRecord(ui["zones"])) ui["zones"] = {};
  const zones = ui["zones"] as Record<string, unknown>;
  if (!Array.isArray(zones[zone])) zones[zone] = [];
  return zones[zone] as Array<Record<string, unknown>>;
}

function uiNodeIdOf(item: unknown): string | null {
  if (!isRecord(item) || !isRecord(item["props"])) return null;
  const id = item["props"]["id"];
  return typeof id === "string" ? id : null;
}

function createApplicationPatchReducer(): DocumentPatchReducer {
  const applySingle = async (
    document: unknown,
    rawOp: unknown,
    idSeed: string,
    batchOpIndex: number
  ): Promise<DocumentCoreTransitionResult> => {
    const parsed = applicationOperationSchema.safeParse(rawOp);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "validation",
        message: parsed.error.issues.map((i) => i.message).join("; ")
      };
    }
    const op: ApplicationOperation = parsed.data;
    const prev = structuredClone(document);
    const next = ensureApplicationDoc(prev);
    const operations = next["operations"] as Array<Record<string, unknown>>;
    const variables = next["variables"] as Array<Record<string, unknown>>;
    const resources = next["resources"] as Array<Record<string, unknown>>;
    const ui = next["ui"] as Record<string, unknown>;
    const idMap: Record<string, string> = {};
    let delta: DocumentDelta = { kind: "application" };

    switch (op.op) {
      case "addOperation": {
        const id =
          op.operation.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        if (operations.some((item) => item["id"] === id)) {
          return { ok: false, errorCode: "validation", message: `Operation "${id}" already exists` };
        }
        const created: Record<string, unknown> = {
          inputs: {},
          outputs: {},
          policy: "replace",
          ...op.operation,
          id,
          name: op.operation.name ?? id
        };
        operations.push(created);
        idMap["operation"] = id;
        delta = { kind: "application", operations: { upserted: [created] } };
        break;
      }
      case "updateOperation": {
        const found = operations.find((item) => item["id"] === op.operationId);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Operation "${op.operationId}" not found` };
        }
        Object.assign(found, op.patch, { id: op.operationId });
        delta = { kind: "application", operations: { upserted: [found] } };
        break;
      }
      case "removeOperation": {
        const idx = operations.findIndex((item) => item["id"] === op.operationId);
        if (idx < 0) {
          return { ok: false, errorCode: "validation", message: `Operation "${op.operationId}" not found` };
        }
        operations.splice(idx, 1);
        delta = { kind: "application", operations: { removed: [op.operationId] } };
        break;
      }
      case "addVariable": {
        const id =
          op.variable.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        if (variables.some((item) => item["id"] === id)) {
          return { ok: false, errorCode: "validation", message: `Variable "${id}" already exists` };
        }
        const created: Record<string, unknown> = {
          scope: "instance",
          persist: false,
          ...op.variable,
          id,
          name: op.variable.name ?? id
        };
        variables.push(created);
        idMap["variable"] = id;
        delta = { kind: "application", variables: { upserted: [created] } };
        break;
      }
      case "updateVariable": {
        const found = variables.find((item) => item["id"] === op.variableId);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Variable "${op.variableId}" not found` };
        }
        Object.assign(found, op.patch, { id: op.variableId });
        delta = { kind: "application", variables: { upserted: [found] } };
        break;
      }
      case "removeVariable": {
        const idx = variables.findIndex((item) => item["id"] === op.variableId);
        if (idx < 0) {
          return { ok: false, errorCode: "validation", message: `Variable "${op.variableId}" not found` };
        }
        variables.splice(idx, 1);
        delta = { kind: "application", variables: { removed: [op.variableId] } };
        break;
      }
      case "addResource": {
        const id =
          op.resource.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        if (resources.some((item) => item["id"] === id)) {
          return { ok: false, errorCode: "validation", message: `Resource "${id}" already exists` };
        }
        const created: Record<string, unknown> = {
          operations: ["read"],
          ...op.resource,
          id,
          name: op.resource.name ?? id
        };
        resources.push(created);
        idMap["resource"] = id;
        delta = { kind: "application", resources: { upserted: [created] } };
        break;
      }
      case "updateResource": {
        const found = resources.find((item) => item["id"] === op.resourceId);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Resource "${op.resourceId}" not found` };
        }
        Object.assign(found, op.patch, { id: op.resourceId });
        delta = { kind: "application", resources: { upserted: [found] } };
        break;
      }
      case "removeResource": {
        const idx = resources.findIndex((item) => item["id"] === op.resourceId);
        if (idx < 0) {
          return { ok: false, errorCode: "validation", message: `Resource "${op.resourceId}" not found` };
        }
        resources.splice(idx, 1);
        delta = { kind: "application", resources: { removed: [op.resourceId] } };
        break;
      }
      case "setUiRootProps": {
        const root = isRecord(ui["root"]) ? ui["root"] : {};
        const prevProps = isRecord(root["props"]) ? root["props"] : {};
        root["props"] = { ...prevProps, ...op.props };
        ui["root"] = root;
        delta = { kind: "application", ui: { rootProps: root["props"] as Record<string, unknown> } };
        break;
      }
      case "upsertUiNode": {
        const list = getUiZoneList(ui, op.zone);
        const nodeId = op.node.props.id;
        const existingIdx = list.findIndex((item) => uiNodeIdOf(item) === nodeId);
        const clonedNode = structuredClone(op.node);
        if (existingIdx >= 0) {
          list[existingIdx] = clonedNode;
        } else {
          const targetIdx =
            op.index !== undefined ? Math.min(op.index, list.length) : list.length;
          list.splice(targetIdx, 0, clonedNode);
        }
        delta = { kind: "application", ui: { nodesUpserted: [clonedNode] } };
        break;
      }
      case "removeUiNode": {
        const list = getUiZoneList(ui, op.zone);
        const idx = list.findIndex((item) => uiNodeIdOf(item) === op.nodeId);
        if (idx < 0) {
          return { ok: false, errorCode: "validation", message: `UI node "${op.nodeId}" not found` };
        }
        list.splice(idx, 1);
        delta = { kind: "application", ui: { nodesRemoved: [op.nodeId] } };
        break;
      }
      case "moveUiNode": {
        const fromList = getUiZoneList(ui, op.fromZone);
        const idx = fromList.findIndex((item) => uiNodeIdOf(item) === op.nodeId);
        if (idx < 0) {
          return { ok: false, errorCode: "validation", message: `UI node "${op.nodeId}" not found` };
        }
        const [node] = fromList.splice(idx, 1);
        const toList = getUiZoneList(ui, op.toZone);
        toList.splice(Math.min(op.toIndex, toList.length), 0, node!);
        delta = { kind: "application", ui: { nodesUpserted: [node!] } };
        break;
      }
      case "replaceUi": {
        next["ui"] = structuredClone(op.ui);
        delta = { kind: "application", ui: { replaced: true } };
        break;
      }
      case "setAppMeta": {
        const setFields: Record<string, unknown> = {};
        const unsetFields: string[] = [];
        if (op.name !== undefined) {
          next["name"] = op.name;
          setFields["name"] = op.name;
        }
        if (op.description !== undefined) {
          next["description"] = op.description;
          setFields["description"] = op.description;
        }
        if (op.theme !== undefined) {
          if (op.theme === null) {
            delete next["theme"];
            unsetFields.push("theme");
          } else {
            next["theme"] = op.theme;
            setFields["theme"] = op.theme;
          }
        }
        if (op.presentation !== undefined) {
          if (op.presentation === null) {
            delete next["presentation"];
            unsetFields.push("presentation");
          } else {
            next["presentation"] = op.presentation;
            setFields["presentation"] = op.presentation;
          }
        }
        if (op.recipe !== undefined) {
          if (op.recipe === null) {
            delete next["recipe"];
            unsetFields.push("recipe");
          } else {
            next["recipe"] = structuredClone(op.recipe);
            setFields["recipe"] = op.recipe;
          }
        }
        delta = { kind: "application", meta: { set: setFields, unset: unsetFields } };
        break;
      }
      case "replaceApplication": {
        const replaced = structuredClone(op.document);
        for (const key of Object.keys(next)) delete next[key];
        Object.assign(next, replaced);
        delta = { kind: "application", meta: { set: { replaced: true }, unset: [] } };
        break;
      }
    }

    const forwardPatch = diffJsonPatch(prev, next);
    const inversePatch = diffJsonPatch(next, prev);
    return {
      ok: true,
      changed: forwardPatch.length > 0,
      nextDocument: next,
      nextDocumentJson: JSON.stringify(next),
      payloadFormat: "patch",
      forwardPayload: JSON.stringify(forwardPatch),
      inversePayload: JSON.stringify(inversePatch),
      delta,
      ...(Object.keys(idMap).length > 0 && { idMap })
    };
  };

  return {
    kind: "application",
    applyOp: ({ document, op, idSeed, batchOpIndex = 0 }) =>
      applySingle(document, op, idSeed, batchOpIndex),
    applyBatch: ({ document, ops, idSeed }) =>
      runBatchTransition("application", document, ops, (doc, op, idx) =>
        applySingle(doc, op, idSeed, idx)
      ),
    applyPayload({ document, payload }) {
      try {
        const nextDoc = applyJsonPatch(document, parseJsonPatchPayload(payload));
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: JSON.stringify(nextDoc),
          delta: { kind: "application" }
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: "validation",
          message: error instanceof Error ? error.message : String(error)
        };
      }
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. JSSCRIPT (`jsscript`) REDUCER
// ═══════════════════════════════════════════════════════════════════════════

function ensureJsScriptDoc(doc: unknown): Record<string, unknown> {
  const next: Record<string, unknown> = isRecord(doc) ? structuredClone(doc) : {};
  if (typeof next["schemaVersion"] !== "number") next["schemaVersion"] = 1;
  if (typeof next["description"] !== "string") next["description"] = "";
  if (typeof next["code"] !== "string") next["code"] = "";
  if (!Array.isArray(next["inputs"])) next["inputs"] = [];
  if (!Array.isArray(next["outputs"])) next["outputs"] = [];
  if (!Array.isArray(next["secrets"])) next["secrets"] = [];
  if (typeof next["timeoutSeconds"] !== "number") next["timeoutSeconds"] = 30;
  if (!Array.isArray(next["tests"])) next["tests"] = [];
  return next;
}

function createJsScriptPatchReducer(): DocumentPatchReducer {
  const applySingle = async (
    document: unknown,
    rawOp: unknown
  ): Promise<DocumentCoreTransitionResult> => {
    const parsed = jsScriptOperationSchema.safeParse(rawOp);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "validation",
        message: parsed.error.issues.map((i) => i.message).join("; ")
      };
    }
    const op: JsScriptOperation = parsed.data;
    const prev = structuredClone(document);
    const next = ensureJsScriptDoc(prev);
    const inputs = next["inputs"] as Array<{ name: string; type: string }>;
    const outputs = next["outputs"] as Array<{ name: string; type: string }>;
    const tests = next["tests"] as Array<Record<string, unknown>>;
    let delta: DocumentDelta = { kind: "jsscript" };

    switch (op.op) {
      case "setCode": {
        next["code"] = op.code;
        delta = {
          kind: "jsscript",
          code: { replaced: true, byteLength: utf8Encoder.encode(op.code).byteLength }
        };
        break;
      }
      case "patchCodeRange": {
        const cur = String(next["code"] ?? "");
        if (op.startOffset > cur.length || op.endOffset > cur.length) {
          return {
            ok: false,
            errorCode: "validation",
            message: `patchCodeRange [${op.startOffset}, ${op.endOffset}] exceeds code length ${cur.length}`
          };
        }
        const updated = cur.slice(0, op.startOffset) + op.insertText + cur.slice(op.endOffset);
        next["code"] = updated;
        delta = {
          kind: "jsscript",
          code: {
            startOffset: op.startOffset,
            endOffset: op.endOffset,
            insertText: op.insertText,
            byteLength: utf8Encoder.encode(updated).byteLength
          }
        };
        break;
      }
      case "setDescription": {
        next["description"] = op.description;
        delta = { kind: "jsscript", meta: { set: { description: op.description }, unset: [] } };
        break;
      }
      case "setTimeoutSeconds": {
        next["timeoutSeconds"] = op.timeoutSeconds;
        delta = { kind: "jsscript", meta: { set: { timeoutSeconds: op.timeoutSeconds }, unset: [] } };
        break;
      }
      case "setPalette": {
        if (op.palette === null) {
          delete next["palette"];
          delta = { kind: "jsscript", meta: { set: {}, unset: ["palette"] } };
        } else {
          next["palette"] = op.palette;
          delta = { kind: "jsscript", meta: { set: { palette: op.palette }, unset: [] } };
        }
        break;
      }
      case "setSecrets": {
        next["secrets"] = [...op.secrets];
        delta = { kind: "jsscript", meta: { set: { secrets: op.secrets }, unset: [] } };
        break;
      }
      case "upsertInputPort": {
        const idx = inputs.findIndex((p) => p.name === op.port.name);
        if (idx >= 0) inputs[idx] = { ...op.port };
        else {
          const at = op.index !== undefined ? Math.min(op.index, inputs.length) : inputs.length;
          inputs.splice(at, 0, { ...op.port });
        }
        delta = { kind: "jsscript", inputs: { upserted: [op.port] } };
        break;
      }
      case "removeInputPort": {
        const idx = inputs.findIndex((p) => p.name === op.name);
        if (idx < 0) return { ok: false, errorCode: "validation", message: `Input port "${op.name}" not found` };
        inputs.splice(idx, 1);
        delta = { kind: "jsscript", inputs: { removed: [op.name] } };
        break;
      }
      case "upsertOutputPort": {
        const idx = outputs.findIndex((p) => p.name === op.port.name);
        if (idx >= 0) outputs[idx] = { ...op.port };
        else {
          const at = op.index !== undefined ? Math.min(op.index, outputs.length) : outputs.length;
          outputs.splice(at, 0, { ...op.port });
        }
        delta = { kind: "jsscript", outputs: { upserted: [op.port] } };
        break;
      }
      case "removeOutputPort": {
        const idx = outputs.findIndex((p) => p.name === op.name);
        if (idx < 0) return { ok: false, errorCode: "validation", message: `Output port "${op.name}" not found` };
        outputs.splice(idx, 1);
        delta = { kind: "jsscript", outputs: { removed: [op.name] } };
        break;
      }
      case "upsertTestCase": {
        const idx = tests.findIndex((t) => t["name"] === op.test.name);
        const clonedTest = structuredClone(op.test);
        if (idx >= 0) tests[idx] = clonedTest;
        else {
          const at = op.index !== undefined ? Math.min(op.index, tests.length) : tests.length;
          tests.splice(at, 0, clonedTest);
        }
        delta = { kind: "jsscript", tests: { upserted: [clonedTest] } };
        break;
      }
      case "removeTestCase": {
        const idx = tests.findIndex((t) => t["name"] === op.name);
        if (idx < 0) return { ok: false, errorCode: "validation", message: `Test case "${op.name}" not found` };
        tests.splice(idx, 1);
        delta = { kind: "jsscript", tests: { removed: [op.name] } };
        break;
      }
      case "setJsScriptMeta": {
        const setFields: Record<string, unknown> = {};
        const unsetFields: string[] = [];
        if (op.name !== undefined) {
          next["name"] = op.name;
          setFields["name"] = op.name;
        }
        if (op.description !== undefined) {
          next["description"] = op.description;
          setFields["description"] = op.description;
        }
        if (op.timeoutSeconds !== undefined) {
          next["timeoutSeconds"] = op.timeoutSeconds;
          setFields["timeoutSeconds"] = op.timeoutSeconds;
        }
        if (op.secrets !== undefined) {
          next["secrets"] = [...op.secrets];
          setFields["secrets"] = op.secrets;
        }
        if (op.palette !== undefined) {
          if (op.palette === null) {
            delete next["palette"];
            unsetFields.push("palette");
          } else {
            next["palette"] = op.palette;
            setFields["palette"] = op.palette;
          }
        }
        delta = { kind: "jsscript", meta: { set: setFields, unset: unsetFields } };
        break;
      }
      case "replaceJsScript": {
        const replaced = structuredClone(op.document);
        for (const key of Object.keys(next)) delete next[key];
        Object.assign(next, replaced);
        delta = { kind: "jsscript", meta: { set: { replaced: true }, unset: [] } };
        break;
      }
    }

    const forwardPatch = diffJsonPatch(prev, next);
    const inversePatch = diffJsonPatch(next, prev);
    return {
      ok: true,
      changed: forwardPatch.length > 0,
      nextDocument: next,
      nextDocumentJson: JSON.stringify(next),
      payloadFormat: "patch",
      forwardPayload: JSON.stringify(forwardPatch),
      inversePayload: JSON.stringify(inversePatch),
      delta
    };
  };

  return {
    kind: "jsscript",
    applyOp: ({ document, op }) => applySingle(document, op),
    applyBatch: ({ document, ops }) =>
      runBatchTransition("jsscript", document, ops, (doc, op) =>
        applySingle(doc, op)
      ),
    applyPayload({ document, payload }) {
      try {
        const nextDoc = applyJsonPatch(document, parseJsonPatchPayload(payload));
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: JSON.stringify(nextDoc),
          delta: { kind: "jsscript" }
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: "validation",
          message: error instanceof Error ? error.message : String(error)
        };
      }
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. GAME (`game` — `draft.json` file-authoritative) REDUCER
// ═══════════════════════════════════════════════════════════════════════════

function ensureGameDoc(doc: unknown): Record<string, unknown> {
  const next: Record<string, unknown> = isRecord(doc) ? structuredClone(doc) : {};
  if (!Array.isArray(next["scenes"])) {
    next["scenes"] = [];
  }
  return next;
}

function findGameScene(
  doc: Record<string, unknown>,
  sceneId: string
): { scene: Record<string, unknown>; index: number } | null {
  const scenes = doc["scenes"] as Array<Record<string, unknown>>;
  const index = scenes.findIndex((s) => s["id"] === sceneId);
  if (index < 0) return null;
  return { scene: scenes[index]!, index };
}

function findGameEntity(
  doc: Record<string, unknown>,
  entityId: string,
  sceneId?: string
): {
  scene: Record<string, unknown>;
  entities: Array<Record<string, unknown>>;
  entity: Record<string, unknown>;
  index: number;
} | null {
  const scenes = doc["scenes"] as Array<Record<string, unknown>>;
  for (const scene of scenes) {
    if (sceneId !== undefined && scene["id"] !== sceneId) continue;
    if (!Array.isArray(scene["entities"])) scene["entities"] = [];
    const entities = scene["entities"] as Array<Record<string, unknown>>;
    const idx = entities.findIndex((e) => e["id"] === entityId);
    if (idx >= 0) {
      return { scene, entities, entity: entities[idx]!, index: idx };
    }
  }
  return null;
}

function createGamePatchReducer(
  options: StageAPatchReducerOptions
): DocumentPatchReducer {
  const applySingle = async (
    document: unknown,
    rawOp: unknown,
    idSeed: string,
    batchOpIndex: number
  ): Promise<DocumentCoreTransitionResult> => {
    const parsed = gameOperationSchema.safeParse(rawOp);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "validation",
        message: parsed.error.issues.map((i) => i.message).join("; ")
      };
    }
    const op: GameOperation = parsed.data;
    const prev = structuredClone(document);
    const next = ensureGameDoc(prev);
    const scenes = next["scenes"] as Array<Record<string, unknown>>;
    const idMap: Record<string, string> = {};
    let delta: DocumentDelta = { kind: "game" };

    switch (op.op) {
      case "set_document": {
        const replaced = structuredClone(op.document);
        for (const key of Object.keys(next)) delete next[key];
        Object.assign(next, replaced);
        delta = { kind: "game", replaced: true };
        break;
      }
      case "add_scene": {
        if (scenes.some((s) => s["id"] === op.scene_id)) {
          return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" already exists` };
        }
        const created: Record<string, unknown> = {
          name: op.scene_id,
          entities: [],
          ...(op.scene ?? {}),
          id: op.scene_id
        };
        const at = op.index !== undefined ? Math.min(op.index, scenes.length) : scenes.length;
        scenes.splice(at, 0, created);
        delta = { kind: "game", scenes: { upserted: [created] } };
        break;
      }
      case "update_scene": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        Object.assign(found.scene, op.set, { id: op.scene_id });
        delta = { kind: "game", scenes: { upserted: [found.scene] } };
        break;
      }
      case "remove_scene": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        scenes.splice(found.index, 1);
        delta = { kind: "game", scenes: { removed: [op.scene_id] } };
        break;
      }
      case "add_entity": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        if (!Array.isArray(found.scene["entities"])) found.scene["entities"] = [];
        const entities = found.scene["entities"] as Array<Record<string, unknown>>;
        const entityId =
          op.entity.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        if (entities.some((e) => e["id"] === entityId)) {
          return { ok: false, errorCode: "validation", message: `Entity "${entityId}" already exists` };
        }
        const created: Record<string, unknown> = { ...structuredClone(op.entity), id: entityId };
        const at = op.index !== undefined ? Math.min(op.index, entities.length) : entities.length;
        entities.splice(at, 0, created);
        idMap["entity"] = entityId;
        delta = {
          kind: "game",
          entities: { sceneId: op.scene_id, upserted: [created] }
        };
        break;
      }
      case "update_entity": {
        const found = findGameEntity(next, op.entity_id, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Entity "${op.entity_id}" not found` };
        Object.assign(found.entity, structuredClone(op.set), { id: op.entity_id });
        delta = {
          kind: "game",
          entities: { sceneId: String(found.scene["id"]), upserted: [found.entity] }
        };
        break;
      }
      case "remove_entity": {
        const found = findGameEntity(next, op.entity_id, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Entity "${op.entity_id}" not found` };
        const removedIds = new Set<string>([op.entity_id]);
        if (op.children === "remove") {
          let grew = true;
          while (grew) {
            grew = false;
            for (const e of found.entities) {
              const eid = String(e["id"] ?? "");
              const pid = typeof e["parentId"] === "string" ? e["parentId"] : null;
              if (pid && removedIds.has(pid) && !removedIds.has(eid)) {
                removedIds.add(eid);
                grew = true;
              }
            }
          }
        } else {
          for (const e of found.entities) {
            if (e["parentId"] === op.entity_id) e["parentId"] = null;
          }
        }
        found.scene["entities"] = found.entities.filter(
          (e) => !removedIds.has(String(e["id"] ?? ""))
        );
        delta = {
          kind: "game",
          entities: { sceneId: String(found.scene["id"]), removed: [...removedIds] }
        };
        break;
      }
      case "duplicate_entity": {
        const found = findGameEntity(next, op.entity_id, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Entity "${op.entity_id}" not found` };
        const newId =
          op.new_id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        const dup = structuredClone(found.entity);
        dup["id"] = newId;
        if (op.offset) {
          if (isRecord(dup["transform2d"])) {
            dup["transform2d"]["x"] = Number(dup["transform2d"]["x"] ?? 0) + op.offset.x;
            dup["transform2d"]["y"] = Number(dup["transform2d"]["y"] ?? 0) + op.offset.y;
          } else if (isRecord(dup["transform3d"]) && isRecord(dup["transform3d"]["position"])) {
            const pos = dup["transform3d"]["position"] as Record<string, unknown>;
            pos["x"] = Number(pos["x"] ?? 0) + op.offset.x;
            pos["y"] = Number(pos["y"] ?? 0) + op.offset.y;
            if (op.offset.z !== undefined) pos["z"] = Number(pos["z"] ?? 0) + op.offset.z;
          }
        }
        found.entities.splice(found.index + 1, 0, dup);
        idMap["entity"] = newId;
        delta = {
          kind: "game",
          entities: { sceneId: String(found.scene["id"]), upserted: [dup] }
        };
        break;
      }
      case "move_entity": {
        const found = findGameEntity(next, op.entity_id, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Entity "${op.entity_id}" not found` };
        const [moved] = found.entities.splice(found.index, 1);
        found.entities.splice(Math.min(op.to_index, found.entities.length), 0, moved!);
        delta = {
          kind: "game",
          entities: {
            sceneId: String(found.scene["id"]),
            order: found.entities.map((e) => String(e["id"] ?? ""))
          }
        };
        break;
      }
      case "add_behavior":
      case "update_behavior":
      case "remove_behavior":
      case "move_behavior":
      case "set_script":
      case "set_script_params": {
        const found = findGameEntity(next, op.entity_id, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Entity "${op.entity_id}" not found` };
        if (!Array.isArray(found.entity["behaviors"])) found.entity["behaviors"] = [];
        const behaviors = found.entity["behaviors"] as Array<Record<string, unknown>>;
        if (op.op === "add_behavior") {
          const at = op.index !== undefined ? Math.min(op.index, behaviors.length) : behaviors.length;
          behaviors.splice(at, 0, structuredClone(op.behavior));
        } else if (op.op === "update_behavior") {
          if (op.index >= behaviors.length) {
            return { ok: false, errorCode: "validation", message: `Behavior index ${op.index} out of bounds` };
          }
          behaviors[op.index] = { ...behaviors[op.index]!, ...structuredClone(op.behavior) };
        } else if (op.op === "remove_behavior") {
          if (op.index >= behaviors.length) {
            return { ok: false, errorCode: "validation", message: `Behavior index ${op.index} out of bounds` };
          }
          behaviors.splice(op.index, 1);
        } else if (op.op === "move_behavior") {
          if (op.index >= behaviors.length) {
            return { ok: false, errorCode: "validation", message: `Behavior index ${op.index} out of bounds` };
          }
          const [b] = behaviors.splice(op.index, 1);
          behaviors.splice(Math.min(op.to_index, behaviors.length), 0, b!);
        } else if (op.op === "set_script") {
          if (op.index >= behaviors.length) {
            return { ok: false, errorCode: "validation", message: `Behavior index ${op.index} out of bounds` };
          }
          behaviors[op.index]!["source"] = op.source;
          if (op.max_commands !== undefined) behaviors[op.index]!["maxCommands"] = op.max_commands;
          if (op.max_tick_ms !== undefined) behaviors[op.index]!["maxTickMs"] = op.max_tick_ms;
        } else {
          if (op.index >= behaviors.length) {
            return { ok: false, errorCode: "validation", message: `Behavior index ${op.index} out of bounds` };
          }
          if (op.params !== undefined) behaviors[op.index]!["params"] = op.params;
          if (op.values !== undefined) behaviors[op.index]!["values"] = op.values;
        }
        delta = {
          kind: "game",
          entities: { sceneId: String(found.scene["id"]), upserted: [found.entity] }
        };
        break;
      }
      case "set_lighting": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        found.scene["lighting"] = op.lighting;
        delta = { kind: "game", scenes: { upserted: [found.scene] } };
        break;
      }
      case "add_light":
      case "update_light":
      case "remove_light": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        if (!isRecord(found.scene["lighting"])) found.scene["lighting"] = { points: [] };
        const lighting = found.scene["lighting"] as Record<string, unknown>;
        if (!Array.isArray(lighting["points"])) lighting["points"] = [];
        const points = lighting["points"] as Array<Record<string, unknown>>;
        if (op.op === "add_light") {
          const at = op.index !== undefined ? Math.min(op.index, points.length) : points.length;
          points.splice(at, 0, structuredClone(op.light));
        } else if (op.op === "update_light") {
          if (op.index >= points.length) {
            return { ok: false, errorCode: "validation", message: `Light index ${op.index} out of bounds` };
          }
          points[op.index] = { ...points[op.index]!, ...structuredClone(op.set) };
        } else {
          if (op.index >= points.length) {
            return { ok: false, errorCode: "validation", message: `Light index ${op.index} out of bounds` };
          }
          points.splice(op.index, 1);
        }
        delta = { kind: "game", scenes: { upserted: [found.scene] } };
        break;
      }
      case "add_background":
      case "update_background":
      case "remove_background":
      case "move_background": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        if (!Array.isArray(found.scene["backgrounds"])) found.scene["backgrounds"] = [];
        const bgs = found.scene["backgrounds"] as Array<Record<string, unknown>>;
        if (op.op === "add_background") {
          const at = op.index !== undefined ? Math.min(op.index, bgs.length) : bgs.length;
          bgs.splice(at, 0, structuredClone(op.background));
        } else {
          const idx = bgs.findIndex((b) => b["id"] === op.id);
          if (idx < 0) return { ok: false, errorCode: "validation", message: `Background "${op.id}" not found` };
          if (op.op === "update_background") {
            bgs[idx] = { ...bgs[idx]!, ...structuredClone(op.set), id: op.id };
          } else if (op.op === "remove_background") {
            bgs.splice(idx, 1);
          } else {
            const [moved] = bgs.splice(idx, 1);
            bgs.splice(Math.min(op.to_index, bgs.length), 0, moved!);
          }
        }
        delta = { kind: "game", scenes: { upserted: [found.scene] } };
        break;
      }
      case "set_effects": {
        next["effects"] = op.effects;
        if (op.hud_effect_order !== undefined) next["hudEffectOrder"] = op.hud_effect_order;
        delta = { kind: "game", meta: { set: { effects: op.effects }, unset: [] } };
        break;
      }
      case "set_game": {
        const setFields: Record<string, unknown> = {};
        if (op.entry_scene_id !== undefined) {
          next["entrySceneId"] = op.entry_scene_id;
          setFields["entrySceneId"] = op.entry_scene_id;
        }
        if (op.pixels_per_unit !== undefined) {
          next["pixelsPerUnit"] = op.pixels_per_unit;
          setFields["pixelsPerUnit"] = op.pixels_per_unit;
        }
        if (op.input_actions !== undefined) {
          next["inputActions"] = op.input_actions;
          setFields["inputActions"] = op.input_actions;
        }
        if (op.input_bindings !== undefined) {
          next["inputBindings"] = op.input_bindings;
          setFields["inputBindings"] = op.input_bindings;
        }
        if (op.collision_layers !== undefined) {
          next["collisionLayers"] = op.collision_layers;
          setFields["collisionLayers"] = op.collision_layers;
        }
        delta = { kind: "game", meta: { set: setFields, unset: [] } };
        break;
      }
      case "set_audio": {
        next["audio"] = op.mixer;
        delta = { kind: "game", meta: { set: { audio: op.mixer }, unset: [] } };
        break;
      }
      case "set_ui": {
        if (op.scene_id) {
          const found = findGameScene(next, op.scene_id);
          if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
          found.scene["ui"] = op.ui;
        } else {
          next["ui"] = op.ui;
        }
        delta = { kind: "game", meta: { set: { ui: op.ui }, unset: [] } };
        break;
      }
      case "bind_asset": {
        if (!isRecord(next["assets"])) next["assets"] = {};
        (next["assets"] as Record<string, unknown>)[op.slot] = structuredClone(op.binding);
        delta = { kind: "game", assets: { upserted: { [op.slot]: op.binding } } };
        break;
      }
      case "unbind_asset": {
        if (isRecord(next["assets"])) {
          delete (next["assets"] as Record<string, unknown>)[op.slot];
        }
        delta = { kind: "game", assets: { removed: [op.slot] } };
        break;
      }
      case "set_prefab": {
        if (!isRecord(next["prefabs"])) next["prefabs"] = {};
        (next["prefabs"] as Record<string, unknown>)[op.prefab_id] = structuredClone(op.prefab);
        delta = { kind: "game", meta: { set: { prefabs: next["prefabs"] }, unset: [] } };
        break;
      }
      case "remove_prefab": {
        if (isRecord(next["prefabs"])) {
          delete (next["prefabs"] as Record<string, unknown>)[op.prefab_id];
        }
        delta = { kind: "game", meta: { set: {}, unset: [`prefabs.${op.prefab_id}`] } };
        break;
      }
      case "instantiate_prefab": {
        const found = findGameScene(next, op.scene_id);
        if (!found) return { ok: false, errorCode: "validation", message: `Scene "${op.scene_id}" not found` };
        const prefabs = isRecord(next["prefabs"]) ? next["prefabs"] : {};
        const prefab = prefabs[op.prefab_id];
        if (!isRecord(prefab)) {
          return { ok: false, errorCode: "validation", message: `Prefab "${op.prefab_id}" not found` };
        }
        if (!Array.isArray(found.scene["entities"])) found.scene["entities"] = [];
        const entities = found.scene["entities"] as Array<Record<string, unknown>>;
        const instanceId =
          op.instance_id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        const created: Record<string, unknown> = {
          ...structuredClone(prefab),
          id: instanceId,
          prefabId: op.prefab_id,
          ...(op.transform !== undefined && { transform3d: structuredClone(op.transform) })
        };
        entities.push(created);
        idMap["entity"] = instanceId;
        delta = { kind: "game", entities: { sceneId: op.scene_id, upserted: [created] } };
        break;
      }
      case "set_performance": {
        next["performance"] = op.performance;
        delta = { kind: "game", meta: { set: { performance: op.performance }, unset: [] } };
        break;
      }
    }

    const nextDocumentJson = JSON.stringify(next, null, 2);
    const fileBytes = utf8Encoder.encode(nextDocumentJson);
    const forwardPatch = diffJsonPatch(prev, next);
    const inversePatch = diffJsonPatch(next, prev);

    return {
      ok: true,
      changed: forwardPatch.length > 0,
      nextDocument: next,
      nextDocumentJson,
      fileBytes,
      payloadFormat: "patch",
      forwardPayload: JSON.stringify(forwardPatch),
      inversePayload: JSON.stringify(inversePatch),
      delta: { ...delta, draftSha256: sha256HexOfBytes(fileBytes) },
      ...(Object.keys(idMap).length > 0 && { idMap })
    };
  };

  return {
    kind: "game",
    applyOp: ({ document, op, idSeed, batchOpIndex = 0 }) =>
      applySingle(document, op, idSeed, batchOpIndex),
    applyBatch: ({ document, ops, idSeed }) =>
      runBatchTransition("game", document, ops, (doc, op, idx) =>
        applySingle(doc, op, idSeed, idx)
      ),
    async applyPayload({ document, payloadFormat, payload }) {
      try {
        if (payloadFormat === "snapshot_ref") {
          const ref = parseSnapshotRefPayload(payload);
          const store = await getStoreForDoc(options, document);
          if (!store) {
            return {
              ok: false,
              errorCode: "validation",
              message: "UndoBlobStore is required to restore game snapshot_ref"
            };
          }
          const bytes = await store.readUndoBlob(ref.sha256);
          if (!bytes) {
            return {
              ok: false,
              errorCode: "validation",
              message: `Missing game draft undo blob "${ref.sha256}"`
            };
          }
          const nextJson = utf8Decoder.decode(bytes);
          const nextDoc: unknown = JSON.parse(nextJson);
          return {
            ok: true,
            nextDocument: nextDoc,
            nextDocumentJson: nextJson,
            fileBytes: bytes,
            delta: { kind: "game", replaced: true, draftSha256: ref.sha256 }
          };
        }
        const nextDoc = applyJsonPatch(document, parseJsonPatchPayload(payload));
        const nextJson = JSON.stringify(nextDoc, null, 2);
        const fileBytes = utf8Encoder.encode(nextJson);
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: nextJson,
          fileBytes,
          delta: { kind: "game", draftSha256: sha256HexOfBytes(fileBytes) }
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: "validation",
          message: error instanceof Error ? error.message : String(error)
        };
      }
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. MODEL3D (`model3d` — `.glb` file-authoritative + scene metadata) REDUCER
// ═══════════════════════════════════════════════════════════════════════════

function ensureModel3dDoc(doc: unknown): {
  envelope: Record<string, unknown>;
  scene: Record<string, unknown>;
  objects: Array<Record<string, unknown>>;
} {
  const envelope: Record<string, unknown> = isRecord(doc) ? structuredClone(doc) : {};
  let scene: Record<string, unknown>;
  if (isRecord(envelope["scene"])) {
    scene = envelope["scene"];
  } else {
    scene = { objects: [], selectedTarget: null };
    envelope["scene"] = scene;
  }
  if (!Array.isArray(scene["objects"])) {
    scene["objects"] = [];
  }
  return {
    envelope,
    scene,
    objects: scene["objects"] as Array<Record<string, unknown>>
  };
}

function findModel3dObject(
  objects: Array<Record<string, unknown>>,
  target: string
): { obj: Record<string, unknown>; index: number } | null {
  const idx = objects.findIndex(
    (item) => item["id"] === target || item["uuid"] === target || item["name"] === target
  );
  if (idx < 0) return null;
  return { obj: objects[idx]!, index: idx };
}

function createModel3dPatchReducer(
  options: StageAPatchReducerOptions
): DocumentPatchReducer {
  const applySingle = async (
    document: unknown,
    rawOp: unknown,
    idSeed: string,
    batchOpIndex: number
  ): Promise<DocumentCoreTransitionResult> => {
    const parsed = model3dOperationSchema.safeParse(rawOp);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "validation",
        message: parsed.error.issues.map((i) => i.message).join("; ")
      };
    }
    const op: Model3dOperation = parsed.data;
    const prev = structuredClone(document);
    const { envelope, scene, objects } = ensureModel3dDoc(prev);
    const idMap: Record<string, string> = {};
    let delta: DocumentDelta = { kind: "model3d" };

    switch (op.op) {
      case "add_object": {
        const id = op.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        const created: Record<string, unknown> = {
          visible: true,
          position: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
          ...op,
          id,
          name: op.name ?? `${op.kind}_${id.slice(0, 6)}`
        };
        delete created["op"];
        objects.push(created);
        idMap["object"] = id;
        delta = { kind: "model3d", objects: { upserted: [created] } };
        break;
      }
      case "add_model": {
        const id = op.id ?? deriveDeterministicDocumentId(idSeed, batchOpIndex, 0);
        const created: Record<string, unknown> = {
          id,
          kind: "model",
          model: op.model,
          name: op.name ?? `model_${id.slice(0, 6)}`,
          position: op.position ?? [0, 0, 0],
          ...(op.height !== undefined && { height: op.height }),
          visible: true
        };
        objects.push(created);
        idMap["object"] = id;
        delta = { kind: "model3d", objects: { upserted: [created] } };
        break;
      }
      case "delete_object": {
        const found = findModel3dObject(objects, op.target);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Object "${op.target}" not found` };
        }
        const removedId = String(found.obj["id"] ?? op.target);
        objects.splice(found.index, 1);
        if (scene["selectedTarget"] === removedId || scene["selectedTarget"] === op.target) {
          scene["selectedTarget"] = null;
        }
        delta = { kind: "model3d", objects: { removed: [removedId] } };
        break;
      }
      case "set_transform": {
        const found = findModel3dObject(objects, op.target);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Object "${op.target}" not found` };
        }
        if (op.position !== undefined) found.obj["position"] = op.position;
        if (op.rotation !== undefined) found.obj["rotation"] = op.rotation;
        if (op.scale !== undefined) found.obj["scale"] = op.scale;
        delta = { kind: "model3d", objects: { upserted: [found.obj] } };
        break;
      }
      case "set_visibility": {
        const found = findModel3dObject(objects, op.target);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Object "${op.target}" not found` };
        }
        found.obj["visible"] = op.visible;
        delta = { kind: "model3d", objects: { upserted: [found.obj] } };
        break;
      }
      case "rename_object": {
        const found = findModel3dObject(objects, op.target);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Object "${op.target}" not found` };
        }
        found.obj["name"] = op.name;
        delta = { kind: "model3d", objects: { upserted: [found.obj] } };
        break;
      }
      case "set_material_color": {
        const found = findModel3dObject(objects, op.target);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Object "${op.target}" not found` };
        }
        found.obj["color"] = op.color;
        delta = { kind: "model3d", objects: { upserted: [found.obj] } };
        break;
      }
      case "select_object": {
        scene["selectedTarget"] = op.target;
        delta = { kind: "model3d", selectedTarget: op.target };
        break;
      }
      case "set_figure":
      case "pose_figure":
      case "key_figure_pose":
      case "set_camera": {
        const found = findModel3dObject(objects, op.target);
        if (!found) {
          return { ok: false, errorCode: "validation", message: `Object "${op.target}" not found` };
        }
        const patch: Record<string, unknown> = { ...op };
        delete patch["op"];
        delete patch["target"];
        Object.assign(found.obj, patch);
        delta = { kind: "model3d", objects: { upserted: [found.obj] } };
        break;
      }
      case "replace_scene": {
        envelope["scene"] = structuredClone(op.scene);
        delta = { kind: "model3d", meta: { set: { replaced: true }, unset: [] } };
        break;
      }
    }

    const forwardPatch = diffJsonPatch(prev, envelope);
    const inversePatch = diffJsonPatch(envelope, prev);
    return {
      ok: true,
      changed: forwardPatch.length > 0,
      nextDocument: envelope,
      nextDocumentJson: JSON.stringify(envelope),
      payloadFormat: "patch",
      forwardPayload: JSON.stringify(forwardPatch),
      inversePayload: JSON.stringify(inversePatch),
      delta,
      ...(Object.keys(idMap).length > 0 && { idMap })
    };
  };

  return {
    kind: "model3d",
    applyOp: ({ document, op, idSeed, batchOpIndex = 0 }) =>
      applySingle(document, op, idSeed, batchOpIndex),
    applyBatch: ({ document, ops, idSeed }) =>
      runBatchTransition("model3d", document, ops, (doc, op, idx) =>
        applySingle(doc, op, idSeed, idx)
      ),
    async applyPayload({ document, payloadFormat, payload }) {
      try {
        if (payloadFormat === "snapshot_ref") {
          const ref = parseSnapshotRefPayload(payload);
          const store = await getStoreForDoc(options, document);
          if (!store) {
            return {
              ok: false,
              errorCode: "validation",
              message: "UndoBlobStore is required to restore model3d snapshot_ref"
            };
          }
          const bytes = await store.readUndoBlob(ref.sha256);
          if (!bytes) {
            return {
              ok: false,
              errorCode: "validation",
              message: `Missing model3d undo blob "${ref.sha256}"`
            };
          }
          const baseDoc = isRecord(document) ? structuredClone(document) : {};
          baseDoc["content_hash"] = ref.sha256;
          if (ref.metadata !== undefined) {
            baseDoc["metadata"] = ref.metadata;
          }
          return {
            ok: true,
            nextDocument: baseDoc,
            nextDocumentJson: JSON.stringify(baseDoc),
            fileBytes: bytes,
            delta: { kind: "model3d", blobSha256: ref.sha256 }
          };
        }
        const nextDoc = applyJsonPatch(document, parseJsonPatchPayload(payload));
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: JSON.stringify(nextDoc),
          delta: { kind: "model3d" }
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: "validation",
          message: error instanceof Error ? error.message : String(error)
        };
      }
    },
    validatePatch({ document, request }) {
      if (request.payloadFormat === "snapshot_ref") {
        try {
          const forwardRef = parseSnapshotRefPayload(request.forwardPayload);
          parseSnapshotRefPayload(request.inversePayload);
          const base = isRecord(document) ? structuredClone(document) : {};
          if (request.nextDocumentJson !== undefined) {
            const parsed: unknown = JSON.parse(request.nextDocumentJson);
            if (isRecord(parsed)) {
              Object.assign(base, parsed);
            }
          }
          base["content_hash"] = request.fileBytes
            ? sha256HexOfBytes(request.fileBytes)
            : forwardRef.sha256;
          return {
            ok: true,
            nextDocument: base,
            nextDocumentJson: JSON.stringify(base)
          };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error)
          };
        }
      }
      const nextJson = request.nextDocumentJson ?? JSON.stringify(document);
      try {
        const parsed: unknown = JSON.parse(nextJson);
        return { ok: true, nextDocument: parsed, nextDocumentJson: nextJson };
      } catch {
        return { ok: false, message: "nextDocumentJson is not valid JSON" };
      }
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. TEXT-DOCUMENT (`text-document` — unified diff + file-authoritative)
// ═══════════════════════════════════════════════════════════════════════════

export function extractTextContent(document: unknown): string {
  if (typeof document === "string") {
    return document;
  }
  if (isRecord(document)) {
    if (typeof document["text"] === "string") return document["text"];
    if (typeof document["content"] === "string") return document["content"];
  }
  return "";
}

function buildUpdatedTextDocument(
  prevDoc: unknown,
  nextText: string,
  contentHash: string
): Record<string, unknown> {
  const base = isRecord(prevDoc) ? structuredClone(prevDoc) : {};
  base["text"] = nextText;
  base["content"] = nextText;
  base["content_hash"] = contentHash;
  return base;
}

function parseUnifiedDiffPayload(payload: string): string {
  const trimmed = payload.trim();
  if (trimmed.startsWith("{")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed) && typeof parsed["diff"] === "string") {
      return parsed["diff"];
    }
  }
  return payload;
}

function createTextDocumentPatchReducer(): DocumentPatchReducer {
  const applySingle = async (
    document: unknown,
    rawOp: unknown
  ): Promise<DocumentCoreTransitionResult> => {
    const parsed = textDocumentOperationSchema.safeParse(rawOp);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "validation",
        message: parsed.error.issues.map((i) => i.message).join("; ")
      };
    }
    const op: TextDocumentOperation = parsed.data;
    const prevText = extractTextContent(document);
    let nextText = prevText;
    let deltaEdits:
      | Array<{ startOffset: number; endOffset: number; insertText: string }>
      | undefined;

    switch (op.op) {
      case "replaceRange": {
        if (op.startOffset > prevText.length || op.endOffset > prevText.length) {
          return {
            ok: false,
            errorCode: "validation",
            message: `replaceRange [${op.startOffset}, ${op.endOffset}] exceeds text length ${prevText.length}`
          };
        }
        nextText =
          prevText.slice(0, op.startOffset) +
          op.insertText +
          prevText.slice(op.endOffset);
        deltaEdits = [
          {
            startOffset: op.startOffset,
            endOffset: op.endOffset,
            insertText: op.insertText
          }
        ];
        break;
      }
      case "replaceLines": {
        const split = splitTextLines(prevText);
        if (op.startLine > split.lines.length || op.endLine > split.lines.length) {
          return {
            ok: false,
            errorCode: "validation",
            message: `replaceLines [${op.startLine}, ${op.endLine}) exceeds line count ${split.lines.length}`
          };
        }
        const nextLines = [...split.lines];
        nextLines.splice(op.startLine, op.endLine - op.startLine, ...op.lines);
        nextText = joinTextLines(
          nextLines,
          split.trailingNewline || (prevText.length === 0 && op.lines.length > 0 && false)
        );
        break;
      }
      case "insertText": {
        if (op.offset > prevText.length) {
          return {
            ok: false,
            errorCode: "validation",
            message: `insertText offset ${op.offset} exceeds text length ${prevText.length}`
          };
        }
        nextText = prevText.slice(0, op.offset) + op.text + prevText.slice(op.offset);
        deltaEdits = [
          { startOffset: op.offset, endOffset: op.offset, insertText: op.text }
        ];
        break;
      }
      case "deleteRange": {
        if (op.startOffset > prevText.length || op.endOffset > prevText.length) {
          return {
            ok: false,
            errorCode: "validation",
            message: `deleteRange [${op.startOffset}, ${op.endOffset}] exceeds text length ${prevText.length}`
          };
        }
        nextText = prevText.slice(0, op.startOffset) + prevText.slice(op.endOffset);
        deltaEdits = [
          { startOffset: op.startOffset, endOffset: op.endOffset, insertText: "" }
        ];
        break;
      }
      case "applyUnifiedDiff": {
        try {
          nextText = applyUnifiedDiff(prevText, op.diff);
        } catch (error) {
          return {
            ok: false,
            errorCode: "validation",
            message: error instanceof Error ? error.message : String(error)
          };
        }
        break;
      }
      case "replaceText": {
        nextText = op.text;
        break;
      }
    }

    const forwardDiff = createUnifiedDiff(prevText, nextText);
    const inverseDiff = createUnifiedDiff(nextText, prevText);
    const fileBytes = utf8Encoder.encode(nextText);
    const contentHash = sha256HexOfBytes(fileBytes);
    const nextDoc = buildUpdatedTextDocument(document, nextText, contentHash);
    const lineCount = nextText.length === 0 ? 0 : nextText.split("\n").length;

    return {
      ok: true,
      changed: nextText !== prevText,
      nextDocument: nextDoc,
      nextDocumentJson: JSON.stringify(nextDoc),
      fileBytes,
      payloadFormat: "patch",
      forwardPayload: JSON.stringify({ format: "unified_diff", diff: forwardDiff }),
      inversePayload: JSON.stringify({ format: "unified_diff", diff: inverseDiff }),
      delta: {
        kind: "text-document",
        ...(op.op === "replaceText" && { replaced: true }),
        unifiedDiff: forwardDiff,
        ...(deltaEdits !== undefined && { edits: deltaEdits }),
        lineCount,
        byteLength: fileBytes.byteLength,
        contentHash
      }
    };
  };

  return {
    kind: "text-document",
    applyOp: ({ document, op }) => applySingle(document, op),
    applyBatch: ({ document, ops }) =>
      runBatchTransition("text-document", document, ops, (doc, op) =>
        applySingle(doc, op)
      ),
    applyPayload({ document, payload }) {
      try {
        const prevText = extractTextContent(document);
        const diff = parseUnifiedDiffPayload(payload);
        const nextText = applyUnifiedDiff(prevText, diff);
        const fileBytes = utf8Encoder.encode(nextText);
        const contentHash = sha256HexOfBytes(fileBytes);
        const nextDoc = buildUpdatedTextDocument(document, nextText, contentHash);
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: JSON.stringify(nextDoc),
          fileBytes,
          delta: {
            kind: "text-document",
            unifiedDiff: diff,
            lineCount: nextText.length === 0 ? 0 : nextText.split("\n").length,
            byteLength: fileBytes.byteLength,
            contentHash
          }
        };
      } catch (error) {
        return {
          ok: false,
          errorCode: "validation",
          message: error instanceof Error ? error.message : String(error)
        };
      }
    },
    validatePatch({ document, request }: { document: unknown; request: CommitDocumentPatchRequest }) {
      try {
        const nextText = request.fileBytes
          ? utf8Decoder.decode(request.fileBytes)
          : request.nextDocumentJson !== undefined
            ? extractTextContent(JSON.parse(request.nextDocumentJson))
            : applyUnifiedDiff(
                extractTextContent(document),
                parseUnifiedDiffPayload(request.forwardPayload)
              );
        const bytes = request.fileBytes ?? utf8Encoder.encode(nextText);
        const contentHash = sha256HexOfBytes(bytes);
        const nextDoc = buildUpdatedTextDocument(document, nextText, contentHash);
        return {
          ok: true,
          nextDocument: nextDoc,
          nextDocumentJson: JSON.stringify(nextDoc)
        };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error)
        };
      }
    }
  };
}

// ── Registry Factory ────────────────────────────────────────────────────────

/**
 * Create the Stage-A DI `DocumentPatchReducerRegistry` covering all six Phase 5
 * document kinds (`image_document`, `application`, `jsscript`, `game`,
 * `model3d`, and `text-document`).
 */
export function createStageAPatchReducers(
  options: StageAPatchReducerOptions = {}
): DocumentPatchReducerRegistry {
  return new InMemoryDocumentPatchReducerRegistry([
    createSketchPatchReducer(options),
    createApplicationPatchReducer(),
    createJsScriptPatchReducer(),
    createGamePatchReducer(options),
    createModel3dPatchReducer(options),
    createTextDocumentPatchReducer()
  ]);
}

export {
  SKETCH_LAYER_BLOB_REF_PATTERN,
  type DocumentCoreApplyPayloadArgs,
  type DocumentCoreBatchEvalArgs,
  type DocumentCoreOpEvalArgs
};
