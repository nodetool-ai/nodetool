import type { FastifyPluginAsync } from "fastify";
import multipart from "@fastify/multipart";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { handleLocalAssetUpload } from "../lib/local-asset-upload.js";
import { bridge, streamedResponse } from "../lib/bridge.js";
import {
  getUserId,
  handleAssetsRoot,
  handleExtractAudio,
  type HttpApiOptions
} from "../http-api.js";
import { handleAssetPeaks } from "../lib/audio-peaks.js";
import { loadPythonPackageMetadata } from "@nodetool-ai/node-sdk";
import { fetchPackageMedia } from "@nodetool-ai/config";
import { ApiErrorCode, apiError } from "../error-codes.js";

interface RouteOptions {
  apiOptions: HttpApiOptions;
}

/**
 * How long a Python package metadata scan answers package-asset lookups.
 * The scan walks the metadata roots synchronously, and the route is public,
 * so a scan per request let any caller block the event loop with misses.
 */
const PACKAGE_FOLDERS_TTL_MS = 60_000;

/**
 * Assets REST plugin — only binary + multipart endpoints remain here.
 * JSON CRUD + list + search + by-filename + children + recursive moved to
 * the tRPC `assets` router.
 *
 * Still served via REST:
 *   - POST   /api/assets                            — multipart file upload
 *   - POST   /api/assets/download                   — 501 stub (ZIP download)
 *   - GET    /api/assets/packages                   — empty list stub
 *   - GET    /api/assets/packages/:package          — empty list stub
 *   - GET    /api/assets/packages/:package/:asset   — binary asset file stream
 *   - POST   /api/assets/:id/extract-audio          — video audio track to a WAV asset
 *   - GET    /api/assets/:id/peaks                  — waveform peaks, cached on disk
 */
const assetsRoutes: FastifyPluginAsync<RouteOptions> = async (app, opts) => {
  const { apiOptions } = opts;
  const localUploads = getAssetAdapter() instanceof FileStorageAdapter;

  let packageFolders: { loadedAt: number; byName: Map<string, string> } | null =
    null;
  const packageSourceFolder = (pkgName: string): string | undefined => {
    const now = Date.now();
    if (
      !packageFolders ||
      now - packageFolders.loadedAt > PACKAGE_FOLDERS_TTL_MS
    ) {
      const loaded = loadPythonPackageMetadata({
        roots: apiOptions.metadataRoots,
        maxDepth: apiOptions.metadataMaxDepth
      });
      const byName = new Map<string, string>();
      for (const pkg of loaded.packages) {
        if (pkg.sourceFolder) byName.set(pkg.name, pkg.sourceFolder);
      }
      packageFolders = { loadedAt: now, byName };
    }
    return packageFolders.byName.get(pkgName);
  };
  if (localUploads) {
    await app.register(multipart);
  }

  // Stub: no package listing in standalone mode.
  app.get("/api/assets/packages", async (_req, reply) => {
    reply.send({ assets: [], next: null });
  });

  // Stub: ZIP download not available in standalone mode.
  app.post("/api/assets/download", async (_req, reply) => {
    reply
      .status(501)
      .send(
        apiError(
          ApiErrorCode.SERVICE_UNAVAILABLE,
          "ZIP download not available in standalone mode"
        )
      );
  });

  // Per-package asset listing (stub) and binary file streaming.
  app.get("/api/assets/packages/:packageName", async (_req, reply) => {
    reply.send({ assets: [], next: null });
  });

  app.get(
    "/api/assets/packages/:packageName/*",
    async (req, reply) => {
      const params = req.params as { packageName: string; "*": string };
      await bridge(req, reply, async (_request) => {
        let pkgName: string;
        let aName: string;
        try {
          pkgName = decodeURIComponent(params.packageName);
          aName = decodeURIComponent(params["*"] ?? "");
        } catch {
          return new Response(
            JSON.stringify(
              apiError(ApiErrorCode.INVALID_INPUT, "Invalid URL encoding")
            ),
            {
              status: 400,
              headers: { "content-type": "application/json" }
            }
          );
        }
        // `aName` may be a nested path (e.g. `audio/loop.mp3`). Reject empty,
        // backslash, and traversal segments; `..` is checked per-segment.
        const segments = aName.split("/");
        if (
          !pkgName ||
          !aName ||
          pkgName === "." ||
          pkgName === ".." ||
          pkgName.includes("/") ||
          pkgName.includes("\\") ||
          aName.includes("\\") ||
          segments.some((s) => s === "" || s === "." || s === "..")
        ) {
          return new Response(
            JSON.stringify(apiError(ApiErrorCode.ASSET_NOT_FOUND, "Not found")),
            {
              status: 404,
              headers: { "content-type": "application/json" }
            }
          );
        }
        const { createReadStream, statSync } = await import("node:fs");
        const { extname, resolve, relative, isAbsolute } = await import(
          "node:path"
        );
        const mimeTypes: Record<string, string> = {
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".png": "image/png",
          ".gif": "image/gif",
          ".webp": "image/webp",
          ".svg": "image/svg+xml",
          ".mp3": "audio/mpeg",
          ".wav": "audio/wav",
          ".mp4": "video/mp4",
          ".webm": "video/webm",
          ".json": "application/json",
          ".txt": "text/plain"
        };

        // Resolve `<baseDir>/<segments...>` with a separator-agnostic
        // containment guard (works on Windows, where startsWith(baseDir + "/")
        // would not).
        const tryServe = (
          baseDir: string
        ): { path: string; size: number; mtimeMs: number } | null => {
          const candidate = resolve(baseDir, ...segments);
          const rel = relative(baseDir, candidate);
          if (rel.startsWith("..") || isAbsolute(rel)) {
            return null;
          }
          try {
            const st = statSync(candidate);
            if (!st.isFile()) return null;
            return { path: candidate, size: st.size, mtimeMs: st.mtimeMs };
          } catch {
            return null;
          }
        };

        // Configured bundled roots first (no Python needed). Only fall back to
        // Python package metadata — which walks the filesystem — when the asset
        // isn't found in a configured root, keeping the hot path cheap.
        let hit: { path: string; size: number; mtimeMs: number } | null = null;
        for (const root of apiOptions.packageAssetsRoots ?? []) {
          hit = tryServe(resolve(root, pkgName));
          if (hit) break;
        }
        if (!hit) {
          const sourceFolder = packageSourceFolder(pkgName);
          if (sourceFolder) {
            hit = tryServe(
              resolve(`${sourceFolder}/nodetool/assets/${pkgName}`)
            );
          }
        }
        // Media that moved to storage: the manifest next to a root lists it,
        // and the first request downloads it into the package media cache.
        if (!hit) {
          let cached: string | null;
          try {
            cached = await fetchPackageMedia(
              apiOptions.packageAssetsRoots ?? [],
              pkgName,
              aName
            );
          } catch (error) {
            return new Response(
              JSON.stringify(
                apiError(
                  ApiErrorCode.ASSET_NOT_FOUND,
                  `Asset '${aName}' of package '${pkgName}' could not be downloaded: ${error instanceof Error ? error.message : String(error)}`
                )
              ),
              { status: 502, headers: { "content-type": "application/json" } }
            );
          }
          if (cached) {
            const st = statSync(cached);
            hit = { path: cached, size: st.size, mtimeMs: st.mtimeMs };
          }
        }
        if (!hit) {
          return new Response(
            JSON.stringify(
              apiError(
                ApiErrorCode.ASSET_NOT_FOUND,
                `Asset '${aName}' not found in package '${pkgName}'`
              )
            ),
            {
              status: 404,
              headers: { "content-type": "application/json" }
            }
          );
        }
        const assetPath = hit.path;
        const fileStat = { size: hit.size, mtimeMs: hit.mtimeMs };
        const contentType =
          mimeTypes[extname(aName).toLowerCase()] ?? "application/octet-stream";
        return streamedResponse(createReadStream(assetPath), {
          status: 200,
          headers: {
            "content-type": contentType,
            "content-length": String(fileStat.size),
            "cache-control": "public, max-age=31536000, immutable",
            etag: `"${pkgName}-${aName}-${fileStat.size}-${fileStat.mtimeMs}"`
          }
        });
      });
      // A streamed file body is still being sent when bridge returns.
      return reply;
    }
  );

  // Multipart asset upload (file POST). The handler also accepts JSON bodies,
  // but the tRPC `assets.create` procedure is the preferred path for JSON.
  app.post("/api/assets", async (req, reply) => {
    if (localUploads && req.isMultipart()) {
      await handleLocalAssetUpload(req, reply, apiOptions);
      return;
    }
    await bridge(req, reply, (request) =>
      handleAssetsRoot(request, apiOptions)
    );
  });

  // Use a distinct endpoint so an older server cannot interpret a replacement as an import.
  app.post("/api/assets/replace", async (req, reply) => {
    if (localUploads && req.isMultipart()) {
      await handleLocalAssetUpload(req, reply, apiOptions);
      return;
    }
    if (
      req.headers["content-type"]?.toLowerCase().includes("multipart/form-data")
    ) {
      await bridge(req, reply, (request) =>
        handleAssetsRoot(request, apiOptions)
      );
      return;
    }
    reply
      .status(415)
      .send(
        apiError(
          ApiErrorCode.INVALID_INPUT,
          "Replacement requires a multipart upload"
        )
      );
  });

  // Extract a video asset's audio track into a new audio asset.
  app.post("/api/assets/:id/extract-audio", async (req, reply) => {
    const { id } = req.params as { id: string };
    await bridge(req, reply, (request) =>
      handleExtractAudio(request, apiOptions, id)
    );
  });

  // Waveform peaks for an audio or video asset (the timeline's clip waveforms).
  app.get("/api/assets/:id/peaks", async (req, reply) => {
    const { id } = req.params as { id: string };
    await bridge(req, reply, (request) =>
      handleAssetPeaks(
        getUserId(request, apiOptions.userIdHeader ?? "x-user-id"),
        id,
        new URL(request.url).searchParams
      )
    );
  });
};

export default assetsRoutes;
