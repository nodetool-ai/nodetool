import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import { TRPC_GZIP_THRESHOLD } from "./compression.js";

const gzip = promisify(gzipCallback);

/** Whether an `Accept-Encoding` header value accepts gzip. */
function acceptsGzip(acceptEncoding: string | string[] | undefined): boolean {
  const value = Array.isArray(acceptEncoding)
    ? acceptEncoding.join(",")
    : (acceptEncoding ?? "");
  return value
    .split(",")
    .some((part) => {
      const [coding, ...params] = part.trim().toLowerCase().split(";");
      if (coding !== "gzip" && coding !== "*") return false;
      return !params.some((param) => /^\s*q\s*=\s*0(\.0*)?\s*$/.test(param));
    });
}

/**
 * Gzip a JSON web `Response` over {@link TRPC_GZIP_THRESHOLD} when the client
 * accepts gzip. The `/mcp` mount answers with one; so does the tRPC adapter.
 */
export function compressJsonResponse(
  response: Response,
  acceptEncoding: string | string[] | undefined
): Promise<Response> {
  return compressTrpcPayload(response, acceptEncoding) as Promise<Response>;
}

/**
 * Gzip a tRPC reply. The Fastify tRPC adapter sends a web `Response`, which
 * reaches `onSend` before Fastify unpacks it. A JSON body over
 * {@link TRPC_GZIP_THRESHOLD} comes back as a gzipped `Response`. Anything
 * else, such as a subscription stream, returns unchanged.
 */
export async function compressTrpcPayload(
  payload: unknown,
  acceptEncoding: string | string[] | undefined
): Promise<unknown> {
  if (!(payload instanceof Response) || payload.body === null) return payload;
  if (!acceptsGzip(acceptEncoding)) return payload;
  if (payload.headers.has("content-encoding")) return payload;
  const contentType = payload.headers.get("content-type") ?? "";
  if (!contentType.includes("json")) return payload;

  const body = Buffer.from(await payload.arrayBuffer());
  const headers = new Headers(payload.headers);
  headers.delete("content-length");
  if (body.length < TRPC_GZIP_THRESHOLD) {
    return new Response(body, { status: payload.status, headers });
  }
  headers.set("content-encoding", "gzip");
  headers.append("vary", "Accept-Encoding");
  return new Response(await gzip(body), { status: payload.status, headers });
}
