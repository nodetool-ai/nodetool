/**
 * MV3 service worker entry point.
 *
 * Owns the single {@link CdpRelay} instance and routes:
 *   - 25s keepalive alarms (heartbeat + reconnect while paired),
 *   - internal runtime messages from the popup (status, attach, detach, manual pair),
 *   - external runtime messages from local NodeTool pages (ping, 1-click pair).
 */

import { CdpRelay, KEEPALIVE_ALARM_NAME } from "../lib/cdp-relay.js";
import {
  handleExternalRequest,
  handlePopupRequest,
  isPopupRequest,
  type ExternalResponse,
  type PopupResponse,
} from "./handlers.js";

const relay = new CdpRelay();

void relay.start();

// MV3 service workers are event-driven: waking on install and browser startup
// guarantees the relay restores pairing credentials and connects cleanly.
chrome.runtime.onInstalled.addListener(() => {
  void relay.start();
});

chrome.runtime.onStartup.addListener(() => {
  void relay.start();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM_NAME) {
    relay.handleKeepalive();
  }
});

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse): boolean => {
    if (!isPopupRequest(message)) {
      sendResponse({
        ok: false,
        error: "Unknown message.",
      } satisfies PopupResponse);
      return false;
    }
    handlePopupRequest(relay, message)
      .then((response) => sendResponse(response))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        } satisfies PopupResponse),
      );
    return true;
  },
);

chrome.runtime.onMessageExternal?.addListener(
  (message: unknown, sender, sendResponse): boolean => {
    handleExternalRequest(relay, message, sender)
      .then((response) => sendResponse(response))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        } satisfies ExternalResponse),
      );
    return true;
  },
);
