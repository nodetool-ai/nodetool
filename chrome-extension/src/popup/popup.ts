/**
 * Popup controller.
 *
 * Displays local WebSocket bridge connection status, update notifications,
 * attached tab(s) with Attach/Detach controls, and a collapsible manual
 * pairing fallback (Server WebSocket URL + Pairing token).
 */

import {
  type RelayConnectionState,
  type RelayStatus,
} from "../lib/cdp-relay.js";
import {
  DEFAULT_WS_URL,
  deriveHttpBaseUrl,
  loadAvailableVersion,
  loadStoredWsUrl,
} from "../lib/settings.js";

interface PopupResponse {
  ok: boolean;
  status?: RelayStatus;
  error?: string;
}

const dom = {
  statusDot: requireEl<HTMLSpanElement>("status-dot"),
  statusLabel: requireEl<HTMLSpanElement>("status-label"),
  versionLabel: document.getElementById("version-label") as HTMLSpanElement | null,
  attachInfo: requireEl<HTMLParagraphElement>("attach-info"),
  attachBtn: requireEl<HTMLButtonElement>("attach-btn"),
  detachBtn: requireEl<HTMLButtonElement>("detach-btn"),
  error: requireEl<HTMLParagraphElement>("error"),
  updateBanner: document.getElementById("update-banner") as HTMLElement | null,
  updateTitle: document.getElementById("update-title") as HTMLParagraphElement | null,
  openSettingsBtn: document.getElementById("open-settings-btn") as HTMLButtonElement | null,
  connectionSettings: document.getElementById("connection-settings") as HTMLDetailsElement | null,
  pairingForm: document.getElementById("pairing-form") as HTMLFormElement | null,
  wsUrlInput: document.getElementById("ws-url-input") as HTMLInputElement | null,
  pairingTokenInput: document.getElementById("pairing-token-input") as HTMLInputElement | null,
  connectBtn: document.getElementById("connect-btn") as HTMLButtonElement | null,
};

let cachedStoredAvailableVersion: string | null = null;
let lastKnownWsUrl: string = DEFAULT_WS_URL;
let userEditedUrl = false;
let userToggledSettings = false;

const CONNECTION_LABELS: Record<RelayConnectionState, string> = {
  unpaired: "Not paired",
  disconnected: "Waiting for NodeTool",
  connecting: "Waiting for NodeTool",
  connected: "Connected to NodeTool",
  auth_error: "Token rejected",
  error: "Waiting for NodeTool",
};

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing popup element: #${id}`);
  }
  return el as T;
}

function readCurrentVersion(statusVersion?: string | null): string | null {
  if (typeof statusVersion === "string" && statusVersion.trim()) {
    return statusVersion.trim();
  }
  try {
    const manifestVersion = chrome.runtime.getManifest?.()?.version;
    return typeof manifestVersion === "string" && manifestVersion.trim()
      ? manifestVersion.trim()
      : null;
  } catch {
    return null;
  }
}

function formatAttachedLabel(status: RelayStatus): string {
  const tabIds =
    Array.isArray(status.attachedTabIds) && status.attachedTabIds.length > 0
      ? status.attachedTabIds
      : status.attachedTabId !== null
        ? [status.attachedTabId]
        : [];
  if (tabIds.length === 0) {
    return "No tab attached.";
  }
  if (tabIds.length === 1) {
    return `Attached to tab ${tabIds[0]}.`;
  }
  return `Attached to ${tabIds.length} tabs (${tabIds.join(", ")}).`;
}

function renderUpdateBanner(
  currentVersion: string | null,
  availableVersion: string | null,
): void {
  if (!dom.updateBanner || !dom.updateTitle) return;
  if (!availableVersion) {
    dom.updateBanner.hidden = true;
    dom.updateTitle.textContent = "";
    return;
  }
  dom.updateBanner.hidden = false;
  dom.updateTitle.textContent = currentVersion
    ? `Update available (v${currentVersion} -> v${availableVersion})`
    : `Update available (v${availableVersion})`;
}

async function sendRequest(message: unknown): Promise<PopupResponse> {
  const response = (await chrome.runtime.sendMessage(message)) as
    | PopupResponse
    | undefined;
  if (!response) {
    throw new Error("No response from service worker.");
  }
  return response;
}

function render(status: RelayStatus): void {
  dom.statusDot.dataset.state = status.connection;
  dom.statusLabel.textContent = CONNECTION_LABELS[status.connection];

  const version = readCurrentVersion(status.version);
  if (dom.versionLabel) {
    dom.versionLabel.textContent = version ? `v${version}` : "";
  }

  if (status.wsUrl) {
    lastKnownWsUrl = status.wsUrl;
    if (dom.wsUrlInput && !userEditedUrl && dom.wsUrlInput.value !== status.wsUrl) {
      dom.wsUrlInput.value = status.wsUrl;
    }
  }

  const attached =
    status.attachedTabId !== null ||
    (Array.isArray(status.attachedTabIds) && status.attachedTabIds.length > 0);
  dom.attachInfo.dataset.attached = String(attached);
  dom.attachInfo.textContent = formatAttachedLabel(status);
  dom.attachBtn.hidden = attached;
  dom.detachBtn.hidden = !attached;

  if (
    dom.connectionSettings &&
    !userToggledSettings &&
    (status.connection === "unpaired" || status.connection === "auth_error")
  ) {
    dom.connectionSettings.open = true;
  }

  if (status.lastError) {
    dom.error.hidden = false;
    dom.error.textContent = status.lastError;
  } else {
    dom.error.hidden = true;
    dom.error.textContent = "";
  }

  const available =
    status.availableVersion !== undefined
      ? status.availableVersion
      : cachedStoredAvailableVersion;
  renderUpdateBanner(version, available);
}

function showError(message: string): void {
  dom.error.hidden = false;
  dom.error.textContent = message;
}

async function refreshStatus(): Promise<void> {
  try {
    const response = await sendRequest({ type: "get-status" });
    if (response.status) {
      render(response.status);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

function applyResponse(response: PopupResponse): void {
  if (!response.ok) {
    showError(response.error ?? "Request failed.");
    return;
  }
  if (response.status) {
    render(response.status);
  }
}

async function submitPairing(): Promise<void> {
  if (!dom.wsUrlInput || !dom.pairingTokenInput) return;
  const wsUrl = dom.wsUrlInput.value.trim() || DEFAULT_WS_URL;
  const token = dom.pairingTokenInput.value.trim();
  if (!token) {
    showError("Enter the pairing token from NodeTool Settings.");
    return;
  }
  if (dom.connectBtn) dom.connectBtn.disabled = true;
  try {
    const response = await sendRequest({ type: "pair", wsUrl, token });
    applyResponse(response);
    if (response.ok) {
      dom.pairingTokenInput.value = "";
      userEditedUrl = false;
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    if (dom.connectBtn) dom.connectBtn.disabled = false;
  }
}

dom.attachBtn.addEventListener("click", () => {
  void (async () => {
    dom.attachBtn.disabled = true;
    try {
      applyResponse(await sendRequest({ type: "attach" }));
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    } finally {
      dom.attachBtn.disabled = false;
    }
  })();
});

dom.detachBtn.addEventListener("click", () => {
  void (async () => {
    dom.detachBtn.disabled = true;
    try {
      applyResponse(await sendRequest({ type: "detach" }));
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    } finally {
      dom.detachBtn.disabled = false;
    }
  })();
});

dom.wsUrlInput?.addEventListener("input", () => {
  userEditedUrl = true;
});

dom.connectionSettings?.addEventListener("toggle", () => {
  userToggledSettings = true;
});

dom.pairingForm?.addEventListener("submit", (event: Event) => {
  event?.preventDefault?.();
  void submitPairing();
});

dom.openSettingsBtn?.addEventListener("click", () => {
  void (async () => {
    let baseUrl = deriveHttpBaseUrl(lastKnownWsUrl);
    try {
      const storedWsUrl = await loadStoredWsUrl();
      baseUrl = deriveHttpBaseUrl(storedWsUrl);
    } catch {
      // Keep derived default local server URL when storage is unavailable.
    }
    try {
      await chrome.tabs?.create?.({ url: baseUrl });
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    }
  })();
});

// Keep the popup live with the worker while it is open.
const pollHandle = setInterval(() => void refreshStatus(), 1_500);
window.addEventListener("unload", () => clearInterval(pollHandle));

void loadStoredWsUrl()
  .then((storedWsUrl) => {
    lastKnownWsUrl = storedWsUrl;
    if (dom.wsUrlInput && !userEditedUrl && !dom.wsUrlInput.value) {
      dom.wsUrlInput.value = storedWsUrl;
    }
  })
  .catch(() => undefined);

void loadAvailableVersion()
  .then((stored) => {
    cachedStoredAvailableVersion = stored;
    if (stored) {
      renderUpdateBanner(readCurrentVersion(null), stored);
    }
  })
  .catch(() => undefined);

void refreshStatus();
