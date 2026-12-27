import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { storageResponseHeaders } from "./storage-policy.mjs";

export const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".glb": "model/gltf-binary",
  ".txt": "text/plain; charset=utf-8"
};

export function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Parse a request target relative to localhost, or null when malformed. */
export function parseRequestUrl(rawUrl) {
  try {
    return new URL(rawUrl ?? "/", "http://localhost");
  } catch {
    return null;
  }
}

/** Decode a URL path suffix, or null on malformed percent-encoding or null bytes. */
export function decodeRelativePath(encoded) {
  let decoded;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  return decoded;
}

/** A path under `base`, or null when the request tries to leave it. */
export function safeJoin(base, requested) {
  if (typeof requested !== "string" || requested.includes("\0")) return null;
  const normalizedBase = resolve(base);
  const target = normalize(join(normalizedBase, requested));
  return target === normalizedBase || target.startsWith(normalizedBase + sep) ? target : null;
}

/**
 * Resolve `requested` inside `base` and verify its canonical `realpath` stays
 * within `base`, preventing symlink escapes.
 */
export async function resolveContainedFile(base, requested) {
  const candidate = safeJoin(base, requested);
  if (!candidate) return { status: "invalid" };
  let realBase;
  let realTarget;
  try {
    realBase = await realpath(resolve(base));
    realTarget = await realpath(candidate);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { status: "not_found" };
    if (error?.code === "ELOOP") return { status: "invalid" };
    throw error;
  }
  if (realTarget !== realBase && !realTarget.startsWith(realBase + sep)) {
    return { status: "invalid" };
  }
  return { status: "ok", path: realTarget };
}

export async function serveContainedFile(
  res,
  base,
  requested,
  {
    fallback = null,
    untrusted = false,
    contentTypes = CONTENT_TYPES,
    createStream = createReadStream,
    statFile = stat
  } = {}
) {
  const resolved = await resolveContainedFile(base, requested);
  if (resolved.status !== "ok") {
    if (fallback) {
      await serveContainedFile(res, base, fallback, {
        fallback: null,
        untrusted,
        contentTypes,
        createStream,
        statFile
      });
      return;
    }
    if (resolved.status === "invalid") sendJson(res, 400, { error: "invalid_path" });
    else sendJson(res, 404, { error: "not_found" });
    return;
  }
  const path = resolved.path;
  let info;
  try {
    info = await statFile(path);
    if (!info.isFile()) throw new Error("not a file");
  } catch {
    if (fallback) {
      await serveContainedFile(res, base, fallback, {
        fallback: null,
        untrusted,
        contentTypes,
        createStream,
        statFile
      });
      return;
    }
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const stream = createStream(path);
  await new Promise((done) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      done();
    };
    const startPiping = () => {
      if (settled || res.destroyed || res.writableEnded) {
        stream.destroy();
        finish();
        return;
      }
      res.writeHead(200, {
        "content-type": contentTypes[extname(path).toLowerCase()] ?? "application/octet-stream",
        "content-length": info.size,
        ...(untrusted && storageResponseHeaders(path))
      });
      stream.pipe(res);
    };
    stream.on("error", (error) => {
      stream.destroy();
      if (!res.headersSent) {
        if (fallback) {
          void serveContainedFile(res, base, fallback, {
            fallback: null,
            untrusted,
            contentTypes,
            createStream,
            statFile
          }).finally(finish);
          return;
        }
        if (error?.code === "ENOENT") sendJson(res, 404, { error: "not_found" });
        else sendJson(res, 500, { error: "internal_error" });
      } else if (!res.writableEnded) {
        res.destroy();
      }
      finish();
    });
    res.once("error", () => {
      if (!stream.destroyed) stream.destroy();
      finish();
    });
    res.once("close", () => {
      if (!stream.destroyed) stream.destroy();
      finish();
    });
    res.once("finish", finish);
    if ("pending" in stream && stream.pending === true) {
      stream.once("open", startPiping);
    } else {
      startPiping();
    }
  });
}
