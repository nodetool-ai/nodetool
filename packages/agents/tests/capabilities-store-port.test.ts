/**
 * Store-port verification for migrated `packages/agents` capability modules (T11).
 *
 * Runs every migrated capability against a pure in-memory
 * `ProcessingContextModelInterfaces` (NO `initTestDb()`, NO SQLite), proving
 * they work identically on `daemon-store` (sidecar / local daemon) and Drizzle
 * (Postgres), never leak to Drizzle when an explicit `run.store` omits a
 * method, and keep `@nodetool-ai/models` out of fully migrated modules.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { Entity } from "@nodetool-ai/protocol";
import type {
  AssetRow,
  JobRow,
  MessageRow,
  ProjectRow,
  ThreadRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
import {
  generationRegistry,
  getDefaultModelInterfaces,
  setDefaultModelInterfaces,
  type ProcessingContext,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { UNGATED, createCapabilityRun } from "../src/capabilities/index.js";
import { resolveReadProjectId } from "../src/capabilities/project-scope.js";
import { cancelGenerationForUser } from "../src/generation-cancel.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(HERE, "..", "src");

type MemoryRecord = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["listMemories"]>>
>[number];
type SkillRecord = Awaited<
  ReturnType<NonNullable<ProcessingContextModelInterfaces["listSkills"]>>
>[number];

const USER = "u-port";
const THREAD = "t-port";

function makeInMemoryStore() {
  const settings = new Map<string, string>();
  const secrets = new Set<string>(["OPENAI_API_KEY", "CUSTOM_TOKEN"]);
  const assets = new Map<string, AssetRow>([
    [
      "asset-img-1",
      {
        id: "asset-img-1",
        user_id: USER,
        workflow_id: null,
        parent_id: null,
        name: "hero.png",
        content_type: "image/png",
        size: 128,
        metadata: null,
        sketch_document_id: null,
        created_at: "2026-01-01T00:00:00.000Z",
        duration: null,
        node_id: null,
        job_id: null,
        project_id: "proj-1"
      }
    ]
  ]);
  const threads: ThreadRow[] = [
    {
      id: THREAD,
      user_id: USER,
      project_id: "proj-1",
      workflow_id: null,
      title: "Daemon thread",
      kind: "chat",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
      etag: "etag-1"
    }
  ];
  const messages: MessageRow[] = [
    {
      type: "message",
      id: "msg-1",
      user_id: USER,
      thread_id: THREAD,
      role: "user",
      name: null,
      content: "hello from store port",
      tool_calls: null,
      tool_call_id: null,
      provider: null,
      model: null,
      cost: null,
      workflow_id: null,
      agent_execution_id: null,
      execution_event_type: null,
      workflow_target: null,
      media_generation: null,
      created_at: "2026-01-02T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z"
    }
  ];
  const skills = new Map<string, SkillRecord>();
  const memories = new Map<string, MemoryRecord>();
  const entities = new Map<string, Entity>();
  const jobs = new Map<string, JobRow>([
    [
      "job-1",
      {
        id: "job-1",
        user_id: USER,
        project_id: "proj-1",
        job_type: "workflow",
        status: "running",
        name: "Render",
        workflow_id: "wf-1",
        started_at: "2026-01-01T00:00:00.000Z",
        finished_at: null,
        error: null,
        cost: 0.25,
        outputs: { clip: "asset://asset-img-1.png" }
      }
    ]
  ]);
  const projects = new Map<string, ProjectRow>([
    [
      `personal:${USER}`,
      {
        id: `personal:${USER}`,
        name: "Personal",
        kind: "personal",
        isPersonal: true,
        threadId: null,
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z"
      }
    ],
    [
      "proj-1",
      {
        id: "proj-1",
        name: "Launch Film",
        kind: "video",
        isPersonal: false,
        threadId: THREAD,
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      }
    ]
  ]);
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;

  const store: ProcessingContextModelInterfaces = {
    isLocal: true,
    getSetting: async ({ key }) => settings.get(key) ?? null,
    setSetting: async ({ key, value }) => {
      settings.set(key, value);
    },
    listSecretKeys: async () => [...secrets],
    getAsset: async ({ userId, id }) => {
      const asset = assets.get(id);
      return asset && asset.user_id === userId ? asset : null;
    },
    listThreads: async ({ userId }) => ({
      rows: threads.filter((t) => t.user_id === userId),
      next: null
    }),
    getThread: async ({ userId, id }) =>
      threads.find((t) => t.user_id === userId && t.id === id) ?? null,
    getMessages: async ({ userId, threadId }) => ({
      messages: messages
        .filter((m) => m.user_id === userId && m.thread_id === threadId)
        .map((m) => ({ ...m })),
      next: null
    }),
    listMessages: async ({ userId, query }) => ({
      rows: messages.filter(
        (m) => m.user_id === userId && m.thread_id === query.thread_id
      ),
      next: null
    }),
    getMessage: async ({ userId, id }) =>
      messages.find((m) => m.user_id === userId && m.id === id) ?? null,
    listSkills: async () => [...skills.values()],
    getSkillByName: async ({ name }) =>
      [...skills.values()].find((s) => s.name === name) ?? null,
    createSkill: async ({ name, description, content }) => {
      const record: SkillRecord = {
        id: nextId("skill"),
        name,
        description,
        content,
        updated_at: "2026-01-02T00:00:00.000Z"
      };
      skills.set(record.id, record);
      return record;
    },
    updateSkill: async ({ id, name, description, content }) => {
      const existing = skills.get(id);
      if (!existing) return null;
      const updated: SkillRecord = {
        ...existing,
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(content !== undefined && { content }),
        updated_at: "2026-01-03T00:00:00.000Z"
      };
      skills.set(id, updated);
      return updated;
    },
    deleteSkill: async ({ id }) => skills.delete(id),
    listMemories: async ({ limit, threadId, kind }) =>
      [...memories.values()]
        .filter(
          (m) =>
            (threadId === undefined || m.thread_id === threadId) &&
            (kind === undefined || m.kind === kind)
        )
        .slice(0, limit),
    getMemory: async ({ id }) => memories.get(id) ?? null,
    createMemory: async ({ threadId, kind, title, content, resources }) => {
      const record: MemoryRecord = {
        id: nextId("mem"),
        thread_id: threadId ?? "",
        kind,
        title,
        content,
        resources: resources ?? null,
        created_at: "2026-01-02T00:00:00.000Z"
      };
      memories.set(record.id, record);
      return record;
    },
    updateMemory: async ({ id, kind, title, content, resources }) => {
      const existing = memories.get(id);
      if (!existing) return null;
      const updated: MemoryRecord = {
        ...existing,
        ...(kind !== undefined && { kind }),
        ...(title !== undefined && { title }),
        ...(content !== undefined && { content }),
        ...(resources !== undefined && { resources })
      };
      memories.set(id, updated);
      return updated;
    },
    deleteMemory: async ({ id }) => memories.delete(id),
    searchMemories: async ({ query, threadId, kind, limit }) => {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      return [...memories.values()]
        .filter(
          (m) =>
            (threadId === undefined || m.thread_id === threadId) &&
            (kind === undefined || m.kind === kind) &&
            terms.every(
              (term) =>
                m.title.toLowerCase().includes(term) ||
                m.content.toLowerCase().includes(term)
            )
        )
        .slice(0, limit ?? 50);
    },
    listEntities: async ({ projectId }) =>
      [...entities.values()].filter(
        (e) => projectId === undefined || e.project_id === projectId
      ),
    getEntity: async ({ id }) => entities.get(id) ?? null,
    upsertEntity: async ({
      projectId,
      kind,
      name,
      descriptor,
      imageAssetId,
      description,
      tags,
      voiceId,
      lora,
      palette
    }) => {
      const entity: Entity = {
        id: imageAssetId,
        asset_id: imageAssetId,
        project_id: projectId ?? "default",
        kind,
        name,
        descriptor,
        ...(description !== undefined && { description }),
        ...(tags !== undefined && { tags }),
        ...(voiceId !== undefined && voiceId !== null && { voice_id: voiceId }),
        ...(lora !== undefined && lora !== null && { lora }),
        ...(palette !== undefined && palette !== null && { palette })
      };
      const created = !entities.has(entity.id);
      entities.set(entity.id, entity);
      return { entity, created };
    },
    updateEntity: async ({
      id,
      projectId,
      kind,
      name,
      descriptor,
      imageAssetId,
      description,
      tags,
      voiceId,
      lora,
      palette
    }) => {
      const existing = entities.get(id);
      if (!existing) return null;
      const updated: Entity = {
        ...existing,
        ...(projectId !== undefined && { project_id: projectId }),
        ...(kind !== undefined && { kind }),
        ...(name !== undefined && { name }),
        ...(descriptor !== undefined && { descriptor }),
        ...(imageAssetId !== undefined && { asset_id: imageAssetId }),
        ...(description !== undefined && { description }),
        ...(tags !== undefined && { tags }),
        ...(voiceId !== undefined &&
          (voiceId === null ? { voice_id: undefined } : { voice_id: voiceId })),
        ...(lora !== undefined && (lora === null ? { lora: undefined } : { lora })),
        ...(palette !== undefined &&
          (palette === null ? { palette: undefined } : { palette }))
      };
      entities.set(id, updated);
      return updated;
    },
    deleteEntity: async ({ id }) => entities.delete(id),
    listJobs: async ({ userId }) => ({
      rows: [...jobs.values()].filter((j) => j.user_id === userId),
      next: null
    }),
    getHostJob: async ({ userId, id }) => {
      const job = jobs.get(id);
      return job && job.user_id === userId ? job : null;
    },
    updateJob: async ({ userId, id, set, unlessStatus }) => {
      const job = jobs.get(id);
      if (!job || job.user_id !== userId) {
        return { ok: false, error: "not_found" };
      }
      if (unlessStatus?.includes(job.status)) {
        return { ok: false, error: "conflict" };
      }
      jobs.set(id, {
        ...job,
        ...(set.status !== undefined && { status: set.status }),
        ...(set.finished_at !== undefined && { finished_at: set.finished_at }),
        ...(set.error !== undefined && { error: set.error })
      });
      return { ok: true };
    },
    ownsProject: async ({ projectId }) => projects.has(projectId),
    listProjects: async ({ query }) =>
      [...projects.values()]
        .filter((p) => (query?.archived ? p.archivedAt !== null : p.archivedAt === null))
        .slice(0, query?.limit ?? 50),
    getProject: async ({ id }) => projects.get(id) ?? null,
    createProject: async ({ input }) => {
      const created: ProjectRow = {
        id: nextId("proj"),
        name: input.name,
        kind: input.kind ?? "",
        isPersonal: false,
        threadId: null,
        archivedAt: null,
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      };
      projects.set(created.id, created);
      return created;
    },
    updateProject: async ({ id, patch }) => {
      const existing = projects.get(id);
      if (!existing) return null;
      const updated: ProjectRow = {
        ...existing,
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.kind !== undefined && { kind: patch.kind }),
        updatedAt: "2026-01-03T00:00:00.000Z"
      };
      projects.set(id, updated);
      return updated;
    }
  };

  return { store, jobs };
}

function runOnStore(store: ProcessingContextModelInterfaces) {
  return createCapabilityRun({
    context: { userId: USER, threadId: THREAD } as unknown as ProcessingContext,
    gate: UNGATED,
    store
  });
}

describe("agent capabilities on ProcessingContextModelInterfaces (no SQLite)", () => {
  it("runs threads capabilities purely on the store port", async () => {
    const { store } = makeInMemoryStore();
    const run = runOnStore(store);

    const listed = (await run.invoke("list_threads", {})) as {
      threads: Array<{ id: string; last_message?: { text: string } }>;
    };
    expect(listed.threads).toHaveLength(1);
    expect(listed.threads[0].last_message?.text).toBe("hello from store port");

    const thread = (await run.invoke("get_thread", {
      thread_id: THREAD
    })) as { messages: Array<{ id: string }> };
    expect(thread.messages.map((m) => m.id)).toEqual(["msg-1"]);

    const message = (await run.invoke("get_message", {
      message_id: "msg-1"
    })) as { text: string };
    expect(message.text).toBe("hello from store port");
  });

  it("runs skills CRUD purely on the store port", async () => {
    const { store } = makeInMemoryStore();
    const run = runOnStore(store);

    const created = (await run.invoke("create_skill", {
      name: "daemon-skill",
      description: "Works over daemon-store",
      content: "Step 1: use the port."
    })) as { success: boolean; name: string };
    expect(created.success).toBe(true);

    const loaded = (await run.invoke("load_skill", {
      name: "daemon-skill"
    })) as { success: boolean; instructions: string };
    expect(loaded.success).toBe(true);
    expect(loaded.instructions).toBe("Step 1: use the port.");

    const updated = (await run.invoke("update_skill", {
      name: "daemon-skill",
      description: "Updated description"
    })) as { success: boolean };
    expect(updated.success).toBe(true);

    const deleted = (await run.invoke("delete_skill", {
      name: "daemon-skill"
    })) as { success: boolean };
    expect(deleted.success).toBe(true);
  });

  it("runs memory CRUD + search + asset ref normalization purely on the store port", async () => {
    const { store } = makeInMemoryStore();
    const run = runOnStore(store);

    const saved = (await run.invoke("memory_save", {
      kind: "decision",
      title: "Hero frame",
      content: "Use hero.png for the opening beat",
      resources: [{ type: "asset", id: "asset-img-1" }]
    })) as {
      success: boolean;
      memory_id: string;
      resources: Array<{ uri?: string; label?: string }>;
    };
    expect(saved.success).toBe(true);
    expect(saved.resources[0]?.uri).toBe("asset://asset-img-1.png");
    expect(saved.resources[0]?.label).toBe("hero.png");

    const found = (await run.invoke("memory_get", {
      title: "Hero frame"
    })) as { success: boolean; memory: { memory_id: string } };
    expect(found.success).toBe(true);
    expect(found.memory.memory_id).toBe(saved.memory_id);

    const searched = (await run.invoke("memory_search", {
      query: "opening beat",
      kinds: ["decision", "fact"]
    })) as { success: boolean; count: number };
    expect(searched.success).toBe(true);
    expect(searched.count).toBe(1);

    const updated = (await run.invoke("memory_update", {
      memory_id: saved.memory_id,
      content: "Updated beat note"
    })) as { success: boolean };
    expect(updated.success).toBe(true);

    const deleted = (await run.invoke("memory_delete", {
      memory_id: saved.memory_id
    })) as { success: boolean };
    expect(deleted.success).toBe(true);
  });

  it("runs settings and list_secrets purely on the store port", async () => {
    const { store } = makeInMemoryStore();
    const run = runOnStore(store);

    const setRes = (await run.invoke("set_setting", {
      key: "HF_ENDPOINT",
      value: "https://mirror.example"
    })) as { ok: boolean };
    expect(setRes.ok).toBe(true);

    const getRes = (await run.invoke("get_setting", {
      key: "HF_ENDPOINT"
    })) as { value: string; source: string };
    expect(getRes.value).toBe("https://mirror.example");
    expect(getRes.source).toBe("user");

    const secretsRes = (await run.invoke("list_secrets", {})) as {
      secrets: Array<{ key: string; configured: boolean }>;
    };
    expect(
      secretsRes.secrets.find((s) => s.key === "CUSTOM_TOKEN")?.configured
    ).toBe(true);
  });

  it("runs entities, jobs, projects, project-scope, and generation-cancel purely on the store port", async () => {
    const { store } = makeInMemoryStore();
    const run = runOnStore(store);

    expect(await resolveReadProjectId(run, {})).toBe(`personal:${USER}`);

    const createdEntity = (await run.invoke("create_entity", {
      asset_id: "asset-img-1",
      kind: "character",
      name: "Ada",
      descriptor: "silver coat"
    })) as { entity_id: string };
    expect(createdEntity.entity_id).toBe("asset-img-1");

    const entities = (await run.invoke("list_entities", {})) as {
      entities: Array<{ id: string }>;
    };
    expect(entities.entities.map((e) => e.id)).toEqual(["asset-img-1"]);

    const updatedEntity = (await run.invoke("update_entity", {
      entity_id: "asset-img-1",
      name: "Ada Lovelace",
      descriptor: "silver coat and brass compass"
    })) as { entity: { name: string; descriptor: string } };
    expect(updatedEntity.entity.name).toBe("Ada Lovelace");
    expect(updatedEntity.entity.descriptor).toBe("silver coat and brass compass");

    const clearedEntityImage = (await run.invoke("update_entity", {
      entity_id: "asset-img-1",
      asset_id: null
    })) as { entity: { id: string; asset_id: string } };
    expect(clearedEntityImage.entity.asset_id).toBe("asset-img-1");

    const updatedWithLoraAndPalette = (await run.invoke("update_entity", {
      entity_id: "asset-img-1",
      lora: { url: "https://example.com/lora.safetensors", scale: 0.8 },
      palette: [{ name: "Cobalt", hex: "#0047ab" }]
    })) as {
      entity: {
        lora?: { url?: string; scale?: number };
        palette?: Array<{ name?: string; hex: string }>;
      };
    };
    expect(updatedWithLoraAndPalette.entity.lora).toEqual({
      url: "https://example.com/lora.safetensors",
      scale: 0.8
    });
    expect(updatedWithLoraAndPalette.entity.palette).toEqual([
      { name: "Cobalt", hex: "#0047ab" }
    ]);

    const clearedLora = (await run.invoke("update_entity", {
      entity_id: "asset-img-1",
      lora: null
    })) as { entity: { lora?: unknown } };
    expect(clearedLora.entity.lora).toBeUndefined();

    const deletedEntity = (await run.invoke("delete_entity", {
      entity_id: "asset-img-1"
    })) as { ok: boolean };
    expect(deletedEntity.ok).toBe(true);

    const jobsListed = (await run.invoke("list_jobs", {})) as {
      jobs: Array<{ id: string; output_names: string[] }>;
    };
    expect(jobsListed.jobs[0]).toMatchObject({
      id: "job-1",
      output_names: ["clip"]
    });

    const cancelled = (await run.invoke("cancel_job", {
      job_id: "job-1"
    })) as { status: string };
    expect(cancelled.status).toBe("cancelled");

    const createdProject = (await run.invoke("create_project", {
      name: "Sidecar Demo",
      kind: "video"
    })) as { project: { id: string; name: string } };
    expect(createdProject.project.name).toBe("Sidecar Demo");

    const updatedProject = (await run.invoke("update_project", {
      project_id: createdProject.project.id,
      name: "Sidecar Demo v2"
    })) as { project: { name: string } };
    expect(updatedProject.project.name).toBe("Sidecar Demo v2");

    // W2-5: archive, summarize, move_to_project never leak to global Drizzle on run.store
    const archiveUnsupported = (await run.invoke("update_project", {
      project_id: createdProject.project.id,
      archived: true
    })) as { error: string };
    expect(archiveUnsupported.error).toContain("not available on this store");

    const summarizeUnsupported = (await run.invoke("summarize_projects", {})) as {
      error: string;
    };
    expect(summarizeUnsupported.error).toContain("not available on this store");

    const moveUnsupported = (await run.invoke("move_to_project", {
      project_id: createdProject.project.id,
      type: "asset",
      id: "asset-img-1"
    })) as { error: string };
    expect(moveUnsupported.error).toContain("not available on this store");

    // W2-5: get_generation, await_generation, cancel_generation, list_generations route through run.store
    const reqCancel = vi.fn().mockResolvedValue({ ok: true });
    let genStatus = "running";
    const genStore: ProcessingContextModelInterfaces = {
      ...store,
      getGeneration: async ({ id }) =>
        id === "gen-1"
          ? {
              id: "gen-1",
              user_id: USER,
              provider: "fal_ai",
              model: "flux",
              node_id: "n1",
              capability: "image",
              workflow_id: null,
              project_id: null,
              document_id: null,
              surface: null,
              thread_id: THREAD,
              tool_call_id: null,
              request_id: null,
              job_id: null,
              metadata: null,
              parameters: { prompt: "aurora" },
              status: genStatus,
              error: null,
              asset_ids: ["asset-img-1"],
              provider_request_id: "req-1",
              idempotency_key: null,
              input_fingerprint: null,
              lifecycle_owner: "durable",
              submission_status: "submitted",
              provider_status: genStatus === "completed" ? "succeeded" : "running",
              output_status: genStatus === "completed" ? "ready" : "pending",
              attachment_status: "pending",
              accepted_at: null,
              lease_owner: null,
              lease_expires_at: null,
              lease_version: 0,
              next_check_at: null,
              cancel_requested_at: null,
              created_at: "2026-01-01T00:00:00.000Z",
              completed_at: null
            }
          : null,
      requestGenerationCancellation: reqCancel
    };
    const genRun = runOnStore(genStore);

    const gotGen = (await genRun.invoke("get_generation", {
      generation_id: "gen-1"
    })) as { generation_id: string; parameters: { prompt: string } };
    expect(gotGen.generation_id).toBe("gen-1");
    expect(gotGen.parameters.prompt).toBe("aurora");

    const cancelRes = (await genRun.invoke("cancel_generation", {
      generation_id: "gen-1"
    })) as { cancellation_requested: boolean };
    expect(cancelRes.cancellation_requested).toBe(true);
    expect(reqCancel).toHaveBeenCalledTimes(1);

    genStatus = "completed";
    const awaitedGen = (await genRun.invoke("await_generation", {
      generation_id: "gen-1",
      timeout_seconds: 5
    })) as { generation_id: string; status: string };
    expect(awaitedGen.generation_id).toBe("gen-1");
    expect(awaitedGen.status).toBe("completed");

    const listUnsupported = (await genRun.invoke("list_generations", {})) as {
      error: string;
    };
    expect(listUnsupported.error).toContain("not available on this store");

    // W2-5: listGenerations, archiveProject, restoreProject, and updateEntity(asset_id: null) work when store exposes them.
    const archiveSpy = vi.fn(async ({ id }: { userId: string; id: string }) => ({
      id,
      name: "Campaign Q3",
      kind: "campaign",
      isPersonal: false,
      threadId: null,
      archivedAt: "2026-01-04T00:00:00.000Z",
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-04T00:00:00.000Z"
    }));
    const restoreSpy = vi.fn(async ({ id }: { userId: string; id: string }) => ({
      id,
      name: "Campaign Q3",
      kind: "campaign",
      isPersonal: false,
      threadId: null,
      archivedAt: null,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-05T00:00:00.000Z"
    }));
    const fullRun = runOnStore({
      ...genStore,
      archiveProject: archiveSpy,
      restoreProject: restoreSpy,
      listGenerations: async () => {
        const row = await genStore.getGeneration!({ userId: USER, id: "gen-1" });
        return { generations: row ? [row] : [], next: null };
      }
    });

    const archived = (await fullRun.invoke("update_project", {
      project_id: createdProject.project.id,
      archived: true
    })) as { project: { archived_at?: string } };
    expect(archived.project.archived_at).toBe("2026-01-04T00:00:00.000Z");
    expect(archiveSpy).toHaveBeenCalledWith({ userId: USER, id: createdProject.project.id });

    const restored = (await fullRun.invoke("update_project", {
      project_id: createdProject.project.id,
      archived: false
    })) as { project: { archived_at?: string } };
    expect(restored.project.archived_at).toBeUndefined();
    expect(restoreSpy).toHaveBeenCalledWith({ userId: USER, id: createdProject.project.id });

    const listedGens = (await fullRun.invoke("list_generations", {
      provider: "fal_ai"
    })) as { generations: Array<{ generation_id: string }>; next: string | null };
    expect(listedGens.generations.map((g) => g.generation_id)).toEqual(["gen-1"]);
    expect(listedGens.next).toBeNull();

    const cancelOutcome = await cancelGenerationForUser("gen-1", USER, genStore);
    expect(cancelOutcome.status).toBe("cancellation_requested");
    expect(reqCancel).toHaveBeenCalledTimes(2);

    // W2-5: an isolated store returning null must NOT abort the process-wide generationRegistry.
    const liveController = new AbortController();
    generationRegistry.register("gen-isolated-other", {
      userId: USER,
      abort: () => liveController.abort()
    });
    try {
      const isolatedCancel = await cancelGenerationForUser(
        "gen-isolated-other",
        USER,
        genStore
      );
      expect(isolatedCancel).toEqual({ status: "not_running", durable: false });
      expect(liveController.signal.aborted).toBe(false);
    } finally {
      generationRegistry.settle("gen-isolated-other", { status: "completed" });
    }
  });

  it("runs T11 tail capabilities (assets, apps, js-scripts, scripts, workflows, ui, sketches, timelines, storyboards, model3d) against an in-memory store with zero SQLite", async () => {
    const { store: baseStore } = makeInMemoryStore();
    let seq = 0;
    const next = (p: string) => `${p}-${++seq}`;

    const assetsMap = new Map<string, AssetRow>([
      [
        "asset-1",
        {
          id: "asset-1",
          user_id: USER,
          workflow_id: null,
          parent_id: null,
          name: "hero.png",
          content_type: "image/png",
          size: 512,
          metadata: null,
          sketch_document_id: null,
          created_at: "2026-01-01T00:00:00.000Z",
          duration: null,
          node_id: null,
          job_id: null,
          project_id: `personal:${USER}`
        }
      ],
      [
        "asset-glb",
        {
          id: "asset-glb",
          user_id: USER,
          workflow_id: null,
          parent_id: null,
          name: "chair.glb",
          content_type: "model/gltf-binary",
          size: 1024,
          metadata: null,
          sketch_document_id: null,
          created_at: "2026-01-01T00:00:00.000Z",
          duration: null,
          node_id: null,
          job_id: null,
          project_id: `personal:${USER}`
        }
      ],
      [
        "asset-preset",
        {
          id: "asset-preset",
          user_id: USER,
          workflow_id: null,
          parent_id: null,
          name: "Shipped Style",
          content_type: "image/png",
          size: 100,
          metadata: { nodetool_entity: { kind: "style", system: true } },
          sketch_document_id: null,
          created_at: "2026-01-01T00:00:00.000Z",
          duration: null,
          node_id: null,
          job_id: null,
          project_id: `personal:${USER}`
        }
      ]
    ]);
    const apps = new Map<string, Record<string, unknown>>();
    const jsScripts = new Map<string, Record<string, unknown>>();
    const scripts = new Map<string, Record<string, unknown>>();
    const workflows = new Map<string, Record<string, unknown>>();
    const sketches = new Map<string, Record<string, unknown>>();
    const timelines = new Map<string, Record<string, unknown>>();
    const storyboards = new Map<string, Record<string, unknown>>();

    const tailStore: ProcessingContextModelInterfaces = {
      ...baseStore,
      getAsset: async ({ userId, id }) => {
        const a = assetsMap.get(id);
        return a && a.user_id === userId ? a : null;
      },
      listAssets: async ({ userId, query }) => {
        const rows = [...assetsMap.values()].filter(
          (a) =>
            a.user_id === userId &&
            (!query?.content_type ||
              a.content_type.startsWith(query.content_type))
        );
        return { rows, next: null };
      },
      updateAsset: async ({ userId, id, name, parentId, metadata }) => {
        const existing = assetsMap.get(id);
        if (!existing || existing.user_id !== userId) return null;
        const updated: AssetRow = {
          ...existing,
          ...(name !== undefined && { name }),
          ...(parentId !== undefined && { parent_id: parentId }),
          ...(metadata !== undefined && { metadata })
        };
        assetsMap.set(id, updated);
        return updated;
      },
      createApplication: async ({ userId, id, projectId, name, description, document }) => {
        const rec = {
          id: id ?? next("app"),
          user_id: userId,
          projectId: projectId ?? "default",
          name,
          description: description ?? "",
          document,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z"
        };
        apps.set(rec.id, rec);
        return rec as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getApplication"]>>>
        >;
      },
      getApplication: async ({ id }) =>
        (apps.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getApplication"]>>
        >,
      listApplications: async () =>
        [...apps.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listApplications"]>>
        >,
      updateApplication: async ({ id, name, description, document }) => {
        const existing = apps.get(id);
        if (!existing) return null;
        const updated = {
          ...existing,
          ...(name !== undefined && { name }),
          ...(description !== undefined && { description }),
          ...(document !== undefined && { document }),
          updatedAt: "2026-01-02T00:00:00.000Z"
        };
        apps.set(id, updated);
        return updated as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getApplication"]>>>
        >;
      },
      deleteApplication: async ({ id }) => apps.delete(id),
      createJsScript: async ({ userId, id, projectId, name, document }) => {
        const rec = {
          id: id ?? next("js"),
          user_id: userId,
          projectId: projectId ?? "default",
          name,
          document,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z"
        };
        jsScripts.set(rec.id, rec);
        return rec as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getJsScript"]>>>
        >;
      },
      getJsScript: async ({ id }) =>
        (jsScripts.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getJsScript"]>>
        >,
      listJsScripts: async () =>
        [...jsScripts.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listJsScripts"]>>
        >,
      updateJsScript: async ({ id, name, document }) => {
        const existing = jsScripts.get(id);
        if (!existing) return null;
        const updated = {
          ...existing,
          ...(name !== undefined && { name }),
          ...(document !== undefined && { document }),
          updatedAt: "2026-01-02T00:00:00.000Z"
        };
        jsScripts.set(id, updated);
        return updated as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getJsScript"]>>>
        >;
      },
      deleteJsScript: async ({ id }) => jsScripts.delete(id),
      createScript: async ({ userId, id, projectId, name, document }) => {
        const rec = {
          id: id ?? next("scr"),
          user_id: userId,
          projectId: projectId ?? "default",
          name: name ?? "Untitled",
          document,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z"
        };
        scripts.set(rec.id, rec);
        return rec as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getScript"]>>>
        >;
      },
      getScript: async ({ id }) =>
        (scripts.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getScript"]>>
        >,
      listScripts: async () =>
        [...scripts.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listScripts"]>>
        >,
      updateScript: async ({ id, name, document, timelineId, storyboardId }) => {
        const existing = scripts.get(id);
        if (!existing) return null;
        const updated = {
          ...existing,
          ...(name !== undefined && { name }),
          ...(document !== undefined && { document }),
          ...(timelineId !== undefined && { timelineId }),
          ...(storyboardId !== undefined && { storyboardId }),
          updatedAt: "2026-01-02T00:00:00.000Z"
        };
        scripts.set(id, updated);
        return updated as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getScript"]>>>
        >;
      },
      deleteScript: async ({ id }) => scripts.delete(id),
      createWorkflow: async ({ projectId, input }) => {
        const rec = {
          id: input.id ?? next("wf"),
          project_id: projectId ?? "default",
          access: input.access ?? "private",
          name: input.name,
          tool_name: null,
          description: input.description ?? "",
          tags: input.tags ?? [],
          thumbnail: null,
          thumbnail_url: null,
          graph: input.graph ?? { nodes: [], edges: [] },
          input_schema: null,
          output_schema: null,
          settings: null,
          package_name: null,
          path: null,
          run_mode: input.run_mode ?? "workflow",
          workspace_id: null,
          required_providers: null,
          required_models: null,
          html_app: null,
          app_doc: null,
          etag: "e1",
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z"
        };
        workflows.set(rec.id, rec);
        return rec as unknown as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["createWorkflow"]>>
        >;
      },
      getWorkflow: async ({ id }) =>
        (workflows.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getWorkflow"]>>
        >,
      listWorkflows: async () => ({
        rows: [...workflows.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listWorkflows"]>>
        >["rows"],
        next: null
      }),
      updateWorkflow: async ({ id, patch }) => {
        const existing = workflows.get(id);
        if (!existing) return null;
        const updated = {
          ...existing,
          ...(patch.name !== undefined && { name: patch.name }),
          ...(patch.graph !== undefined && { graph: patch.graph }),
          updated_at: "2026-01-02T00:00:00.000Z"
        };
        workflows.set(id, updated);
        return updated as unknown as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getWorkflow"]>>
        >;
      },
      deleteWorkflow: async ({ id }) => workflows.delete(id),
      createImageDocument: async ({ id, projectId, name, width, height, document }) => {
        const rec = {
          id: id ?? next("sk"),
          projectId: projectId ?? "default",
          name,
          width,
          height,
          document,
          updatedAt: "2026-01-01T00:00:00.000Z"
        };
        sketches.set(rec.id, rec);
        return rec as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getImageDocument"]>>>
        >;
      },
      getImageDocument: async ({ id }) =>
        (sketches.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getImageDocument"]>>
        >,
      listImageDocuments: async () =>
        [...sketches.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listImageDocuments"]>>
        >,
      deleteImageDocument: async ({ id }) => sketches.delete(id),
      createTimelineSequence: async ({ sequence }) => {
        const seqObj = sequence as Record<string, unknown>;
        const rec = {
          ...seqObj,
          id: typeof seqObj["id"] === "string" ? seqObj["id"] : next("tl"),
          updatedAt: "2026-01-01T00:00:00.000Z",
          revision: 1
        };
        timelines.set(rec.id, rec);
        return rec as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getTimelineSequence"]>>>
        >;
      },
      getTimelineSequence: async ({ id }) =>
        (timelines.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getTimelineSequence"]>>
        >,
      listTimelineSequences: async () =>
        [...timelines.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listTimelineSequences"]>>
        >,
      deleteTimelineSequence: async ({ id }) => timelines.delete(id),
      createStoryboard: async ({ id, projectId, name, document }) => {
        const rec = {
          id: id ?? next("sb"),
          projectId: projectId ?? "default",
          name: name ?? "Board",
          document,
          updatedAt: "2026-01-01T00:00:00.000Z",
          revision: 1
        };
        storyboards.set(rec.id, rec);
        return rec as unknown as NonNullable<
          Awaited<ReturnType<NonNullable<ProcessingContextModelInterfaces["getStoryboard"]>>>
        >;
      },
      getStoryboard: async ({ id }) =>
        (storyboards.get(id) ?? null) as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["getStoryboard"]>>
        >,
      listStoryboards: async () =>
        [...storyboards.values()] as Awaited<
          ReturnType<NonNullable<ProcessingContextModelInterfaces["listStoryboards"]>>
        >,
      deleteStoryboard: async ({ id }) => storyboards.delete(id)
    };

    const run = runOnStore(tailStore);

    // Assets + model3d
    const listedAssets = (await run.invoke("list_assets", {})) as {
      assets: Array<{ id: string }>;
    };
    expect(listedAssets.assets.map((a) => a.id)).toContain("asset-1");
    const updatedAsset = (await run.invoke("update_asset", {
      asset_id: "asset-1",
      name: "hero-renamed.png"
    })) as { name: string };
    expect(updatedAsset.name).toBe("hero-renamed.png");
    const presetRefusal = (await run.invoke("update_asset", {
      asset_id: "asset-preset",
      name: "hacked.png"
    })) as { error: string };
    expect(presetRefusal.error).toContain("cannot be changed");
    const glbs = (await run.invoke("list_model3ds", {})) as {
      models: Array<{ model_id: string }>;
    };
    expect(glbs.models.map((m) => m.model_id)).toEqual(["asset-glb"]);

    // Applications
    const createdApp = (await run.invoke("create_app", {
      name: "Port App"
    })) as { application_id: string };
    expect(createdApp.application_id).toBeTruthy();
    const listedApps = (await run.invoke("list_apps", {})) as {
      apps: Array<{ id: string }>;
    };
    expect(listedApps.apps.map((a) => a.id)).toEqual([createdApp.application_id]);
    const gotApp = (await run.invoke("get_app", {
      application_id: createdApp.application_id
    })) as { id: string; name: string };
    expect(gotApp.name).toBe("Port App");
    expect(
      await run.invoke("delete_app", {
        application_id: createdApp.application_id
      })
    ).toMatchObject({ deleted: true });

    // JS scripts (+ version history clean refusal on explicit store)
    const savedJs = (await run.invoke("save_js_script", {
      name: "Port Script",
      document: {
        ...emptyJsScriptDocument(),
        description: "Doubles a number",
        code: 'await output("out", Number(inputs.x) * 2);',
        inputs: [{ name: "x", type: "int" }],
        outputs: [{ name: "out", type: "int" }]
      }
    })) as { ok: boolean; id: string; error?: string };
    expect(savedJs.error).toBeUndefined();
    expect(savedJs.ok).toBe(true);
    const gotJs = (await run.invoke("get_js_script", {
      js_script_id: savedJs.id
    })) as { id: string; name: string };
    expect(gotJs.name).toBe("Port Script");
    const jsVersions = (await run.invoke("list_js_script_versions", {
      js_script_id: savedJs.id
    })) as { error: string };
    expect(jsVersions.error).toContain("not available on this store");
    expect(
      await run.invoke("delete_js_script", { script_id: savedJs.id })
    ).toMatchObject({ deleted: true });

    // Scripts
    const createdScript = (await run.invoke("create_script", {
      name: "Port VO"
    })) as { script_id: string };
    const editedScript = (await run.invoke("edit_script", {
      script_id: createdScript.script_id,
      ops: [{ op: "add_speaker", name: "Host" }]
    })) as { applied: number };
    expect(editedScript.applied).toBe(1);
    const listedScripts = (await run.invoke("list_scripts", {})) as {
      scripts: Array<{ id: string }>;
    };
    expect(listedScripts.scripts.map((s) => s.id)).toEqual([
      createdScript.script_id
    ]);
    expect(
      await run.invoke("delete_script", { script_id: createdScript.script_id })
    ).toMatchObject({ deleted: true });

    // Workflows + ui_get_graph headless fallback
    const createdWf = (await run.invoke("create_workflow", {
      name: "Port Flow",
      graph: { nodes: [], edges: [] }
    })) as { id: string };
    const listedWf = (await run.invoke("list_workflows", {})) as {
      workflows: Array<{ id: string }>;
    };
    expect(listedWf.workflows.map((w) => w.id)).toEqual([createdWf.id]);
    const uiGraph = (await run.invoke("ui_get_graph", {
      workflow_id: createdWf.id
    })) as { source: string };
    expect(uiGraph.source).toBe("server");
    expect(
      await run.invoke("delete_workflow", { workflow_id: createdWf.id })
    ).toMatchObject({ deleted: true });

    // Sketches, Timelines, Storyboards CRUD
    const createdSketch = (await run.invoke("create_sketch", {
      name: "Port Sketch"
    })) as { image_document_id: string };
    expect(
      (await run.invoke("list_sketches", {})) as { sketches: unknown[] }
    ).toMatchObject({ sketches: [{ id: createdSketch.image_document_id }] });
    expect(
      await run.invoke("delete_sketch", {
        image_document_id: createdSketch.image_document_id
      })
    ).toMatchObject({ deleted: true });

    const createdTl = (await run.invoke("create_timeline", {
      name: "Port Cut"
    })) as { timeline_id: string };
    expect(
      (await run.invoke("get_timeline", { timeline_id: createdTl.timeline_id })) as {
        timeline: { id: string };
      }
    ).toMatchObject({ timeline: { id: createdTl.timeline_id } });
    expect(
      await run.invoke("delete_timeline", { timeline_id: createdTl.timeline_id })
    ).toMatchObject({ deleted: true });

    const createdSb = (await run.invoke("create_storyboard", {
      name: "Port Board"
    })) as { storyboard_id: string };
    expect(
      (await run.invoke("get_storyboard", {
        storyboard_id: createdSb.storyboard_id
      })) as { id: string }
    ).toMatchObject({ id: createdSb.storyboard_id });
    expect(
      await run.invoke("delete_storyboard", {
        storyboard_id: createdSb.storyboard_id
      })
    ).toMatchObject({ deleted: true });

    // W3-3: asset_search / asset_list / list_images run via listAssets fallback when searchAssets is omitted (zero search-services/SQLite).
    const searchedViaList = (await run.invoke("asset_search", {
      query: "hero"
    })) as { success: boolean; assets: Array<{ asset_id: string; matched?: string }> };
    expect(searchedViaList.success).toBe(true);
    expect(searchedViaList.assets.map((a) => a.asset_id)).toEqual(["asset-1"]);
    expect(searchedViaList.assets[0]?.matched).toBe("name");

    const listedViaList = (await run.invoke("asset_list", {
      content_type: "image/"
    })) as { success: boolean; assets: Array<{ asset_id: string }> };
    expect(listedViaList.success).toBe(true);
    expect(listedViaList.assets.map((a) => a.asset_id)).toContain("asset-1");

    const listedImgs = (await run.invoke("list_images", {
      query: "hero"
    })) as { images: Array<{ image_id: string }> };
    expect(listedImgs.images.map((i) => i.image_id)).toEqual(["asset-1"]);

    // W3P2-8: listAssets fallback pages through cursor until exhausted and matches
    // advertised fields (description, prompt, content_type, metadata) with accurate total.
    const page1Asset: AssetRow = {
      id: "asset-p1-miss",
      user_id: USER,
      workflow_id: null,
      parent_id: null,
      name: "unrelated.png",
      content_type: "image/png",
      size: 64,
      metadata: null,
      sketch_document_id: null,
      created_at: "2026-01-01T00:00:00.000Z",
      duration: null,
      node_id: null,
      job_id: null,
      project_id: `personal:${USER}`
    };
    const page2DescAsset: AssetRow = {
      id: "asset-p2-desc",
      user_id: USER,
      workflow_id: null,
      parent_id: null,
      name: "clip-001.mp4",
      content_type: "video/mp4",
      size: 4096,
      metadata: { description: "Golden hour skyline over harbor" },
      sketch_document_id: null,
      created_at: "2026-01-02T00:00:00.000Z",
      duration: 5,
      node_id: null,
      job_id: null,
      project_id: `personal:${USER}`
    };
    const page2PromptAsset: AssetRow = {
      id: "asset-p2-prompt",
      user_id: USER,
      workflow_id: null,
      parent_id: null,
      name: "still-002.png",
      content_type: "image/png",
      size: 1024,
      metadata: { prompt: "harbor sunrise watercolor" },
      sketch_document_id: null,
      created_at: "2026-01-03T00:00:00.000Z",
      duration: null,
      node_id: null,
      job_id: null,
      project_id: `personal:${USER}`
    };
    const pagedRun = runOnStore({
      ...tailStore,
      listAssets: async ({ cursor }) => {
        if (!cursor) {
          return { rows: [page1Asset], next: "page-2" };
        }
        if (cursor === "page-2") {
          return { rows: [page2DescAsset, page2PromptAsset], next: null };
        }
        return { rows: [], next: null };
      }
    });
    const pagedSearch = (await pagedRun.invoke("asset_search", {
      query: "harbor",
      limit: 1
    })) as {
      success: boolean;
      count: number;
      total: number;
      assets: Array<{ asset_id: string; matched?: string }>;
    };
    expect(pagedSearch.success).toBe(true);
    expect(pagedSearch.total).toBe(2);
    expect(pagedSearch.count).toBe(1);
    expect(pagedSearch.assets).toEqual([
      expect.objectContaining({ asset_id: "asset-p2-desc", matched: "description" })
    ]);
    const pagedByContentType = (await pagedRun.invoke("asset_search", {
      query: "video/mp4"
    })) as {
      success: boolean;
      assets: Array<{ asset_id: string; matched?: string }>;
    };
    expect(pagedByContentType.assets).toEqual([
      expect.objectContaining({ asset_id: "asset-p2-desc", matched: "content_type" })
    ]);

    // W3P3-10: listAssets fallback explicitly reports truncated + warning when hitting
    // the page cap (or a repeated cursor) instead of presenting a partial total as complete.
    const cappedRun = runOnStore({
      ...tailStore,
      listAssets: async ({ cursor }) => {
        const pageNum = cursor ? Number(cursor.replace("p-", "")) : 0;
        return {
          rows: [
            {
              ...page2DescAsset,
              id: `asset-cap-${pageNum}`,
              name: `harbor-${pageNum}.png`,
              content_type: "image/png"
            }
          ],
          next: `p-${pageNum + 1}`
        };
      }
    });
    const cappedSearch = (await cappedRun.invoke("asset_search", {
      query: "harbor",
      limit: 5
    })) as {
      success: boolean;
      truncated?: boolean;
      warning?: string;
      total: number;
    };
    expect(cappedSearch.success).toBe(true);
    expect(cappedSearch.truncated).toBe(true);
    expect(cappedSearch.warning).toContain("50-page cap");
    expect(cappedSearch.warning).toContain("50 assets inspected");
    expect(cappedSearch.warning).toContain("incomplete");
    expect(cappedSearch.total).toBe(50);

    // W3P4-7: cursor cycle stops early and reports exact page count + raw inspected count
    // (including filtered-out rows) + cursor-cycle reason, not the 50-page cap.
    const cycleRun = runOnStore({
      ...tailStore,
      listAssets: async ({ cursor }) => {
        if (!cursor) {
          return {
            rows: [
              { ...page2DescAsset, id: "cyc-1", name: "harbor-a.png", content_type: "image/png" },
              { ...page2DescAsset, id: "cyc-other-proj", name: "other.png", project_id: "other-proj", content_type: "image/png" }
            ],
            next: "loop-cursor"
          };
        }
        return {
          rows: [
            { ...page2DescAsset, id: "cyc-2", name: "harbor-b.png", content_type: "image/png" }
          ],
          next: "loop-cursor"
        };
      }
    });
    const cycleSearch = (await cycleRun.invoke("asset_search", {
      query: "harbor",
      limit: 10
    })) as {
      success: boolean;
      truncated?: boolean;
      warning?: string;
      total: number;
    };
    expect(cycleSearch.success).toBe(true);
    expect(cycleSearch.truncated).toBe(true);
    expect(cycleSearch.total).toBe(2);
    expect(cycleSearch.warning).toContain("page 2");
    expect(cycleSearch.warning).toContain("3 assets inspected");
    expect(cycleSearch.warning).toContain('repeated cursor "loop-cursor"');
    expect(cycleSearch.warning).not.toContain("50-page cap");

    const cappedList = (await cappedRun.invoke("asset_list", {
      limit: 5
    })) as { success: boolean; truncated?: boolean; warning?: string };
    expect(cappedList.truncated).toBe(true);
    expect(cappedList.warning).toContain("incomplete");

    const cappedImages = (await cappedRun.invoke("list_images", {
      query: "harbor",
      limit: 5
    })) as { truncated?: boolean; warning?: string };
    expect(cappedImages.truncated).toBe(true);
    expect(cappedImages.warning).toContain("incomplete");

    // W3-3: timeline version tools refuse cleanly when explicit run.store omits them (no SQLite leak).
    expect(
      (await run.invoke("list_timeline_versions", {
        timeline_id: createdTl.timeline_id
      })) as { error: string }
    ).toMatchObject({ error: expect.stringContaining("not available on this store") });
    expect(
      (await run.invoke("create_timeline_version", {
        timeline_id: createdTl.timeline_id,
        name: "v1"
      })) as { error: string }
    ).toMatchObject({ error: expect.stringContaining("not available on this store") });
    expect(
      (await run.invoke("restore_timeline_version", {
        timeline_id: createdTl.timeline_id,
        version: 1
      })) as { error: string }
    ).toMatchObject({ error: expect.stringContaining("not available on this store") });

    // W3-3 & W3-18: when an explicit run.store implements searchAssets, timeline versions,
    // costs, trash, and error-trace methods, those capabilities succeed purely on the store port.
    const tlVersions = new Map<number, {
      id: string;
      version: number;
      name: string | null;
      saveType: string;
      createdAt: string;
      fps: number;
      width: number;
      height: number;
      durationMs: number;
      document: unknown;
    }>();
    const extendedRun = runOnStore({
      ...tailStore,
      searchAssets: async ({ query }) => ({
        assets: query === "hero" ? [assetsMap.get("asset-1")!] : [],
        total: query === "hero" ? 1 : 0,
        matchedFields: query === "hero" ? { "asset-1": "prompt" } : {}
      }),
      createTimelineVersion: async ({ name }) => {
        const version = tlVersions.size + 1;
        const row = {
          id: `tlv-${version}`,
          version,
          name: name ?? null,
          saveType: "manual",
          createdAt: "2026-01-02T00:00:00.000Z",
          fps: 30,
          width: 1920,
          height: 1080,
          durationMs: 0,
          document: { tracks: [], clips: [], markers: [] }
        };
        tlVersions.set(version, row);
        return row;
      },
      listTimelineVersions: async () => [...tlVersions.values()],
      getTimelineVersion: async ({ version }) => tlVersions.get(version) ?? null,
      restoreTimelineVersion: async ({ version }) => {
        if (!tlVersions.has(version)) return { ok: false, error: "missing" };
        return {
          ok: true,
          undoVersion: version + 1,
          updatedAt: "2026-01-03T00:00:00.000Z",
          revision: 2
        };
      },
      deleteTimelineVersion: async ({ version }) => tlVersions.delete(version),
      getCostSummary: async ({ days }) => ({
        days,
        total_cost: 1.25,
        recent_executions: []
      }),
      listDeletedDocuments: async () => [
        {
          kind: "workflow",
          documentId: "0123456789abcdef0123456789abcdef",
          projectId: "proj-1",
          name: "Old Flow",
          deletedAt: "2026-01-02T00:00:00.000Z",
          purgeAt: "2026-02-01T00:00:00.000Z"
        }
      ],
      restoreDeletedDocument: async () => ({ outcome: "restored" }),
      summarizeErrorTraces: async () => [
        { fingerprint: "fp-1", count: 2, latest_at: "2026-01-02T00:00:00.000Z" }
      ],
      listErrorTraces: async () => [
        {
          id: "tr-1",
          user_id: USER,
          fingerprint: "fp-1",
          source: "server",
          message: "boom",
          stack: "secret stack",
          created_at: "2026-01-02T00:00:00.000Z"
        }
      ],
      getErrorTrace: async ({ id }) =>
        id === "tr-1"
          ? {
              ok: true,
              trace: {
                id: "tr-1",
                user_id: USER,
                fingerprint: "fp-1",
                source: "server",
                message: "boom",
                stack: "at fn:1",
                created_at: "2026-01-02T00:00:00.000Z"
              }
            }
          : { ok: false, reason: "not_found" }
    });

    const searchedViaPort = (await extendedRun.invoke("asset_search", {
      query: "hero"
    })) as { success: boolean; assets: Array<{ asset_id: string; matched?: string }> };
    expect(searchedViaPort.assets[0]?.matched).toBe("prompt");

    const tlForVersions = (await extendedRun.invoke("create_timeline", {
      name: "Versioned Cut"
    })) as { timeline_id: string };
    const snap = (await extendedRun.invoke("create_timeline_version", {
      timeline_id: tlForVersions.timeline_id,
      name: "Checkpoint 1"
    })) as { ok: boolean; version: number };
    expect(snap).toMatchObject({ ok: true, version: 1 });
    expect(
      (await extendedRun.invoke("list_timeline_versions", {
        timeline_id: tlForVersions.timeline_id
      })) as { versions: unknown[] }
    ).toMatchObject({ versions: [{ version: 1, name: "Checkpoint 1" }] });
    expect(
      (await extendedRun.invoke("get_timeline_version", {
        timeline_id: tlForVersions.timeline_id,
        version: 1
      })) as { version: number; document: unknown }
    ).toMatchObject({ version: 1, document: { tracks: [], clips: [], markers: [] } });
    expect(
      (await extendedRun.invoke("restore_timeline_version", {
        timeline_id: tlForVersions.timeline_id,
        version: 1
      })) as { ok: boolean; restored_version: number; undo_version: number }
    ).toMatchObject({ ok: true, restored_version: 1, undo_version: 2 });
    expect(
      (await extendedRun.invoke("delete_timeline_version", {
        timeline_id: tlForVersions.timeline_id,
        version: 1
      })) as { ok: boolean; deleted_version: number }
    ).toMatchObject({ ok: true, deleted_version: 1 });

    expect(
      await extendedRun.invoke("get_cost_summary", { days: 7 })
    ).toMatchObject({ days: 7, total_cost: 1.25 });
    expect(
      await extendedRun.invoke("list_deleted_documents", {})
    ).toMatchObject({
      documents: [{ kind: "workflow", document_id: "0123456789abcdef0123456789abcdef" }]
    });
    expect(
      await extendedRun.invoke("restore_deleted_document", {
        kind: "workflow",
        document_id: "0123456789ab"
      })
    ).toMatchObject({
      restored: true,
      document_id: "0123456789abcdef0123456789abcdef"
    });
    expect(
      await extendedRun.invoke("list_error_traces", {})
    ).toMatchObject({ groups: [{ fingerprint: "fp-1", count: 2 }] });
    expect(
      await extendedRun.invoke("get_error_trace", { trace_id: "tr-1" })
    ).toMatchObject({ id: "tr-1", message: "boom" });

    // Unported surfaces cleanly refuse on explicit run.store when methods are omitted.
    expect(
      (await run.invoke("get_cost_summary", {})) as { error: string }
    ).toMatchObject({ error: expect.stringContaining("not available on this store") });
    expect(
      (await run.invoke("list_deleted_documents", {})) as { error: string }
    ).toMatchObject({ error: expect.stringContaining("not available on this store") });
    expect(
      (await run.invoke("list_error_traces", {})) as { error: string }
    ).toMatchObject({ error: expect.stringContaining("not available on this store") });
  });

  it("never falls back to Drizzle when an explicit run.store omits a method", async () => {
    const run = runOnStore({});
    const result = (await run.invoke("list_skills", {})) as {
      success: boolean;
      error: string;
    };
    expect(result.success).toBe(false);
    expect(result.error).toContain("listSkills");
  });

  it("never falls back to Drizzle when getDefaultModelInterfaces() is installed and omits an optional method (W3P3-11)", async () => {
    const prev = getDefaultModelInterfaces();
    setDefaultModelInterfaces({});
    try {
      const run = createCapabilityRun({
        context: { userId: USER, threadId: THREAD } as unknown as ProcessingContext,
        gate: UNGATED
      });
      const costRes = (await run.invoke("get_cost_summary", {})) as {
        error: string;
      };
      expect(costRes.error).toContain("not available on this store");

      const skillRes = (await run.invoke("list_skills", {})) as {
        success: boolean;
        error: string;
      };
      expect(skillRes.success).toBe(false);
      expect(skillRes.error).toContain("listSkills");
    } finally {
      setDefaultModelInterfaces(prev);
    }
  });

  it("keeps @nodetool-ai/models imports out of fully migrated capability modules", () => {
    const migrated = [
      "generation-cancel.ts",
      "capabilities/apps.ts",
      "capabilities/assets.ts",
      "capabilities/costs.ts",
      "capabilities/entities.ts",
      "capabilities/generate-batch.ts",
      "capabilities/generations.ts",
      "capabilities/memory.ts",
      "capabilities/model3d.ts",
      "capabilities/project-scope.ts",
      "capabilities/script-link.ts",
      "capabilities/search.ts",
      "capabilities/settings.ts",
      "capabilities/skills.ts",
      "capabilities/threads.ts",
      "capabilities/trash.ts",
      "capabilities/ui.ts",
      "tools/memory-tools.ts"
    ];
    for (const relPath of migrated) {
      const source = readFileSync(resolve(SRC_ROOT, relPath), "utf8");
      expect(source, `${relPath} must not import @nodetool-ai/models`).not.toMatch(
        /from\s+["']@nodetool-ai\/models|import\(\s*["']@nodetool-ai\/models/
      );
    }
    const assetsSource = readFileSync(
      resolve(SRC_ROOT, "capabilities/assets.ts"),
      "utf8"
    );
    expect(
      assetsSource,
      "capabilities/assets.ts must not import @nodetool-ai/search-services directly"
    ).not.toMatch(/@nodetool-ai\/search-services/);
  });
});
