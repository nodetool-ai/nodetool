/**
 * A chat turn reaches storage through the store port it is given, and a
 * store that leaves a method unset costs only the feature that needs it
 * (docs/plans/native-apps/sidecar.md, section 5). The daemon store has no
 * memories, skills or jobs yet, so a turn on such a store must complete
 * without them.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DaemonClientLike } from "@nodetool-ai/daemon-store/node";
import {
  Asset,
  initTestDb,
  Job,
  Memory,
  Message,
  Prediction,
  Project,
  Secret,
  Setting,
  Skill,
  Workflow
} from "@nodetool-ai/models";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { BaseProvider } from "@nodetool-ai/runtime";
import type {
  Message as ProviderMessage,
  ProcessingContextModelInterfaces,
  ProviderStreamItem
} from "@nodetool-ai/runtime";
import {
  createDaemonServerModelInterfaces,
  resolveSessionModelInterfaces,
  serverModelInterfaces,
  setActiveDaemonStoreClient
} from "../src/session/model-interfaces.js";
import { WebSocketClientSession } from "../src/websocket-client-session.js";
import { __buildAgentToolContextForTests } from "../src/mcp-agent-tools.js";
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

  afterEach(() => {
    setActiveDaemonStoreClient(null);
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

  it("exposes the T11 Drizzle skill, memory, setting, and secret-key methods on serverModelInterfaces()", async () => {
    const store = serverModelInterfaces();

    const createdSkill = await store.createSkill!({
      userId: "1",
      name: "drizzle-skill",
      description: "First",
      content: "Body 1"
    });
    expect((await store.getSkillByName!({ userId: "1", name: "drizzle-skill" }))?.id).toBe(
      createdSkill.id
    );
    const updatedSkill = await store.updateSkill!({
      userId: "1",
      id: createdSkill.id,
      description: "Second"
    });
    expect(updatedSkill?.description).toBe("Second");
    expect(await store.deleteSkill!({ userId: "1", id: createdSkill.id })).toBe(true);
    expect(await store.getSkillByName!({ userId: "1", name: "drizzle-skill" })).toBeNull();

    const createdMemory = await store.createMemory!({
      userId: "1",
      threadId: "t-mem",
      kind: "decision",
      title: "Palette",
      content: "Use warm amber highlights"
    });
    expect((await store.getMemory!({ userId: "1", id: createdMemory.id }))?.title).toBe(
      "Palette"
    );
    expect(
      (await store.listMemories!({ userId: "1", limit: 10, threadId: "t-mem", kind: "decision" }))
        .map((m) => m.id)
    ).toEqual([createdMemory.id]);
    expect(
      (await store.searchMemories!({ userId: "1", query: "amber", threadId: "t-mem" }))
        .map((m) => m.id)
    ).toEqual([createdMemory.id]);
    const updatedMemory = await store.updateMemory!({
      userId: "1",
      id: createdMemory.id,
      content: "Use cool cyan highlights"
    });
    expect(updatedMemory?.content).toBe("Use cool cyan highlights");
    expect(await store.deleteMemory!({ userId: "1", id: createdMemory.id })).toBe(true);
    expect(await store.getMemory!({ userId: "1", id: createdMemory.id })).toBeNull();

    await store.setSetting!({ userId: "1", key: "HF_ENDPOINT", value: "https://hf.example" });
    expect((await Setting.find("1", "HF_ENDPOINT"))?.value).toBe("https://hf.example");

    await Secret.upsertEncrypted({ userId: "1", key: "MY_API_KEY", encryptedValue: "enc" });
    expect(await store.listSecretKeys!({ userId: "1" })).toContain("MY_API_KEY");

    // W2P2-NEW5: archiveProject, restoreProject, and listGenerations on Drizzle serverModelInterfaces()
    const createdProj = await Project.insertNew({ user_id: "1", name: "Archive Me" });
    const archived = await store.archiveProject!({ userId: "1", id: createdProj!.id });
    expect(archived?.archivedAt).not.toBeNull();
    const restored = await store.restoreProject!({ userId: "1", id: createdProj!.id });
    expect(restored?.archivedAt).toBeNull();

    await Prediction.create({
      id: "gen-recovering-1",
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      node_id: "n1",
      capability: "image",
      status: "completed",
      lifecycle_owner: "durable",
      submission_status: "submitted",
      provider_status: "succeeded",
      output_status: "pending",
      attachment_status: "pending"
    });
    const recovering = await store.listGenerations!({
      userId: "1",
      status: "recovering"
    });
    expect(recovering.generations.map((g) => g.id)).toEqual(["gen-recovering-1"]);
    const completed = await store.listGenerations!({
      userId: "1",
      status: "completed"
    });
    expect(completed.generations).toHaveLength(0);

    // W2P2-NEW6: updateEntity persists and clears lora + palette on Drizzle Asset metadata
    const imgAsset = await Asset.create<Asset>({
      user_id: "1",
      name: "hero.png",
      content_type: "image/png"
    });
    await store.upsertEntity!({
      userId: "1",
      kind: "style",
      name: "Noir",
      descriptor: "high contrast shadows",
      imageAssetId: imgAsset.id,
      lora: { url: "https://example.com/noir.safetensors", scale: 0.7 },
      palette: [{ name: "Ink", hex: "#111111" }]
    });
    const loaded = await store.getEntity!({ userId: "1", id: imgAsset.id });
    expect(loaded?.lora).toEqual({
      url: "https://example.com/noir.safetensors",
      scale: 0.7
    });
    expect(loaded?.palette).toEqual([{ name: "Ink", hex: "#111111" }]);

    const updatedEnt = await store.updateEntity!({
      userId: "1",
      id: imgAsset.id,
      lora: null,
      palette: [{ name: "Amber", hex: "#ffaa00" }]
    });
    expect(updatedEnt?.lora).toBeNull();
    expect(updatedEnt?.palette).toEqual([{ name: "Amber", hex: "#ffaa00" }]);

    // Wave-3 T11 tail: updateAsset, JsScript CRUD, Application CRUD on Drizzle serverModelInterfaces()
    const renamedAsset = await store.updateAsset!({
      userId: "1",
      id: imgAsset.id,
      name: "hero-v2.png",
      metadata: { custom: true }
    });
    expect(renamedAsset?.name).toBe("hero-v2.png");
    expect((await Asset.find("1", imgAsset.id))?.name).toBe("hero-v2.png");

    const createdJs = await store.createJsScript!({
      userId: "1",
      name: "Drizzle Script",
      document: {
        ...emptyJsScriptDocument(),
        description: "Test",
        code: 'await output("x", 1);',
        outputs: [{ name: "x", type: "int" }]
      }
    });
    const jsId = String((createdJs as unknown as Record<string, unknown>)["id"]);
    const jsUpdatedAt = String(
      (createdJs as unknown as Record<string, unknown>)["updatedAt"]
    );
    expect(await store.getJsScript!({ userId: "1", id: jsId })).not.toBeNull();
    // W3-17: updateJsScript CAS update + stale conflict detection on Drizzle serverModelInterfaces()
    const updatedJs = await store.updateJsScript!({
      userId: "1",
      id: jsId,
      name: "Drizzle Script v2",
      baseUpdatedAt: jsUpdatedAt
    });
    expect((updatedJs as unknown as Record<string, unknown>)?.["name"]).toBe(
      "Drizzle Script v2"
    );
    const staleJs = await store.updateJsScript!({
      userId: "1",
      id: jsId,
      name: "Stale Name",
      baseUpdatedAt: "1999-01-01T00:00:00.000Z"
    });
    expect(staleJs).toBeNull();
    expect(
      (await store.listJsScripts!({ userId: "1", limit: 10 })).map(
        (r) => (r as unknown as Record<string, unknown>)["id"]
      )
    ).toContain(jsId);
    expect(await store.deleteJsScript!({ userId: "1", id: jsId })).toBe(true);
    expect(await store.getJsScript!({ userId: "1", id: jsId })).toBeNull();

    const createdApp = await store.createApplication!({
      userId: "1",
      name: "Drizzle App",
      description: "Test app",
      document: createEmptyDocument() as unknown as Record<string, unknown>
    });
    const appId = String((createdApp as unknown as Record<string, unknown>)["id"]);
    const appUpdatedAt = String(
      (createdApp as unknown as Record<string, unknown>)["updatedAt"]
    );
    expect(await store.getApplication!({ userId: "1", id: appId })).not.toBeNull();
    // W3-17: updateApplication CAS update + stale conflict detection on Drizzle serverModelInterfaces()
    const updatedApp = await store.updateApplication!({
      userId: "1",
      id: appId,
      name: "Drizzle App v2",
      baseUpdatedAt: appUpdatedAt
    });
    expect((updatedApp as unknown as Record<string, unknown>)?.["name"]).toBe(
      "Drizzle App v2"
    );
    const staleApp = await store.updateApplication!({
      userId: "1",
      id: appId,
      name: "Stale App",
      baseUpdatedAt: "1999-01-01T00:00:00.000Z"
    });
    expect(staleApp).toBeNull();
    expect(
      (await store.listApplications!({ userId: "1", limit: 10 })).map(
        (r) => (r as unknown as Record<string, unknown>)["id"]
      )
    ).toContain(appId);
    expect(await store.deleteApplication!({ userId: "1", id: appId })).toBe(true);
    expect(await store.getApplication!({ userId: "1", id: appId })).toBeNull();

    // W3-3 & W3-18: searchAssets, timeline versions, costs, trash, and error traces on Drizzle serverModelInterfaces()
    const searchedAssets = await store.searchAssets!({
      userId: "1",
      query: "hero-v2"
    });
    expect(searchedAssets.assets.map((a) => a.id)).toContain(imgAsset.id);

    const createdTl = await store.createTimelineSequence!({
      userId: "1",
      sequence: {
        projectId: "default",
        name: "Drizzle Timeline",
        fps: 30,
        width: 1920,
        height: 1080,
        durationMs: 0,
        tracks: [],
        clips: [],
        markers: []
      }
    });
    const tlId = String((createdTl as unknown as Record<string, unknown>)["id"]);
    const snap = await store.createTimelineVersion!({
      userId: "1",
      timelineId: tlId,
      name: "v1"
    });
    expect(snap?.version).toBe(1);
    expect(
      (await store.listTimelineVersions!({ userId: "1", timelineId: tlId })).map(
        (v) => v.version
      )
    ).toEqual([1]);
    expect(
      (await store.getTimelineVersion!({ userId: "1", timelineId: tlId, version: 1 }))
        ?.name
    ).toBe("v1");
    expect(
      await store.restoreTimelineVersion!({
        userId: "1",
        timelineId: tlId,
        version: 1
      })
    ).toMatchObject({ ok: true, undoVersion: 2 });
    expect(
      await store.deleteTimelineVersion!({
        userId: "1",
        timelineId: tlId,
        version: 1
      })
    ).toBe(true);

    const costs = await store.getCostSummary!({
      userId: "1",
      days: 7,
      executionsLimit: 10
    });
    expect(costs).toBeTruthy();
    expect(Array.isArray(await store.listDeletedDocuments!({ userId: "1" }))).toBe(
      true
    );
    expect(
      await store.restoreDeletedDocument!({
        userId: "1",
        kind: "workflow",
        documentId: "missing-id"
      })
    ).toEqual({ outcome: "not_found" });
    expect(Array.isArray(await store.listErrorTraces!({ userId: "1" }))).toBe(true);
    expect(
      Array.isArray(await store.summarizeErrorTraces!({ userId: "1" }))
    ).toBe(true);
    expect(await store.getErrorTrace!({ userId: "1", id: "missing" })).toEqual({
      ok: false,
      reason: "not_found"
    });

    // W3P2-7 & W3P4-5: createDaemonServerModelInterfaces must NOT inherit Drizzle-only DB
    // methods when daemon-store does not back them (zero silent Drizzle SQLite leaks).
    const daemonCalls: string[] = [];
    const textEncoder = new TextEncoder();
    const fakeDaemonForMcp: DaemonClientLike = {
      capabilities: new Set(),
      call: async (method, params) => {
        daemonCalls.push(method);
        if (method === "rows.get" && params?.["kind"] === "asset") {
          const row = {
            id: "daemon-asset-1",
            user_id: "1",
            project_id: "personal:1",
            name: "daemon-doc.md",
            content_type: "text/markdown",
            workspace_path: "daemon-doc.md",
            size: 12,
            metadata: null,
            created_at: "2026-01-01T00:00:00.000Z"
          };
          return {
            result: { row },
            payload: textEncoder.encode(JSON.stringify(row))
          };
        }
        return { result: {} };
      }
    };
    const daemonStoreBare = createDaemonServerModelInterfaces(
      fakeDaemonForMcp,
      "1"
    );
    const forbiddenDrizzleMethods = [
      "listTimelineVersions",
      "getTimelineVersion",
      "createTimelineVersion",
      "restoreTimelineVersion",
      "deleteTimelineVersion",
      "getCostSummary",
      "listDeletedDocuments",
      "restoreDeletedDocument",
      "listErrorTraces",
      "summarizeErrorTraces",
      "getErrorTrace"
    ] as const;
    for (const method of forbiddenDrizzleMethods) {
      expect(
        daemonStoreBare[method],
        `daemon server store must not inherit Drizzle '${method}'`
      ).toBeUndefined();
    }

    // W3P3-11 & W3P4-6: MCP tool context & capability runs use resolveSessionModelInterfaces(userId)
    // in daemon mode — preserving daemon-backed getAssetInfo (calling daemon rows.get, never Drizzle).
    setActiveDaemonStoreClient(fakeDaemonForMcp);
    const mcpContext = __buildAgentToolContextForTests("1");
    expect(mcpContext.hasModelInterface("listTimelineVersions")).toBe(false);
    expect(mcpContext.hasModelInterface("getCostSummary")).toBe(false);
    expect(mcpContext.hasModelInterface("getAssetInfo")).toBe(true);
    const assetInfo = await mcpContext.getAssetInfo("daemon-asset-1");
    expect(assetInfo).toMatchObject({
      id: "daemon-asset-1",
      name: "daemon-doc.md",
      content_type: "text/markdown"
    });
    expect(daemonCalls).toContain("rows.get");
    const mcpSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "..", "src", "mcp-agent-tools.ts"),
      "utf8"
    );
    expect(mcpSource).toContain("store: resolveSessionModelInterfaces(scope.userId)");
  });

  it("updates jobs via a single atomic owner-scoped conditional SQL UPDATE (W2-16)", async () => {
    const store = serverModelInterfaces();
    await store.createJob!({
      userId: "1",
      job: {
        id: "job-atomic-1",
        job_type: "workflow",
        workflow_id: "wf-1",
        status: "running"
      }
    });

    const findSpy = vi.spyOn(Job, "find");
    try {
      // Happy path: single conditional UPDATE without a preceding Job.find read.
      const updated = await store.updateJob!({
        userId: "1",
        id: "job-atomic-1",
        set: { status: "cancelled", finished_at: "2026-01-01T00:00:00Z" },
        unlessStatus: ["completed", "failed", "cancelled"]
      });
      expect(updated).toEqual({ ok: true });
      expect(findSpy).not.toHaveBeenCalled();

      // Refused update: already cancelled, so a late completion must conflict without overwriting.
      const conflict = await store.updateJob!({
        userId: "1",
        id: "job-atomic-1",
        set: {
          status: "completed",
          completed_at: "2026-01-01T00:00:05Z",
          cost: 0.42
        },
        unlessStatus: ["cancelled"]
      });
      expect(conflict).toEqual({ ok: false, error: "conflict" });
      const row = await Job.find("1", "job-atomic-1");
      expect(row?.status).toBe("cancelled");
      expect(row?.completed_at).toBeNull();
      expect(row?.cost).toBeNull();

      // Wrong owner or missing job returns not_found and leaves the row untouched.
      const wrongOwner = await store.updateJob!({
        userId: "2",
        id: "job-atomic-1",
        set: { status: "failed" }
      });
      expect(wrongOwner).toEqual({ ok: false, error: "not_found" });
      expect((await Job.find("1", "job-atomic-1"))?.status).toBe("cancelled");

      const missing = await store.updateJob!({
        userId: "1",
        id: "job-does-not-exist",
        set: { status: "completed" }
      });
      expect(missing).toEqual({ ok: false, error: "not_found" });
    } finally {
      findSpy.mockRestore();
    }
  });

  it("wires daemon-store into local WebSocket sessions with provider_session and agent_execution_id parity (W2-19)", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const storedMessages: Array<Record<string, unknown>> = [];
    const storedThreads = new Map<string, Record<string, unknown>>([
      [
        "t-daemon-turn",
        {
          id: "t-daemon-turn",
          user_id: "1",
          title: "Daemon Turn",
          created_at: "2026-06-01T00:00:00.000Z",
          updated_at: "2026-06-01T00:00:00.000Z"
        }
      ],
      [
        "t-daemon-parity",
        {
          id: "t-daemon-parity",
          user_id: "1",
          title: "Daemon Parity",
          created_at: "2026-06-01T00:00:00.000Z",
          updated_at: "2026-06-01T00:00:00.000Z"
        }
      ]
    ]);
    const daemonMethods: string[] = [];

    const storeMessageRow = (body: Record<string, unknown>): Record<string, unknown> => {
      const row: Record<string, unknown> = {
        id: typeof body.id === "string" ? body.id : `${(storedMessages.length + 1).toString(16).padStart(32, "0")}`,
        user_id: "1",
        thread_id: body.thread_id,
        role: body.role,
        name: body.name ?? null,
        content: body.content ?? null,
        tool_calls: body.tool_calls ?? null,
        tool_call_id: body.tool_call_id ?? null,
        input_files: body.input_files ?? null,
        output_files: body.output_files ?? null,
        provider: body.provider ?? null,
        model: body.model ?? null,
        cost: body.cost ?? null,
        workflow_id: body.workflow_id ?? null,
        graph: body.graph ?? null,
        tools: body.tools ?? null,
        collections: body.collections ?? null,
        agent_mode: body.agent_mode ?? null,
        help_mode: body.help_mode ?? null,
        agent_execution_id: body.agent_execution_id ?? null,
        execution_event_type: body.execution_event_type ?? null,
        workflow_target: body.workflow_target ?? null,
        media_generation: body.media_generation ?? null,
        provider_session: body.provider_session ?? null,
        turn_context: body.turn_context ?? null,
        created_at:
          typeof body.created_at === "string"
            ? body.created_at
            : "2026-06-01T00:00:00.000Z"
      };
      storedMessages.push(row);
      return row;
    };

    const fakeDaemonClient: DaemonClientLike = {
      capabilities: new Set(["store.generic.v1"]),
      call: async (method, params, payload) => {
        daemonMethods.push(method);
        const body =
          payload && payload.byteLength > 0
            ? (JSON.parse(decoder.decode(payload)) as Record<string, unknown>)
            : {};
        if (method === "rows.write") {
          const ops = Array.isArray(body.ops)
            ? (body.ops as Array<Record<string, unknown>>)
            : [];
          const results: Array<Record<string, unknown>> = [];
          for (const op of ops) {
            const values =
              typeof op.values === "object" && op.values !== null
                ? (op.values as Record<string, unknown>)
                : typeof op.row === "object" && op.row !== null
                  ? (op.row as Record<string, unknown>)
                  : null;
            if (op.put === "message" && values) {
              results.push(storeMessageRow(values));
            } else if (op.put === "thread" && values) {
              const id =
                typeof values.id === "string"
                  ? values.id
                  : `${(storedThreads.size + 1).toString(16).padStart(32, "0")}`;
              const row = {
                id,
                user_id: "1",
                title: values.title ?? "",
                created_at: "2026-06-01T00:00:00.000Z",
                updated_at: "2026-06-01T00:00:00.000Z"
              };
              storedThreads.set(id, row);
              results.push(row);
            }
          }
          return {
            result: { committed: true },
            payload: encoder.encode(JSON.stringify({ results }))
          };
        }
        if (method === "rows.list") {
          const kind = (params as Record<string, unknown> | undefined)?.kind;
          if (kind === "message") {
            return {
              result: { next: null },
              payload: encoder.encode(JSON.stringify({ rows: storedMessages }))
            };
          }
          return {
            result: { next: null },
            payload: encoder.encode(JSON.stringify({ rows: [] }))
          };
        }
        if (method === "rows.get") {
          const kind = (params as Record<string, unknown> | undefined)?.kind;
          const id = (params as Record<string, unknown> | undefined)?.id;
          if (kind === "message") {
            const found = storedMessages.find((m) => m.id === id) ?? null;
            return found
              ? { result: {}, payload: encoder.encode(JSON.stringify(found)) }
              : { result: {} };
          }
          if (kind === "thread" && typeof id === "string") {
            const found = storedThreads.get(id) ?? null;
            return found
              ? { result: {}, payload: encoder.encode(JSON.stringify(found)) }
              : { result: {} };
          }
          return { result: {} };
        }
        if (method === "secrets.list") {
          return { result: { names: [] } };
        }
        if (
          method === "messages.create" ||
          method === "threads.create" ||
          method.startsWith("settings.")
        ) {
          throw new Error(`Unexpected legacy v1 daemon RPC called: ${method}`);
        }
        if (method === "sql.query") {
          const sql = String((params as Record<string, unknown> | undefined)?.sql ?? "");
          const sqlParams = Array.isArray((params as Record<string, unknown> | undefined)?.params)
            ? ((params as Record<string, unknown>).params as unknown[])
            : [];
          if (sql.includes("FROM nodetool_messages")) {
            const msgId = sqlParams[0];
            const found = storedMessages.find((m) => m.id === msgId);
            return found
              ? { result: { columns: ["id", "thread_id"], rows: [[found.id, found.thread_id]] } }
              : { result: { columns: ["id", "thread_id"], rows: [] } };
          }
          return { result: { columns: [], rows: [] } };
        }
        if (method === "sql.tx.begin") {
          return { result: { txId: "tx-1" } };
        }
        if (method === "sql.tx.commit" || method === "sql.tx.rollback") {
          return { result: {} };
        }
        if (method === "sql.exec") {
          return { result: { changes: 1, lastInsertRowid: 1 } };
        }
        return { result: {} };
      }
    };

    setActiveDaemonStoreClient(fakeDaemonClient);

    // Local owner "1" WebSocketClientSession resolves the daemon-backed store automatically
    // and executes a real chat turn through daemon RPCs without touching Drizzle Message rows.
    const session = new WebSocketClientSession({
      userId: "1",
      resolveProvider: async () => new RecordingProvider()
    });
    await session.chat.handleChatMessage({
      thread_id: "t-daemon-turn",
      role: "user",
      content: "hello daemon chat",
      provider: "openai",
      model: "gpt-4o-mini"
    });
    expect(
      storedMessages.some((m) => m.thread_id === "t-daemon-turn" && m.role === "assistant" && m.content === "ok")
    ).toBe(true);
    const [drizzleTurnRows] = await Message.paginate("t-daemon-turn", { limit: 10 });
    expect(drizzleTurnRows).toHaveLength(0);

    const store = resolveSessionModelInterfaces("1");
    expect(store.isLocal).toBe(true);

    // Persisted-message parity: provider_session and agent_execution_id round-trip over daemon RPCs.
    const created = await store.createChatMessage!({
      userId: "1",
      message: {
        thread_id: "t-daemon-parity",
        role: "assistant",
        content: "Session reply",
        agent_execution_id: "exec-42",
        provider_session: {
          provider: "anthropic",
          session_id: "sess-abc-123"
        }
      }
    });
    expect(created.agent_execution_id).toBe("exec-42");
    expect(created.provider_session).toEqual({
      provider: "anthropic",
      session_id: "sess-abc-123"
    });
    expect(daemonMethods).toContain("rows.write");
    expect(daemonMethods).not.toContain("messages.create");

    const listed = await store.getMessages!({
      userId: "1",
      threadId: "t-daemon-parity"
    });
    const parityRow = listed.messages.find((m) => m.thread_id === "t-daemon-parity");
    expect(parityRow).toMatchObject({
      agent_execution_id: "exec-42",
      provider_session: {
        provider: "anthropic",
        session_id: "sess-abc-123"
      }
    });
    const [drizzleRows] = await Message.paginate("t-daemon-parity", { limit: 10 });
    expect(drizzleRows).toHaveLength(0);

    // Non-owner userId falls back to Drizzle store rather than the single-user daemon store.
    expect(resolveSessionModelInterfaces("2").isLocal).not.toBe(true);
  });

  it("keeps @nodetool-ai/models imports out of chat-turn, chat-history, and chat-compaction", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const sessionDir = resolve(here, "..", "src", "session");
    for (const file of ["chat-turn.ts", "chat-history.ts", "chat-compaction.ts"]) {
      const source = readFileSync(resolve(sessionDir, file), "utf8");
      expect(source, `${file} must not import @nodetool-ai/models`).not.toMatch(
        /from\s+["']@nodetool-ai\/models|import\(\s*["']@nodetool-ai\/models/
      );
    }
  });
});
