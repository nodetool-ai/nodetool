import { TextEncoder, TextDecoder } from "util";
(global as any).TextEncoder = TextEncoder;
(global as any).TextDecoder = TextDecoder;
(global as any).URL.createObjectURL = jest.fn(() => "blob:mock");

jest.mock("../BASE_URL", () => ({
  BASE_URL: "http://localhost:7777",
  UNIFIED_WS_URL: "ws://test/ws"
}));

jest.mock("../../lib/env", () => ({
  isLocalhost: true
}));

jest.mock("../useAuth", () => {
  const { create } = jest.requireActual("zustand");
  const useAuth = create(() => ({
    state: "logged_in", user: null
  }));
  return { __esModule: true, default: useAuth, useAuth };
});

jest.mock("../../lib/auth", () => ({
  authHeader: jest.fn(async () => ({ Authorization: "Bearer test" }))
}));

jest.mock("../../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null } })
    }
  }
}));

const threadSubscriptions: Record<string, (data: unknown) => void> = {};
const eventSubscriptions: Record<string, ((...args: unknown[]) => void)[]> = {};

const mockGlobalWebSocketManager = {
  send: jest.fn().mockResolvedValue(undefined),
  ensureConnection: jest.fn().mockResolvedValue(undefined),
  disconnect: jest.fn(),
  subscribe: jest.fn().mockImplementation(
    (key: string, callback: (data: unknown) => void) => {
    threadSubscriptions[key] = callback;
    return () => { delete threadSubscriptions[key]; };
  }),
  subscribeEvent: jest.fn().mockImplementation(
    (event: string, callback: (...args: unknown[]) => void) => {
    if (!eventSubscriptions[event]) {
      eventSubscriptions[event] = [];
    }
    eventSubscriptions[event].push(callback);
    return () => {
      eventSubscriptions[event] = eventSubscriptions[event]?.filter(cb => cb !== callback) || [];
    };
  }),
  isConnected: true,
  isConnecting: false,
  isConnectionOpen: jest.fn().mockReturnValue(true),
  setResumeJobIdProvider: jest.fn(),
  getWebSocket: jest.fn().mockReturnValue(null),
  getConnectionState: jest.fn().mockReturnValue({ isConnected: true, isConnecting: false }),
  addListener: jest.fn(),
  removeListener: jest.fn(),
  on: jest.fn(),
  off: jest.fn(),
  emit: jest.fn()
};

jest.mock("../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: mockGlobalWebSocketManager
}));

import { pack } from "msgpackr";
import { Server } from "mock-socket";
import useGlobalChatStore from "../GlobalChatStore";
import useMediaGenerationStore from "../MediaGenerationStore";
import { handleResourceChange } from "../resourceChangeHandler";
import { tabId, useWorkspaceTabsStore } from "../WorkspaceTabsStore";
import { trpcClient } from "../../trpc/client";
import useAuth from "../useAuth";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas";
import {
  DEFAULT_THREAD_RUNTIME,
  threadRuntimeUpdate
} from "../../core/chat/threadRuntime";

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    ...jest.requireActual("../../trpc/client").trpcClient,
    messages: {
      list: { query: jest.fn() },
      get: { query: jest.fn() },
      rewind: { mutate: jest.fn() }
    }
  }
}));
import {
  Message,
  JobUpdate,
  NodeUpdate,
  Chunk,
  OutputUpdate,
  ToolCallUpdate,
  NodeProgress
} from "../ApiTypes";
import { supabase } from "../../lib/supabaseClient";

// GlobalChatStore generates thread ids via crypto.randomUUID(). Drive it with a
// deterministic counter so the id assertions below ("id-0", "id-1", …) are
// stable. Assigned directly (rather than jest.spyOn) so it works even when the
// jsdom global lacks a native randomUUID, and re-applied in beforeEach because
// jest.clearAllMocks() resets the implementation.
let uuidCounter = 0;
const installUuidStub = (): void => {
  if (typeof globalThis.crypto === "undefined") {
    (globalThis as { crypto: Crypto }).crypto = {} as Crypto;
  }
  (globalThis.crypto as { randomUUID: () => `${string}-${string}-${string}-${string}-${string}` }).randomUUID =
    () => `id-${uuidCounter++}` as `${string}-${string}-${string}-${string}-${string}`;
};
installUuidStub();

// Helper function to simulate server sending a message with proper data format
const simulateServerMessage = (
  mockServer: Server,
  data: Record<string, any>,
  threadId?: string
) => {
  const resolvedThreadId =
    threadId ?? useGlobalChatStore.getState().currentThreadId;
  const payload =
    resolvedThreadId && !("thread_id" in data)
      ? { ...data, thread_id: resolvedThreadId }
      : data;
  const encoded = new Uint8Array(pack(payload));

  // Create a Blob which has arrayBuffer() method
  const blob = new Blob([encoded]);

  // Override the blob's arrayBuffer method to return our encoded data
  Object.defineProperty(blob, "arrayBuffer", {
    value: async () =>
      encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength
      )
  });

  mockServer.clients().forEach((client) => {
    client.send(blob);
  });
};

describe("GlobalChatStore", () => {
  const store = useGlobalChatStore;
  const defaultState = { ...store.getState() };
  let mockServer: Server;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.setTimeout(60000);
    uuidCounter = 0;
    installUuidStub();
    (supabase.auth.getSession as jest.Mock).mockResolvedValue({
      data: { session: null }
    });

    // Ensure any existing connections are cleaned up
    const currentSocket = (store.getState() as any).socket;
    if (currentSocket) {
      currentSocket.close();
    }
    mockGlobalWebSocketManager.disconnect();
    store.getState().disconnect();

    store.setState({
      ...defaultState,
      // socket property is no longer part of GlobalChatState but some tests
      // rely on it, so cast to any when resetting
      socket: null,
      threads: {},
      currentThreadId: null,
      status: "disconnected",
      error: null,
      // The shipped default carries the "empty" provider sentinel, which
      // sendMessage refuses; these tests exercise the sending path.
      selectedModel: {
        type: "language_model",
        provider: "openai",
        id: "gpt-5.4-mini",
        name: "gpt-5.4-mini"
      },
      progress: { current: 0, total: 0 }
    } as any);
  });

  afterEach(() => {
  });

  it("refreshes uncached conversations after an external thread write", () => {
    const fetchThreads = jest.fn().mockResolvedValue(undefined);
    const loadMessages = jest.fn().mockResolvedValue([]);
    store.setState({ fetchThreads, loadMessages, currentThreadId: "thread-1" });

    handleResourceChange({
      type: "resource_change", event: "created", resource_type: "thread",
      resource: { id: "thread-1" }
    });

    expect(fetchThreads).toHaveBeenCalledTimes(1);
    expect(loadMessages).toHaveBeenCalledWith("thread-1");
  });

  it("refreshes cached message history for the event's thread", () => {
    const loadMessages = jest.fn().mockResolvedValue([]);
    store.setState({ loadMessages, currentThreadId: "active", messageCache: { background: [] } });

    handleResourceChange({
      type: "resource_change", event: "created", resource_type: "message",
      resource: { id: "message-1", thread_id: "background" }
    });

    expect(loadMessages).toHaveBeenCalledWith("background");
  });

  it("does not fetch messages for an unopened conversation", () => {
    const loadMessages = jest.fn().mockResolvedValue([]);
    store.setState({ loadMessages, currentThreadId: "active", messageCache: {} });

    handleResourceChange({
      type: "resource_change", event: "created", resource_type: "message",
      resource: { id: "message-1", thread_id: "unopened" }
    });

    expect(loadMessages).not.toHaveBeenCalled();
  });

  it("drops a thread deleted elsewhere from the list", () => {
    const fetchThreads = jest.fn().mockResolvedValue(undefined);
    store.setState({
      fetchThreads,
      threads: {
        gone: {
          id: "gone",
          user_id: "u",
          title: "Old",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z"
        },
        kept: {
          id: "kept",
          user_id: "u",
          title: "Kept",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z"
        }
      }
    });

    handleResourceChange({
      type: "resource_change", event: "deleted", resource_type: "thread",
      resource: { id: "gone" }
    });

    expect(Object.keys(store.getState().threads)).toEqual(["kept"]);
    expect(fetchThreads).not.toHaveBeenCalled();
  });

  it("does not reload a thread while its reply is streaming", () => {
    const loadMessages = jest.fn().mockResolvedValue([]);
    store.setState({
      loadMessages,
      currentThreadId: "active",
      messageCache: { active: [] },
      threadRuntime: {
        active: { ...DEFAULT_THREAD_RUNTIME, status: "streaming" }
      }
    });

    handleResourceChange({
      type: "resource_change", event: "created", resource_type: "message",
      resource: { id: "message-1", thread_id: "active" }
    });

    expect(loadMessages).not.toHaveBeenCalled();
  });

  it("createNewThread creates thread and sets currentThreadId", async () => {
    const id = await store.getState().createNewThread();
    expect(id).toBe("id-0");
    const state = store.getState();
    expect(state.currentThreadId).toBe(id);
    expect(state.threads[id]).toBeDefined();
  });

  it("createNewThread leaves the media composers' mode alone", async () => {
    // A chat has no media mode; the canvas and timeline composers keep theirs.
    useMediaGenerationStore.getState().setMode("video");
    await store.getState().createNewThread();
    expect(useMediaGenerationStore.getState().mode).toBe("video");
  });

  it("does not fetch conversations before authentication is ready", async () => {
    const list = jest.spyOn(trpcClient.threads.list, "query");
    useAuth.setState({ state: "loading" });
    await store.getState().fetchThreads();
    expect(list).not.toHaveBeenCalled();
    expect(store.getState().threadsLoaded).toBe(false);
    useAuth.setState({ state: "logged_in" });
    list.mockRestore();
  });

  it("keeps a failed conversation request retryable", async () => {
    const list = jest.spyOn(trpcClient.threads.list, "query")
      .mockRejectedValueOnce(new Error("Unauthorized"))
      .mockResolvedValueOnce({ threads: [], next: null });
    await store.getState().fetchThreads();
    expect(store.getState().threadsLoaded).toBe(false);
    await store.getState().fetchThreads();
    expect(store.getState().threadsLoaded).toBe(true);
    expect(store.getState().error).toBeNull();
    list.mockRestore();
  });

  it("loads conversations after sign-in without another component mounting", async () => {
    jest.useFakeTimers();
    const list = jest.spyOn(trpcClient.threads.list, "query")
      .mockResolvedValue({ threads: [], next: null });
    useAuth.setState({ state: "logged_out" });
    await store.getState().fetchThreads();
    expect(list).not.toHaveBeenCalled();
    useAuth.setState({ state: "logged_in" });
    expect(list).not.toHaveBeenCalled();
    await jest.runOnlyPendingTimersAsync();
    expect(list).toHaveBeenCalledTimes(1);
    expect(store.getState().threadsLoaded).toBe(true);
    list.mockRestore();
    jest.useRealTimers();
  });

  it("loads the newest page then prepends older history without losing live messages", async () => {
    const query = jest.mocked(trpcClient.messages.list.query);
    const row = (id: string) => ({
      type: "message" as const, id, thread_id: "history", user_id: "u",
      role: "assistant", content: id, tool_calls: null, name: null, tool_call_id: null,
      created_at: "2026-01-01", updated_at: "2026-01-01"
    });
    query.mockResolvedValueOnce({ messages: [row("4"), row("3")], next: "3" });
    await store.getState().loadMessages("history");
    expect(query).toHaveBeenLastCalledWith({ thread_id: "history", limit: 100, reverse: true });
    expect(store.getState().messageCache.history.map((m) => m.id)).toEqual(["3", "4"]);
    store.setState({ messageCache: { history: [...store.getState().messageCache.history, row("5")] } });
    query.mockResolvedValueOnce({ messages: [row("3"), row("2"), row("1")], next: null });
    await Promise.all([
      store.getState().loadMessages("history", "3"),
      store.getState().loadMessages("history", "3")
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(store.getState().messageCache.history.map((m) => m.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(store.getState().messageCursors.history).toBeNull();
    await store.getState().loadMessages("history", "3");
    expect(query).toHaveBeenCalledTimes(2);
    query.mockResolvedValueOnce({ messages: [row("5"), row("4")], next: "4" });
    await store.getState().loadMessages("history");
    expect(store.getState().messageCache.history.map((m) => m.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(store.getState().messageCursors.history).toBeNull();
  });

  it("replaces a finished reply's stream placeholder with the stored row on reload", async () => {
    const query = jest.mocked(trpcClient.messages.list.query);
    const stored = (id: string, role: string, content: string) => ({
      type: "message" as const, id, thread_id: "done", user_id: "u",
      role, content, tool_calls: null, name: null, tool_call_id: null,
      created_at: "2026-01-01", updated_at: "2026-01-01"
    });
    // The finalized reply frame carries no id, so the streamed reply keeps
    // its local placeholder id after the turn ends.
    store.setState({
      messageCache: {
        done: [
          { type: "message", id: "q1", role: "user", content: "Question?" },
          { type: "message", id: "local-stream-1-a", role: "assistant", content: "Answer" }
        ]
      }
    });
    query.mockResolvedValueOnce({
      messages: [stored("a1", "assistant", "Answer"), stored("q1", "user", "Question?")],
      next: null
    });
    await store.getState().loadMessages("done");
    expect(store.getState().messageCache.done.map((m) => m.id)).toEqual(["q1", "a1"]);
  });

  it("keeps a reply that is still streaming when the thread reloads", async () => {
    const query = jest.mocked(trpcClient.messages.list.query);
    store.setState({
      ...threadRuntimeUpdate(store.getState(), "live", { status: "streaming" }),
      messageCache: {
        live: [
          { type: "message", id: "q1", role: "user", content: "Question?" },
          { type: "message", id: "local-stream-1-b", role: "assistant", content: "Ans" }
        ]
      }
    });
    query.mockResolvedValueOnce({
      messages: [{
        type: "message", id: "q1", thread_id: "live", user_id: "u", role: "user",
        content: "Question?", tool_calls: null, name: null, tool_call_id: null,
        created_at: "2026-01-01", updated_at: "2026-01-01"
      }],
      next: null
    });
    await store.getState().loadMessages("live");
    expect(store.getState().messageCache.live.map((m) => m.id)).toEqual(["q1", "local-stream-1-b"]);
  });

  it("keeps the older cursor and messages after a failed page so it can be retried", async () => {
    const query = jest.mocked(trpcClient.messages.list.query);
    const messages: Message[] = [{ type: "message", id: "last", role: "user", content: "hello" }];
    store.setState({ messageCache: { history: messages }, messageCursors: { history: "last" } });
    query.mockRejectedValueOnce(new Error("offline"));
    await store.getState().loadMessages("history", "last");
    expect(store.getState().messageCache.history).toEqual(messages);
    expect(store.getState().messageCursors.history).toBe("last");
    query.mockResolvedValueOnce({ messages: [], next: null });
    await store.getState().loadMessages("history", "last");
    expect(store.getState().messageCursors.history).toBeNull();
  });

  it("ensureLocalThread seeds a given id without stealing the current thread", () => {
    store.getState().ensureLocalThread("local-tab", { makeCurrent: false });
    const state = store.getState();
    expect(state.threads["local-tab"]).toBeDefined();
    expect(state.threads["local-tab"]?.title).toBe("New conversation");
    expect(state.currentThreadId).toBeNull();
  });

  it("ensureLocalThread does not replace an existing thread", async () => {
    const id = await store.getState().createNewThread("Kept title");
    store.getState().ensureLocalThread(id, { title: "Other" });
    expect(store.getState().threads[id]?.title).toBe("Kept title");
  });

  it("sendMessage sends the thread's permission mode", async () => {
    mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
    mockGlobalWebSocketManager.isConnected = true;
    let sentData: unknown;
    mockGlobalWebSocketManager.send.mockImplementation(async (data) => {
      sentData = data;
      return Promise.resolve();
    });

    const threadId = await store.getState().createNewThread();
    store.getState().setPermissionMode(threadId, "auto");
    await store.getState().sendMessage({
      role: "user",
      type: "message",
      content: "hello"
    } as Message);

    expect(sentData).toEqual(
      expect.objectContaining({
        command: "chat_message",
        data: expect.objectContaining({
          thread_id: threadId,
          permission_mode: "auto"
        })
      })
    );
  });

  it("sends the chosen reasoning level with each chat turn", async () => {
    mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
    mockGlobalWebSocketManager.isConnected = true;
    let sentData: unknown;
    mockGlobalWebSocketManager.send.mockImplementation(async (data) => {
      sentData = data;
      return Promise.resolve();
    });

    await store.getState().createNewThread();
    store.getState().setReasoningEffort("high");
    await store.getState().sendMessage({
      role: "user",
      type: "message",
      content: "hello"
    } as Message);

    expect(sentData).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ reasoning_effort: "high" })
      })
    );
  });

  it("a new thread inherits the last chosen permission mode", async () => {
    const first = await store.getState().createNewThread();
    store.getState().setPermissionMode(first, "auto");
    const second = await store.getState().createNewThread();

    expect(store.getState().getPermissionMode(second)).toBe("auto");
  });

  it("switching to auto allows pending tool approvals for that thread", () => {
    const threadId = "thread-auto";
    store.setState({
      pendingApprovals: {
        "appr-1": {
          thread_id: threadId,
          tool_name: "edit_timeline",
          category: "write",
          message: "Editing timeline",
          args: {}
        },
        "appr-other": {
          thread_id: "other",
          tool_name: "write_file",
          category: "write",
          message: "Writing",
          args: {}
        }
      }
    } as any);

    store.getState().setPermissionMode(threadId, "auto");

    expect(store.getState().pendingApprovals["appr-1"]).toBeUndefined();
    expect(store.getState().pendingApprovals["appr-other"]).toBeDefined();
    expect(mockGlobalWebSocketManager.send).toHaveBeenCalledWith({
      type: "tool_approval_response",
      approval_id: "appr-1",
      decision: "allow"
    });
  });

  it("switching to auto leaves approvals that ask even in auto", () => {
    const threadId = "thread-auto-escalation";
    store.getState().addPendingApproval({
      type: "tool_approval_request",
      thread_id: threadId,
      approval_id: "appr-host-path",
      tool_name: "set_setting",
      category: "write",
      message: "Changing setting FFMPEG_PATH",
      args: { key: "FFMPEG_PATH" },
      asks_in_auto: true,
      always_ask: true
    });
    store.getState().addPendingApproval({
      type: "tool_approval_request",
      thread_id: threadId,
      approval_id: "appr-actor",
      tool_name: "run_apify_actor",
      category: "external",
      message: "Run actor",
      args: { actor_id: "a/b" },
      asks_in_auto: true
    });
    store.getState().addPendingApproval({
      type: "tool_approval_request",
      thread_id: threadId,
      approval_id: "appr-plain",
      tool_name: "edit_timeline",
      category: "write",
      message: "Editing timeline",
      args: {}
    });
    mockGlobalWebSocketManager.send.mockClear();

    store.getState().setPermissionMode(threadId, "auto");

    const pending = store.getState().pendingApprovals;
    expect(pending["appr-host-path"]).toBeDefined();
    expect(pending["appr-actor"]).toBeDefined();
    expect(pending["appr-plain"]).toBeUndefined();
    expect(mockGlobalWebSocketManager.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ approval_id: "appr-host-path" })
    );
    expect(mockGlobalWebSocketManager.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ approval_id: "appr-actor" })
    );
  });

  it("sendMessage adds message to thread and sends via socket", async () => {
    mockServer = new Server("ws://test/ws");
    mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
    mockGlobalWebSocketManager.isConnected = true;

    let sentData: unknown;
    mockGlobalWebSocketManager.send.mockImplementation(async (data) => {
      sentData = data;
      return Promise.resolve();
    });

    try {
      await store.getState().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));

      const msg: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      await store.getState().sendMessage(msg);

      const threadId = store.getState().currentThreadId as string;
      expect(threadId).toBeTruthy();
      expect(store.getState().threads[threadId]).toBeDefined();
      const cachedMessage = store.getState().messageCache[threadId][0];
      expect(cachedMessage).toMatchObject({
        ...msg,
        thread_id: threadId
      });
      expect(cachedMessage.created_at).toBeDefined();
      expect(store.getState().status).toBe("loading");

      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(sentData).toEqual({
        command: "chat_message",
        data: {
          ...msg,
          // The wire carries the cached turn's own id, so the stored row and
          // the cached copy name each other (see rewindThread).
          id: cachedMessage.id,
          workflow_id: null,
          project_id: "default",
          thread_id: threadId,
          model: "gpt-5.4-mini",
          provider: "openai",
          permission_mode: "default",
          media_generation: null
        }
      });
    } finally {
      if (mockServer) {mockServer.stop();}
      store.getState().disconnect();
    }
  });

  it("sendMessage refuses to send when no model is selected", async () => {
    mockGlobalWebSocketManager.send.mockClear();
    const threadId = await store.getState().createNewThread();
    store.setState({
      selectedModel: {
        type: "language_model",
        provider: "empty",
        id: "gpt-oss:20b",
        name: "gpt-oss:20b"
      }
    } as any);

    await expect(store.getState().sendMessage({
      role: "user",
      type: "message",
      content: "hello"
    } as Message)).rejects.toThrow("No model selected");

    expect(mockGlobalWebSocketManager.send).not.toHaveBeenCalled();
    expect(store.getState().error).toMatch(/No model selected/i);
    expect(store.getState().threadRuntime[threadId]?.error).toMatch(
      /No model selected/i
    );
    expect(store.getState().messageCache[threadId] ?? []).toEqual([]);
  });

  describe("per-conversation model", () => {
    const gpt = {
      type: "language_model" as const,
      provider: "openai" as const,
      id: "gpt-5.4-mini",
      name: "gpt-5.4-mini"
    };
    const claude = {
      type: "language_model" as const,
      provider: "anthropic" as const,
      id: "claude-opus-5",
      name: "claude-opus-5"
    };

    it("keeps each thread on its own model when another tab picks a different one", () => {
      store.getState().setSelectedModel(claude, "thread-a");
      store.getState().setSelectedModel(gpt, "thread-b");

      expect(store.getState().getSelectedModel("thread-a")).toEqual(claude);
      expect(store.getState().getSelectedModel("thread-b")).toEqual(gpt);
    });

    it("falls back to the last pick for a thread that has none of its own", () => {
      store.getState().setSelectedModel(claude, "thread-a");

      expect(store.getState().getSelectedModel("thread-unpicked")).toEqual(
        claude
      );
      expect(store.getState().getSelectedModel(null)).toEqual(claude);
    });

    it("sends a thread's own model and does not follow a later pick elsewhere", async () => {
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;
      const sent: unknown[] = [];
      mockGlobalWebSocketManager.send.mockImplementation(
        async (data: unknown) => {
          sent.push(data);
        }
      );

      const threadId = await store.getState().createNewThread();
      store.getState().setSelectedModel(claude, threadId);
      // Another tab picks a different model afterwards.
      store.getState().setSelectedModel(gpt, "other-thread");

      await store
        .getState()
        .sendMessage(
          { role: "user", type: "message", content: "hi" } as Message,
          threadId
        );

      const last = sent[sent.length - 1] as { data: Record<string, unknown> };
      expect(last.data).toMatchObject({
        thread_id: threadId,
        model: claude.id,
        provider: claude.provider
      });
    });

    it("pins a thread to the model its first turn ran on", async () => {
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;
      mockGlobalWebSocketManager.send.mockResolvedValue(undefined);
      store.setState({ selectedModel: claude } as any);

      const threadId = await store.getState().createNewThread();
      await store
        .getState()
        .sendMessage(
          { role: "user", type: "message", content: "hi" } as Message,
          threadId
        );

      store.getState().setSelectedModel(gpt);
      expect(store.getState().getSelectedModel(threadId)).toEqual(claude);
    });

    it("creating a new thread uses the last model a message was sent on", async () => {
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;
      mockGlobalWebSocketManager.send.mockResolvedValue(undefined);

      store.getState().setSelectedModel(claude, "thread-a");
      store.getState().setSelectedModel(gpt, "thread-b");

      await store
        .getState()
        .sendMessage(
          { role: "user", type: "message", content: "hi" } as Message,
          "thread-a"
        );

      const nextThreadId = await store.getState().createNewThread();
      expect(store.getState().getSelectedModel(nextThreadId)).toEqual(claude);
    });

    it("forcedModel overrides both the thread pin and the last pick", () => {
      store.getState().setSelectedModel(gpt, "thread-a");
      store.getState().setSelectedModel(claude);
      store.getState().setForcedModel(claude);

      expect(store.getState().getSelectedModel("thread-a")).toEqual(claude);
      expect(store.getState().getSelectedModel(null)).toEqual(claude);

      // Clearing the force gives the conversation its own pick back rather
      // than leaving it on what the shell imposed.
      store.getState().setForcedModel(null);
      expect(store.getState().getSelectedModel("thread-a")).toEqual(gpt);
    });

    it("does not pin while a shell forces a model", () => {
      store.getState().setForcedModel(claude);
      store.getState().pinThreadModel("thread-a");

      expect(store.getState().threadModel["thread-a"]).toBeUndefined();
    });

    it("does not pin the unsendable first-run placeholder", () => {
      store.setState({
        selectedModel: {
          type: "language_model",
          provider: "empty",
          id: "",
          name: ""
        }
      } as any);
      store.getState().pinThreadModel("thread-a");

      expect(store.getState().threadModel["thread-a"]).toBeUndefined();
    });

    it("drops a deleted thread's model pin", async () => {
      const first = await store.getState().createNewThread();
      store.getState().setSelectedModel(claude, first);
      await store.getState().deleteThread(first);

      expect(store.getState().threadModel[first]).toBeUndefined();
    });
  });

  it("switchThread does nothing for invalid id", () => {
    store.getState().createNewThread();
    store.getState().switchThread("nonexistent");
    expect(store.getState().currentThreadId).toBe("id-0");
  });

  it("deleteThread removes thread and creates new if none left", async () => {
    const first = await store.getState().createNewThread();
    await store.getState().deleteThread(first);
    const state = store.getState();
    expect(state.currentThreadId).toBe("id-1");
    expect(Object.keys(state.threads)).toEqual(["id-1"]);
  });

  it("deleteThread closes the deleted thread's tab", async () => {
    const first = await store.getState().createNewThread();
    useWorkspaceTabsStore
      .getState()
      .openTab({ type: "chat", ref: first, title: "Chat" });
    expect(
      useWorkspaceTabsStore.getState().tabs.some((tab) => tab.id === tabId("chat", first))
    ).toBe(true);

    await store.getState().deleteThread(first);

    expect(
      useWorkspaceTabsStore.getState().tabs.some((tab) => tab.id === tabId("chat", first))
    ).toBe(false);
  });

  describe("WebSocket Connection", () => {
    beforeEach(() => {
      mockServer = new Server("ws://test/ws");
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;
    });

    afterEach(() => {
      if (mockServer) {mockServer.stop();}
      store.getState().disconnect();
    });

    it("connect establishes WebSocket connection", async () => {
      await store.getState().connect();
      const state = store.getState();
      expect(state.wsEventUnsubscribes.length).toBeGreaterThan(0);
      expect(state.error).toBeNull();
    });

    it("connect sets up subscriptions correctly", async () => {
      await store.getState().connect();

      const state = store.getState() as any;
      expect(state.wsEventUnsubscribes.length).toBeGreaterThan(0);
      expect(mockGlobalWebSocketManager.subscribeEvent).toHaveBeenCalled();
    });

    it("disconnect closes socket and updates status", async () => {
      await store.getState().connect();

      store.getState().disconnect();
      expect(store.getState().status).toBe("disconnected");
      expect(store.getState().wsEventUnsubscribes).toEqual([]);
      expect(store.getState().wsThreadSubscriptions).toEqual({});
    });

    it("handles WebSocket close events with error", async () => {
      mockServer.close({
        code: 1006,
        reason: "Connection lost",
        wasClean: false
      });

      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(store.getState().status).toBe("disconnected");
    });

    it("handles clean WebSocket close without error", async () => {
      store.setState({ isIntentionalDisconnect: true } as any);

      mockServer.close({
        code: 1000,
        reason: "Normal closure",
        wasClean: true
      });

      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(store.getState().status).toBe("disconnected");
      expect(store.getState().error).toBeNull();
    });
  });

  describe("Message Handling", () => {
    beforeEach(async () => {
      mockServer = new Server("ws://test/ws");
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;

      await store.getState().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));

      await store.getState().createNewThread();
    }, 60000);

    afterEach(() => {
      if (mockServer) {
        mockServer.stop();
      }
      store.getState().disconnect();
      Object.keys(threadSubscriptions).forEach(key => delete threadSubscriptions[key]);
    });

    it("handles incoming message updates", async () => {
      const message: Message = {
        role: "assistant",
        type: "message",
        content: "Hello from assistant",
        workflow_id: "test-workflow"
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](message);
      }

      await new Promise((resolve) => setTimeout(resolve, 100));

      const messages = store.getState().messageCache[threadId];
      expect(messages).toHaveLength(1);
      expect(messages[0]).toEqual(expect.objectContaining({
        role: "assistant",
        type: "message",
        content: "Hello from assistant"
      }));
    });

    it("handles chunk updates by appending to last assistant message", async () => {
      const message: Message = {
        role: "assistant",
        type: "message",
        content: "Hello",
        workflow_id: "test"
      };

      const threadId = store.getState().currentThreadId!;

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](message);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const chunk: Chunk = {
        type: "chunk",
        content: " world!",
        content_type: "text",
        content_metadata: {},
        done: false,
        thinking: false
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](chunk);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const messages = store.getState().messageCache[threadId];
      expect(messages).toHaveLength(1);
      expect(messages[0].content).toBe("Hello world!");
    });

    it("handles chunk updates by creating new assistant message if none exists", async () => {
      const chunk: Chunk = {
        type: "chunk",
        content: "New message",
        content_type: "text",
        content_metadata: {},
        done: false,
        thinking: false
      };

      const threadId = store.getState().currentThreadId!;

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](chunk);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const messages = store.getState().messageCache[threadId];
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe("assistant");
      expect(messages[0].content).toBe("New message");
    });

    it("reconciles streamed assistant chunks with final assistant message", async () => {
      const chunk: Chunk = {
        type: "chunk",
        content: "Hello",
        content_type: "text",
        content_metadata: {},
        done: true,
        thinking: false
      };

      const threadId = store.getState().currentThreadId!;

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](chunk);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const finalMessage: Message = {
        id: "server-msg-1",
        role: "assistant",
        type: "message",
        content: "Hello\n",
        workflow_id: "test"
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](finalMessage);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const messages = store.getState().messageCache[threadId];
      expect(messages).toHaveLength(1);
      expect(messages[0].id).toBe("server-msg-1");
      expect(messages[0].content).toBe("Hello\n");
    });

    it("handles job update - completed", async () => {
      store.setState({
        status: "loading" as any,
        progress: { current: 5, total: 10 }
      });

      const jobUpdate: JobUpdate = {
        type: "job_update",
        status: "completed",
        job_id: "test-job"
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](jobUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().progress).toEqual({ current: 0, total: 0 });
      expect(store.getState().statusMessage).toBeNull();
    });

    it("handles job update - failed", async () => {
      const jobUpdate: JobUpdate = {
        type: "job_update",
        status: "failed",
        job_id: "test-job",
        error: "Something went wrong"
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](jobUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().status).toBe("error");
      expect(store.getState().error).toBe("Something went wrong");
      expect(store.getState().statusMessage).toBe("Something went wrong");
    });

    it("handles node update - completed", async () => {
      store.setState({
        progress: { current: 5, total: 10 },
        statusMessage: "Processing..."
      });

      const nodeUpdate: NodeUpdate = {
        type: "node_update",
        node_id: "test-node",
        node_type: "test.node",
        status: "completed",
        node_name: "Test Node"
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](nodeUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().progress).toEqual({ current: 0, total: 0 });
      expect(store.getState().statusMessage).toBeNull();
    });

    it("handles node update - running", async () => {
      const nodeUpdate: NodeUpdate = {
        type: "node_update",
        node_id: "test-node",
        node_type: "test.node",
        status: "running",
        node_name: "Test Node"
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](nodeUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().statusMessage).toBe("Test Node");
    });

    it("handles tool call updates", async () => {
      const toolUpdate: ToolCallUpdate = {
        type: "tool_call_update",
        name: "api_call",
        args: {},
        message: "Calling API..."
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](toolUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(store.getState().statusMessage).toBe("Calling API...");
    });

    it("handles node progress updates", async () => {
      const progressUpdate: NodeProgress = {
        type: "node_progress",
        node_id: "test-node",
        progress: 75,
        total: 100,
        chunk: ""
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](progressUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(store.getState().status).toBe("loading");
      expect(store.getState().progress).toEqual({ current: 75, total: 100 });
      expect(store.getState().statusMessage).toBeNull();
    });

    it("handles output updates - string type", async () => {
      const message: Message = {
        role: "assistant",
        type: "message",
        content: "Current output: ",
        workflow_id: "test"
      };

      const threadId = store.getState().currentThreadId!;

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](message);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const outputUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "output",
        output_type: "string",
        value: "additional text",
        metadata: {}
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](outputUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const messages = store.getState().messageCache[threadId];
      expect(messages[0].content).toBe("Current output: additional text");
    });

    it("handles output updates - ignores end of stream marker", async () => {
      const message: Message = {
        role: "assistant",
        type: "message",
        content: "Test",
        workflow_id: "test"
      };

      const threadId = store.getState().currentThreadId!;

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](message);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const outputUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "output",
        output_type: "string",
        value: "<nodetool_end_of_stream>",
        metadata: {}
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](outputUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const messages = store.getState().messageCache[threadId];
      expect(messages[0].content).toBe("Test");
    });

    it("handles output updates - image/audio/video types", async () => {
      const mockData = new Uint8Array([1, 2, 3, 4]);
      const outputUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "output",
        output_type: "image",
        value: { data: mockData },
        metadata: {}
      };

      const threadId = store.getState().currentThreadId!;
      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](outputUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      const messages = store.getState().messageCache[threadId];
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe("assistant");
      expect(Array.isArray(messages[0].content)).toBe(true);
    });
  });

  describe("rewindThread", () => {
    const cached = (ids: string[]): Message[] =>
      ids.map((id) => ({ id, role: "user", type: "message", content: id }) as Message);

    it("rewinds the stored thread and drops the message and what follows", async () => {
      jest.mocked(trpcClient.messages.rewind.mutate).mockResolvedValueOnce({
        deleted_ids: ["b", "c"]
      });
      store.setState({ messageCache: { t1: cached(["a", "b", "c"]) } });

      await store.getState().rewindThread("t1", "b");

      expect(trpcClient.messages.rewind.mutate).toHaveBeenCalledWith({
        thread_id: "t1",
        message_id: "b"
      });
      expect(store.getState().messageCache.t1.map((m) => m.id)).toEqual(["a"]);
    });

    it("still drops a turn the server never stored", async () => {
      jest.mocked(trpcClient.messages.rewind.mutate).mockRejectedValueOnce(
        Object.assign(new Error("Message not found"), {
          data: { apiCode: ApiErrorCode.NOT_FOUND }
        })
      );
      jest.mocked(trpcClient.messages.get.query).mockRejectedValueOnce(
        Object.assign(new Error("Message not found"), {
          data: { apiCode: ApiErrorCode.NOT_FOUND }
        })
      );
      store.setState({ messageCache: { t1: cached(["a", "b"]) } });

      await store.getState().rewindThread("t1", "b");

      expect(store.getState().messageCache.t1.map((m) => m.id)).toEqual(["a"]);
    });

    it("reloads instead of trimming when the message is in an earlier version", async () => {
      jest.mocked(trpcClient.messages.rewind.mutate).mockRejectedValueOnce(
        Object.assign(new Error("Message not found"), {
          data: { apiCode: ApiErrorCode.NOT_FOUND }
        })
      );
      // Stored, but archived: another client switched versions.
      jest.mocked(trpcClient.messages.get.query).mockResolvedValueOnce({
        id: "b"
      } as never);
      const loadMessages = jest.fn(async () => []);
      store.setState({ messageCache: { t1: cached(["a", "b"]) }, loadMessages });

      await expect(store.getState().rewindThread("t1", "b")).rejects.toThrow(
        "earlier version"
      );
      expect(loadMessages).toHaveBeenCalledWith("t1");
      expect(store.getState().messageCache.t1.map((m) => m.id)).toEqual(["a", "b"]);
    });

    it("keeps the cache when the server refuses for another reason", async () => {
      jest.mocked(trpcClient.messages.rewind.mutate).mockRejectedValueOnce(
        new Error("offline")
      );
      store.setState({ messageCache: { t1: cached(["a", "b"]) } });

      await expect(store.getState().rewindThread("t1", "b")).rejects.toThrow(
        "offline"
      );
      expect(store.getState().messageCache.t1.map((m) => m.id)).toEqual(["a", "b"]);
    });
  });

  describe("Thread Management", () => {
    it("switchThread switches to existing thread", async () => {
      const thread1 = await store.getState().createNewThread();
      const _thread2 = await store.getState().createNewThread();

      store.getState().switchThread(thread1);
      expect(store.getState().currentThreadId).toBe(thread1);
    });

    it("deleteThread switches to most recent remaining thread", async () => {
      const thread1 = await store.getState().createNewThread();
      const thread2 = await store.getState().createNewThread();

      await store.getState().deleteThread(thread2);
      expect(store.getState().currentThreadId).toBe(thread1);
      expect(store.getState().threads[thread2]).toBeUndefined();
    });

    it("deleteThread handles deleting non-current thread", async () => {
      const thread1 = await store.getState().createNewThread();
      const thread2 = await store.getState().createNewThread();

      await store.getState().deleteThread(thread1);
      expect(store.getState().currentThreadId).toBe(thread2);
      expect(store.getState().threads[thread1]).toBeUndefined();
    });

    it("getCurrentMessages returns messages for current thread", async () => {
      const threadId = await store.getState().createNewThread();
      const message: Message = {
        role: "user",
        type: "message",
        content: "test"
      } as Message;

      store.setState({
        messageCache: {
          [threadId]: [message]
        }
      });

      const messages = await store.getState().getCurrentMessages();
      expect(messages).toEqual([message]);
    });

    it("getCurrentMessages returns empty array when no current thread", () => {
      store.setState({ currentThreadId: null });
      expect(store.getState().getCurrentMessages()).toEqual([]);
    });

    it("updateThreadTitle updates thread title and timestamp", async () => {
      const threadId = await store.getState().createNewThread();
      const originalThread = store.getState().threads[threadId];
      const originalTimestamp = originalThread?.updated_at;

      await new Promise((resolve) => setTimeout(resolve, 10));

      await store.getState().updateThreadTitle(threadId, "New Title");
      const thread = store.getState().threads[threadId];

      expect(thread).toBeDefined();
      expect(thread.title).toBe("New Title");
      expect(thread.updated_at).not.toBe(originalTimestamp);
    });

    it("keeps a title renamed while an older thread list was loading", async () => {
      const threadId = await store.getState().createNewThread();
      const original = {
        ...store.getState().threads[threadId],
        title: "Old Title",
        workflow_id: "server-workflow"
      };
      store.setState({
        threads: { [threadId]: original },
        threadWorkflowId: { [threadId]: "server-workflow" }
      });
      let resolveList!: (value: { threads: typeof original[] }) => void;
      const list = jest.spyOn(trpcClient.threads.list, "query").mockImplementationOnce(
        () => new Promise((resolve) => { resolveList = resolve as typeof resolveList; }) as ReturnType<typeof trpcClient.threads.list.query>
      );
      const update = jest.spyOn(trpcClient.threads.update, "mutate").mockResolvedValueOnce(original);

      const loading = store.getState().fetchThreads();
      await store.getState().updateThreadTitle(threadId, "New Title");
      store.setState({ threadWorkflowId: { [threadId]: "local-workflow" } });
      resolveList({ threads: [original] });
      await loading;

      expect(store.getState().threads[threadId].title).toBe("New Title");
      expect(store.getState().threadWorkflowId[threadId]).toBe("local-workflow");
      list.mockRestore();
      update.mockRestore();
    });

    it("updateThreadTitle handles non-existent thread", () => {
      const initialState = store.getState();
      store.getState().updateThreadTitle("nonexistent", "Title");
      expect(store.getState()).toEqual(initialState);
    });

    it("resetMessages clears messages for current thread", async () => {
      const threadId = await store.getState().createNewThread();
      const message: Message = {
        role: "user",
        type: "message",
        content: "test"
      } as Message;

      store.setState({
        messageCache: {
          [threadId]: [message]
        }
      });

      store.getState().resetMessages();
      expect(store.getState().messageCache[threadId]).toEqual([]);
    });
  });

  describe("Workflow scoping", () => {
    it("createNewThread binds the thread to the active workflow", async () => {
      store.setState({ workflowId: "wf-1" });
      const id = await store.getState().createNewThread();
      const state = store.getState();
      expect(state.threads[id].workflow_id).toBe("wf-1");
      expect(state.threadWorkflowId[id]).toBe("wf-1");
      expect(state.workflowThreadId["wf-1"]).toBe(id);
    });

    it("createNewThread(undefined, null) creates a workflow-agnostic thread", async () => {
      store.setState({ workflowId: "wf-1" });
      const id = await store.getState().createNewThread(undefined, null);
      expect(store.getState().threads[id].workflow_id).toBeNull();
      expect(store.getState().threadWorkflowId[id]).toBeNull();
    });

    it("createNewThread({ makeCurrent: false }) does not steal the canvas thread", async () => {
      store.setState({
        workflowId: "wf-1",
        currentThreadId: "canvas",
        workflowThreadId: { "wf-1": "canvas" }
      });
      const id = await store.getState().createNewThread(undefined, null, {
        makeCurrent: false
      });
      const state = store.getState();
      expect(id).not.toBe("canvas");
      expect(state.currentThreadId).toBe("canvas");
      expect(state.workflowThreadId["wf-1"]).toBe("canvas");
      expect(state.threads[id].workflow_id).toBeNull();
    });

    it("openWorkflowThread creates a fresh thread when the workflow has none", async () => {
      const id = await store.getState().openWorkflowThread("wf-new");
      const state = store.getState();
      expect(state.workflowId).toBe("wf-new");
      expect(state.currentThreadId).toBe(id);
      expect(state.threads[id].workflow_id).toBe("wf-new");
      expect(state.workflowThreadId["wf-new"]).toBe(id);
    });

    it("openWorkflowThread switches to the workflow's most recent conversation", async () => {
      store.setState({
        threads: {
          old: {
            id: "old",
            title: "old",
            workflow_id: "wf-1",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z"
          },
          recent: {
            id: "recent",
            title: "recent",
            workflow_id: "wf-1",
            created_at: "2026-02-01T00:00:00Z",
            updated_at: "2026-02-01T00:00:00Z"
          },
          other: {
            id: "other",
            title: "other",
            workflow_id: "wf-2",
            created_at: "2026-03-01T00:00:00Z",
            updated_at: "2026-03-01T00:00:00Z"
          }
        },
        threadsLoaded: true
      } as any);

      const id = await store.getState().openWorkflowThread("wf-1");
      expect(id).toBe("recent");
      expect(store.getState().currentThreadId).toBe("recent");
      expect(store.getState().workflowId).toBe("wf-1");
    });

    it("openWorkflowThread reuses the client-side binding for unpersisted threads", async () => {
      store.setState({
        threads: {
          local: {
            id: "local",
            title: "local",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z"
          }
        },
        threadWorkflowId: { local: "wf-1" },
        threadsLoaded: true
      } as any);

      const id = await store.getState().openWorkflowThread("wf-1");
      expect(id).toBe("local");
      expect(store.getState().currentThreadId).toBe("local");
    });
  });

  describe("sendMessage Advanced Cases", () => {
    let sentData: unknown;

    beforeEach(async () => {
      mockServer = new Server("ws://test/ws");
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;
      mockGlobalWebSocketManager.send.mockImplementation(async (data) => {
        sentData = data;
        return Promise.resolve();
      });

      sentData = undefined;
      await store.getState().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    afterEach(() => {
      if (mockServer) {mockServer.stop();}
      store.getState().disconnect();
    });

    it("sendMessage creates thread if none exists", async () => {
      store.setState({ currentThreadId: null } as any);

      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;
      await store.getState().sendMessage(message);

      expect(store.getState().currentThreadId).toBeTruthy();
      expect(Object.keys(store.getState().threads)).toHaveLength(1);
    });

    it("sendMessage rejects when socket is not connected", async () => {
      store.getState().disconnect();
      mockGlobalWebSocketManager.disconnect();
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(false);
      mockGlobalWebSocketManager.ensureConnection.mockRejectedValueOnce(
        new Error("Not connected")
      );
      store.setState({
        socket: null,
        wsManager: null,
        currentThreadId: null,
        threads: {}
      } as any);
      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      await expect(store.getState().sendMessage(message)).rejects.toThrow("Not connected");
      expect(store.getState().currentThreadId).toBeNull();
    });

    it("sendMessage adds workflowId and threadId to message", async () => {
      const threadId = await store.getState().createNewThread();
      store.setState({ workflowId: "test-workflow" });
      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      await store.getState().sendMessage(message);

      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(sentData).toEqual({
        command: "chat_message",
        data: {
          ...message,
          id: store.getState().messageCache[threadId][0].id,
          workflow_id: "test-workflow",
          project_id: "default",
          thread_id: threadId,
          model: "gpt-5.4-mini",
          provider: "openai",
          permission_mode: "default",
          media_generation: null
        }
      });
    });

    // BUG F2: the two paths below used to return with no signal at all, so a
    // caller that consumed something to build the turn could not tell a
    // delivered turn from a dropped one.
    it("trySendMessage reports the unselected-model refusal", async () => {
      store.setState({
        selectedModel: {
          type: "language_model",
          provider: "empty",
          id: "gpt-5.4-mini",
          name: "gpt-5.4-mini"
        }
      } as any);
      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      const outcome = await store.getState().trySendMessage(message);

      expect(outcome).toEqual({
        ok: false,
        reason: "no_model",
        error: expect.stringContaining("No model selected")
      });
      expect(mockGlobalWebSocketManager.send).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: "chat_message" })
      );
    });

    it("trySendMessage reports a failed connect", async () => {
      mockGlobalWebSocketManager.ensureConnection.mockRejectedValueOnce(
        new Error("Not connected")
      );
      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      const outcome = await store.getState().trySendMessage(message);

      expect(outcome).toEqual({
        ok: false,
        reason: "not_connected",
        error: expect.stringContaining("Not connected to chat service")
      });
      expect(mockGlobalWebSocketManager.send).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: "chat_message" })
      );
    });

    it("trySendMessage reports the thread a delivered turn went to", async () => {
      const threadId = await store.getState().createNewThread();
      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      const outcome = await store.getState().trySendMessage(message);

      expect(outcome).toEqual({ ok: true, threadId });
    });

    // BUG F4: callers holding their own copy of the turn (the project agent's
    // staged first turn) read a rejection as "it is in the thread now" and
    // stop holding it. That only works while the two refusals above stay
    // pre-cache and a socket failure stays a rejection.
    it("trySendMessage rejects, with the turn already cached, when the socket send fails", async () => {
      const threadId = await store.getState().createNewThread();
      mockGlobalWebSocketManager.send.mockRejectedValueOnce(
        new Error("socket closed")
      );
      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      await expect(
        store.getState().trySendMessage(message)
      ).rejects.toThrow("socket closed");

      expect(store.getState().messageCache[threadId]).toEqual([
        expect.objectContaining({ role: "user", content: "hello" })
      ]);
    });

    it("sendMessage subscribes to loaded thread before sending", async () => {
      const threadId = "existing-thread";
      const now = new Date().toISOString();
      store.setState({
        threads: {
          [threadId]: {
            id: threadId,
            title: "Existing conversation",
            created_at: now as any,
            updated_at: now as any
          } as any
        },
        currentThreadId: threadId,
        wsThreadSubscriptions: {}
      } as any);

      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      await store.getState().sendMessage(message);

      expect(mockGlobalWebSocketManager.subscribe).toHaveBeenCalledWith(
        threadId,
        expect.any(Function)
      );
      expect(threadSubscriptions[threadId]).toEqual(expect.any(Function));
      expect(store.getState().wsThreadSubscriptions[threadId]).toEqual(
        expect.any(Function)
      );
    });
  });

  describe("compactThread", () => {
    it("asks the server to compact and adds nothing to the thread", async () => {
      const threadId = await store.getState().createNewThread();
      mockGlobalWebSocketManager.send.mockClear();

      await store.getState().compactThread(threadId);

      expect(mockGlobalWebSocketManager.send).toHaveBeenCalledWith({
        command: "chat_message",
        data: {
          thread_id: threadId,
          provider: "openai",
          model: "gpt-5.4-mini",
          compact: true
        }
      });
      expect(store.getState().messageCache[threadId] ?? []).toEqual([]);
      expect(store.getState().threadRuntime[threadId]?.status).toBe("loading");
    });

    it("returns the thread to idle when the request cannot be sent", async () => {
      const threadId = await store.getState().createNewThread();
      mockGlobalWebSocketManager.send.mockRejectedValueOnce(
        new Error("socket closed")
      );

      await expect(store.getState().compactThread(threadId)).rejects.toThrow(
        "socket closed"
      );
      expect(store.getState().threadRuntime[threadId]?.status).toBe("idle");
    });
  });

  describe("stopGeneration", () => {
    let sentData: unknown;

    beforeEach(async () => {
      mockServer = new Server("ws://test/ws");
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;
      mockGlobalWebSocketManager.send.mockImplementation(async (data) => {
        sentData = data;
        return Promise.resolve();
      });

      sentData = undefined;
      await store.getState().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await store.getState().createNewThread();
      // connect() now sends the client_tools_manifest (the builtin ui_* tools
      // are always registered). Clear it so each test asserts only what its
      // own action sends.
      sentData = undefined;
    });

    afterEach(() => {
      if (mockServer) {mockServer.stop();}
      store.getState().disconnect();
    });

    it("sends stop signal and resets state", async () => {
      store.setState({
        status: "loading" as any,
        progress: { current: 5, total: 10 },
        statusMessage: "Processing..."
      });

      store.getState().stopGeneration();

      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(sentData).toEqual({
        command: "stop",
        data: {
          thread_id: store.getState().currentThreadId
        }
      });
      expect(store.getState().status).toEqual(expect.any(String));
      expect(store.getState().progress).toEqual({ current: 0, total: 0 });
      expect(store.getState().statusMessage).toBeNull();
    });

    it("does nothing when socket is not connected", async () => {
      store.getState().disconnect();
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(false);

      store.getState().stopGeneration();

      expect(store.getState().status).toBe("disconnected");
      expect((store.getState() as any).socket).toBeNull();
    });

    it("does nothing when no current thread", async () => {
      store.setState({ currentThreadId: null });

      store.getState().stopGeneration();

      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(sentData).toBeUndefined();
    });
  });

  describe("Authentication and Non-localhost", () => {
    beforeEach(() => {
      mockServer = new Server("ws://test/ws"); // Initialize server
    });

    afterEach(() => {
      if (mockServer) {mockServer.stop();} // Clean up server
    });

    it("adds authentication token to WebSocket URL when session exists", async () => {
      // In localhost mode, authentication is not used, so this test just verifies connection works
      const mockSession = {
        data: {
          session: {
            access_token: "test-token-123"
          }
        }
      };
      (supabase.auth.getSession as jest.Mock).mockResolvedValueOnce(
        mockSession
      );

      await store.getState().connect();

      // Verify subscriptions were set up
      const state = store.getState() as any;
      expect(state.wsEventUnsubscribes.length).toBeGreaterThan(0);
      // Status is determined by globalWebSocketManager connection state
      expect(store.getState().status).toEqual(expect.any(String));
    });

    it("includes auth context in connection error messages", async () => {
      await store.getState().connect();

      // Simulate an error by closing the connection abruptly
      mockServer.close({
        code: 1006,
        reason: "Connection lost",
        wasClean: false
      });

      // Wait for error handling
      await new Promise((resolve) => setTimeout(resolve, 100));

      // In non-localhost environment, errors should mention authentication
      // Note: This test is in a non-localhost context due to the beforeEach mock
      expect(["reconnecting", "disconnected"]).toContain(
        store.getState().status
      );
    });
  });

  describe("Edge Cases and Error Handling", () => {
    beforeEach(async () => {
      mockServer = new Server("ws://test/ws");
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;

      await store.getState().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    afterEach(() => {
      if (mockServer) {mockServer.stop();}
      store.getState().disconnect();
    });

    it("handles message for non-existent thread", async () => {
      store.setState({ currentThreadId: "non-existent" });

      const message: Message = {
        role: "assistant",
        type: "message",
        content: "Test message"
      };

      const initialState = store.getState();
      simulateServerMessage(mockServer, message);
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().threads).toEqual(initialState.threads);
    });

    it("handles chunk for non-existent thread", async () => {
      store.setState({ currentThreadId: "non-existent" });

      const chunk: Chunk = {
        type: "chunk",
        content: "Test chunk",
        content_type: "text",
        content_metadata: {},
        done: false,
        thinking: false
      };

      const initialState = store.getState();
      simulateServerMessage(mockServer, chunk);
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().threads).toEqual(initialState.threads);
    });

    it("handles output update for non-existent thread", async () => {
      store.setState({ currentThreadId: "non-existent" });

      const outputUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "output",
        output_type: "string",
        value: "Test output",
        metadata: {}
      };

      const initialState = store.getState();
      simulateServerMessage(mockServer, outputUpdate);
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().threads).toEqual(initialState.threads);
    });

    it("handles unknown message types gracefully", async () => {
      simulateServerMessage(mockServer, { type: "unknown_type", data: "test" });
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getState().status).toEqual(expect.any(String));
    });

    it("handles malformed message data", async () => {
      const unknownTypeMessage = new Uint8Array(
        pack({
          type: "completely_unknown_type",
          data: "test"
        })
      );

      const blob = new Blob([unknownTypeMessage]);
      Object.defineProperty(blob, "arrayBuffer", {
        value: async () =>
          unknownTypeMessage.buffer.slice(
            unknownTypeMessage.byteOffset,
            unknownTypeMessage.byteOffset + unknownTypeMessage.byteLength
          )
      });

      mockServer.clients().forEach((client) => {
        client.send(blob);
      });

      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(store.getState().status).toEqual(expect.any(String));
    });

    it("handles WebSocket ready state changes during operations", async () => {
      await store.getState().connect();

      store.getState().disconnect();
      expect(store.getState().status).toBe("disconnected");
    });

    it("handles connection timeout gracefully", async () => {
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(false);
      mockGlobalWebSocketManager.isConnected = false;
      mockGlobalWebSocketManager.ensureConnection.mockRejectedValueOnce(
        new Error("Connection timeout")
      );

      const message: Message = {
        role: "user",
        type: "message",
        content: "hello"
      } as Message;

      await expect(store.getState().sendMessage(message)).rejects.toThrow("Connection timeout");

      expect(store.getState().error).toEqual(
        expect.stringContaining("Not connected to chat service")
      );
    });
  });

  describe("Message Content Utilities", () => {
    beforeEach(async () => {
      mockServer = new Server("ws://test/ws");
      mockGlobalWebSocketManager.isConnectionOpen.mockReturnValue(true);
      mockGlobalWebSocketManager.isConnected = true;

      await store.getState().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));

      await store.getState().createNewThread();
    }, 60000);

    afterEach(() => {
      if (mockServer) {mockServer.stop();}
      store.getState().disconnect();
      Object.keys(threadSubscriptions).forEach(key => delete threadSubscriptions[key]);
    });

    it("makeMessageContent handles different content types", async () => {
      const mockData = new Uint8Array([1, 2, 3, 4]);
      const threadId = store.getState().currentThreadId!;

      const imageUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "image_output",
        output_type: "image",
        value: { data: mockData },
        metadata: {}
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](imageUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      let messages = store.getState().messageCache[threadId];
      expect(messages[0].content).toEqual([
        {
          type: "image_url",
          image: { type: "image", uri: "", data: mockData }
        }
      ]);

      store.getState().resetMessages();

      const audioUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "audio_output",
        output_type: "audio",
        value: { data: mockData },
        metadata: {}
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](audioUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      messages = store.getState().messageCache[threadId];
      expect(messages[0].content).toEqual([
        {
          type: "audio",
          audio: { type: "audio", uri: "", data: mockData }
        }
      ]);

      store.getState().resetMessages();

      const videoUpdate: OutputUpdate = {
        type: "output_update",
        node_id: "test-node",
        node_name: "Test Node",
        output_name: "video_output",
        output_type: "video",
        value: { data: mockData },
        metadata: {}
      };

      if (threadSubscriptions[threadId]) {
        threadSubscriptions[threadId](videoUpdate);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      messages = store.getState().messageCache[threadId];
      expect(messages[0].content).toEqual([
        {
          type: "video",
          video: { type: "video", uri: "", data: mockData }
        }
      ]);
    });
  });

  describe("State Persistence", () => {
    it("does not write conversations to localStorage", () => {
      const options = store.persist.getOptions();
      const persisted = options.partialize!({
        ...store.getState(),
        threads: {
          "thread-1": {
            id: "thread-1",
            title: "secret",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z"
          }
        } as any,
        messageCache: { "thread-1": [] },
        workflowThreadId: { "wf-1": "thread-1" },
        threadWorkflowId: { "thread-1": "wf-1" },
        lastUsedThreadId: "thread-1"
      });

      expect(Object.keys(persisted).sort()).toEqual([
        "lastPermissionMode",
        "lastUsedThreadId",
        "permissionMode",
        "reasoningEffort",
        "selectedModel",
        "threadModel"
      ]);
      expect(JSON.stringify(persisted)).not.toContain("secret");
    });

    it("drops conversations from a version 1 payload", async () => {
      const options = store.persist.getOptions();
      const migrated = await options.migrate!(
        {
          threads: { "thread-1": { id: "thread-1", title: "old" } },
          workflowThreadId: { "wf-1": "thread-1" },
          threadWorkflowId: { "thread-1": "wf-1" },
          lastUsedThreadId: "thread-1",
          selectedModel: null,
          permissionMode: { "thread-1": "plan" },
          lastPermissionMode: "plan"
        },
        1
      );

      expect(migrated).not.toHaveProperty("threads");
      expect(migrated).not.toHaveProperty("workflowThreadId");
      expect(migrated).not.toHaveProperty("threadWorkflowId");
      expect(migrated.lastUsedThreadId).toBe("thread-1");
      expect(migrated.permissionMode).toEqual({ "thread-1": "plan" });
    });
  });
});
