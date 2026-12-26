/**
 * Canonical live document kinds, storage-authority classifications,
 * wire capability names, and shared bounds for `documents.live.v1` (D1, D2).
 */
import { z } from "zod";
import type { RefDocumentKind } from "../closure.js";

/**
 * The ten canonical wire document kinds supported by `DocumentBackend` and
 * `documents.live.v1` (eight dedicated-table kinds plus two asset-backed kinds).
 */
export const LIVE_DOCUMENT_KINDS = [
  "workflow",
  "timeline",
  "script",
  "storyboard",
  "image_document",
  "application",
  "jsscript",
  "game",
  "model3d",
  "text-document"
] as const;

export const liveDocumentKindSchema = z.enum(LIVE_DOCUMENT_KINDS);
export type LiveDocumentKind = z.infer<typeof liveDocumentKindSchema>;

/**
 * Accepted wire/input kind, including the legacy `"sketch"` alias normalized
 * to canonical `"image_document"`.
 */
export const liveDocumentKindInputSchema = z.union([
  liveDocumentKindSchema,
  z.literal("sketch")
]);
export type LiveDocumentKindInput = z.infer<typeof liveDocumentKindInputSchema>;

const LIVE_DOCUMENT_KIND_SET: ReadonlySet<string> = new Set(LIVE_DOCUMENT_KINDS);

/** File-authoritative kinds that publish bytes synchronously via PreparedBatch. */
export const FILE_AUTHORITATIVE_DOCUMENT_KINDS = [
  "text-document",
  "model3d",
  "game"
] as const satisfies readonly LiveDocumentKind[];

const FILE_AUTHORITATIVE_SET: ReadonlySet<LiveDocumentKind> = new Set(
  FILE_AUTHORITATIVE_DOCUMENT_KINDS
);

/** Column-backed JSON kinds committing SQLite synchronously with debounced file sync. */
export const COLUMN_BACKED_JSON_DOCUMENT_KINDS = [
  "workflow",
  "timeline",
  "script",
  "storyboard",
  "application",
  "jsscript"
] as const satisfies readonly LiveDocumentKind[];

/**
 * Draft-versioned kinds that write version rows on checkpoint/autosave.
 * `application_versions` is strictly immutable published releases and is
 * excluded from live undo and draft checkpoints (D1 §3).
 */
export const DRAFT_VERSIONED_DOCUMENT_KINDS = [
  "workflow",
  "timeline",
  "image_document",
  "jsscript",
  "text-document"
] as const satisfies readonly LiveDocumentKind[];

const DRAFT_VERSIONED_SET: ReadonlySet<LiveDocumentKind> = new Set(
  DRAFT_VERSIONED_DOCUMENT_KINDS
);

/** Type guard for canonical wire `LiveDocumentKind` strings. */
export function isLiveDocumentKind(value: string): value is LiveDocumentKind {
  return LIVE_DOCUMENT_KIND_SET.has(value);
}

/**
 * Normalize a document kind input to its canonical wire `LiveDocumentKind`.
 * Maps the `"sketch"` alias to `"image_document"` and throws for unknown kinds.
 */
export function normalizeLiveDocumentKind(kind: string): LiveDocumentKind {
  if (kind === "sketch") {
    return "image_document";
  }
  if (isLiveDocumentKind(kind)) {
    return kind;
  }
  throw new Error(`Unknown live document kind: ${kind}`);
}

/**
 * Map a canonical `LiveDocumentKind` to its `RefDocumentKind` when backed by
 * one of the seven ref-tracked document tables (`"image_document"` -> `"sketch"`).
 * Returns `null` for `game`, `model3d`, and `text-document`.
 */
export function toRefDocumentKind(kind: LiveDocumentKind): RefDocumentKind | null {
  switch (kind) {
    case "workflow":
    case "timeline":
    case "script":
    case "storyboard":
    case "application":
    case "jsscript":
      return kind;
    case "image_document":
      return "sketch";
    case "game":
    case "model3d":
    case "text-document":
      return null;
  }
}

/** Whether `kind` is file-authoritative (synchronous PreparedBatch commit). */
export function isFileAuthoritativeKind(kind: LiveDocumentKind): boolean {
  return FILE_AUTHORITATIVE_SET.has(kind);
}

/** Whether `kind` writes draft version rows on `documents.checkpoint`. */
export function isDraftVersionedKind(kind: LiveDocumentKind): boolean {
  return DRAFT_VERSIONED_SET.has(kind);
}

/** Daemon wire capability advertising live document operations (D2 §4). */
export const DOCUMENT_LIVE_CAPABILITY = "documents.live.v1";

/** Full capability set required by `DaemonDocumentBackend` (D2 §1). */
export const DOCUMENT_LIVE_REQUIRED_CAPABILITIES = [
  DOCUMENT_LIVE_CAPABILITY,
  "changes.v1",
  "rows.read.v1",
  "store.generic.v1"
] as const;

/** Coalescing window for matching non-empty `groupId` edits (D1 §2, D2 §3). */
export const DOCUMENT_COALESCE_WINDOW_MS = 500;

/** Maximum atomic operations allowed in a single `applyBatch` request. */
export const DOCUMENT_MAX_BATCH_OPS = 64;

/** Maximum queued pending mutations in `OptimisticDocumentSession` (D2 §2, §3). */
export const DOCUMENT_MAX_PENDING_OPS = 256;

/** Shared memory budget for client mirror + pending queue and daemon delta ring. */
export const DOCUMENT_MAX_QUEUE_BYTES = 16 * 1024 * 1024;

/** Maximum serialized delta byte size emitted inline before `deltaOmitted: true`. */
export const DOCUMENT_MAX_INLINE_DELTA_BYTES = 256 * 1024;

/** Maximum serialized delta byte size stored inside `document_mutations.outcome_json`. */
export const DOCUMENT_MUTATION_ID_REPLAY_DELTA_CAP_BYTES = 64 * 1024;

/** Default per-document undo entry retention cap. */
export const DEFAULT_DOCUMENT_UNDO_LIMIT = 100;

/** Undo entry retention cap for `image_document` (`sketch`). */
export const SKETCH_DOCUMENT_UNDO_LIMIT = 30;
