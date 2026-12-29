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

export const DEFAULT_RPC_TIMEOUT_MS = 120_000;
export const DEFAULT_MEDIA_RPC_TIMEOUT_MS = 600_000;
const GENERATION_RECONCILE_POLL_MS = 2_000;
const GENERATION_LOOKUP_TIMEOUT_MS = 15_000;

const TERMINAL_GENERATION_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "interrupted"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sleepWithAbort(
  delayMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitForConnectionWithLimit(
  remainingMs: number,
  timeoutMessage: string,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException("The request was aborted.", "AbortError");
  }
  if (remainingMs <= 0) {
    throw new Error(timeoutMessage);
  }
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = (): void => {
      finish(() =>
        reject(new DOMException("The request was aborted.", "AbortError"))
      );
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error(timeoutMessage)));
    }, remainingMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    globalWebSocketManager.ensureConnection().then(
      () => finish(resolve),
      (err) =>
        finish(() =>
          reject(err instanceof Error ? err : new Error(String(err)))
        )
    );
  });
}

export async function rpcRequest(
  command: string,
  data: Record<string, unknown>,
  timeoutMs?: number,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  if (signal?.aborted) {
    throw new DOMException("The request was aborted.", "AbortError");
  }
  const effectiveTimeoutMs =
    timeoutMs !== undefined
      ? timeoutMs
      : command === "generate_media"
        ? DEFAULT_MEDIA_RPC_TIMEOUT_MS
        : DEFAULT_RPC_TIMEOUT_MS;
  const deadlineMs = Date.now() + effectiveTimeoutMs;
  const timeoutMessage = `${command} timed out while waiting for its reply`;

  await waitForConnectionWithLimit(
    deadlineMs - Date.now(),
    timeoutMessage,
    signal
  );
  if (signal?.aborted) {
    throw new DOMException("The request was aborted.", "AbortError");
  }
  const remainingAfterConnect = deadlineMs - Date.now();
  if (remainingAfterConnect <= 0) {
    throw new Error(timeoutMessage);
  }
  const requestId = randomRequestId();

  return new Promise((resolve, reject) => {
    let settled = false;
    let reconciling = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = (): void => {};

    const detachSocket = (): void => {
      if (typeof globalWebSocketManager.off === "function") {
        globalWebSocketManager.off("close", onClose);
      }
      unsubscribe();
      unsubscribe = (): void => {};
    };

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
      detachSocket();
    };

    const settleResolve = (value: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const settleReject = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = (): void => {
      if (settled) return;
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
      settleReject(new DOMException("The request was aborted.", "AbortError"));
    };

    const reconcileClosedMediaGeneration = async (): Promise<void> => {
      const closedError = new Error(
        `${command} failed because the WebSocket connection closed before its reply arrived`
      );
      while (!settled) {
        if (signal?.aborted) {
          return;
        }
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 0) {
          settleReject(
            new Error(`${command} timed out while waiting for its reply`)
          );
          return;
        }
        try {
          await waitForConnectionWithLimit(
            remainingMs,
            "generate_media timed out while reconnecting",
            signal
          );
        } catch (err) {
          if (!settled) {
            settleReject(err instanceof Error ? err : closedError);
          }
          return;
        }
        if (settled || signal?.aborted) {
          return;
        }
        const lookupRemaining = deadlineMs - Date.now();
        if (lookupRemaining <= 0) {
          settleReject(
            new Error(`${command} timed out while waiting for its reply`)
          );
          return;
        }
        let lookup: Record<string, unknown>;
        try {
          lookup = await rpcRequest(
            "lookup_generations",
            { request_ids: [requestId] },
            Math.min(GENERATION_LOOKUP_TIMEOUT_MS, lookupRemaining),
            signal
          );
        } catch {
          if (!settled) {
            settleReject(closedError);
          }
          return;
        }
        if (settled || signal?.aborted) {
          return;
        }
        const rows = Array.isArray(lookup.generations)
          ? lookup.generations
          : [];
        const match = rows.find(
          (row): row is Record<string, unknown> =>
            isRecord(row) && row.request_id === requestId
        );
        if (!match) {
          settleReject(closedError);
          return;
        }
        const status =
          typeof match.status === "string" ? match.status : "running";
        if (status === "completed") {
          const assetIds = Array.isArray(match.asset_ids)
            ? match.asset_ids.filter(
                (id): id is string => typeof id === "string"
              )
            : [];
          const result: Record<string, unknown> = {
            asset_ids: assetIds,
            recovered: true
          };
          if (typeof match.generation_id === "string") {
            result.generation_id = match.generation_id;
          }
          if (typeof match.cost_credits === "number") {
            result.cost_credits = match.cost_credits;
          }
          settleResolve(result);
          return;
        }
        if (TERMINAL_GENERATION_STATUSES.has(status)) {
          const message =
            typeof match.error === "string" && match.error.length > 0
              ? match.error
              : `${command} ${status}`;
          settleReject(new Error(message));
          return;
        }
        const waitMs = Math.min(
          GENERATION_RECONCILE_POLL_MS,
          Math.max(1, deadlineMs - Date.now())
        );
        const continued = await sleepWithAbort(waitMs, signal);
        if (!continued) {
          return;
        }
      }
    };

    const onClose = (): void => {
      if (settled || reconciling) return;
      detachSocket();
      if (command === "generate_media") {
        reconciling = true;
        void reconcileClosedMediaGeneration();
        return;
      }
      settleReject(
        new Error(
          `${command} failed because the WebSocket connection closed before its reply arrived`
        )
      );
    };

    unsubscribe = globalWebSocketManager.subscribe(requestId, (msg) => {
      if (!isRpcResponse(msg) || msg.request_id !== requestId) return;
      if (msg.error) {
        settleReject(new Error(msg.error.message ?? "RPC failed"));
        return;
      }
      settleResolve(msg.result ?? {});
    });
    if (typeof globalWebSocketManager.on === "function") {
      globalWebSocketManager.on("close", onClose);
    }
    timer = setTimeout(() => {
      settleReject(new Error(timeoutMessage));
    }, remainingAfterConnect);
    signal?.addEventListener("abort", onAbort, { once: true });
    globalWebSocketManager
      .send({ command, request_id: requestId, data })
      .catch((err) => {
        if (!reconciling) {
          settleReject(err instanceof Error ? err : new Error(String(err)));
        }
      });
  });
}
