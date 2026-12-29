import {
  DEFAULT_MEDIA_RPC_TIMEOUT_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  rpcRequest
} from "../rpcRequest";
import {
  globalWebSocketManager,
  type WebSocketMessage
} from "../GlobalWebSocketManager";

const closeListeners = new Set<() => void>();

jest.mock("../GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn().mockResolvedValue(undefined),
    subscribe: jest.fn(),
    send: jest.fn().mockResolvedValue(undefined),
    on: jest.fn((event: string, listener: () => void) => {
      if (event === "close") closeListeners.add(listener);
    }),
    off: jest.fn((event: string, listener: () => void) => {
      if (event === "close") closeListeners.delete(listener);
    })
  }
}));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  closeListeners.clear();
});

afterEach(() => jest.useRealTimers());

it("releases a read request whose reply was lost with the socket", async () => {
  const unsubscribe = jest.fn();
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(unsubscribe);
  const result = rpcRequest("lookup_generations", { request_ids: ["req-1"] }, 1000);
  const rejected = expect(result).rejects.toThrow("timed out");
  await jest.advanceTimersByTimeAsync(1000);
  await rejected;
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("clears the timeout when a reply arrives", async () => {
  const unsubscribe = jest.fn();
  let reply: ((message: WebSocketMessage) => void) | undefined;
  jest.mocked(globalWebSocketManager.subscribe).mockImplementation((_id, handler) => {
    reply = handler;
    return unsubscribe;
  });
  const result = rpcRequest("lookup_generations", {}, 1000);
  await jest.advanceTimersByTimeAsync(0);
  const id = jest.mocked(globalWebSocketManager.subscribe).mock.calls[0][0];
  reply?.({ type: "rpc_response", request_id: id, result: { generations: [] } });
  await expect(result).resolves.toEqual({ generations: [] });
  expect(jest.getTimerCount()).toBe(0);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(closeListeners.size).toBe(0);
});

// Dropping the wait alone left the provider call running and billed.
it("cancels the server's render when a media request is aborted", async () => {
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(jest.fn());
  const controller = new AbortController();
  const result = rpcRequest("generate_media", {}, undefined, controller.signal);
  const rejected = expect(result).rejects.toThrow("aborted");
  await jest.advanceTimersByTimeAsync(0);
  const id = jest.mocked(globalWebSocketManager.subscribe).mock.calls[0][0];

  controller.abort();
  await rejected;

  expect(globalWebSocketManager.send).toHaveBeenCalledWith(
    expect.objectContaining({
      command: "cancel_generation",
      data: { request_ids: [id] }
    })
  );
  expect(jest.getTimerCount()).toBe(0);
  expect(closeListeners.size).toBe(0);
});

it("sends no cancel for an aborted request that renders nothing", async () => {
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(jest.fn());
  const controller = new AbortController();
  const result = rpcRequest("generate_text", {}, undefined, controller.signal);
  const rejected = expect(result).rejects.toThrow("aborted");
  await jest.advanceTimersByTimeAsync(0);
  controller.abort();
  await rejected;

  expect(globalWebSocketManager.send).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
  expect(closeListeners.size).toBe(0);
});

it("ASTRA-WEB-ST-7: applies a bounded default deadline when timeoutMs is omitted", async () => {
  const unsubscribe = jest.fn();
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(unsubscribe);
  const result = rpcRequest("transcribe_audio", { asset_id: "a1" });
  const rejected = expect(result).rejects.toThrow("timed out");
  await jest.advanceTimersByTimeAsync(DEFAULT_RPC_TIMEOUT_MS);
  await rejected;
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(closeListeners.size).toBe(0);

  const mediaUnsub = jest.fn();
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(mediaUnsub);
  const media = rpcRequest("generate_media", { mode: "audio" });
  const mediaRejected = expect(media).rejects.toThrow("timed out");
  await jest.advanceTimersByTimeAsync(DEFAULT_MEDIA_RPC_TIMEOUT_MS);
  await mediaRejected;
  expect(mediaUnsub).toHaveBeenCalledTimes(1);
});

it("ASTRA-WEB-ST-7: rejects non-media RPC immediately on WebSocket close and cleans up", async () => {
  const unsubscribe = jest.fn();
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(unsubscribe);
  const result = rpcRequest("transcribe_audio", { asset_id: "a1" });
  const rejected = expect(result).rejects.toThrow(/WebSocket connection closed/);
  await jest.advanceTimersByTimeAsync(0);

  expect(closeListeners.size).toBe(1);
  for (const listener of [...closeListeners]) {
    listener();
  }
  await rejected;

  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(closeListeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

it("ASTRA-WEB-ST-7: reconciles generate_media by request_id on WebSocket close to avoid duplicate paid work", async () => {
  const handlers = new Map<string, (msg: WebSocketMessage) => void>();
  jest.mocked(globalWebSocketManager.subscribe).mockImplementation((id, handler) => {
    handlers.set(id, handler);
    return () => {
      handlers.delete(id);
    };
  });

  const mediaPromise = rpcRequest("generate_media", { mode: "audio", prompt: "hi" });
  await jest.advanceTimersByTimeAsync(0);
  const mediaRequestId = jest.mocked(globalWebSocketManager.subscribe).mock.calls[0][0];

  // Simulate socket disconnect before the direct rpc_response arrives.
  for (const listener of [...closeListeners]) {
    listener();
  }
  await jest.advanceTimersByTimeAsync(0);

  // Reconciliation queries lookup_generations for the original mediaRequestId.
  const lookupCall = jest
    .mocked(globalWebSocketManager.send)
    .mock.calls.find((call) => call[0].command === "lookup_generations");
  expect(lookupCall?.[0]).toMatchObject({
    command: "lookup_generations",
    data: { request_ids: [mediaRequestId] }
  });
  const lookupRequestId = lookupCall![0].request_id as string;

  // First lookup reports still running; second reports completed.
  handlers.get(lookupRequestId)?.({
    type: "rpc_response",
    request_id: lookupRequestId,
    result: {
      generations: [
        { request_id: mediaRequestId, generation_id: "gen-1", status: "running", asset_ids: [] }
      ]
    }
  });
  await jest.advanceTimersByTimeAsync(2000);

  const lookupCalls = jest
    .mocked(globalWebSocketManager.send)
    .mock.calls.filter((call) => call[0].command === "lookup_generations");
  expect(lookupCalls.length).toBeGreaterThanOrEqual(2);
  const secondLookupId = lookupCalls[1][0].request_id as string;
  handlers.get(secondLookupId)?.({
    type: "rpc_response",
    request_id: secondLookupId,
    result: {
      generations: [
        {
          request_id: mediaRequestId,
          generation_id: "gen-1",
          status: "completed",
          asset_ids: ["asset-audio-1"],
          cost_credits: 2
        }
      ]
    }
  });

  await expect(mediaPromise).resolves.toEqual({
    asset_ids: ["asset-audio-1"],
    generation_id: "gen-1",
    cost_credits: 2,
    recovered: true
  });
  expect(closeListeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

it("ASTRA-WEB-ST-7: rejects generate_media cleanly when close reconciliation finds no row", async () => {
  const handlers = new Map<string, (msg: WebSocketMessage) => void>();
  jest.mocked(globalWebSocketManager.subscribe).mockImplementation((id, handler) => {
    handlers.set(id, handler);
    return () => {
      handlers.delete(id);
    };
  });

  const mediaPromise = rpcRequest("generate_media", { mode: "audio" });
  const rejected = expect(mediaPromise).rejects.toThrow(/WebSocket connection closed/);
  await jest.advanceTimersByTimeAsync(0);

  for (const listener of [...closeListeners]) {
    listener();
  }
  await jest.advanceTimersByTimeAsync(0);

  const lookupCall = jest
    .mocked(globalWebSocketManager.send)
    .mock.calls.find((call) => call[0].command === "lookup_generations");
  const lookupRequestId = lookupCall![0].request_id as string;
  handlers.get(lookupRequestId)?.({
    type: "rpc_response",
    request_id: lookupRequestId,
    result: { generations: [] }
  });

  await rejected;
  expect(closeListeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

it("ASTRA-R2-WEB-14: bounds initial ensureConnection wait by timeoutMs and carries remaining budget to the reply timer", async () => {
  jest.mocked(globalWebSocketManager.ensureConnection).mockImplementationOnce(
    () => new Promise(() => undefined)
  );
  const timedOut = rpcRequest("lookup_generations", { request_ids: ["r1"] }, 15_000);
  const rejected = expect(timedOut).rejects.toThrow("timed out");
  await jest.advanceTimersByTimeAsync(15_000);
  await rejected;
  expect(globalWebSocketManager.send).not.toHaveBeenCalled();

  // Connection takes 10s out of a 15s total budget -> reply timer gets only the remaining 5s.
  let resolveConnect!: () => void;
  jest.mocked(globalWebSocketManager.ensureConnection).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveConnect = resolve;
      })
  );
  const unsubscribe = jest.fn();
  jest.mocked(globalWebSocketManager.subscribe).mockReturnValue(unsubscribe);

  const partialBudget = rpcRequest("lookup_generations", { request_ids: ["r2"] }, 15_000);
  const partialRejected = expect(partialBudget).rejects.toThrow("timed out");
  await jest.advanceTimersByTimeAsync(10_000);
  resolveConnect();
  await jest.advanceTimersByTimeAsync(0);
  expect(globalWebSocketManager.send).toHaveBeenCalledTimes(1);

  await jest.advanceTimersByTimeAsync(5_000);
  await partialRejected;
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("ASTRA-R2-WEB-14: cancels immediately when aborted during initial ensureConnection wait", async () => {
  jest.mocked(globalWebSocketManager.ensureConnection).mockImplementationOnce(
    () => new Promise(() => undefined)
  );
  const controller = new AbortController();
  const promise = rpcRequest("lookup_generations", { request_ids: ["r3"] }, 15_000, controller.signal);
  const rejected = expect(promise).rejects.toThrow("aborted");

  controller.abort();
  await rejected;
  expect(globalWebSocketManager.send).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});
