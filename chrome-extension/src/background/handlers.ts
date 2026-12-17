/**
 * Pure message handlers for the MV3 service worker:
 *   - Internal popup messages (`get-status`, `attach`, `detach`, `pair`)
 *   - External localhost pairing messages (`ping`, `pair`) from NodeTool's
 *     local web UI and `/api/extension/pair`
 */

import {
  readManifestVersion,
  type CdpRelay,
  type RelayStatus,
} from "../lib/cdp-relay.js";
import {
  isAllowedPairingOrigin,
  normalizeLocalWsUrl,
} from "../lib/settings.js";

/** Messages the popup sends to the service worker. */
export type PopupRequest =
  | { type: "get-status" }
  | { type: "attach" }
  | { type: "detach" }
  | { type: "pair"; wsUrl: string; token: string };

/** Responses the service worker returns to the popup. */
export interface PopupResponse {
  ok: boolean;
  status?: RelayStatus;
  error?: string;
}

/** External messages allowed from local NodeTool pages via `externally_connectable`. */
export type ExternalRequest =
  | { type: "ping" }
  | { type: "pair"; wsUrl: string; token: string };

export interface ExternalPingResponse {
  ok: true;
  version: string | null;
  connected: boolean;
  paired: boolean;
}

export interface ExternalPairResponse {
  ok: true;
  version: string | null;
}

export interface ExternalErrorResponse {
  ok: false;
  error: string;
}

export type ExternalResponse =
  | ExternalPingResponse
  | ExternalPairResponse
  | ExternalErrorResponse;

export function isPopupRequest(value: unknown): value is PopupRequest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const msg = value as { type?: unknown; wsUrl?: unknown; token?: unknown };
  if (
    msg.type === "get-status" ||
    msg.type === "attach" ||
    msg.type === "detach"
  ) {
    return true;
  }
  if (msg.type === "pair") {
    return typeof msg.wsUrl === "string" && typeof msg.token === "string";
  }
  return false;
}

export async function handlePopupRequest(
  relay: Pick<CdpRelay, "getStatus" | "attachActiveTab" | "detach" | "pair">,
  request: PopupRequest,
): Promise<PopupResponse> {
  switch (request.type) {
    case "get-status":
      return { ok: true, status: relay.getStatus() };
    case "attach":
      await relay.attachActiveTab();
      return { ok: true, status: relay.getStatus() };
    case "detach":
      await relay.detach();
      return { ok: true, status: relay.getStatus() };
    case "pair": {
      const status = await relay.pair(request.wsUrl, request.token);
      return { ok: true, status };
    }
  }
}

export function extractSenderOrigin(
  sender: Pick<chrome.runtime.MessageSender, "origin" | "url"> | undefined,
): string | undefined {
  if (!sender) return undefined;
  if (typeof sender.origin === "string" && sender.origin.trim()) {
    return sender.origin.trim();
  }
  if (typeof sender.url === "string" && sender.url.trim()) {
    try {
      return new URL(sender.url).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function handleExternalRequest(
  relay: Pick<CdpRelay, "getStatus" | "pair">,
  message: unknown,
  sender: Pick<chrome.runtime.MessageSender, "origin" | "url"> | undefined,
): Promise<ExternalResponse> {
  const origin = extractSenderOrigin(sender);
  if (!isAllowedPairingOrigin(origin)) {
    return {
      ok: false,
      error: "External requests are only accepted from localhost or 127.0.0.1.",
    };
  }

  if (typeof message !== "object" || message === null) {
    return { ok: false, error: "Invalid external message." };
  }
  const payload = message as {
    type?: unknown;
    wsUrl?: unknown;
    token?: unknown;
  };

  if (payload.type === "ping") {
    const status = relay.getStatus();
    return {
      ok: true,
      version: status.version ?? readManifestVersion(),
      connected: status.connection === "connected",
      paired: status.paired,
    };
  }

  if (payload.type === "pair") {
    if (typeof payload.wsUrl !== "string" || typeof payload.token !== "string") {
      return { ok: false, error: "Pairing requires wsUrl and token strings." };
    }
    const normalizedWsUrl = normalizeLocalWsUrl(payload.wsUrl);
    if (!normalizedWsUrl) {
      return {
        ok: false,
        error:
          "Pairing wsUrl must match ws://localhost:<port>/ws/extension or ws://127.0.0.1:<port>/ws/extension.",
      };
    }
    const trimmedToken = payload.token.trim();
    if (!trimmedToken) {
      return { ok: false, error: "Pairing token must not be empty." };
    }
    const status = await relay.pair(normalizedWsUrl, trimmedToken);
    return {
      ok: true,
      version: status.version ?? readManifestVersion(),
    };
  }

  return { ok: false, error: "Unknown external message type." };
}
