/**
 * The serialized `/api/nodes/metadata` replies, kept per registry revision.
 *
 * The web app requests the whole registry at every load, the largest payload
 * of its boot. Building it meant listing, sorting and stringifying every node
 * and then gzipping the result on each request. The registry only changes
 * when a pack is installed or removed, which bumps its revision, so each reply
 * is built and compressed once per revision and served with an ETag.
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";

const gzip = promisify(gzipCallback);

/** Distinct query strings kept per registry. The route is public. */
const MAX_ENTRIES = 32;

export interface CachedMetadataReply {
  status: number;
  contentType: string;
  body: Buffer;
  gzipped: Buffer;
  etag: string;
}

interface RegistryEntry {
  revision: number;
  replies: Map<string, Promise<CachedMetadataReply>>;
}

const byRegistry = new WeakMap<NodeRegistry, RegistryEntry>();

/**
 * The reply for `search` (the query string, `?` included or empty), built by
 * `build` on the first request at the registry's current revision.
 */
export function cachedMetadataReply(
  registry: NodeRegistry,
  search: string,
  build: () => Promise<Response>
): Promise<CachedMetadataReply> {
  let entry = byRegistry.get(registry);
  if (!entry || entry.revision !== registry.revision) {
    entry = { revision: registry.revision, replies: new Map() };
    byRegistry.set(registry, entry);
  }
  const known = entry.replies.get(search);
  if (known) return known;
  if (entry.replies.size >= MAX_ENTRIES) entry.replies.clear();
  const revision = entry.revision;
  const replies = entry.replies;
  const pending = (async (): Promise<CachedMetadataReply> => {
    const response = await build();
    const body = Buffer.from(await response.arrayBuffer());
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 24);
    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? "application/json",
      body,
      gzipped: await gzip(body),
      etag: `"${hash}-${revision}"`
    };
  })();
  replies.set(search, pending);
  // A failed build is not kept, so the next request tries again.
  pending.catch(() => {
    if (replies.get(search) === pending) replies.delete(search);
  });
  return pending;
}

/** Whether an `If-None-Match` header names `etag`. */
export function matchesEtag(
  header: string | string[] | undefined,
  etag: string
): boolean {
  const value = Array.isArray(header) ? header.join(",") : (header ?? "");
  return value
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .some((part) => part === etag || part === "*");
}
