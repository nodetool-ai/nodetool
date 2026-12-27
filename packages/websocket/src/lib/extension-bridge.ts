/**
 * Local-only Chrome extension WebSocket bridge and 1-click pairing route.
 *
 * Mounts two endpoints strictly on local installs. A server that other people
 * sign in to, or the cloud profile, gets neither ({@link isExtensionBridgeAvailable}):
 *   - `GET /ws/extension` (WebSocket): loopback-only, paired with a persisted
 *     32-byte hex token checked via `crypto.timingSafeEqual`, attached to the
 *     process-wide {@link ExtensionWsHub}.
 *   - `GET /api/extension/pair` (HTML): loopback-only static page with strict
 *     CSP that reads `#ws=...&token=...&ext=...` from `location.hash` (never
 *     sent to the server or Referer) and pairs Chrome via
 *     `chrome.runtime.sendMessage`, with a copy-paste fallback when opened
 *     outside Chrome.
 */

import crypto from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "@fastify/websocket";
import {
  EXTENSION_ID,
  ExtensionWsHub,
  getRegisteredExtensionHub,
  registerExtensionHub,
  type ExtensionWsSocket
} from "@nodetool-ai/browser";
import { isSharedServer } from "@nodetool-ai/config";
import { isCloudProfile } from "./cloud-profile.js";
import { isLoopbackAddress } from "./localhost-trust.js";

const TOKEN_ENV = "NODETOOL_EXTENSION_TOKEN";
const TOKEN_FILE_NAME = "extension-bridge-token";
const DEFAULT_PORT = 7777;

/**
 * Whether this server may pair with the browser extension. The extension
 * drives its user's own signed-in Chrome, so only a server that belongs to
 * one person offers it: never the cloud profile, and never a server that
 * enforces sign-in, where every signed-in person could read the pairing
 * token.
 */
export function isExtensionBridgeAvailable(): boolean {
  return !isCloudProfile() && !isSharedServer();
}

const PAIR_PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "connect-src 'none'; img-src 'none'; base-uri 'none'; form-action 'none'; " +
  "frame-ancestors 'none'";

let boundPort: number | null = null;

/** Record the live local server port so `extension.pairInfo` builds accurate URLs. */
export function setExtensionBridgePort(port: number | null): void {
  boundPort =
    port !== null && Number.isInteger(port) && port > 0 && port <= 65535
      ? port
      : null;
}

/** Resolve the local server port used for extension WebSocket pairing URLs. */
export function getExtensionBridgePort(): number {
  if (boundPort !== null) return boundPort;
  const fromEnv = Number(process.env["PORT"] ?? DEFAULT_PORT);
  return Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv <= 65535
    ? fromEnv
    : DEFAULT_PORT;
}

export interface ExtensionBridgeTokenOptions {
  /** Override the persisted token file path (defaults to `~/.nodetool/extension-bridge-token`). */
  tokenPath?: string;
  /** Override `NODETOOL_EXTENSION_TOKEN` for isolated tests. */
  envToken?: string;
}

export interface ExtensionPairInfo {
  wsUrl: string;
  token: string;
  extensionId: string;
  pairUrl: string;
}

export interface ExtensionBridgeRoutesOptions extends ExtensionBridgeTokenOptions {
  /** Inject a custom hub instance (defaults to a fresh {@link ExtensionWsHub}). */
  hub?: ExtensionWsHub;
}

/** Default path for the persisted local pairing token (`~/.nodetool/extension-bridge-token`). */
export function defaultExtensionTokenPath(): string {
  return path.join(os.homedir(), ".nodetool", TOKEN_FILE_NAME);
}

/**
 * Return the persisted local pairing token, creating a random 32-byte hex
 * secret with `0o600` permissions when absent. Refuses on the cloud profile.
 */
export function getOrCreateExtensionBridgeToken(
  options: ExtensionBridgeTokenOptions = {}
): string {
  if (!isExtensionBridgeAvailable()) {
    throw new Error("The browser extension bridge is off on a shared server");
  }
  const envToken = (options.envToken ?? process.env[TOKEN_ENV] ?? "").trim();
  if (envToken.length > 0) return envToken;

  const filePath = options.tokenPath ?? defaultExtensionTokenPath();
  if (existsSync(filePath)) {
    const existing = readFileSync(filePath, "utf8").trim();
    if (existing.length > 0) return existing;
  }

  const generated = crypto.randomBytes(32).toString("hex");
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    chmodSync(filePath, 0o600);
  }
  return generated;
}

/** Constant-time pairing token check using `crypto.timingSafeEqual`. */
export function verifyExtensionBridgeToken(
  presented: string | null | undefined,
  expected: string
): boolean {
  if (!presented || !expected) return false;
  const left = Buffer.from(presented, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** Build the local WebSocket URL, pairing token, extension ID, and hash-based pair URL. */
export function buildExtensionPairInfo(
  options: ExtensionBridgeTokenOptions & { port?: number } = {}
): ExtensionPairInfo {
  if (!isExtensionBridgeAvailable()) {
    throw new Error("The browser extension pairs only with a local NodeTool server");
  }
  const port = options.port ?? getExtensionBridgePort();
  const token = getOrCreateExtensionBridgeToken(options);
  const wsUrl = `ws://127.0.0.1:${port}/ws/extension`;
  const hash = new URLSearchParams({
    ws: wsUrl,
    token,
    ext: EXTENSION_ID
  }).toString();
  return {
    wsUrl,
    token,
    extensionId: EXTENSION_ID,
    pairUrl: `http://127.0.0.1:${port}/api/extension/pair#${hash}`
  };
}

/**
 * Whether a request targets one of the local extension bridge routes that
 * enforce their own loopback + pairing-token / static-hash security model.
 */
export function isExtensionBridgeRoute(
  pathname: string,
  method: string
): boolean {
  return (
    method === "GET" &&
    (pathname === "/ws/extension" || pathname === "/api/extension/pair")
  );
}

/** Static, self-contained local pairing page. Reads secrets only from `location.hash`. */
export function renderExtensionPairHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Connect NodeTool Extension</title>
<style>
  :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #141418; color: #e8e8ee; }
  main { width: min(460px, calc(100vw - 32px)); padding: 24px; border-radius: 12px; background: #1e1e25; border: 1px solid #32323d; }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
  p { margin: 0 0 16px; color: #a4a4b2; font-size: 14px; line-height: 1.5; }
  .status { padding: 12px 14px; border-radius: 8px; font-size: 14px; font-weight: 500; margin-bottom: 16px; background: #262630; border: 1px solid #3a3a48; }
  .status[data-state="ok"] { color: #52d99d; border-color: #2c6d52; background: #182b23; }
  .status[data-state="error"] { color: #ff8a8a; border-color: #703434; background: #2d1b1b; }
  .fallback { display: none; flex-direction: column; gap: 10px; margin-top: 12px; }
  .fallback[data-open="true"] { display: flex; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #a4a4b2; }
  .row { display: flex; gap: 8px; }
  input { flex: 1; padding: 8px 10px; border-radius: 8px; border: 1px solid #383846; background: #141418; color: #e8e8ee; font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
  button { padding: 8px 12px; border-radius: 8px; border: 1px solid #444455; background: #2b2b36; color: #e8e8ee; font-size: 12px; font-weight: 600; cursor: pointer; }
  button:hover { background: #363645; }
</style>
</head>
<body>
<main>
  <h1>NodeTool Chrome Extension</h1>
  <p>Pairing your local NodeTool server with the Chrome extension.</p>
  <div id="status" class="status" role="status">Connecting to the NodeTool extension…</div>
  <section id="fallback" class="fallback">
    <p>If automatic pairing did not complete, open this page in Chrome with the NodeTool extension installed, or copy the values below into the extension popup's Connection settings:</p>
    <label>Server WebSocket URL
      <span class="row">
        <input id="ws-input" readonly />
        <button id="copy-ws" type="button">Copy</button>
      </span>
    </label>
    <label>Pairing token
      <span class="row">
        <input id="token-input" readonly />
        <button id="copy-token" type="button">Copy</button>
      </span>
    </label>
  </section>
</main>
<script>
(() => {
  const statusEl = document.getElementById("status");
  const fallbackEl = document.getElementById("fallback");
  const wsInput = document.getElementById("ws-input");
  const tokenInput = document.getElementById("token-input");
  const copyWsBtn = document.getElementById("copy-ws");
  const copyTokenBtn = document.getElementById("copy-token");

  const setStatus = (state, text) => {
    statusEl.dataset.state = state;
    statusEl.textContent = text;
  };
  const showFallback = (wsUrl, token) => {
    wsInput.value = wsUrl;
    tokenInput.value = token;
    fallbackEl.dataset.open = "true";
  };
  const bindCopy = (btn, input) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(input.value);
        btn.textContent = "Copied";
        setTimeout(() => { btn.textContent = "Copy"; }, 1500);
      } catch {
        input.select();
      }
    });
  };
  bindCopy(copyWsBtn, wsInput);
  bindCopy(copyTokenBtn, tokenInput);

  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  const params = new URLSearchParams(hash);
  const wsUrl = (params.get("ws") || "").trim();
  const token = (params.get("token") || "").trim();
  const extId = (params.get("ext") || "").trim();

  if (hash) {
    try { history.replaceState(null, "", location.pathname); } catch {}
  }

  const validWs = /^ws:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/ws\\/extension$/.test(wsUrl);
  const validExt = /^[a-p]{32}$/.test(extId);
  if (!validWs || !token || !validExt) {
    setStatus("error", "Invalid or missing pairing details. Start pairing again from NodeTool Settings.");
    return;
  }

  const runtime = window.chrome && window.chrome.runtime;
  if (!runtime || typeof runtime.sendMessage !== "function") {
    setStatus("error", "Open this link in Chrome with the NodeTool extension installed, or copy the token below.");
    showFallback(wsUrl, token);
    return;
  }

  try {
    runtime.sendMessage(extId, { type: "pair", wsUrl, token }, (response) => {
      const lastErr = runtime.lastError;
      if (lastErr || !response || !response.ok) {
        const detail = lastErr ? lastErr.message : (response && response.error ? response.error : "Extension did not respond");
        setStatus("error", "Could not pair automatically (" + detail + ").");
        showFallback(wsUrl, token);
        return;
      }
      setStatus("ok", "Connected to NodeTool. You can close this tab.");
    });
  } catch (err) {
    setStatus("error", "Could not reach the NodeTool extension.");
    showFallback(wsUrl, token);
  }
})();
</script>
</body>
</html>`;
}

function rawWsMessageToString(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  if (Array.isArray(raw)) {
    const buffers = raw.filter((item): item is Buffer => Buffer.isBuffer(item));
    return Buffer.concat(buffers).toString("utf8");
  }
  return "";
}

/**
 * Mount the local-only `/ws/extension` WebSocket hub and `/api/extension/pair`
 * pairing page onto a Fastify instance and register the hub globally.
 */
export function registerExtensionBridgeRoutes(
  app: FastifyInstance,
  options: ExtensionBridgeRoutesOptions = {}
): ExtensionWsHub {
  const hub = options.hub ?? new ExtensionWsHub();
  registerExtensionHub(hub);

  app.get("/ws/extension", { websocket: true }, (socket: WebSocket, req) => {
    const peerAddress = req.socket?.remoteAddress ?? req.ip ?? "";
    if (!isExtensionBridgeAvailable() || !isLoopbackAddress(peerAddress)) {
      socket.close(4003, "Forbidden");
      return;
    }

    const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?") + 1) : "";
    const presentedToken = new URLSearchParams(query).get("token");
    let expectedToken: string;
    try {
      expectedToken = getOrCreateExtensionBridgeToken(options);
    } catch {
      socket.close(4003, "Forbidden");
      return;
    }
    if (!verifyExtensionBridgeToken(presentedToken, expectedToken)) {
      socket.close(4001, "Unauthorized");
      return;
    }

    const wsSocket: ExtensionWsSocket = socket;
    const detach = hub.attachExtension(wsSocket);
    socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
      hub.handleExtensionMessage(wsSocket, rawWsMessageToString(raw));
    });
    socket.on("close", () => {
      detach();
    });
    socket.on("error", () => {
      detach();
    });
  });

  app.get("/api/extension/pair", async (req, reply) => {
    if (!isExtensionBridgeAvailable()) {
      return reply.status(404).send({ detail: "Not found" });
    }
    const peerAddress = req.socket?.remoteAddress ?? req.ip ?? "";
    if (!isLoopbackAddress(peerAddress)) {
      return reply.status(403).send({ detail: "Forbidden" });
    }
    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Content-Security-Policy", PAIR_PAGE_CSP)
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .send(renderExtensionPairHtml());
  });

  app.addHook("onClose", async () => {
    hub.close();
    if (getRegisteredExtensionHub() === hub) {
      registerExtensionHub(null);
    }
    setExtensionBridgePort(null);
  });

  return hub;
}
