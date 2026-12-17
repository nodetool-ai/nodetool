/**
 * Local pairing and update-notice settings persisted in `chrome.storage.local`.
 *
 * The MV3 extension connects directly to the local NodeTool server over
 * WebSocket (`ws://127.0.0.1:<port>/ws/extension?token=...`). Pairing writes
 * the validated localhost WebSocket URL and bearer token here.
 */

/** Local NodeTool WebSocket bridge URL. */
export const STORAGE_KEY_WS_URL = "nodetool_ws_url";

/** Pairing token authenticating `/ws/extension`. */
export const STORAGE_KEY_PAIRING_TOKEN = "nodetool_pairing_token";

/** Newer bundled extension version reported by the local host, or absent when up to date. */
export const STORAGE_KEY_AVAILABLE_VERSION = "nodetool_available_version";

export const DEFAULT_WS_URL = "ws://127.0.0.1:7777/ws/extension";
export const DEFAULT_HTTP_BASE_URL = "http://127.0.0.1:7777";

const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const LOCAL_WS_URL_RE = /^ws:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/ws\/extension$/i;

export interface PairingConfig {
  wsUrl: string;
  token: string;
}

/** Whether `origin` is a local loopback HTTP origin allowed to pair this extension. */
export function isAllowedPairingOrigin(origin: string | undefined): boolean {
  if (typeof origin !== "string") return false;
  const trimmed = origin.trim();
  if (!LOCAL_ORIGIN_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.search === "" &&
      parsed.hash === "" &&
      parsed.pathname === "/"
    );
  } catch {
    return false;
  }
}

/**
 * Validate and normalize a local `/ws/extension` URL. Returns `null` for any
 * non-loopback host, non-`ws:` scheme, query/hash suffix, or unexpected path.
 */
export function normalizeLocalWsUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!LOCAL_WS_URL_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "ws:" ||
      (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") ||
      parsed.pathname !== "/ws/extension" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }
    const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return `ws://${hostPort}/ws/extension`;
  } catch {
    return null;
  }
}

/** Derive the local HTTP server origin from a paired WebSocket URL for Settings links. */
export function deriveHttpBaseUrl(wsUrl: string | null | undefined): string {
  const normalized = wsUrl ? normalizeLocalWsUrl(wsUrl) : null;
  if (!normalized) return DEFAULT_HTTP_BASE_URL;
  try {
    const parsed = new URL(normalized);
    const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return `http://${hostPort}`;
  } catch {
    return DEFAULT_HTTP_BASE_URL;
  }
}

export async function loadPairingConfig(): Promise<PairingConfig | null> {
  if (!chrome.storage?.local) return null;
  const stored = await chrome.storage.local.get([
    STORAGE_KEY_WS_URL,
    STORAGE_KEY_PAIRING_TOKEN,
  ]);
  const rawUrl = readString(stored[STORAGE_KEY_WS_URL]);
  const token = readString(stored[STORAGE_KEY_PAIRING_TOKEN]);
  if (!rawUrl || !token) return null;
  const wsUrl = normalizeLocalWsUrl(rawUrl);
  if (!wsUrl) return null;
  return { wsUrl, token };
}

export async function loadStoredWsUrl(): Promise<string> {
  if (!chrome.storage?.local) return DEFAULT_WS_URL;
  const stored = await chrome.storage.local.get([STORAGE_KEY_WS_URL]);
  const rawUrl = readString(stored[STORAGE_KEY_WS_URL]);
  return (rawUrl ? normalizeLocalWsUrl(rawUrl) : null) ?? DEFAULT_WS_URL;
}

export async function savePairingConfig(
  rawWsUrl: string,
  rawToken: string,
): Promise<PairingConfig> {
  const wsUrl = normalizeLocalWsUrl(rawWsUrl);
  if (!wsUrl) {
    throw new Error(
      "Server URL must be a local NodeTool WebSocket URL (ws://127.0.0.1:<port>/ws/extension).",
    );
  }
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!token) {
    throw new Error("Pairing token is required.");
  }
  if (chrome.storage?.local) {
    await chrome.storage.local.set({
      [STORAGE_KEY_WS_URL]: wsUrl,
      [STORAGE_KEY_PAIRING_TOKEN]: token,
    });
  }
  return { wsUrl, token };
}

export async function clearPairingConfig(): Promise<void> {
  if (!chrome.storage?.local) return;
  await chrome.storage.local.remove(STORAGE_KEY_PAIRING_TOKEN);
}

export async function loadAvailableVersion(): Promise<string | null> {
  if (!chrome.storage?.local) return null;
  const stored = await chrome.storage.local.get([STORAGE_KEY_AVAILABLE_VERSION]);
  return readString(stored[STORAGE_KEY_AVAILABLE_VERSION]);
}

export async function saveAvailableVersion(
  version: string | null,
): Promise<void> {
  if (!chrome.storage?.local) return;
  const trimmed = version ? version.trim() : "";
  if (trimmed) {
    await chrome.storage.local.set({
      [STORAGE_KEY_AVAILABLE_VERSION]: trimmed,
    });
  } else {
    await chrome.storage.local.remove(STORAGE_KEY_AVAILABLE_VERSION);
  }
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
