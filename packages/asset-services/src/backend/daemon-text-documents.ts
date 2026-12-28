/**
 * Daemon-backed `TextDocumentBackend` over `store.generic.v1` (D6).
 *
 * Mirrors `native/daemon/client/src/text_documents.cpp` using `rows.list`,
 * `rows.get`, `assets.stage`, `assets.discard`, and atomic `rows.write`
 * (row mutations + staged file publish + change-feed event in one transaction)
 * without touching SQLite or project folders directly outside the daemon.
 */
import { createHash, randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import {
  DaemonCapability,
  type CallOptions,
  type CallResult,
  type RowsWriteFileOp,
  type RowsWriteOp,
  type WriteEvent
} from "@nodetool-ai/daemon-client";
import {
  Asset,
  TextDocumentVersion,
  textDocumentContentHash,
  type TextDocumentSaveType
} from "@nodetool-ai/models";
import { isNumber, isRecord, isString } from "@nodetool-ai/protocol";
import { partialContentHash } from "../project-asset-file.js";
import {
  KEPT_AUTOSAVE_VERSIONS,
  MARKDOWN_CONTENT_TYPE,
  isMarkdownDocument,
  type TextDocumentCause
} from "../text-documents.js";
import {
  readConfinedRegularFile,
  writeBytesToSafeStagingFile
} from "./safe-staging.js";
import {
  AssetConflictError,
  AssetForbiddenError,
  AssetNotFoundError,
  AssetUnavailableError,
  AssetUnsupportedError,
  AssetValidationError,
  type SaveAssetInput,
  type TextDocumentBackend
} from "./types.js";

const MAX_VERSION_NAME_LENGTH = 200;
const VALID_SAVE_TYPES: ReadonlySet<string> = new Set<TextDocumentSaveType>([
  "agent_turn",
  "workflow_run",
  "manual",
  "autosave",
  "restore"
]);
const UTF8_BOM = "\uFEFF";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });
const strictJsonDecoder = new TextDecoder("utf-8", { fatal: true });

export interface DaemonTextDocumentContext {
  readonly ownerUserId: string;
  call(
    method: string,
    params?: Record<string, unknown>,
    payload?: Uint8Array,
    options?: CallOptions
  ): Promise<CallResult>;
  getAsset(args: { userId: string; id: string }): Promise<Asset | null>;
  saveAsset(input: SaveAssetInput): Promise<Asset>;
  resolveProjectFolder(projectId: string): Promise<string>;
  mapError(cause: unknown, context?: { assetId?: string }): never;
}

function isUnknownOutcomeError(cause: unknown): boolean {
  if (
    cause instanceof AssetUnavailableError &&
    cause.details?.["outcomeUnknown"] === true
  ) {
    return true;
  }
  if (isRecord(cause)) {
    const code = cause["code"];
    if (code === "offline" || code === "timeout") {
      return true;
    }
  }
  return false;
}

function randomHex32(): string {
  return randomBytes(16).toString("hex");
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function answeredProject(userId: string, projectId: string): string {
  if (!projectId || projectId === "default") {
    return `personal:${userId}`;
  }
  return projectId;
}

function nextIsoAfter(previous: string): string {
  const nowMs = Date.now();
  const prevMs = Date.parse(previous);
  const nextMs = Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs;
  return new Date(nextMs).toISOString();
}

function decodeMarkdownBytes(raw: Uint8Array): string {
  const decoded = textDecoder.decode(raw);
  return decoded.startsWith(UTF8_BOM) ? decoded.slice(1) : decoded;
}

function safeRelativeSegments(stored: string): string[] | null {
  if (
    !stored ||
    stored.startsWith("/") ||
    stored.includes("\\") ||
    stored.includes("\0")
  ) {
    return null;
  }
  const parts = stored.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      return null;
    }
  }
  return parts;
}

function decodeRowsPayload(reply: CallResult): Record<string, unknown>[] {
  if (!reply.payload || reply.payload.byteLength === 0) {
    return [];
  }
  const parsed: unknown = JSON.parse(strictJsonDecoder.decode(reply.payload));
  if (isRecord(parsed) && Array.isArray(parsed["rows"])) {
    return parsed["rows"].filter(isRecord);
  }
  if (Array.isArray(parsed)) {
    return parsed.filter(isRecord);
  }
  return [];
}

function versionFromRow(row: Record<string, unknown>): TextDocumentVersion {
  return new TextDocumentVersion(row);
}

function assertValidSaveType(saveType: string): asserts saveType is TextDocumentSaveType {
  if (!VALID_SAVE_TYPES.has(saveType)) {
    throw new AssetValidationError(
      "cause.saveType must be agent_turn, workflow_run, manual, autosave or restore"
    );
  }
}

async function readMarkdownOnDisk(
  asset: Asset,
  projectRoot: string,
  relSegments: readonly string[]
): Promise<{ text: string; rawBytes: Uint8Array } | null> {
  if (asset.metadata && asset.metadata["workspace_offline"] === true) {
    throw new AssetNotFoundError(
      `The file of ${asset.name} cannot be reached in its project folder.`
    );
  }
  try {
    const rawBytes = await readConfinedRegularFile(projectRoot, relSegments);
    if (rawBytes === null) {
      return null;
    }
    return { text: decodeMarkdownBytes(rawBytes), rawBytes };
  } catch (error) {
    if (error instanceof AssetForbiddenError) {
      throw new AssetNotFoundError(
        `The file of ${asset.name} cannot be reached in its project folder.`
      );
    }
    throw error;
  }
}

const GENERIC_OPTS: CallOptions = {
  priority: 0,
  requireCapabilities: [DaemonCapability.storeGeneric]
};

/**
 * Create a `TextDocumentBackend` backed by `nodetool-daemon` `store.generic.v1`
 * RPCs (`rows.list`, `rows.write`, `assets.stage`, `assets.discard`).
 */
export function createDaemonTextDocumentBackend(
  ctx: DaemonTextDocumentContext
): TextDocumentBackend {
  function assertOwner(userId: string): void {
    if (userId !== ctx.ownerUserId) {
      throw new AssetNotFoundError("Document not found");
    }
  }

  async function requireMarkdownAsset(
    userId: string,
    assetId: string
  ): Promise<Asset> {
    assertOwner(userId);
    const asset = await ctx.getAsset({ userId, id: assetId });
    if (!asset || asset.content_type === "folder") {
      throw new AssetNotFoundError(`Document ${assetId} was not found.`);
    }
    if (!isMarkdownDocument(asset)) {
      throw new AssetValidationError(
        `${asset.name} is not a Markdown document (${asset.content_type}).`
      );
    }
    return asset;
  }

  async function resolveMarkdownPath(asset: Asset): Promise<{
    projectId: string;
    folder: string;
    relSegments: string[];
    absPath: string;
  }> {
    const wsPath = asset.workspace_path ?? "";
    const relSegments = safeRelativeSegments(wsPath);
    if (!relSegments) {
      throw new AssetUnsupportedError(
        `${asset.name} has no file in a project folder`
      );
    }
    const projectId = answeredProject(ctx.ownerUserId, asset.project_id);
    const folder = await ctx.resolveProjectFolder(projectId);
    return {
      projectId,
      folder,
      relSegments,
      absPath: join(folder, ...relSegments)
    };
  }

  async function discardQuietly(handle: string): Promise<void> {
    if (!handle) {
      return;
    }
    await ctx
      .call("assets.discard", { handle }, undefined, { priority: 2 })
      .catch(() => undefined);
  }

  async function sendRowsWrite(body: {
    mutationId: string;
    ops: RowsWriteOp[];
    files?: RowsWriteFileOp[];
    events?: WriteEvent[];
  }): Promise<void> {
    const payload = textEncoder.encode(JSON.stringify(body));
    try {
      await ctx.call(
        "rows.write",
        { mutationId: body.mutationId },
        payload,
        GENERIC_OPTS
      );
    } catch (error) {
      ctx.mapError(error);
    }
  }

  async function listVersionRows(
    assetId: string,
    options: {
      limit?: number;
      columns?: readonly string[];
      where?: readonly Record<string, unknown>[];
      order?: readonly { column: string; direction: "asc" | "desc" }[];
    } = {}
  ): Promise<Record<string, unknown>[]> {
    const params: Record<string, unknown> = {
      kind: "text_document_version",
      where: [
        { column: "asset_id", op: "=", value: assetId },
        ...(options.where ?? [])
      ],
      limit: options.limit ?? 100
    };
    if (options.order && options.order.length > 0) {
      params["order"] = options.order;
    }
    if (options.columns && options.columns.length > 0) {
      params["columns"] = [...options.columns];
    }
    try {
      const reply = await ctx.call("rows.list", params, undefined, GENERIC_OPTS);
      return decodeRowsPayload(reply);
    } catch (error) {
      ctx.mapError(error, { assetId });
    }
  }

  /**
   * Maximum autosave delete ops included in a single `rows.write` batch,
   * staying strictly below the daemon's `kMaxOps = 256` limit (`CARBON-ASSET-TS-12`).
   */
  const MAX_AUTOSAVE_PRUNE_OPS_PER_BATCH = 200;

  /**
   * Paginate all `autosave` versions in descending version order and partition
   * excess deletions (oldest first) into batches strictly `<= 200` ops so no
   * `rows.write` ever exceeds `kMaxOps = 256` (`TS-32`, `CARBON-ASSET-TS-12`).
   */
  async function collectAutosavePruneBatches(
    assetId: string,
    keepAfterInsert: number
  ): Promise<RowsWriteOp[][]> {
    const autosaveIdsNewestFirst: string[] = [];
    let beforeVersion: number | undefined;
    const pageLimit = 100;
    for (;;) {
      const where: Record<string, unknown>[] = [
        { column: "save_type", op: "=", value: "autosave" }
      ];
      if (beforeVersion !== undefined) {
        where.push({ column: "version", op: "<", value: beforeVersion });
      }
      const rows = await listVersionRows(assetId, {
        where,
        order: [{ column: "version", direction: "desc" }],
        limit: pageLimit,
        columns: ["id", "version"]
      });
      if (rows.length === 0) {
        break;
      }
      let minVersion: number | undefined;
      for (const row of rows) {
        if (isString(row["id"]) && row["id"].length > 0) {
          autosaveIdsNewestFirst.push(row["id"]);
        }
        if (isNumber(row["version"])) {
          minVersion =
            minVersion === undefined
              ? row["version"]
              : Math.min(minVersion, row["version"]);
        }
      }
      if (
        rows.length < pageLimit ||
        minVersion === undefined ||
        (beforeVersion !== undefined && minVersion >= beforeVersion)
      ) {
        break;
      }
      beforeVersion = minVersion;
    }
    const allowedExisting = Math.max(0, keepAfterInsert - 1);
    const excessOldestFirst: RowsWriteOp[] = [];
    for (let i = autosaveIdsNewestFirst.length - 1; i >= allowedExisting; i -= 1) {
      const id = autosaveIdsNewestFirst[i];
      if (id) {
        excessOldestFirst.push({
          delete: "text_document_version",
          id,
          expect: { id }
        });
      }
    }
    const batches: RowsWriteOp[][] = [];
    for (
      let start = 0;
      start < excessOldestFirst.length;
      start += MAX_AUTOSAVE_PRUNE_OPS_PER_BATCH
    ) {
      batches.push(
        excessOldestFirst.slice(start, start + MAX_AUTOSAVE_PRUNE_OPS_PER_BATCH)
      );
    }
    return batches;
  }

  async function flushExtraAutosavePruneBatches(
    batches: readonly RowsWriteOp[][]
  ): Promise<void> {
    for (const batch of batches) {
      if (batch.length === 0) {
        continue;
      }
      try {
        await sendRowsWrite({
          mutationId: randomHex32(),
          ops: batch
        });
      } catch {
        // Primary write already succeeded; remaining historical excess will drain on the next save.
        break;
      }
    }
  }

  return {
    async read(args: {
      userId: string;
      assetId: string;
    }): Promise<{ asset: Asset; content: string; contentHash?: string }> {
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const { folder, relSegments } = await resolveMarkdownPath(asset);
      const onDisk = await readMarkdownOnDisk(asset, folder, relSegments);
      if (onDisk === null) {
        throw new AssetNotFoundError(`The file of ${asset.name} is missing.`);
      }
      return {
        asset,
        content: onDisk.text,
        contentHash: sha256Hex(onDisk.rawBytes)
      };
    },

    async create(args: {
      userId: string;
      projectId?: string | null;
      name: string;
      content: string;
      directory?: string;
    }): Promise<Asset> {
      assertOwner(args.userId);
      const fileName = /\.(md|markdown)$/i.test(args.name)
        ? args.name
        : `${args.name}.md`;
      return ctx.saveAsset({
        userId: args.userId,
        projectId: args.projectId ?? null,
        name: fileName,
        contentType: MARKDOWN_CONTENT_TYPE,
        directory: args.directory ?? "",
        source: { kind: "bytes", bytes: textEncoder.encode(args.content) }
      });
    },

    async write(args: {
      userId: string;
      assetId: string;
      content: string;
      cause?: TextDocumentCause;
      expectedUpdatedAt?: string;
      expectedContentHash?: string;
      metadata?: Record<string, unknown> | null;
    }): Promise<Asset> {
      if (args.cause) {
        assertValidSaveType(args.cause.saveType);
      }
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const baseAt = asset.updated_at;
      if (
        args.expectedUpdatedAt !== undefined &&
        baseAt !== args.expectedUpdatedAt
      ) {
        throw new AssetConflictError(
          `${asset.name} changed since it was read. Read it again and repeat the edit.`
        );
      }

      const { projectId, folder, relSegments, absPath } =
        await resolveMarkdownPath(asset);
      const current = await readMarkdownOnDisk(asset, folder, relSegments);
      const previousText = current?.text ?? null;
      const expectHash = current ? sha256Hex(current.rawBytes) : null;
      if (
        args.expectedContentHash !== undefined &&
        expectHash !== args.expectedContentHash
      ) {
        throw new AssetConflictError(
          `${asset.name} changed since it was read. Read it again and repeat the edit.`
        );
      }
      const previousTextHash =
        previousText !== null ? textDocumentContentHash(previousText) : null;

      // Run all version and autosave-prune reads BEFORE staging so no post-stage
      // await can fail outside the staging handle's discard guard (TS-25, TS-32).
      const nextBytes = textEncoder.encode(args.content);
      const pHash = partialContentHash(nextBytes);
      const baseMeta: Record<string, unknown> =
        args.metadata !== undefined
          ? { ...(args.metadata ?? {}) }
          : { ...(asset.metadata ?? {}) };
      delete baseMeta["workspace_offline"];
      baseMeta["workspace_size"] = nextBytes.byteLength;
      baseMeta["workspace_hash"] = pHash;

      const nextAt = nextIsoAfter(baseAt);
      let extraPruneBatches: RowsWriteOp[][] = [];
      const ops: RowsWriteOp[] = [
        {
          patch: "asset",
          id: asset.id,
          expect: { updated_at: baseAt },
          set: {
            size: nextBytes.byteLength,
            metadata: baseMeta,
            content_hash: null,
            updated_at: nextAt
          }
        }
      ];

      if (
        args.cause &&
        previousText !== null &&
        previousTextHash !== null &&
        previousText !== args.content
      ) {
        const newestRows = await listVersionRows(asset.id, {
          order: [{ column: "version", direction: "desc" }],
          limit: 1,
          columns: ["id", "version", "save_type", "cause_id", "content_hash"]
        });
        const newest = newestRows[0];
        const causeId = args.cause.causeId ?? null;
        let foundCause = false;
        if (causeId) {
          if (newest?.["cause_id"] === causeId) {
            foundCause = true;
          } else {
            const byCause = await listVersionRows(asset.id, {
              where: [{ column: "cause_id", op: "=", value: causeId }],
              limit: 1,
              columns: ["id"]
            });
            foundCause = byCause.length > 0;
          }
        }
        if (!foundCause) {
          const automatic =
            args.cause.saveType === "agent_turn" ||
            args.cause.saveType === "autosave";
          const dupNewest =
            automatic &&
            newest !== undefined &&
            newest["content_hash"] === previousTextHash;
          if (!dupNewest) {
            const newestNum =
              newest && isNumber(newest["version"]) ? newest["version"] : 0;
            ops.push({
              put: "text_document_version",
              values: {
                id: randomHex32(),
                asset_id: asset.id,
                user_id: asset.user_id || ctx.ownerUserId,
                name: null,
                version: newestNum + 1,
                save_type: args.cause.saveType,
                cause_id: causeId,
                content: previousText,
                content_hash: previousTextHash,
                created_at: new Date().toISOString()
              }
            });
            if (args.cause.saveType === "autosave") {
              const pruneBatches = await collectAutosavePruneBatches(
                asset.id,
                KEPT_AUTOSAVE_VERSIONS
              );
              if (pruneBatches[0]) {
                ops.push(...pruneBatches[0]);
              }
              extraPruneBatches = pruneBatches.slice(1);
            }
          }
        }
      }

      const stageName =
        basename(relSegments[relSegments.length - 1] ?? "") || "document.md";
      let handle = "";
      let stagePath = "";
      try {
        const stageReply = await ctx.call(
          "assets.stage",
          {
            projectId,
            name: stageName,
            contentType: MARKDOWN_CONTENT_TYPE
          },
          undefined,
          { priority: 0 }
        );
        const result = isRecord(stageReply.result) ? stageReply.result : {};
        handle = isString(result["handle"]) ? result["handle"] : "";
        stagePath = isString(result["path"]) ? result["path"] : "";
        if (!handle || !stagePath) {
          throw new Error("assets.stage returned no handle or path");
        }
      } catch (error) {
        ctx.mapError(error, { assetId: asset.id });
      }

      // Single post-stage lifetime guard covering safe write and publication (TS-17, TS-25).
      try {
        await writeBytesToSafeStagingFile(stagePath, nextBytes);
        await sendRowsWrite({
          mutationId: randomHex32(),
          ops,
          files: [{ publish: absPath, staged: handle, expectHash }],
          events: [
            {
              kind: "asset",
              id: asset.id,
              projectId,
              change: "updated",
              revision: { updatedAt: nextAt }
            }
          ]
        });
      } catch (error) {
        if (!isUnknownOutcomeError(error)) {
          await discardQuietly(handle);
        }
        throw error;
      }
      if (extraPruneBatches.length > 0) {
        await flushExtraAutosavePruneBatches(extraPruneBatches);
      }

      const refreshed = await ctx.getAsset({
        userId: args.userId,
        id: asset.id
      });
      if (!refreshed) {
        throw new AssetNotFoundError(`Document ${asset.id} was not found.`);
      }
      return refreshed;
    },

    async listVersions(args: {
      userId: string;
      assetId: string;
      limit?: number;
    }): Promise<TextDocumentVersion[]> {
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const rows = await listVersionRows(asset.id, {
        order: [{ column: "version", direction: "desc" }],
        limit: args.limit ?? 100
      });
      return rows.map(versionFromRow);
    },

    async getVersion(args: {
      userId: string;
      assetId: string;
      version: number;
    }): Promise<TextDocumentVersion | null> {
      if (!Number.isInteger(args.version) || args.version < 1) {
        throw new AssetValidationError(
          "version must be a positive integer from 1"
        );
      }
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const rows = await listVersionRows(asset.id, {
        where: [{ column: "version", op: "=", value: args.version }],
        limit: 1
      });
      return rows[0] ? versionFromRow(rows[0]) : null;
    },

    async createVersion(args: {
      userId: string;
      assetId: string;
      content: string;
      cause: TextDocumentCause;
      name?: string | null;
    }): Promise<TextDocumentVersion> {
      assertValidSaveType(args.cause.saveType);
      if (
        args.name !== undefined &&
        args.name !== null &&
        args.name.length > MAX_VERSION_NAME_LENGTH
      ) {
        throw new AssetValidationError(
          `name must be a string of at most ${MAX_VERSION_NAME_LENGTH} characters`
        );
      }
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const causeId = args.cause.causeId ?? null;
      if (causeId) {
        const existingByCause = await listVersionRows(asset.id, {
          where: [{ column: "cause_id", op: "=", value: causeId }],
          order: [{ column: "version", direction: "asc" }],
          limit: 1
        });
        if (existingByCause[0]) {
          return versionFromRow(existingByCause[0]);
        }
      }

      const newestRows = await listVersionRows(asset.id, {
        order: [{ column: "version", direction: "desc" }],
        limit: 1,
        columns: ["id", "version"]
      });
      const newest = newestRows[0];
      const nextVer =
        newest && isNumber(newest["version"]) ? newest["version"] + 1 : 1;
      const verRow: Record<string, unknown> = {
        id: randomHex32(),
        asset_id: asset.id,
        user_id: asset.user_id || ctx.ownerUserId,
        name: args.name ?? null,
        version: nextVer,
        save_type: args.cause.saveType,
        cause_id: causeId,
        content: args.content,
        content_hash: textDocumentContentHash(args.content),
        created_at: new Date().toISOString()
      };
      const ops: RowsWriteOp[] = [
        { put: "text_document_version", values: verRow }
      ];
      let extraPruneBatches: RowsWriteOp[][] = [];
      if (args.cause.saveType === "autosave") {
        const pruneBatches = await collectAutosavePruneBatches(
          asset.id,
          KEPT_AUTOSAVE_VERSIONS
        );
        if (pruneBatches[0]) {
          ops.push(...pruneBatches[0]);
        }
        extraPruneBatches = pruneBatches.slice(1);
      }

      await sendRowsWrite({
        mutationId: randomHex32(),
        ops
      });
      if (extraPruneBatches.length > 0) {
        await flushExtraAutosavePruneBatches(extraPruneBatches);
      }
      return versionFromRow(verRow);
    },

    async renameVersion(args: {
      userId: string;
      assetId: string;
      version: number;
      name: string | null;
    }): Promise<TextDocumentVersion> {
      if (!Number.isInteger(args.version) || args.version < 1) {
        throw new AssetValidationError(
          "version must be a positive integer from 1"
        );
      }
      let normalized: string | null = null;
      if (args.name !== null) {
        if (args.name.length > MAX_VERSION_NAME_LENGTH) {
          throw new AssetValidationError(
            `name must be a string of at most ${MAX_VERSION_NAME_LENGTH} characters`
          );
        }
        const trimmed = args.name.trim();
        normalized = trimmed.length > 0 ? trimmed : null;
      }
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const rows = await listVersionRows(asset.id, {
        where: [{ column: "version", op: "=", value: args.version }],
        limit: 1
      });
      const row = rows[0];
      if (!row || !isString(row["id"])) {
        throw new AssetNotFoundError(
          `${asset.name} has no version ${args.version}.`
        );
      }
      const verId = row["id"];
      await sendRowsWrite({
        mutationId: randomHex32(),
        ops: [
          {
            patch: "text_document_version",
            id: verId,
            expect: { id: verId },
            set: { name: normalized }
          }
        ]
      });
      return versionFromRow({ ...row, name: normalized });
    },

    async deleteVersion(args: {
      userId: string;
      assetId: string;
      version: number;
    }): Promise<void> {
      if (!Number.isInteger(args.version) || args.version < 1) {
        throw new AssetValidationError(
          "version must be a positive integer from 1"
        );
      }
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const rows = await listVersionRows(asset.id, {
        where: [{ column: "version", op: "=", value: args.version }],
        limit: 1,
        columns: ["id"]
      });
      const row = rows[0];
      if (!row || !isString(row["id"])) {
        throw new AssetNotFoundError(
          `${asset.name} has no version ${args.version}.`
        );
      }
      const verId = row["id"];
      await sendRowsWrite({
        mutationId: randomHex32(),
        ops: [
          {
            delete: "text_document_version",
            id: verId,
            expect: { id: verId }
          }
        ]
      });
    },

    async restoreVersion(args: {
      userId: string;
      assetId: string;
      version: number;
    }): Promise<{
      asset: Asset;
      restored: TextDocumentVersion;
      latest: TextDocumentVersion;
      changed: boolean;
    }> {
      if (!Number.isInteger(args.version) || args.version < 1) {
        throw new AssetValidationError(
          "version must be a positive integer from 1"
        );
      }
      const asset = await requireMarkdownAsset(args.userId, args.assetId);
      const baseAt = asset.updated_at;
      const { projectId, folder, relSegments, absPath } =
        await resolveMarkdownPath(asset);

      // Query requested version directly by (asset_id, version) so retained manual
      // versions older than the newest 100 are always found (W3-11).
      const targetRows = await listVersionRows(asset.id, {
        where: [{ column: "version", op: "=", value: args.version }],
        limit: 1
      });
      const targetRow = targetRows[0];
      if (!targetRow) {
        throw new AssetNotFoundError(
          `${asset.name} has no version ${args.version}.`
        );
      }
      const restored = versionFromRow(targetRow);

      const newestRows = await listVersionRows(asset.id, {
        order: [{ column: "version", direction: "desc" }],
        limit: 1
      });
      const newestRow = newestRows[0];
      const newest = newestRow ? versionFromRow(newestRow) : null;
      const newestNum = newest ? newest.version : 0;
      const newestHash = newest ? newest.content_hash : "";

      const current = await readMarkdownOnDisk(asset, folder, relSegments);
      const currentText = current?.text ?? null;
      if (currentText !== null && currentText === restored.content) {
        return {
          asset,
          restored,
          latest: newest ?? restored,
          changed: false
        };
      }

      const expectHash = current ? sha256Hex(current.rawBytes) : null;
      const currentTextHash =
        currentText !== null ? textDocumentContentHash(currentText) : null;

      const stageName =
        basename(relSegments[relSegments.length - 1] ?? "") || "document.md";
      let handle = "";
      let stagePath = "";
      try {
        const stageReply = await ctx.call(
          "assets.stage",
          {
            projectId,
            name: stageName,
            contentType: MARKDOWN_CONTENT_TYPE
          },
          undefined,
          { priority: 0 }
        );
        const result = isRecord(stageReply.result) ? stageReply.result : {};
        handle = isString(result["handle"]) ? result["handle"] : "";
        stagePath = isString(result["path"]) ? result["path"] : "";
        if (!handle || !stagePath) {
          throw new Error("assets.stage returned no handle or path");
        }
      } catch (error) {
        ctx.mapError(error, { assetId: asset.id });
      }

      const restoredBytes = textEncoder.encode(restored.content);
      const pHash = partialContentHash(restoredBytes);
      const restoredHash = textDocumentContentHash(restored.content);
      const nextMeta: Record<string, unknown> = { ...(asset.metadata ?? {}) };
      delete nextMeta["workspace_offline"];
      nextMeta["workspace_size"] = restoredBytes.byteLength;
      nextMeta["workspace_hash"] = pHash;

      const nextAt = nextIsoAfter(baseAt);
      const uid = asset.user_id || ctx.ownerUserId;
      const createdAt = new Date().toISOString();

      const ops: RowsWriteOp[] = [];
      let nextVer = newestNum + 1;
      if (
        currentText !== null &&
        currentTextHash !== null &&
        (newestNum === 0 || newestHash !== currentTextHash)
      ) {
        ops.push({
          put: "text_document_version",
          values: {
            id: randomHex32(),
            asset_id: asset.id,
            user_id: uid,
            name: null,
            version: nextVer++,
            save_type: "restore",
            cause_id: null,
            content: currentText,
            content_hash: currentTextHash,
            created_at: createdAt
          }
        });
      }

      ops.push({
        patch: "asset",
        id: asset.id,
        expect: { updated_at: baseAt },
        set: {
          size: restoredBytes.byteLength,
          metadata: nextMeta,
          content_hash: null,
          updated_at: nextAt
        }
      });

      const label = restored.name || `Version ${restored.version}`;
      const latestVerRow: Record<string, unknown> = {
        id: randomHex32(),
        asset_id: asset.id,
        user_id: uid,
        name: `Restored from ${label}`,
        version: nextVer,
        save_type: "restore",
        cause_id: null,
        content: restored.content,
        content_hash: restoredHash,
        created_at: createdAt
      };
      ops.push({
        put: "text_document_version",
        values: latestVerRow
      });

      try {
        await writeBytesToSafeStagingFile(stagePath, restoredBytes);
        await sendRowsWrite({
          mutationId: randomHex32(),
          ops,
          files: [{ publish: absPath, staged: handle, expectHash }],
          events: [
            {
              kind: "asset",
              id: asset.id,
              projectId,
              change: "updated",
              revision: { updatedAt: nextAt }
            }
          ]
        });
      } catch (error) {
        if (!isUnknownOutcomeError(error)) {
          await discardQuietly(handle);
        }
        throw error;
      }

      const refreshed = await ctx.getAsset({
        userId: args.userId,
        id: asset.id
      });
      if (!refreshed) {
        throw new AssetNotFoundError(`Document ${asset.id} was not found.`);
      }
      return {
        asset: refreshed,
        restored,
        latest: versionFromRow(latestVerRow),
        changed: true
      };
    }
  };
}
