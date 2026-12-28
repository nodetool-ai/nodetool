import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyReply, FastifyRequest } from "fastify";
import { normalizeAssetContentType } from "@nodetool-ai/asset-services/asset-paths";
import { openSafeStagingWriteStream } from "@nodetool-ai/asset-services/backend";
import { uploadDirectory } from "@nodetool-ai/asset-services/project-asset";
import { directoryOfParentId } from "@nodetool-ai/protocol";
import { getMaxLocalUploadBytes } from "@nodetool-ai/storage";
import {
  assetBackendErrorToHttpResponse,
  getServerAssetBackend
} from "./asset-backend.js";
import { bridge } from "./bridge.js";
import {
  assetCreateBodySchema,
  type ParsedAssetCreateBody
} from "../http-body-schemas.js";
import {
  getUserId,
  handleAssetsRoot,
  type HttpApiOptions,
  type StagedAssetUpload
} from "../http-api.js";

function parseMetadataFields(value: unknown): ParsedAssetCreateBody | null {
  const parsed = assetCreateBodySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Stage multipart bytes on disk before publishing an asset.
 *
 * Q4 optimization: when the active backend is `DaemonAssetBackend` and the
 * `json`/`asset` metadata part arrives BEFORE `file` (so `project_id`,
 * `directory`, and `name` are known up front), stream directly into the
 * daemon's `.part` staging path (`backend.stage(...)`) so multi-GB uploads
 * are written once instead of copied through `/tmp`. When `file` arrives
 * before metadata or on `WorkspaceAssetBackend`, fall back cleanly to `/tmp`
 * staging + `backend.save(...)` / `backend.update(...)`.
 */
export async function handleLocalAssetUpload(
  request: FastifyRequest,
  reply: FastifyReply,
  options: HttpApiOptions
): Promise<void> {
  await bridge(request, reply, async (webRequest) => {
    const userId = getUserId(webRequest, options.userIdHeader ?? "x-user-id");
    const backend = getServerAssetBackend(userId);
    const replace = new URL(webRequest.url).pathname === "/api/assets/replace";

    let directory: string | null = null;
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    request.raw.once("aborted", abort);

    let hasMetadata = false;
    let metadata: unknown = {};
    let parsedMeta: ParsedAssetCreateBody | null = null;
    let file: StagedAssetUpload["file"];
    let directStaged: StagedAssetUpload["directStaged"];
    let stagedCommitted = false;

    try {
      for await (const part of request.parts({
        limits: {
          fileSize: getMaxLocalUploadBytes(),
          files: 1,
          fields: 2,
          parts: 3,
          fieldSize: 1024 * 1024
        }
      })) {
        if (part.type === "file") {
          if (part.fieldname !== "file") {
            part.file.resume();
            throw Object.assign(new Error("Expected multipart field 'file'"), { statusCode: 400 });
          }

          const canDirectStage =
            backend.kind === "daemon" &&
            hasMetadata &&
            parsedMeta !== null &&
            ((replace && Boolean(parsedMeta.replace_id)) ||
              (!replace &&
                !parsedMeta.replace_id &&
                parsedMeta.content_type !== "folder"));

          if (canDirectStage && parsedMeta) {
            const name = parsedMeta.name || part.filename;
            const contentType = normalizeAssetContentType(
              parsedMeta.content_type || part.mimetype || "application/octet-stream",
              name
            );
            const projectId =
              parsedMeta.project_id && parsedMeta.project_id !== "default"
                ? parsedMeta.project_id
                : null;
            let handle;
            try {
              handle = await backend.stage(
                replace
                  ? {
                      userId,
                      projectId,
                      name,
                      contentType,
                      replaceAssetId: parsedMeta.replace_id
                    }
                  : {
                      userId,
                      projectId,
                      name,
                      contentType,
                      directory: uploadDirectory(
                        parsedMeta.directory ??
                          directoryOfParentId(
                            parsedMeta.parent_id ?? userId,
                            parsedMeta.project_id
                          )
                      )
                    }
              );
            } catch (stageError) {
              part.file.resume();
              throw stageError;
            }

            if (handle.stagingPath) {
              directStaged = {
                handle: handle.handle,
                assetId: handle.assetId,
                path: handle.stagingPath,
                name: part.filename,
                contentType: part.mimetype,
                size: 0,
                ...(replace &&
                  parsedMeta.replace_id !== undefined && {
                    replaceAssetId: parsedMeta.replace_id
                  }),
                ...(parsedMeta.expected_updated_at !== undefined && {
                  expectedUpdatedAt: parsedMeta.expected_updated_at
                })
              };
              const safeStream = await openSafeStagingWriteStream(
                handle.stagingPath
              );
              await pipeline(part.file, safeStream, {
                signal: controller.signal
              });
              if (part.file.truncated) {
                throw Object.assign(new Error("Upload exceeds maximum size"), {
                  statusCode: 413
                });
              }
              directStaged = {
                ...directStaged,
                size: (await stat(handle.stagingPath)).size
              };
              continue;
            }
            await backend
              .discardStaged({ userId, handle: handle.handle })
              .catch(() => undefined);
          }

          directory ??= await mkdtemp(join(tmpdir(), "nodetool-upload-"));
          const path = join(directory, "upload");
          await pipeline(part.file, createWriteStream(path, { flags: "wx", mode: 0o600 }), {
            signal: controller.signal
          });
          if (part.file.truncated) {
            throw Object.assign(new Error("Upload exceeds maximum size"), { statusCode: 413 });
          }
          file = {
            path,
            name: part.filename,
            contentType: part.mimetype,
            size: (await stat(path)).size
          };
        } else if (part.fieldname === "json" || part.fieldname === "asset") {
          if (hasMetadata) {
            // Reject duplicate metadata across `json` and `asset` aliases so a
            // second part cannot redirect a staged replacement (`TS-15`).
            throw Object.assign(new Error("Duplicate asset metadata field"), {
              statusCode: 400
            });
          }
          if (part.valueTruncated) {
            throw Object.assign(new Error("Asset metadata is too large"), { statusCode: 413 });
          }
          try {
            metadata = typeof part.value === "string" ? JSON.parse(part.value) : part.value;
          } catch {
            throw Object.assign(new Error("Invalid asset metadata JSON"), { statusCode: 400 });
          }
          const validated = parseMetadataFields(metadata);
          if (!validated) {
            // Strict metadata validation (`TS-16`): reject malformed fields
            // instead of silently dropping `expected_updated_at` or other guards.
            throw Object.assign(new Error("Invalid asset metadata"), {
              statusCode: 400
            });
          }
          hasMetadata = true;
          parsedMeta = validated;
        }
      }
      controller.signal.throwIfAborted();
      const staged: {
        -readonly [K in keyof StagedAssetUpload]: StagedAssetUpload[K];
      } = {
        metadata,
        hasMetadata,
        markCommitted: () => {
          stagedCommitted = true;
        }
      };
      if (file) {
        staged.file = file;
      }
      if (directStaged) {
        staged.directStaged = directStaged;
      }
      return await handleAssetsRoot(webRequest, options, staged);
    } catch (error) {
      const mapped = assetBackendErrorToHttpResponse(error);
      if (mapped) {
        return mapped;
      }
      throw error;
    } finally {
      request.raw.removeListener("aborted", abort);
      if (directStaged && !stagedCommitted) {
        await backend
          .discardStaged({ userId, handle: directStaged.handle })
          .catch(() => undefined);
      }
      if (directory) {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }, options.userIdHeader);
}
