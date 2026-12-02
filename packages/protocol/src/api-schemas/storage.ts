/**
 * Zod schemas for the storage domain — JSON ops only.
 * Binary PUT/GET stay as REST.
 */
import { z } from "zod";

// ── storage.list ─────────────────────────────────────────────────────────────

export const storageEntrySchema = z.object({
  key: z.string(),
  size: z.number(),
  content_type: z.string(),
  last_modified: z.string()
});

export type StorageEntry = z.infer<typeof storageEntrySchema>;

export const listStorageInput = z.object({
  prefix: z.string().optional()
});

export const listStorageOutput = z.object({
  entries: z.array(storageEntrySchema),
  count: z.number()
});

export type ListStorageInput = z.infer<typeof listStorageInput>;
export type ListStorageOutput = z.infer<typeof listStorageOutput>;

// ── storage.metadata ─────────────────────────────────────────────────────────

export const storageMetadataInput = z.object({
  key: z.string().min(1)
});

export const storageMetadataOutput = storageEntrySchema;

export type StorageMetadataInput = z.infer<typeof storageMetadataInput>;
export type StorageMetadataOutput = z.infer<typeof storageMetadataOutput>;

// ── storage.signUrl ──────────────────────────────────────────────────────────

export const signUrlInput = z.object({
  key: z.string().min(1)
});

export const signUrlOutput = z.object({
  url: z.string()
});

export type SignUrlInput = z.infer<typeof signUrlInput>;
export type SignUrlOutput = z.infer<typeof signUrlOutput>;

// ── storage.localPaths ───────────────────────────────────────────────────────
// The local files behind storage URLs, for a native client on the same
// machine that reads or memory-maps a file instead of downloading it over
// HTTP. Local servers with file storage only.

/** Most references one call resolves. */
export const LOCAL_PATHS_MAX_REFS = 200;

export const localPathsInput = z
  .object({
    /**
     * Storage references as the server hands them out: an asset's `get_url`,
     * `thumb_url` or `proxy_url`, a run output's `uri`
     * (`/api/storage/<key>`, relative or absolute), or `asset://<id>.<ext>`.
     */
    uris: z.array(z.string().min(1)).max(LOCAL_PATHS_MAX_REFS).default([]),
    /** Asset ids of the caller's own assets. */
    asset_ids: z
      .array(z.string().min(1))
      .max(LOCAL_PATHS_MAX_REFS)
      .default([])
  })
  .refine(
    (input) => input.uris.length + input.asset_ids.length <= LOCAL_PATHS_MAX_REFS,
    { message: `At most ${LOCAL_PATHS_MAX_REFS} references per call` }
  );

/** One resolved reference. `path` is null when the caller cannot read it or no file holds it. */
export const localPathEntry = z.object({
  path: z.string().nullable(),
  /** Bytes, or null when `path` is null. */
  size: z.number().nullable(),
  /** Modification time in epoch milliseconds, or null when `path` is null. */
  modified_at: z.number().nullable()
});

export const localPathsOutput = z.object({
  /** One entry per input uri, in input order. */
  uris: z.array(localPathEntry.extend({ uri: z.string() })),
  /** One entry per input asset id, in input order. */
  asset_ids: z.array(localPathEntry.extend({ asset_id: z.string() }))
});

export type LocalPathsInput = z.input<typeof localPathsInput>;
export type LocalPathsOutput = z.infer<typeof localPathsOutput>;

// ── storage.delete ───────────────────────────────────────────────────────────

export const storageDeleteInput = z.object({
  key: z.string().min(1)
});

export const storageDeleteOutput = z.object({
  ok: z.literal(true)
});

export type StorageDeleteInput = z.infer<typeof storageDeleteInput>;
export type StorageDeleteOutput = z.infer<typeof storageDeleteOutput>;

// ── storage.allowance ────────────────────────────────────────────────────────
// The caller's storage use against the allowance (WP2.3, PRD D5). Use counts
// each distinct file in the caller's projects once, including files that only
// saved versions and deleted documents keep. A null allowance is unlimited.

export const storageAllowanceOutput = z.object({
  used_bytes: z.number(),
  file_count: z.number(),
  allowance_bytes: z.number().nullable(),
  /** Above the allowance: new generations and uploads are refused. */
  over_allowance: z.boolean(),
  /** At or above 90 percent of the allowance. */
  near_allowance: z.boolean()
});

export type StorageAllowanceOutput = z.infer<typeof storageAllowanceOutput>;

// ── storage.files ────────────────────────────────────────────────────────────
// The storage view: each counted file with its projects and what keeps it.

export const storageHolderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current"), document_type: z.string(), document_id: z.string() }),
  z.object({
    kind: z.literal("version"),
    document_type: z.string(),
    document_id: z.string(),
    version_id: z.string()
  }),
  z.object({
    kind: z.literal("deleted_document"),
    document_type: z.string(),
    document_id: z.string(),
    name: z.string(),
    purge_at: z.string()
  }),
  z.object({
    kind: z.literal("deleted_project"),
    project_id: z.string(),
    name: z.string(),
    purge_at: z.string()
  })
]);

export type StorageHolder = z.infer<typeof storageHolderSchema>;

export const storageFileSchema = z.object({
  hash: z.string(),
  size: z.number(),
  projects: z.array(z.object({ id: z.string(), name: z.string(), deleted: z.boolean() })),
  asset_ids: z.array(z.string()),
  /** Empty when nothing refers to the file. */
  holders: z.array(storageHolderSchema)
});

export type StorageFile = z.infer<typeof storageFileSchema>;

export const storageFilesOutput = z.object({
  files: z.array(storageFileSchema)
});

export type StorageFilesOutput = z.infer<typeof storageFilesOutput>;

// ── storage.erasePreview, storage.erase, storage.unerase ────────────────────
// Erasing a file of a cloud project (WP2.9, PRD FR79, SR33). Owner only. The
// erase is refused while current content shows the file, and the refusal
// names that content. The file goes on the project's erased list until the
// owner takes it off.

const fileHash = z.string().regex(/^[0-9a-f]{64}$/);

export const eraseFileInput = z.object({
  project_id: z.string().regex(/^[0-9a-f]{32}$/),
  hash: fileHash
});

export type EraseFileInput = z.infer<typeof eraseFileInput>;

/**
 * Current content that shows the file: a document's current revision, an
 * asset's file in the project's folder (`file`), or a file of the folder that
 * no asset names (`workspace_file`).
 */
export const eraseBlockerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("workflow"), document_id: z.string(), name: z.string() }),
  z.object({ kind: z.literal("timeline"), document_id: z.string(), name: z.string() }),
  z.object({ kind: z.literal("file"), asset_id: z.string(), path: z.string() }),
  z.object({ kind: z.literal("workspace_file"), path: z.string() })
]);

export type EraseBlocker = z.infer<typeof eraseBlockerSchema>;

/** Content that refers to the file and shows File erased afterwards. */
export const eraseReferenceSchema = z.object({
  kind: z.string(),
  document_id: z.string(),
  name: z.string(),
  where: z.enum(["version", "deleted"]),
  version_ids: z.array(z.string())
});

export const erasePreviewOutput = z.object({
  hash: fileHash,
  size: z.number(),
  asset_ids: z.array(z.string()),
  /** Empty when the erase may go ahead. */
  current: z.array(eraseBlockerSchema),
  references: z.array(eraseReferenceSchema)
});

export type ErasePreviewOutput = z.infer<typeof erasePreviewOutput>;

export const eraseFileOutput = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("erased"),
    hash: fileHash,
    size: z.number(),
    asset_ids: z.array(z.string()),
    references: z.array(eraseReferenceSchema),
    erased_at: z.string()
  }),
  z.object({ outcome: z.literal("refused"), hash: fileHash, current: z.array(eraseBlockerSchema) })
]);

export type EraseFileOutput = z.infer<typeof eraseFileOutput>;

export const uneraseFileOutput = z.object({
  /** False when the file was not on the erased list. */
  removed: z.boolean()
});

export type UneraseFileOutput = z.infer<typeof uneraseFileOutput>;

// ── storage.projectFileLists ─────────────────────────────────────────────────
// The Incomplete list and the erased list of a cloud project, filtered for the
// caller (WP2.9, PRD X7, SR32, AC73). A row appears only when content the
// caller may read refers to it, and names only those documents. Counts and
// sizes cover the returned rows.

export const projectFileListsInput = z.object({
  project_id: z.string().regex(/^[0-9a-f]{32}$/)
});

const listedDocument = z.object({
  kind: z.enum(["workflow", "timeline"]),
  document_id: z.string(),
  name: z.string()
});

export const projectFileListsOutput = z.object({
  /** The Incomplete mark: true while the caller's missing-file list is not empty. */
  incomplete: z.boolean(),
  missing_files: z.array(
    z.object({
      asset_id: z.string(),
      /** The hash and size the sender knew, or null. */
      hash: z.string().nullable(),
      size: z.number().nullable(),
      reason: z.enum(["missing_locally", "too_large", "over_allowance"]),
      documents: z.array(listedDocument)
    })
  ),
  /** The sum of the known sizes of the listed missing files. */
  missing_bytes: z.number(),
  erased_files: z.array(
    z.object({
      hash: z.string(),
      size: z.number(),
      /** The assets with this content that the caller's documents refer to. */
      asset_ids: z.array(z.string()),
      /** The owner, the only person who erases. */
      erased_by: z.string(),
      erased_at: z.string(),
      documents: z.array(listedDocument)
    })
  ),
  erased_bytes: z.number()
});

export type ProjectFileListsOutput = z.infer<typeof projectFileListsOutput>;
