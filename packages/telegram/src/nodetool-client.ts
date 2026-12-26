/**
 * The one module that touches `@nodetool-ai/sdk` and `ws`.
 *
 * The router talks to a narrow `BridgeClient` interface; this is the real
 * implementation of it — a `ChatSocket` on the user's delegated token, plus
 * the two tRPC reads the bridge makes (thread ids for `n` recovery, asset
 * metadata for outbound files). Keeping the SDK behind this seam is what lets
 * the router's whole test suite run on a scripted fake socket.
 */

import { WebSocket as NodeWebSocket } from "ws";
import { createNodetoolClient } from "@nodetool-ai/sdk";
import type { ChatSocket, WebSocketCtor } from "@nodetool-ai/sdk";

import type { RenderFrame } from "./frame-renderer.js";
import type { AssetAttachment } from "./frame-renderer.js";
import type { BridgeChatSocket, BridgeClient, MakeBridgeClient } from "./turn-router.js";
import type { DeliveryContext } from "./turn-router.js";
import type { ResolvedAsset } from "./telegram-adapter.js";
import { trimTrailingSlashes } from "./strings.js";

// SAFETY: `ws`'s WebSocket implements the browser constructor shape the SDK
// asks for (`new (url) => WebSocket` plus the readyState constants), but its
// declarations are written against Node's own event types rather than the DOM
// lib, so the two never structurally match. Every SDK use of it — construct,
// `readyState`, `send`, `close`, the `on*` handlers — is in the intersection.
const WS_CTOR = NodeWebSocket as unknown as WebSocketCtor;

/** Thread ids are read in pages; this bounds the recovery scan. */
const THREAD_PAGE_LIMIT = 200;
const THREAD_PAGE_MAX = 10;

/** Wrap the SDK socket in the narrow interface the router consumes. */
export function wrapChatSocket(socket: ChatSocket): BridgeChatSocket {
  return {
    connect: () => socket.connect(),
    disconnect: () => socket.disconnect(),
    send: (options) =>
      socket.send({
        threadId: options.threadId,
        text: options.text,
        provider: options.provider ?? null,
        model: options.model ?? null,
        agentMode: options.agentMode ?? true,
        permissionMode: options.permissionMode ?? "auto"
      }),
    stop: (threadId) => socket.stop(threadId),
    resume: (threadId, lastSeq) => socket.resume(threadId, lastSeq),
    onFrame: (listener) =>
      socket.on("raw", (frame) => {
        // SAFETY: the renderer's `RenderFrame` is the protocol union plus an
        // optional seq; the socket's `raw` event carries exactly the decoded
        // frame, whose unmodelled members the renderer's `default` case drops.
        listener(frame as RenderFrame);
      }),
    onStateChange: (listener) => socket.on("state", (state) => listener(state)),
    getState: () => socket.getState()
  };
}

export interface BridgeClientFactoryOptions {
  /** NodeTool server base URL. */
  readonly apiUrl: string;
  readonly fetch?: typeof fetch;
}

/** A `makeClient` for the router, backed by the real server. */
export function createBridgeClientFactory(
  options: BridgeClientFactoryOptions
): MakeBridgeClient {
  return ({ token }): BridgeClient => {
    const client = createNodetoolClient({
      baseUrl: options.apiUrl,
      authToken: token,
      fetch: options.fetch,
      WebSocket: WS_CTOR
    });
    return {
      socket: wrapChatSocket(client.chat()),
      async listThreadIds() {
        const ids: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < THREAD_PAGE_MAX; page += 1) {
          const input: { limit: number; cursor?: string } = { limit: THREAD_PAGE_LIMIT };
          if (cursor !== undefined) {
            input.cursor = cursor;
          }
          const result = await client.trpc.threads.list.query(input);
          for (const thread of result.threads) {
            ids.push(thread.id);
          }
          if (!result.next) {
            break;
          }
          cursor = result.next;
        }
        return ids;
      }
    };
  };
}

/** Bare asset id out of `asset://<id>[.ext]`, or null for anything else. */
export function assetIdOf(uri: string): string | null {
  if (!uri.startsWith("asset://")) {
    return null;
  }
  const rest = uri.slice("asset://".length);
  const withoutExt = rest.replace(/\.[A-Za-z0-9]+$/, "");
  return withoutExt.length > 0 ? withoutExt : null;
}

const MAX_ASSET_REDIRECTS = 5;

function resolveDownloadUrl(apiUrl: string, rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.startsWith("//")) {
    return null;
  }
  try {
    let parsed: URL;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) {
      parsed = new URL(trimmed);
    } else {
      const base = trimTrailingSlashes(apiUrl);
      const suffix = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
      parsed = new URL(`${base}${suffix}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Fetch an `asset://` attachment's bytes as the linked user.
 *
 * Non-`asset://` URIs are refused so untrusted output frames cannot drive
 * arbitrary requests from the bridge host. Relative `get_url` paths from local
 * storage resolve against `options.apiUrl`, and the delegated bearer token is
 * attached only to requests targeting the NodeTool server's own origin.
 */
export function createAssetResolver(
  options: BridgeClientFactoryOptions
): (asset: AssetAttachment, context: DeliveryContext) => Promise<ResolvedAsset | null> {
  const fetchImpl = options.fetch ?? fetch;
  const apiBase = new URL(options.apiUrl);
  return async (
    asset: AssetAttachment,
    context: DeliveryContext
  ): Promise<ResolvedAsset | null> => {
    const assetId = assetIdOf(asset.uri);
    if (assetId === null) {
      return null;
    }

    const client = createNodetoolClient({
      baseUrl: options.apiUrl,
      authToken: context.token,
      fetch: fetchImpl,
      WebSocket: WS_CTOR
    });

    const record = await client.trpc.assets.get.query({ id: assetId });
    if (!record.get_url) {
      return null;
    }

    let currentUrl = resolveDownloadUrl(options.apiUrl, record.get_url);
    if (currentUrl === null) {
      return null;
    }

    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_ASSET_REDIRECTS; hop += 1) {
      const headers: Record<string, string> = {};
      if (currentUrl.origin === apiBase.origin) {
        headers.authorization = `Bearer ${context.token}`;
      }
      const candidate = await fetchImpl(currentUrl.toString(), {
        headers,
        redirect: "manual"
      });
      if (candidate.status >= 300 && candidate.status < 400 && hop < MAX_ASSET_REDIRECTS) {
        const location = candidate.headers.get("location");
        if (!location) {
          return null;
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          return null;
        }
        if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
          return null;
        }
        currentUrl = nextUrl;
        continue;
      }
      response = candidate;
      break;
    }

    if (response === null || !response.ok) {
      return null;
    }
    return {
      bytes: new Uint8Array(await response.arrayBuffer()),
      filename: record.name || asset.name || "attachment",
      contentType: record.content_type ?? asset.contentType
    };
  };
}
