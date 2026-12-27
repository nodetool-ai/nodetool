import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Memory, Message, Project, Thread, initTestDb } from "@nodetool-ai/models";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import { messageResponse } from "@nodetool-ai/protocol/api-schemas/messages.js";
import { threadResponse } from "@nodetool-ai/protocol/api-schemas/threads.js";
import { ChatWriteRefusal, chat, toMessageRow } from "../src/chat-module.js";
import { listMessages } from "../src/reads/messages.js";
import { getThread, toThreadResponse } from "../src/reads/threads.js";

const client = createNodeClient(chat, {});
const caller = { userId: "u1" };
const other = { userId: "u2" };
const FULL_ID = "0123456789abcdef0123456789abcdef";

/** The module's error shape of a refused call: what a guest caller gets. */
async function refusal(call: Promise<unknown>): Promise<{ code?: string }> {
  const error = await call.catch((e: unknown) => e);
  if (error instanceof ServiceModuleError) return { code: error.code };
  const shape = chat.errorOf?.(error);
  if (shape?.code !== "NotGranted") expect(error).toBeInstanceOf(ChatWriteRefusal);
  return { code: shape?.code };
}

beforeEach(() => {
  initTestDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("chat module threads", () => {
  it("creates the row the server's threads.create stores", async () => {
    const created = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    expect(threadResponse.parse(created)).toEqual(created);
    const row = await Thread.find("u1", created.id);
    expect(row).not.toBeNull();
    expect(created).toEqual(toThreadResponse(row as Thread));
    expect(created).toMatchObject({
      user_id: "u1",
      project_id: "default",
      workflow_id: null,
      title: "",
      kind: "chat"
    });
    expect(created.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("applies the input defaults and keeps the workflow", async () => {
    const created = await client["threads.create"]({ title: "T", workflow_id: "w1" } as never, caller);
    expect(created).toMatchObject({ title: "T", workflow_id: "w1", project_id: "default", kind: "chat" });
  });

  it("refuses a project of another user and makes the caller's Personal project", async () => {
    const foreign = await Project.insertNew({ user_id: "u2", name: "Theirs" });
    const error = await refusal(
      client["threads.create"]({ project_id: foreign!.id, kind: "chat" }, caller)
    );
    expect(error.code).toBe("NotFound");
    const personal = await client["threads.create"]({ project_id: "personal:u1", kind: "chat" }, caller);
    expect(personal.project_id).toBe("personal:u1");
    expect(await Project.findOwned("u1", "personal:u1")).not.toBeNull();
  });

  it("renames a thread of the caller only", async () => {
    const created = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const renamed = await client["threads.update"]({ id: created.id, title: "Named" }, caller);
    expect(renamed.title).toBe("Named");
    expect((await getThread("u1", created.id))?.title).toBe("Named");
    expect((await refusal(client["threads.update"]({ id: created.id, title: "X" }, other))).code).toBe(
      "NotFound"
    );
    expect((await getThread("u1", created.id))?.title).toBe("Named");
    expect((await refusal(client["threads.update"]({ id: created.id, title: "" }, caller))).code).toBe(
      "Invalid"
    );
  });

  it("deletes a thread with its messages and its memories, and no other thread's", async () => {
    const gone = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const kept = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    await client["messages.create"]({ thread_id: gone.id, role: "user", content: "a" }, caller);
    await client["messages.create"]({ thread_id: gone.id, role: "assistant", content: "b" }, caller);
    const survivor = await client["messages.create"](
      { thread_id: kept.id, role: "user", content: "c" },
      caller
    );
    await Memory.create({ user_id: "u1", thread_id: gone.id, title: "m", content: "x" });
    await Memory.create({ user_id: "u1", thread_id: kept.id, title: "k", content: "y" });

    expect((await refusal(client["threads.delete"]({ id: gone.id }, other))).code).toBe("NotFound");
    expect((await Message.paginate(gone.id))[0]).toHaveLength(2);

    // A 12-character prefix names the thread, and the deletes take the full id.
    expect(await client["threads.delete"]({ id: gone.id.slice(0, 12) }, caller)).toEqual({ ok: true, id: gone.id, project_id: "personal:u1" });
    expect(await Thread.find("u1", gone.id)).toBeNull();
    expect((await Message.paginate(gone.id))[0]).toHaveLength(0);
    expect(await Memory.deleteByThread("u1", gone.id)).toBe(0);
    expect((await Message.paginate(kept.id))[0].map((m) => m.id)).toEqual([survivor.id]);
    expect(await Memory.deleteByThread("u1", kept.id)).toBe(1);
    expect((await refusal(client["threads.delete"]({ id: gone.id }, caller))).code).toBe("NotFound");
  });
});

describe("chat module messages", () => {
  it("stores the row the server's messages.create stores", async () => {
    const thread = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const calls = [{ id: "c1", name: "execute_code", args: { code: "1" }, result: null }];
    const created = await client["messages.create"](
      {
        thread_id: thread.id,
        role: "assistant",
        content: "hello",
        tool_calls: calls,
        provider: "openai",
        model: "gpt-5"
      },
      caller
    );
    // The row of the server's router, with the project of the thread for the change event.
    const { project_id: projectId, ...serverRow } = created;
    expect(projectId).toBe("personal:u1");
    expect(messageResponse.parse(created)).toEqual(serverRow);
    const row = await Message.find(created.id);
    expect(row).not.toBeNull();
    expect(serverRow).toEqual(toMessageRow(row as Message));
    expect(serverRow).toEqual({
      type: "message",
      id: created.id,
      user_id: "u1",
      thread_id: thread.id,
      role: "assistant",
      name: null,
      content: "hello",
      tool_calls: calls,
      tool_call_id: null,
      provider: "openai",
      model: "gpt-5",
      cost: null,
      workflow_id: null,
      agent_execution_id: null,
      execution_event_type: null,
      workflow_target: null,
      media_generation: null,
      created_at: row?.created_at,
      updated_at: row?.created_at
    });
    const page = await listMessages("u1", { thread_id: thread.id, limit: 100 });
    expect(page?.messages.map((m) => m.id)).toEqual([created.id]);
  });

  it("keeps a full unused client id and replaces any other", async () => {
    const thread = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const base = { thread_id: thread.id, role: "user", content: [{ type: "text", text: "hi" }] };
    const first = await client["messages.create"]({ ...base, id: FULL_ID }, caller);
    expect(first.id).toBe(FULL_ID);
    const second = await client["messages.create"]({ ...base, id: FULL_ID }, caller);
    expect(second.id).not.toBe(FULL_ID);
    const third = await client["messages.create"]({ ...base, id: "not-an-id" }, caller);
    expect(third.id).toMatch(/^[0-9a-f]{32}$/);
    expect((await Message.find(FULL_ID))?.content).toEqual(base.content);
  });

  it("refuses a thread of another user and a missing thread", async () => {
    const thread = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const input = { thread_id: thread.id, role: "user", content: "x" };
    expect((await refusal(client["messages.create"](input, other))).code).toBe("NotFound");
    expect(
      (await refusal(client["messages.create"]({ ...input, thread_id: FULL_ID }, caller))).code
    ).toBe("NotFound");
    expect((await Message.paginate(thread.id))[0]).toHaveLength(0);
    expect((await refusal(client["messages.create"]({ ...input, role: "" }, caller))).code).toBe(
      "Invalid"
    );
  });

  it("makes the thread of a first message only when no thread holds its id", async () => {
    const input = { thread_id: FULL_ID, role: "user", content: "x", ensure_thread: true };
    const first = await client["messages.create"](input, caller);
    expect(first.thread_id).toBe(FULL_ID);
    expect(await Thread.find("u1", FULL_ID)).toMatchObject({ title: "", project_id: "default", kind: "chat" });
    await client["messages.create"](input, caller);
    expect((await Message.paginate(FULL_ID))[0]).toHaveLength(2);
    // The id of another user's thread is refused, and the thread stays theirs.
    expect((await refusal(client["messages.create"](input, other))).code).toBe("NotFound");
    expect((await Thread.get<Thread>(FULL_ID))?.user_id).toBe("u1");
    expect(
      (await refusal(client["messages.create"]({ ...input, thread_id: "short" }, caller))).code
    ).toBe("NotFound");
  });

  it("makes a thread when the input names none", async () => {
    const created = await client["messages.create"]({ role: "user", content: "x", workflow_id: "w1" }, caller);
    const thread = await Thread.find("u1", created.thread_id);
    expect(thread).toMatchObject({ title: "New Thread", project_id: "default", workflow_id: "w1", kind: "chat" });
  });

  it("never overwrites another user's thread on ensure_thread race (TOCTOU)", async () => {
    // Simulate a foreign thread appearing after Thread.find("u1", FULL_ID) returns null
    // and before insertIfAbsent executes.
    const originalFind = Thread.find.bind(Thread);
    let injected = false;
    vi.spyOn(Thread, "find").mockImplementation(async (userId, threadId) => {
      const found = await originalFind(userId, threadId);
      if (!found && !injected && userId === "u1" && threadId === FULL_ID) {
        injected = true;
        await Thread.create({
          id: FULL_ID,
          user_id: "u2",
          project_id: "default",
          title: "Victim thread"
        });
      }
      return found;
    });

    await expect(
      refusal(
        client["messages.create"](
          { thread_id: FULL_ID, role: "user", content: "hijack", ensure_thread: true },
          caller
        )
      )
    ).resolves.toEqual({ code: "NotFound" });

    const victim = await Thread.getExact<Thread>(FULL_ID);
    expect(victim?.user_id).toBe("u2");
    expect(victim?.title).toBe("Victim thread");
    expect((await Message.paginate(FULL_ID))[0]).toHaveLength(0);
  });

  it("never overwrites another user's message id on createMessage collision or race", async () => {
    const u1Thread = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const u2Thread = await client["threads.create"]({ project_id: "default", kind: "chat" }, other);
    await client["messages.create"](
      { thread_id: u2Thread.id, id: FULL_ID, role: "user", content: "Victim message" },
      other
    );

    const created = await client["messages.create"](
      { thread_id: u1Thread.id, id: FULL_ID, role: "user", content: "Attacker message" },
      caller
    );
    expect(created.id).not.toBe(FULL_ID);
    const victim = await Message.find(FULL_ID);
    expect(victim?.user_id).toBe("u2");
    expect(victim?.thread_id).toBe(u2Thread.id);
    expect(victim?.content).toBe("Victim message");
  });
});

describe("chat module scope", () => {
  const limited = { projects: ["p1"] };
  const personal = { projects: ["personal:u1"] };

  it("refuses thread writes outside the scope and takes them inside it", async () => {
    const outside = client["threads.create"]({ project_id: "default", kind: "chat", scope: limited }, caller);
    expect((await refusal(outside)).code).toBe("NotGranted");
    const thread = await client["threads.create"]({ project_id: "default", kind: "chat", scope: personal }, caller);

    expect((await refusal(client["threads.update"]({ id: thread.id, title: "x", scope: limited }, caller))).code).toBe("NotGranted");
    expect((await refusal(client["threads.delete"]({ id: thread.id, scope: limited }, caller))).code).toBe("NotGranted");
    expect(await Thread.find("u1", thread.id)).not.toBeNull();
  });

  it("checks a message against the project of its thread and answers that project", async () => {
    const thread = await client["threads.create"]({ project_id: "default", kind: "chat" }, caller);
    const input = { thread_id: thread.id, role: "user", content: "hi" };
    expect((await refusal(client["messages.create"]({ ...input, scope: limited }, caller))).code).toBe("NotGranted");
    expect((await Message.paginate(thread.id))[0]).toHaveLength(0);
    // A message with no thread would make a loose thread, which is outside the scope.
    expect((await refusal(client["messages.create"]({ role: "user", content: "hi", scope: limited }, caller))).code).toBe("NotGranted");

    const stored = await client["messages.create"]({ ...input, scope: personal }, caller);
    expect(stored.project_id).toBe("personal:u1");
  });
});
