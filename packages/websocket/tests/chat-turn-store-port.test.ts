/**
 * A chat turn reaches storage through the store port it is given, and a
 * store that leaves a method unset costs only the feature that needs it
 * (docs/plans/native-apps/sidecar.md, section 5). The daemon store has no
 * memories, skills or jobs yet, so a turn on such a store must complete
 * without them.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { initTestDb, Job, Memory, Message, Skill, Workflow } from "@nodetool-ai/models";
import { BaseProvider } from "@nodetool-ai/runtime";
import type {
  Message as ProviderMessage,
  ProcessingContextModelInterfaces,
  ProviderStreamItem
} from "@nodetool-ai/runtime";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";
import { makeChatTurnHarness } from "./chat-turn-test-harness.js";

/** Answers "ok" and keeps the text of every message it was sent. */
class RecordingProvider extends BaseProvider {
  readonly provider = "openai";
  readonly seen: string[] = [];

  async generateMessage(): Promise<ProviderMessage> {
    return { role: "assistant", content: "unused" };
  }

  async *generateMessages(args: {
    messages: ProviderMessage[];
  }): AsyncGenerator<ProviderStreamItem> {
    for (const message of args.messages) {
      this.seen.push(JSON.stringify(message.content));
    }
    yield { type: "chunk", content: "ok", done: true };
  }
}

/** The server's store without the methods that the daemon has no rows for. */
function storeWithoutMemoriesSkillsOrJobs(): ProcessingContextModelInterfaces {
  const {
    listMemories: _memories,
    listSkills: _skills,
    createJob: _createJob,
    updateJob: _updateJob,
    ...rest
  } = serverModelInterfaces();
  return rest;
}

async function seedMemoryAndSkill(threadId: string): Promise<void> {
  await Memory.create({
    user_id: "1",
    thread_id: threadId,
    kind: "preference",
    title: "Colour",
    content: "the user prefers teal"
  });
  await Skill.create({
    user_id: "1",
    name: "teal-painter",
    description: "Paints every surface teal",
    content: "Use teal."
  });
}

async function plainTurn(
  threadId: string,
  store?: ProcessingContextModelInterfaces
): Promise<{ seen: string; errors: number; replied: boolean }> {
  const provider = new RecordingProvider();
  const harness = makeChatTurnHarness({
    session: { resolveProvider: async () => provider },
    deps: store ? { store } : {}
  });
  await harness.handler.handleChatMessage({
    thread_id: threadId,
    role: "user",
    content: "paint the wall",
    provider: "openai",
    model: "gpt-4o-mini"
  });
  const [rows] = await Message.paginate(threadId, { limit: 100 });
  return {
    seen: provider.seen.join("\n"),
    errors: harness.session.messagesOfType("error").length,
    replied: rows.some((row) => row.role === "assistant" && row.content === "ok")
  };
}

describe("a chat turn on the store port", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("reads the memories and skills of the default store", async () => {
    await seedMemoryAndSkill("t-port-default");
    const turn = await plainTurn("t-port-default");
    expect(turn.errors).toBe(0);
    expect(turn.replied).toBe(true);
    expect(turn.seen).toContain("the user prefers teal");
    expect(turn.seen).toContain("teal-painter");
  });

  it("completes with no memory block and no user skills when the store keeps neither", async () => {
    await seedMemoryAndSkill("t-port-bare");
    const turn = await plainTurn("t-port-bare", storeWithoutMemoriesSkillsOrJobs());
    expect(turn.errors).toBe(0);
    expect(turn.replied).toBe(true);
    expect(turn.seen).not.toContain("the user prefers teal");
    expect(turn.seen).not.toContain("Durable notes you saved earlier");
    expect(turn.seen).not.toContain("teal-painter");
  });

  it("runs a workflow from chat with no job row when the store keeps no jobs", async () => {
    await Workflow.create({
      id: "wf-port",
      user_id: "1",
      name: "wf",
      graph: {
        nodes: [{ id: "n1", type: "test.Echo", data: { value: "hello" } }],
        edges: []
      },
      access: "private"
    });
    const harness = makeChatTurnHarness({
      session: {
        resolveExecutor: () => ({
          async process() {
            return { output: "hello" };
          }
        }),
        resolveProvider: async () => new RecordingProvider()
      },
      deps: { store: storeWithoutMemoriesSkillsOrJobs() }
    });
    await harness.handler.handleChatMessage({
      thread_id: "t-port-wf",
      content: "run it",
      workflow_target: "workflow",
      workflow_id: "wf-port",
      provider: "mock",
      model: "m"
    });
    expect(harness.session.messagesOfType("error")).toEqual([]);
    const updates = harness.session.messagesOfType("job_update");
    expect(updates.at(-1)?.status).toBe("completed");
    const jobId = harness.jobs.calls[0]?.jobId ?? "";
    expect(jobId).not.toBe("");
    expect(await Job.get(jobId)).toBeNull();
    const [rows] = await Message.paginate("t-port-wf", { limit: 100 });
    expect(rows.some((row) => row.role === "assistant")).toBe(true);
  });
});
