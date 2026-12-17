import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

// Mock @nodetool-ai/models — the router orchestrates Message static methods.
vi.mock("@nodetool-ai/models", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    Message: {
      ...actual.Message,
      find: vi.fn(),
      create: vi.fn(),
      paginate: vi.fn(),
      rewind: vi.fn(),
      versions: vi.fn(),
      switchVersion: vi.fn()
    },
    Thread: {
      ...actual.Thread,
      get: vi.fn(),
      find: vi.fn(),
      create: vi.fn()
    }
  };
});

// Mock resolveContentUrls so tests don't depend on asset URL resolution logic.
vi.mock("../src/resolve-media-urls.js", async (orig) => {
  const actual = await orig<typeof import("../src/resolve-media-urls.js")>();
  return {
    ...actual,
    // Identity by default — tests can override per-test.
    resolveContentUrls: vi.fn(
      (content: string | unknown[] | Record<string, unknown> | null) => content
    )
  };
});

import { Message, Thread } from "@nodetool-ai/models";

const createCaller = createCallerFactory(appRouter);

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: "user-1",
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

/**
 * Build a Message stub with the fields the router reads + mutates. Tests
 * cast this to `Message` via `as never` at the mock-return call site.
 */
function makeMessage(opts: {
  id?: string;
  user_id?: string;
  thread_id?: string;
  role?: string;
  name?: string | null;
  content?: string | unknown[] | Record<string, unknown> | null;
  tool_calls?: unknown[] | null;
  tool_call_id?: string | null;
  created_at?: string;
  updated_at?: string;
}) {
  return {
    id: opts.id ?? "msg-1",
    user_id: opts.user_id ?? "user-1",
    thread_id: opts.thread_id ?? "thread-1",
    role: opts.role ?? "user",
    name: opts.name ?? null,
    content: opts.content ?? "hello",
    tool_calls: opts.tool_calls ?? null,
    tool_call_id: opts.tool_call_id ?? null,
    created_at: opts.created_at ?? "2026-04-17T00:00:00Z",
    updated_at: opts.updated_at ?? "2026-04-17T00:00:00Z",
    delete: vi.fn().mockResolvedValue(undefined)
  };
}

describe("messages router", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── list ────────────────────────────────────────────────────────
  describe("list", () => {
    it("returns messages paginated by thread", async () => {
      const m1 = makeMessage({ id: "m1", content: "first" });
      const m2 = makeMessage({ id: "m2", content: "second" });
      (Message.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [m1, m2],
        "next-cursor"
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.messages.list({
        thread_id: "thread-1",
        limit: 50
      });
      expect(result.messages).toHaveLength(2);
      expect(result.messages[0]?.id).toBe("m1");
      expect(result.messages[0]?.type).toBe("message");
      expect(result.next).toBe("next-cursor");
      expect(Message.paginate).toHaveBeenCalledWith("thread-1", {
        limit: 50,
        startKey: undefined,
        reverse: undefined
      });
    });

    it("coerces empty cursor to null", async () => {
      (Message.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.messages.list({ thread_id: "t1" });
      expect(result.next).toBeNull();
    });

    it("forwards cursor + reverse options", async () => {
      (Message.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [],
        ""
      ]);

      const caller = createCaller(makeCtx());
      await caller.messages.list({
        thread_id: "t1",
        cursor: "c1",
        reverse: true
      });
      expect(Message.paginate).toHaveBeenCalledWith("t1", {
        limit: 100,
        startKey: "c1",
        reverse: true
      });
    });

    it("defaults limit to 100", async () => {
      (Message.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [],
        ""
      ]);

      const caller = createCaller(makeCtx());
      await caller.messages.list({ thread_id: "t1" });
      expect(Message.paginate).toHaveBeenCalledWith("t1", {
        limit: 100,
        startKey: undefined,
        reverse: undefined
      });
    });

    it("returns NOT_FOUND if any message belongs to another user", async () => {
      const mine = makeMessage({ id: "m1", user_id: "user-1" });
      const theirs = makeMessage({ id: "m2", user_id: "other-user" });
      (Message.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [mine, theirs],
        ""
      ]);

      const caller = createCaller(makeCtx());
      await expect(
        caller.messages.list({ thread_id: "t1" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("returns NOT_FOUND if the thread belongs to another user", async () => {
      vi.mocked(Thread.get).mockResolvedValue({ id: "t1", user_id: "other-user" } as never);

      const caller = createCaller(makeCtx());
      await expect(caller.messages.list({ thread_id: "t1" })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Message.paginate).not.toHaveBeenCalled();
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.messages.list({ thread_id: "t1" })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("get", () => {
    it("returns an owned message", async () => {
      const m1 = makeMessage({ id: "m1", content: "hello" });
      vi.mocked(Message.find).mockResolvedValue(m1 as never);
      const caller = createCaller(makeCtx());

      const result = await caller.messages.get({ id: "m1" });
      expect(Message.find).toHaveBeenCalledWith("m1");
      expect(result.id).toBe("m1");
      expect(result.content).toBe("hello");
    });

    it("returns NOT_FOUND when missing or owned by another user", async () => {
      vi.mocked(Message.find).mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(caller.messages.get({ id: "missing" })).rejects.toMatchObject({
        code: "NOT_FOUND"
      });

      vi.mocked(Message.find).mockResolvedValue(
        makeMessage({ id: "m2", user_id: "other-user" }) as never
      );
      await expect(caller.messages.get({ id: "m2" })).rejects.toMatchObject({
        code: "NOT_FOUND"
      });
    });
  });

  describe("create", () => {
    it("creates a message inside an owned thread", async () => {
      vi.mocked(Thread.find).mockResolvedValue({ id: "thread-1" } as never);
      const created = makeMessage({
        id: "m-new",
        thread_id: "thread-1",
        role: "user",
        content: "hello host"
      });
      vi.mocked(Message.create).mockResolvedValue(created as never);
      const caller = createCaller(makeCtx());

      const result = await caller.messages.create({
        thread_id: "thread-1",
        role: "user",
        content: "hello host"
      });
      expect(Thread.find).toHaveBeenCalledWith("user-1", "thread-1");
      expect(Message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          thread_id: "thread-1",
          role: "user",
          content: "hello host"
        })
      );
      expect(result.id).toBe("m-new");
    });

    it("refuses creating a message in an unowned or missing thread", async () => {
      vi.mocked(Thread.find).mockResolvedValue(null);
      const caller = createCaller(makeCtx());

      await expect(
        caller.messages.create({
          thread_id: "thread-x",
          role: "user",
          content: "nope"
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Message.create).not.toHaveBeenCalled();
    });
  });

  describe("rewind", () => {
    it("rewinds a thread the caller owns", async () => {
      vi.mocked(Thread.find).mockResolvedValue({ id: "thread-1" } as never);
      vi.mocked(Message.rewind).mockResolvedValue(["m2", "m3"]);
      const caller = createCaller(makeCtx());

      const result = await caller.messages.rewind({
        thread_id: "thread-1",
        message_id: "m2"
      });

      expect(Thread.find).toHaveBeenCalledWith("user-1", "thread-1");
      expect(Message.rewind).toHaveBeenCalledWith("thread-1", "m2");
      expect(result).toEqual({ deleted_ids: ["m2", "m3"] });
    });

    it("refuses another user's thread without touching it", async () => {
      vi.mocked(Thread.find).mockResolvedValue(null);
      const caller = createCaller(makeCtx());

      await expect(
        caller.messages.rewind({ thread_id: "thread-x", message_id: "m2" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Message.rewind).not.toHaveBeenCalled();
    });

    it("reports a message that is not in the thread", async () => {
      vi.mocked(Thread.find).mockResolvedValue({ id: "thread-1" } as never);
      vi.mocked(Message.rewind).mockResolvedValue(null);
      const caller = createCaller(makeCtx());

      await expect(
        caller.messages.rewind({ thread_id: "thread-1", message_id: "nope" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("versions", () => {
    it("lists the forks of a thread the caller owns", async () => {
      vi.mocked(Thread.find).mockResolvedValue({ id: "thread-1" } as never);
      const fork = {
        after: "",
        first_message_id: "m3",
        versions: ["branch-1", null],
        active: 1
      };
      vi.mocked(Message.versions).mockResolvedValue([fork]);
      const caller = createCaller(makeCtx());

      const result = await caller.messages.versions({ thread_id: "thread-1" });

      expect(Message.versions).toHaveBeenCalledWith("thread-1");
      expect(result).toEqual({ forks: [fork] });
    });

    it("refuses another user's thread", async () => {
      vi.mocked(Thread.find).mockResolvedValue(null);
      const caller = createCaller(makeCtx());

      await expect(
        caller.messages.versions({ thread_id: "thread-x" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Message.versions).not.toHaveBeenCalled();
    });
  });

  describe("switchVersion", () => {
    it("switches a version in a thread the caller owns", async () => {
      vi.mocked(Thread.find).mockResolvedValue({ id: "thread-1" } as never);
      vi.mocked(Message.switchVersion).mockResolvedValue(true);
      const caller = createCaller(makeCtx());

      const result = await caller.messages.switchVersion({
        thread_id: "thread-1",
        after: "m1",
        branch_id: "branch-1"
      });

      expect(Message.switchVersion).toHaveBeenCalledWith(
        "thread-1",
        "m1",
        "branch-1"
      );
      expect(result).toEqual({ ok: true });
    });

    it("refuses another user's thread without touching it", async () => {
      vi.mocked(Thread.find).mockResolvedValue(null);
      const caller = createCaller(makeCtx());

      await expect(
        caller.messages.switchVersion({
          thread_id: "thread-x",
          after: "",
          branch_id: "branch-1"
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Message.switchVersion).not.toHaveBeenCalled();
    });

    it("reports a version that is not at that fork", async () => {
      vi.mocked(Thread.find).mockResolvedValue({ id: "thread-1" } as never);
      vi.mocked(Message.switchVersion).mockResolvedValue(false);
      const caller = createCaller(makeCtx());

      await expect(
        caller.messages.switchVersion({
          thread_id: "thread-1",
          after: "",
          branch_id: "nope"
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });
});
