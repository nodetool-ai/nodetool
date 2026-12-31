import { createTRPCUntypedClient, httpBatchLink } from "@trpc/client";
import { TRPC_MAX_BATCH_SIZE } from "@nodetool-ai/protocol";
import {
  SYNC_PROTOCOL_HEADER,
  SYNC_PROTOCOL_VERSION
} from "@nodetool-ai/protocol/api-schemas/sync.js";
import type { ZodType } from "zod";

export interface ServerConnection {
  /** Server root, including any deployment prefix, without /trpc or /api. */
  readonly baseUrl: string;
  readonly getToken?: () =>
    | string
    | null
    | undefined
    | Promise<string | null | undefined>;
  readonly fetch?: typeof globalThis.fetch;
}

export interface Transport {
  readonly baseUrl: string;
  query<I extends object, T>(
    path: string,
    input: I,
    schema: ZodType<T>,
    signal?: AbortSignal
  ): Promise<T>;
  mutate<I extends object, T>(
    path: string,
    input: I,
    schema: ZodType<T>,
    signal?: AbortSignal
  ): Promise<T>;
  upload(path: string, body: FormData, signal?: AbortSignal): Promise<Response>;
  download(url: string, signal?: AbortSignal): Promise<ArrayBuffer>;
}

/** Keep AppRouter and the server runtime out of browser declarations and installs. */
export function createTransport(
  options: ServerConnection,
  lifetime: AbortSignal
): Transport {
  let end = options.baseUrl.length;
  while (end > 0 && options.baseUrl[end - 1] === "/") {
    end--;
  }
  const baseUrl = options.baseUrl.slice(0, end);
  const request = options.fetch ?? globalThis.fetch.bind(globalThis);
  const headers = async (): Promise<Record<string, string>> => {
    lifetime.throwIfAborted();
    const token = await options.getToken?.();
    lifetime.throwIfAborted();
    return {
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
      ...(token && { Authorization: `Bearer ${token}` })
    };
  };
  const client = createTRPCUntypedClient({
    links: [
      httpBatchLink({
        url: `${baseUrl}/trpc`,
        methodOverride: "POST",
        headers,
        maxItems: TRPC_MAX_BATCH_SIZE,
        fetch: request
      })
    ]
  });
  const signalFor = (signal?: AbortSignal): AbortSignal => {
    const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
    combined.throwIfAborted();
    return combined;
  };
  return {
    baseUrl,
    async query(path, input, schema, signal) {
      const active = signalFor(signal);
      const value = await client.query(path, input, { signal: active });
      active.throwIfAborted();
      return schema.parse(value);
    },
    async mutate(path, input, schema, signal) {
      const active = signalFor(signal);
      const value = await client.mutation(path, input, { signal: active });
      active.throwIfAborted();
      return schema.parse(value);
    },
    async upload(path, body, signal) {
      return request(baseUrl + path, {
        method: "POST",
        headers: await headers(),
        body,
        signal: signalFor(signal)
      });
    },
    async download(url, signal) {
      const active = signalFor(signal);
      // Asset URLs can point to signed third-party storage. Credentials belong
      // only on this server's API paths.
      const response = await request(url, {
        signal: active,
        cache: "no-store",
        ...(url.startsWith(`${baseUrl}/api/`) && { headers: await headers() })
      });
      if (!response.ok) {
        throw new Error(
          `Media download failed (${response.status}): ${response.statusText}`
        );
      }
      const bytes = await response.arrayBuffer();
      active.throwIfAborted();
      return bytes;
    }
  };
}
