/**
 * One request, one reply, correlated by request id.
 *
 * The unified runner answers `generate_media`, `generate_text`,
 * `transcribe_audio` and the read-only `list_*`/`get_*` commands with a single
 * `rpc_response` frame on the request id rather than a message stream. This is
 * how a surface asks for one of them without standing up its own subscription
 * bookkeeping.
 *
 * A surface that must survive a remount mid-flight (the storyboard's per-shot
 * renders) subscribes by hand instead — the promise here dies with the caller.
 */

import {
  globalWebSocketManager,
  type WebSocketMessage
} from "./GlobalWebSocketManager";

interface RpcResponse extends WebSocketMessage {
  type: "rpc_response";
  request_id: string;
  result?: Record<string, unknown>;
  error?: { code?: string; message?: string };
}

/** A client-generated id the reply is matched on. */
function isRpcResponse(msg: WebSocketMessage): msg is RpcResponse {
  return msg.type === "rpc_response" && typeof msg.request_id === "string";
}

export const randomRequestId = (): string => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

export async function rpcRequest(
  command: string,
  data: Record<string, unknown>,
  timeoutMs?: number,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  if (signal?.aborted) {
    throw new DOMException("The request was aborted.", "AbortError");
  }
  await globalWebSocketManager.ensureConnection();
  if (signal?.aborted) {
    throw new DOMException("The request was aborted.", "AbortError");
  }
  const requestId = randomRequestId();
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      unsubscribe();
    };
    const onAbort = (): void => {
      cleanup();
      // Dropping the wait does not stop the render. The server aborts the
      // provider call for this request id, so a closed dialog stops paying
      // where the provider allows it.
      if (command === "generate_media") {
        globalWebSocketManager
          .send({
            command: "cancel_generation",
            request_id: randomRequestId(),
            data: { request_ids: [requestId] }
          })
          .catch(() => undefined);
      }
      reject(new DOMException("The request was aborted.", "AbortError"));
    };
    const unsubscribe = globalWebSocketManager.subscribe(requestId, (msg) => {
      if (!isRpcResponse(msg) || msg.request_id !== requestId) return;
      cleanup();
      if (msg.error) {
        reject(new Error(msg.error.message ?? "RPC failed"));
        return;
      }
      resolve(msg.result ?? {});
    });
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`${command} timed out while waiting for its reply`));
      }, timeoutMs);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    globalWebSocketManager
      .send({ command, request_id: requestId, data })
      .catch((err) => {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}
