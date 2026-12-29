/**
 * Ensures the shared backend WebSocket (`GlobalWebSocketManager`) is open
 * whenever a live document session or document-sync subscriber mounts on a
 * standalone browser route (`/timeline/:id`, `/studio/script/:id`,
 * `/studio/storyboard/:id`, `/sketch/:id`, etc.).
 *
 * Uses a lazy dynamic import to avoid a static module cycle with
 * `GlobalWebSocketManager -> resourceChangeHandler -> *LiveSession / documentSync`,
 * and skips opening sockets during Jest/Node test runs so unit tests never
 * leak open handles.
 */

function isLiveBrowserEnvironment(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (
    typeof process !== "undefined" &&
    (process.env?.JEST_WORKER_ID !== undefined ||
      process.env?.NODE_ENV === "test")
  ) {
    return false;
  }
  return true;
}

export function ensureLiveWebSocketConnection(): void {
  if (!isLiveBrowserEnvironment()) {
    return;
  }
  void import("../lib/websocket/GlobalWebSocketManager")
    .then(({ globalWebSocketManager }) =>
      globalWebSocketManager.ensureConnection()
    )
    .catch((error: unknown) => {
      console.debug(
        "liveWebSocketConnection: failed to ensure WebSocket connection",
        error
      );
    });
}
