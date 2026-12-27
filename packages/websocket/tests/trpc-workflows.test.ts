import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

// The workspace package entry points at built output. Keep this focused source
// test independent of a full workspace build (which currently has unrelated
// sharp type errors in runtime).
vi.mock("@nodetool-ai/node-sdk", async (orig) => ({
  ...(await orig<typeof import("@nodetool-ai/node-sdk")>()),
  deriveWorkflowInterfaceV1: (
    await import("../../node-sdk/src/workflow-interface.js")
  ).deriveWorkflowInterfaceV1
}));

// ── Mock @nodetool-ai/models ────────────────────────────────────────────────────
// Reference sets live in the database this suite replaces with stubs. Their
// behavior is covered by tests/document-refs.test.ts.
vi.mock("../src/lib/document-refs.js", () => ({
  checkAttach: vi.fn().mockResolvedValue([]),
  findUnreadableFile: vi.fn().mockResolvedValue({ unreadable: null, toAdmit: [] }),
  fileNotReadableMessage: (file: string) => file,
  ensureCurrentSet: vi.fn().mockResolvedValue("current:"),
  publishSave: vi.fn().mockResolvedValue(undefined),
  ensureVersionSets: vi.fn().mockResolvedValue(undefined),
  readableSharedFiles: vi.fn().mockResolvedValue(new Set())
}));

vi.mock("@nodetool-ai/models", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/models")>();
  const workflowGet = vi.fn();
  const collaboratorFindFor = vi.fn();
  const collaboratorListFor = vi.fn(async () => []);
  const hasCollaborator = async (
    workflowId: string,
    userId: string,
    requiredRole?: "editor"
  ): Promise<boolean> => {
    const grant = (await collaboratorFindFor(workflowId, userId)) as
      | { role?: string }
      | null
      | undefined;
    if (grant) {
      return requiredRole ? grant.role === requiredRole : true;
    }
    const grants = (await collaboratorListFor(workflowId, userId)) as
      | Array<{ role?: string }>
      | undefined;
    if (!Array.isArray(grants) || grants.length === 0) return false;
    return requiredRole
      ? grants.some((entry) => entry.role === requiredRole)
      : true;
  };
  return {
    ...actual,
    // Collaborator names come from the user directory; these tests have none.
    getUserAccounts: vi.fn(async () => new Map()),
    Workflow: {
      ...actual.Workflow,
      get: workflowGet,
      getExact: vi.fn(async (id: string) => (await workflowGet(id)) ?? null),
      getForUser: vi.fn(async (userId: string, id: string) => {
        const wf = (await workflowGet(id)) as { user_id?: string } | null | undefined;
        return wf && wf.user_id === userId ? wf : null;
      }),
      getMany: vi.fn(),
      find: vi.fn(async (userId: string, id: string) => {
        const wf = (await workflowGet(id)) as
          | { id: string; user_id?: string; access?: string }
          | null
          | undefined;
        if (!wf) return null;
        if (wf.user_id === userId || wf.access === "public") return wf;
        return (await hasCollaborator(wf.id, userId)) ? wf : null;
      }),
      findForEdit: vi.fn(async (userId: string, id: string) => {
        const wf = (await workflowGet(id)) as
          | { id: string; user_id?: string }
          | null
          | undefined;
        if (!wf) return null;
        if (wf.user_id === userId) return wf;
        return (await hasCollaborator(wf.id, userId, "editor")) ? wf : null;
      }),
      paginate: vi.fn(),
      paginateSummaries: vi.fn(),
      getManyByIds: vi.fn(),
      paginatePublic: vi.fn(),
      insertNew: vi.fn(),
      updateFieldsIfUnchanged: vi.fn(),
      deleteOwned: vi.fn()
    },
    // Constructable so the autosave route's `new WorkflowVersion(...)` runs.
    WorkflowVersion: Object.assign(
      vi.fn(function (
        this: Record<string, unknown>,
        data: Record<string, unknown>
      ) {
        Object.assign(this, {
          id: "ver-new",
          created_at: null,
          ...data,
          save: vi.fn().mockResolvedValue(undefined)
        });
      }),
      {
        ...actual.WorkflowVersion,
        get: vi.fn(),
        create: vi.fn(),
        nextVersion: vi.fn(),
        listForWorkflow: vi.fn(),
        findByVersion: vi.fn(),
        pruneOldAutosaves: vi.fn()
      }
    ),
    WorkflowCollaborator: {
      ...actual.WorkflowCollaborator,
      findFor: collaboratorFindFor,
      grantedWorkflowIds: vi.fn(),
      listForWorkflow: vi.fn(),
      listForUser: vi.fn(),
      listFor: collaboratorListFor,
      findInvitation: vi.fn(),
      invite: vi.fn(),
      redeem: vi.fn(),
      setRole: vi.fn(),
      upsert: vi.fn(),
      remove: vi.fn(),
      removeAllForWorkflow: vi.fn()
    },
    WorkflowShare: {
      ...actual.WorkflowShare,
      get: vi.fn(),
      findByToken: vi.fn(),
      listForWorkflow: vi.fn(),
      ensure: vi.fn(),
      removeAllForWorkflow: vi.fn()
    }
  };
});

vi.mock("../src/storage-retention.js", () => ({
  getStorageRetentionSettings: vi.fn(async () => ({
    policy: {
      maxAutosavesPerWorkflow: 10,
      autosaveRetentionDays: 7,
      manualVersionRetentionDays: 90,
      terminalJobRetentionDays: 30,
      automaticCleanup: false
    },
    lastCleanupAt: null
  }))
}));

vi.mock("../src/lib/workflow-service.js", async (orig) => ({
  ...(await orig<typeof import("../src/lib/workflow-service.js")>()),
  syncTriggerRegistrations: vi.fn(async () => undefined)
}));

import {
  Workflow,
  WorkflowVersion,
  WorkflowCollaborator,
  WorkflowShare
} from "@nodetool-ai/models";
import { syncTriggerRegistrations } from "../src/lib/workflow-service.js";

// Permission flags are covered in permissions.test.ts. Here every flag is held.
vi.mock("../src/lib/permissions.js", () => ({
  requirePermission: async () => undefined,
  permissionsFor: async () => new Proxy({}, { get: () => true }),
  permissionRefusal: (flag: string) => flag,
  forgetPermissions: () => undefined
}));

const createCaller = createCallerFactory(appRouter);

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: "user-1",
    registry: {
      has: vi.fn().mockReturnValue(false),
      resolve: vi.fn(),
      getMetadata: vi.fn().mockReturnValue(null),
      resolveMetadata: vi.fn().mockReturnValue(undefined)
    } as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {
      hasNodeType: vi.fn().mockReturnValue(false),
      getNodeMetadata: vi.fn().mockReturnValue([]),
      ensureConnected: vi.fn().mockResolvedValue(undefined)
    } as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

function makeWorkflow(opts: {
  id?: string;
  user_id?: string;
  name?: string;
  access?: string;
  run_mode?: string | null;
  tags?: string[];
  graph?: { nodes: unknown[]; edges: unknown[] };
}) {
  const wf = {
    id: opts.id ?? "wf-1",
    user_id: opts.user_id ?? "user-1",
    name: opts.name ?? "Test Workflow",
    access: opts.access ?? "private",
    // Preserve explicit `null` for legacy rows while defaulting only when omitted.
    run_mode: opts.run_mode === undefined ? "workflow" : opts.run_mode,
    tool_name: null,
    package_name: null,
    path: null,
    tags: opts.tags ?? [],
    description: "Test description",
    thumbnail: null,
    thumbnail_url: null,
    graph: opts.graph ?? { nodes: [], edges: [] },
    settings: null,
    workspace_id: null,
    html_app: null,
    created_at: "2026-04-17T00:00:00Z",
    updated_at: "2026-04-17T00:00:00Z",
    getEtag: vi.fn().mockReturnValue("etag-123"),
    getGraph: vi.fn().mockReturnValue(opts.graph ?? { nodes: [], edges: [] }),
    save: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined)
  };
  return wf;
}

function makeVersion(opts: {
  id?: string;
  workflow_id?: string;
  user_id?: string;
  version?: number;
  graph?: unknown;
}) {
  return {
    id: opts.id ?? "ver-1",
    workflow_id: opts.workflow_id ?? "wf-1",
    user_id: opts.user_id ?? "user-1",
    name: null,
    description: null,
    graph: opts.graph ?? { nodes: [], edges: [] },
    version: opts.version ?? 1,
    save_type: "manual",
    autosave_metadata: null,
    created_at: "2026-04-17T00:00:00Z",
    save: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined)
  };
}

describe("workflows router", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (
      Workflow.updateFieldsIfUnchanged as ReturnType<typeof vi.fn>
    ).mockImplementation(
      async (
        id: string,
        _expectedUpdatedAt: string,
        fields: Record<string, unknown>
      ) => ({ ...makeWorkflow({ id }), ...fields })
    );
    (
      WorkflowCollaborator.findFor as ReturnType<typeof vi.fn>
    ).mockResolvedValue(null);
  });

  // ── list ──────────────────────────────────────────────────────────────────
  describe("list", () => {
    it("returns paginated workflows", async () => {
      const wf = makeWorkflow({ id: "wf-1" });
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [wf],
        "cursor-next"
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.list({ limit: 50 });
      expect(result.workflows).toHaveLength(1);
      expect(result.workflows[0]?.id).toBe("wf-1");
      expect(result.next).toBe("cursor-next");
    });

    it("coerces empty cursor to null", async () => {
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [],
        ""
      ]);
      const caller = createCaller(makeCtx());
      const result = await caller.workflows.list({});
      expect(result.next).toBeNull();
    });

    it("forwards the cursor to workflow pagination", async () => {
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [],
        ""
      ]);
      const caller = createCaller(makeCtx());

      await caller.workflows.list({ limit: 25, cursor: "wf-cursor" });

      expect(Workflow.paginate).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ limit: 25, startKey: "wf-cursor" })
      );
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(caller.workflows.list({})).rejects.toMatchObject({
        code: "UNAUTHORIZED"
      });
    });

    it("uses default run_mode filtering when no run_mode is passed", async () => {
      // The router passes runMode: undefined to Workflow.paginate; paginate itself
      // applies the default DB filter (run_mode IN ("workflow", null)) which excludes
      // embedded modes like "clip", "layer", and "image".
      const workflow = makeWorkflow({ id: "wf-default", run_mode: "workflow" });
      const legacy = makeWorkflow({ id: "wf-legacy", run_mode: null });
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [workflow, legacy],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.list({});
      expect(Workflow.paginate).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ runMode: undefined })
      );
      expect(result.workflows.map((w) => w.id)).toEqual([
        "wf-default",
        "wf-legacy"
      ]);
    });

    it("does not include embedded run_modes (clip/layer/image) in default listing", async () => {
      // When no run_mode filter is supplied, the router passes runMode: undefined to
      // paginate(), which then applies `run_mode IN ("workflow", null)` at the DB level.
      // This test verifies the router delegates filtering to paginate rather than doing
      // its own secondary filter.
      const standalone = makeWorkflow({
        id: "wf-standalone",
        run_mode: "workflow"
      });
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [standalone],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.list({});
      // Only the standalone workflow is returned (paginate filtered out clip/layer/image)
      expect(result.workflows.map((w) => w.id)).toEqual(["wf-standalone"]);
    });

    it("includes clip workflows when run_mode filter is set", async () => {
      const clip = makeWorkflow({ id: "wf-clip", run_mode: "clip" });
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [clip],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.list({ run_mode: "clip" });
      expect(result.workflows.map((w) => w.id)).toEqual(["wf-clip"]);
    });

    it("supports explicit run_mode filter for layer and image embedded workflows", async () => {
      const layer = makeWorkflow({ id: "wf-layer", run_mode: "layer" });
      const image = makeWorkflow({ id: "wf-image", run_mode: "image" });
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [layer],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const layerResult = await caller.workflows.list({ run_mode: "layer" });
      expect(layerResult.workflows.map((w) => w.id)).toEqual(["wf-layer"]);
      expect(Workflow.paginate).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ runMode: "layer" })
      );

      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [image],
        ""
      ]);
      const imageResult = await caller.workflows.list({ run_mode: "image" });
      expect(imageResult.workflows.map((w) => w.id)).toEqual(["wf-image"]);
    });

    it("filters to workflows with terminal media outputs when mediaOutput=true", async () => {
      const withOutput = makeWorkflow({
        id: "wf-out",
        graph: {
          nodes: [
            { id: "out-1", type: "nodetool.output.ImageOutput", data: {} }
          ],
          edges: []
        }
      });
      const withoutOutput = makeWorkflow({
        id: "wf-no-out",
        graph: {
          nodes: [{ id: "n1", type: "nodetool.input.TextInput", data: {} }],
          edges: []
        }
      });
      (Workflow.paginate as ReturnType<typeof vi.fn>).mockResolvedValue([
        [withOutput, withoutOutput],
        ""
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.list({ mediaOutput: true });
      expect(result.workflows.map((w) => w.id)).toEqual(["wf-out"]);
      expect(result.next).toBeNull();
    });
  });

  // ── get ───────────────────────────────────────────────────────────────────
  describe("get", () => {
    it("returns an owned workflow", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.get({ id: "wf-1" });
      expect(result.id).toBe("wf-1");
      expect(result.name).toBe("Test Workflow");
    });

    it("returns a public workflow even when user doesn't own it", async () => {
      const wf = makeWorkflow({
        id: "wf-pub",
        user_id: "other-user",
        access: "public"
      });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.get({ id: "wf-pub" });
      expect(result.id).toBe("wf-pub");
    });

    it("throws NOT_FOUND when workflow does not exist", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.get({ id: "missing" })
      ).rejects.toMatchObject({
        code: "NOT_FOUND"
      });
    });

    it("throws NOT_FOUND when user doesn't own private workflow", async () => {
      const wf = makeWorkflow({
        id: "wf-1",
        user_id: "other-user",
        access: "private"
      });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      await expect(caller.workflows.get({ id: "wf-1" })).rejects.toMatchObject({
        code: "NOT_FOUND"
      });
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(caller.workflows.get({ id: "wf-1" })).rejects.toMatchObject({
        code: "UNAUTHORIZED"
      });
    });
  });

  // ── create ────────────────────────────────────────────────────────────────
  describe("create", () => {
    it("creates a new workflow", async () => {
      const wf = makeWorkflow({ id: "wf-new" });
      (Workflow.insertNew as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.create({
        name: "New Workflow",
        access: "private",
        graph: { nodes: [], edges: [] }
      });
      expect(result.id).toBe("wf-new");
      expect(Workflow.insertNew).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: "user-1", name: "New Workflow" })
      );
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.workflows.create({
          name: "X",
          access: "private",
          graph: { nodes: [], edges: [] }
        })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  // ── update ────────────────────────────────────────────────────────────────
  describe("update", () => {
    it("updates an existing workflow", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.update({
        id: "wf-1",
        name: "Updated Name",
        access: "private",
        graph: { nodes: [], edges: [] }
      });
      expect(result.id).toBe("wf-1");
      expect(Workflow.updateFieldsIfUnchanged).toHaveBeenCalledWith(
        "wf-1",
        wf.updated_at,
        expect.objectContaining({ name: "Updated Name" }),
        undefined,
        expect.objectContaining({ saveType: "checkpoint" })
      );
    });

    it("rejects a stale workflow revision", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
      (
        Workflow.updateFieldsIfUnchanged as ReturnType<typeof vi.fn>
      ).mockResolvedValue(null);

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.update({
          id: "wf-1",
          name: "Stale update",
          access: "private",
          graph: { nodes: [], edges: [] },
          expected_updated_at: wf.updated_at
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("throws NOT_FOUND when user doesn't own the workflow", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "other-user" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.update({
          id: "wf-1",
          name: "Updated",
          access: "private",
          graph: { nodes: [], edges: [] }
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("upserts when workflow does not exist", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      const wf = makeWorkflow({ id: "wf-new" });
      (Workflow.insertNew as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.update({
        id: "wf-new",
        name: "New",
        access: "private",
        graph: { nodes: [], edges: [] }
      });
      expect(result.id).toBe("wf-new");
      expect(Workflow.insertNew).toHaveBeenCalled();
    });

    // The client relies on this: a first save of a never-persisted workflow
    // must omit expected_updated_at or the upsert is refused.
    it("throws NOT_FOUND instead of upserting when expected_updated_at is sent", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.update({
          id: "wf-new",
          name: "New",
          access: "private",
          graph: { nodes: [], edges: [] },
          expected_updated_at: new Date().toISOString()
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Workflow.insertNew).not.toHaveBeenCalled();
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.workflows.update({
          id: "wf-1",
          name: "X",
          access: "private",
          graph: { nodes: [], edges: [] }
        })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  // ── delete ────────────────────────────────────────────────────────────────
  describe("delete", () => {
    // The ownership test and the cascade over collaborator grants and share
    // links are `Workflow.deleteOwned`, shared with the sandbox's
    // `delete_workflow` capability and covered against a real database in
    // packages/models/tests/workflow.test.ts. What is this router's to get
    // right is passing the caller's own id and answering NOT_FOUND when the
    // model says the row was not the caller's to delete.
    it("deletes through the shared owner-scoped delete", async () => {
      (Workflow.deleteOwned as ReturnType<typeof vi.fn>).mockResolvedValue(
        true
      );

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.delete({ id: "wf-1" });
      expect(result).toEqual({ ok: true });
      expect(Workflow.deleteOwned).toHaveBeenCalledWith("user-1", "wf-1");
    });

    it("throws NOT_FOUND when the model refuses the delete", async () => {
      (Workflow.deleteOwned as ReturnType<typeof vi.fn>).mockResolvedValue(
        false
      );
      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.delete({ id: "missing" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.workflows.delete({ id: "wf-1" })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  // ── autosave ──────────────────────────────────────────────────────────────
  describe("autosave", () => {
    it("saves workflow and creates a version", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
      (
        WorkflowVersion.nextVersion as ReturnType<typeof vi.fn>
      ).mockResolvedValue(1);
      const ver = makeVersion({ id: "ver-1", workflow_id: "wf-1", version: 1 });
      (WorkflowVersion.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        ver
      );
      (
        WorkflowVersion.pruneOldAutosaves as ReturnType<typeof vi.fn>
      ).mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.autosave({
        id: "wf-1",
        graph: { nodes: [], edges: [] },
        force: true
      });

      expect(result.skipped).toBe(false);
      expect(result.message).toBe("Autosaved successfully");
      expect(Workflow.updateFieldsIfUnchanged).toHaveBeenCalledWith(
        "wf-1",
        wf.updated_at,
        {
          graph: { nodes: [], edges: [] },
          schema_version: 1,
          last_writer_instance: null
        },
        undefined,
        expect.objectContaining({ saveType: "checkpoint" })
      );
      expect(wf.save).not.toHaveBeenCalled();
    });

    it("applies a checkpoint's description and save_type to the version row only", async () => {
      const wf = makeWorkflow({ id: "wf-cp", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
      (
        WorkflowVersion.nextVersion as ReturnType<typeof vi.fn>
      ).mockResolvedValue(3);
      (
        WorkflowVersion.pruneOldAutosaves as ReturnType<typeof vi.fn>
      ).mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.autosave({
        id: "wf-cp",
        graph: { nodes: [], edges: [] },
        save_type: "checkpoint",
        description: "Before execution",
        force: true
      });

      expect(Workflow.updateFieldsIfUnchanged).toHaveBeenCalledWith(
        "wf-cp",
        wf.updated_at,
        {
          graph: { nodes: [], edges: [] },
          schema_version: 1,
          last_writer_instance: null
        },
        undefined,
        expect.objectContaining({ saveType: "checkpoint" })
      );
      expect(WorkflowVersion).toHaveBeenCalledWith(
        expect.objectContaining({
          workflow_id: "wf-cp",
          version: 3,
          save_type: "checkpoint",
          description: "Before execution"
        })
      );
      expect(result.version?.save_type).toBe("checkpoint");
      expect(result.etag).toBe("etag-123");
    });

    it("records a plain autosave version and keeps the workflow description", async () => {
      const wf = makeWorkflow({ id: "wf-as", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
      (
        WorkflowVersion.nextVersion as ReturnType<typeof vi.fn>
      ).mockResolvedValue(1);
      (
        WorkflowVersion.pruneOldAutosaves as ReturnType<typeof vi.fn>
      ).mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.autosave({
        id: "wf-as",
        graph: { nodes: [], edges: [] },
        force: true
      });

      expect(WorkflowVersion).toHaveBeenCalledWith(
        expect.objectContaining({
          save_type: "autosave",
          description: "Test description"
        })
      );
      expect(result.version?.save_type).toBe("autosave");
      expect(WorkflowVersion.pruneOldAutosaves).toHaveBeenCalledWith(
        "wf-as",
        expect.any(Number)
      );
    });

    it("rate-limits without force flag", async () => {
      const wf = makeWorkflow({ id: "wf-rl", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
      (
        WorkflowVersion.nextVersion as ReturnType<typeof vi.fn>
      ).mockResolvedValue(1);
      (WorkflowVersion.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeVersion({ id: "ver-1" })
      );
      (
        WorkflowVersion.pruneOldAutosaves as ReturnType<typeof vi.fn>
      ).mockResolvedValue(undefined);

      const caller = createCaller(makeCtx());
      // First save (force=true to set the timestamp)
      await caller.workflows.autosave({
        id: "wf-rl",
        graph: { nodes: [], edges: [] },
        force: true
      });
      // Second save immediately (no force) — should be rate-limited
      const result = await caller.workflows.autosave({
        id: "wf-rl",
        graph: { nodes: [], edges: [] }
      });
      expect(result.skipped).toBe(true);
    });

    it("rejects a stale autosave", async () => {
      const wf = makeWorkflow({ id: "wf-stale", user_id: "user-1" });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
      (
        Workflow.updateFieldsIfUnchanged as ReturnType<typeof vi.fn>
      ).mockResolvedValueOnce(null);

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.autosave({
          id: "wf-stale",
          graph: { nodes: [], edges: [] },
          force: true,
          expected_updated_at: "older-revision"
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("throws NOT_FOUND when workflow does not exist", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.autosave({
          id: "missing",
          graph: { nodes: [], edges: [] }
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.workflows.autosave({
          id: "wf-1",
          graph: { nodes: [], edges: [] }
        })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  // ── examples ──────────────────────────────────────────────────────────────
  describe("examples", () => {
    it("returns examples list (empty when no examplesDir configured)", async () => {
      const caller = createCaller(makeCtx());
      const result = await caller.workflows.examples({});
      expect(result).toHaveProperty("workflows");
      expect(Array.isArray(result.workflows)).toBe(true);
      expect(result.next).toBeNull();
    });

    it("says which models and keys each shipped example asks for", async () => {
      const examplesDir = new URL(
        "../../base-nodes/nodetool/examples/nodetool-base",
        import.meta.url
      ).pathname;
      const registry = {
        getMetadata: (nodeType: string) =>
          nodeType.startsWith("openai.")
            ? { required_settings: ["OPENAI_API_KEY"] }
            : undefined
      };
      const caller = createCaller(
        makeCtx({ apiOptions: { examplesDir, registry } as never })
      );
      const result = await caller.workflows.examples({});
      const needsOf = (name: string): unknown =>
        (
          result.workflows as Array<{ name: string; needs?: unknown }>
        ).find((workflow) => workflow.name === name)?.needs;
      expect(result.workflows).toContainEqual(expect.objectContaining({
        name: "Comfy Z-Image Turbo",
        run_mode: "comfy",
        needs: { modelKinds: [], requiredSettings: ["COMFY_API_KEY"] }
      }));
      expect(needsOf("Trim a Clip")).toEqual({
        modelKinds: [],
        requiredSettings: []
      });
      expect(needsOf("A Poster in Portrait")).toEqual({
        modelKinds: ["image_model"],
        requiredSettings: []
      });
      expect(needsOf("Brand a UGC Product Video")).toEqual({
        modelKinds: [],
        requiredSettings: ["OPENAI_API_KEY"]
      });
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(caller.workflows.examples({})).rejects.toMatchObject({
        code: "UNAUTHORIZED"
      });
    });
  });

  // ── public ────────────────────────────────────────────────────────────────
  describe("public", () => {
    describe("list", () => {
      it("returns public workflows without auth", async () => {
        const wf = makeWorkflow({ id: "wf-pub", access: "public" });
        (Workflow.paginatePublic as ReturnType<typeof vi.fn>).mockResolvedValue(
          [[wf], ""]
        );

        const caller = createCaller(makeCtx({ userId: null }));
        const result = await caller.workflows.public.list({ limit: 10 });
        expect(result.workflows).toHaveLength(1);
        expect(result.next).toBeNull();
      });
    });

    describe("get", () => {
      it("returns a public workflow without auth", async () => {
        const wf = makeWorkflow({
          id: "wf-pub",
          access: "public",
          user_id: "some-user"
        });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

        const caller = createCaller(makeCtx({ userId: null }));
        const result = await caller.workflows.public.get({ id: "wf-pub" });
        expect(result.id).toBe("wf-pub");
      });

      it("throws NOT_FOUND for private workflow", async () => {
        const wf = makeWorkflow({
          id: "wf-priv",
          access: "private",
          user_id: "some-user"
        });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

        const caller = createCaller(makeCtx({ userId: null }));
        await expect(
          caller.workflows.public.get({ id: "wf-priv" })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });
    });
  });

  describe("terminalOutputs", () => {
    it("returns only terminal media-output nodes", async () => {
      const wf = makeWorkflow({
        id: "wf-1",
        user_id: "user-1",
        graph: {
          nodes: [
            {
              id: "img-out",
              type: "nodetool.output.ImageOutput",
              data: { name: "Image" }
            },
            {
              id: "video-out",
              type: "nodetool.output.VideoOutput",
              data: { name: "Video" }
            },
            { id: "downstream", type: "nodetool.misc.PassThrough", data: {} }
          ],
          edges: [
            {
              source: "video-out",
              target: "downstream",
              sourceHandle: "output",
              targetHandle: "input"
            }
          ]
        }
      });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.terminalOutputs({ id: "wf-1" });
      expect(result.outputs.map((output) => output.id)).toEqual(["img-out"]);
    });

    // Regression (#13): a client-controlled node type equal to an inherited
    // Object.prototype key ("toString", "constructor", …) must NOT be treated
    // as a terminal media-output node. The `in` operator matched prototype
    // keys; Object.hasOwn does not.
    it("does not classify Object.prototype-keyed node types as media outputs", async () => {
      const wf = makeWorkflow({
        id: "wf-proto",
        user_id: "user-1",
        graph: {
          nodes: [
            { id: "evil-1", type: "toString", data: {} },
            { id: "evil-2", type: "constructor", data: {} },
            { id: "evil-3", type: "hasOwnProperty", data: {} }
          ],
          edges: []
        }
      });
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.terminalOutputs({ id: "wf-proto" });
      expect(result.outputs).toEqual([]);
    });
  });

  describe("exportScript", () => {
    const savedGraph = {
      nodes: [
        { id: "s", type: "nodetool.constant.String", data: { value: "saved" } },
        { id: "o", type: "nodetool.output.Output", data: { name: "result" } }
      ],
      edges: [
        { source: "s", sourceHandle: "output", target: "o", targetHandle: "value" }
      ]
    };

    it("converts the saved graph to a Node.js script named after the workflow", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeWorkflow({ name: "My Flow", graph: savedGraph })
      );
      const caller = createCaller(makeCtx());
      const result = await caller.workflows.exportScript({
        id: "wf-1",
        target: "node"
      });
      expect(result.filename).toBe("My_Flow.mjs");
      expect(result.code).toContain('"saved"');
      expect(result.code).toContain('from "@nodetool-ai/dsl/flow"');
      expect(result.outputs).toEqual([{ name: "result", type: "any" }]);
      expect(result.unsupported).toEqual([]);
    });

    it("converts the editor's graph when one is sent", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeWorkflow({ graph: savedGraph })
      );
      const caller = createCaller(makeCtx());
      const result = await caller.workflows.exportScript({
        id: "wf-1",
        target: "sandbox",
        graph: {
          nodes: [
            { id: "s", type: "nodetool.constant.String", data: { value: "unsaved" } }
          ],
          edges: []
        }
      });
      expect(result.filename).toBe("Test_Workflow.js");
      expect(result.code).toContain('"unsaved"');
      expect(result.code).not.toContain('"saved"');
    });

    it("refuses another user's private workflow", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeWorkflow({ user_id: "someone-else", graph: savedGraph })
      );
      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.exportScript({ id: "wf-1", target: "node" })
      ).rejects.toThrow(/not found/i);
    });

    it("reports a graph a script cannot express as invalid input", async () => {
      (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeWorkflow({
          graph: {
            nodes: [
              { id: "a", type: "nodetool.text.Concat", data: {} },
              { id: "b", type: "nodetool.text.Concat", data: {} }
            ],
            edges: [
              { source: "a", sourceHandle: "output", target: "b", targetHandle: "a" },
              { source: "b", sourceHandle: "output", target: "a", targetHandle: "a" }
            ]
          }
        })
      );
      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.exportScript({ id: "wf-1", target: "node" })
      ).rejects.toThrow(/cycle/);
    });
  });

  // ── versions ──────────────────────────────────────────────────────────────
  describe("versions", () => {
    describe("list", () => {
      it("returns versions for an owned workflow", async () => {
        const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
        const ver = makeVersion({
          id: "ver-1",
          workflow_id: "wf-1",
          version: 1
        });
        (
          WorkflowVersion.listForWorkflow as ReturnType<typeof vi.fn>
        ).mockResolvedValue([ver]);

        const caller = createCaller(makeCtx());
        const result = await caller.workflows.versions.list({
          id: "wf-1",
          limit: 100
        });
        expect(result.versions).toHaveLength(1);
        expect(result.versions[0]?.id).toBe("ver-1");
      });

      it("throws NOT_FOUND when user doesn't own workflow", async () => {
        const wf = makeWorkflow({ id: "wf-1", user_id: "other-user" });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);

        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.list({ id: "wf-1" })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });

      it("rejects unauthenticated callers", async () => {
        const caller = createCaller(makeCtx({ userId: null }));
        await expect(
          caller.workflows.versions.list({ id: "wf-1" })
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      });
    });

    describe("create", () => {
      it("creates a new version", async () => {
        const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
        (
          WorkflowVersion.nextVersion as ReturnType<typeof vi.fn>
        ).mockResolvedValue(2);
        const ver = makeVersion({ id: "ver-2", version: 2 });
        (WorkflowVersion.create as ReturnType<typeof vi.fn>).mockResolvedValue(
          ver
        );

        const caller = createCaller(makeCtx());
        const result = await caller.workflows.versions.create({ id: "wf-1" });
        expect(result.id).toBe("ver-2");
        expect(result.version).toBe(2);
      });

      it("throws NOT_FOUND when workflow does not exist", async () => {
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);
        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.create({ id: "missing" })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });

      it("rejects unauthenticated callers", async () => {
        const caller = createCaller(makeCtx({ userId: null }));
        await expect(
          caller.workflows.versions.create({ id: "wf-1" })
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      });
    });

    describe("restore", () => {
      it("restores workflow graph from version", async () => {
        const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
        const ver = makeVersion({
          id: "ver-1",
          version: 1,
          graph: { nodes: [{ id: "n1", type: "test.Node" }], edges: [] }
        });
        (
          WorkflowVersion.findByVersion as ReturnType<typeof vi.fn>
        ).mockResolvedValue(ver);

        const caller = createCaller(makeCtx());
        const result = await caller.workflows.versions.restore({
          id: "wf-1",
          version: 1
        });
        expect(result.id).toBe("wf-1");
        expect(result.graph).toEqual(ver.graph);
        expect(Workflow.updateFieldsIfUnchanged).toHaveBeenCalledWith(
          "wf-1",
          wf.updated_at,
          { graph: ver.graph, last_writer_instance: null, schema_version: 1 },
          undefined,
          expect.objectContaining({ description: "Before restore to v1" })
        );
        expect(wf.save).not.toHaveBeenCalled();
        expect(syncTriggerRegistrations).toHaveBeenCalledWith(
          expect.objectContaining({ id: "wf-1", graph: ver.graph })
        );
      });

      it("answers CONFLICT when the workflow changed during the restore", async () => {
        const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
        (
          WorkflowVersion.findByVersion as ReturnType<typeof vi.fn>
        ).mockResolvedValue(makeVersion({ id: "ver-1", version: 1 }));
        (
          Workflow.updateFieldsIfUnchanged as ReturnType<typeof vi.fn>
        ).mockResolvedValue(null);

        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.restore({ id: "wf-1", version: 1 })
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(syncTriggerRegistrations).not.toHaveBeenCalled();
      });

      it("throws NOT_FOUND for missing version", async () => {
        const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(wf);
        (
          WorkflowVersion.findByVersion as ReturnType<typeof vi.fn>
        ).mockResolvedValue(null);

        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.restore({ id: "wf-1", version: 99 })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });

      it("rejects unauthenticated callers", async () => {
        const caller = createCaller(makeCtx({ userId: null }));
        await expect(
          caller.workflows.versions.restore({ id: "wf-1", version: 1 })
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      });
    });

    describe("delete", () => {
      it("lets an editor delete a version they saved", async () => {
        const ver = makeVersion({
          id: "ver-1",
          user_id: "user-1",
          workflow_id: "wf-1"
        });
        (WorkflowVersion.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          ver
        );
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          makeWorkflow({ id: "wf-1", user_id: "other-owner" })
        );
        (
          WorkflowCollaborator.findFor as ReturnType<typeof vi.fn>
        ).mockResolvedValue({ role: "editor" });

        const caller = createCaller(makeCtx());
        const result = await caller.workflows.versions.delete({
          id: "wf-1",
          version_id: "ver-1"
        });
        expect(result).toEqual({ ok: true });
        expect(ver.delete).toHaveBeenCalled();
      });

      it("keeps a version from its author once they no longer hold editor", async () => {
        const ver = makeVersion({
          id: "ver-1",
          user_id: "user-1",
          workflow_id: "wf-1"
        });
        (WorkflowVersion.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          ver
        );
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          makeWorkflow({ id: "wf-1", user_id: "other-owner" })
        );
        (
          WorkflowCollaborator.findFor as ReturnType<typeof vi.fn>
        ).mockResolvedValue({ role: "viewer" });

        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.delete({
            id: "wf-1",
            version_id: "ver-1"
          })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(ver.delete).not.toHaveBeenCalled();
      });

      it("throws NOT_FOUND when version does not exist", async () => {
        (WorkflowVersion.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          null
        );
        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.delete({
            id: "wf-1",
            version_id: "missing"
          })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      });

      it("throws NOT_FOUND when user owns neither the version nor the workflow", async () => {
        const ver = makeVersion({ id: "ver-1", user_id: "other-user" });
        (WorkflowVersion.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          ver
        );
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          makeWorkflow({ id: "wf-1", user_id: "other-owner" })
        );

        const caller = createCaller(makeCtx());
        await expect(
          caller.workflows.versions.delete({
            id: "wf-1",
            version_id: "ver-1"
          })
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(ver.delete).not.toHaveBeenCalled();
      });

      it("lets the workflow owner delete a collaborator's version", async () => {
        const ver = makeVersion({ id: "ver-1", user_id: "collaborator" });
        (WorkflowVersion.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          ver
        );
        (Workflow.get as ReturnType<typeof vi.fn>).mockResolvedValue(
          makeWorkflow({ id: "wf-1", user_id: "user-1" })
        );

        const caller = createCaller(makeCtx());
        const result = await caller.workflows.versions.delete({
          id: "wf-1",
          version_id: "ver-1"
        });
        expect(result.ok).toBe(true);
        expect(ver.delete).toHaveBeenCalled();
      });

      it("rejects unauthenticated callers", async () => {
        const caller = createCaller(makeCtx({ userId: null }));
        await expect(
          caller.workflows.versions.delete({
            id: "wf-1",
            version_id: "ver-1"
          })
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      });
    });
  });
});

// ── sharing ──────────────────────────────────────────────────────────────────

describe("workflows.sharing router", () => {
  const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

  function makeGrant(opts: {
    workflow_id?: string;
    user_id?: string;
    role?: "viewer" | "editor";
  }) {
    return {
      workflow_id: opts.workflow_id ?? "wf-1",
      user_id: opts.user_id ?? "user-2",
      role: opts.role ?? "viewer",
      invited_by: "user-1",
      created_at: "2026-07-10T00:00:00Z",
      save: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined)
    };
  }

  function makeShare(opts: {
    id?: string;
    workflow_id?: string;
    role?: "viewer" | "editor" | "public";
    revoked_at?: string | null;
  }) {
    const revokedAt = opts.revoked_at ?? null;
    return {
      id: opts.id ?? "share-1",
      workflow_id: opts.workflow_id ?? "wf-1",
      token: "tok_abc",
      role: opts.role ?? "viewer",
      created_by: "user-1",
      created_at: "2026-07-10T00:00:00Z",
      revoked_at: revokedAt,
      isRevoked: revokedAt != null,
      revoke: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined)
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    asMock(WorkflowCollaborator.findFor).mockResolvedValue(null);
  });

  describe("collaborator access to core procedures", () => {
    it("get allows a viewer collaborator on a private workflow", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "owner-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowCollaborator.findFor).mockResolvedValue(
        makeGrant({ user_id: "user-1", role: "viewer" })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.get({ id: "wf-1" });
      expect(result.id).toBe("wf-1");
      expect(WorkflowCollaborator.findFor).toHaveBeenCalledWith(
        "wf-1",
        "user-1"
      );
    });

    it("get still hides private workflows without a grant", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "owner-1" });
      asMock(Workflow.get).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      await expect(caller.workflows.get({ id: "wf-1" })).rejects.toMatchObject({
        code: "NOT_FOUND"
      });
    });

    it("update allows an editor collaborator but preserves access", async () => {
      const wf = makeWorkflow({
        id: "wf-1",
        user_id: "owner-1",
        access: "private"
      });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowCollaborator.findFor).mockResolvedValue(
        makeGrant({ user_id: "user-1", role: "editor" })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.update({
        id: "wf-1",
        name: "Renamed",
        graph: { nodes: [], edges: [] },
        access: "public"
      });
      expect(result.name).toBe("Renamed");
      // An editor cannot flip visibility.
      expect(wf.access).toBe("private");
      expect(Workflow.updateFieldsIfUnchanged).toHaveBeenCalledWith(
        "wf-1",
        wf.updated_at,
        expect.not.objectContaining({ access: expect.anything() }),
        undefined,
        expect.objectContaining({ saveType: "checkpoint" })
      );
    });

    it("update rejects a viewer collaborator", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "owner-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowCollaborator.findFor).mockResolvedValue(
        makeGrant({ user_id: "user-1", role: "viewer" })
      );

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.update({
          id: "wf-1",
          name: "Nope",
          graph: { nodes: [], edges: [] }
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("sharing.get", () => {
    it("returns collaborators and shares for the owner", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowCollaborator.listForWorkflow).mockResolvedValue([
        makeGrant({ user_id: "user-2", role: "editor" })
      ]);
      asMock(WorkflowShare.listForWorkflow).mockResolvedValue([
        makeShare({ role: "viewer" })
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.get({ id: "wf-1" });
      expect(result.collaborators).toHaveLength(1);
      expect(result.collaborators[0].role).toBe("editor");
      expect(result.shares[0].token).toBe("tok_abc");
    });

    it("rejects non-owners, including editors", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "owner-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowCollaborator.findFor).mockResolvedValue(
        makeGrant({ user_id: "user-1", role: "editor" })
      );

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.get({ id: "wf-1" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("sharing.createLink / revokeLink", () => {
    it("mints a share link for the owner", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowShare.ensure).mockResolvedValue(
        makeShare({ role: "editor" })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.createLink({
        id: "wf-1",
        role: "editor"
      });
      expect(result.token).toBe("tok_abc");
      expect(WorkflowShare.ensure).toHaveBeenCalledWith({
        workflowId: "wf-1",
        role: "editor",
        createdBy: "user-1"
      });
    });

    it("revokes a link belonging to the workflow", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      const share = makeShare({ id: "share-1", workflow_id: "wf-1" });
      asMock(WorkflowShare.get).mockResolvedValue(share);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.revokeLink({
        id: "wf-1",
        share_id: "share-1"
      });
      expect(result.ok).toBe(true);
      expect(share.revoke).toHaveBeenCalled();
    });

    it("rejects revoking a share of a different workflow", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowShare.get).mockResolvedValue(
        makeShare({ id: "share-1", workflow_id: "wf-other" })
      );

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.revokeLink({ id: "wf-1", share_id: "share-1" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("sharing.accept", () => {
    it("grants the caller the link's role", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "owner-1" });
      asMock(WorkflowShare.findByToken).mockResolvedValue(
        makeShare({ role: "editor" })
      );
      asMock(Workflow.get).mockResolvedValue(wf);
      const share = makeShare({ role: "editor" });
      asMock(WorkflowShare.findByToken).mockResolvedValue(share);
      asMock(WorkflowCollaborator.redeem).mockResolvedValue(
        makeGrant({ user_id: "user-1", role: "editor" })
      );
      asMock(WorkflowCollaborator.listFor).mockResolvedValue([
        makeGrant({ user_id: "user-1", role: "editor" })
      ]);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.accept({
        token: "tok_abc"
      });
      expect(result.workflow.id).toBe("wf-1");
      expect(result.role).toBe("editor");
      expect(WorkflowCollaborator.redeem).toHaveBeenCalledWith(
        share,
        "user-1"
      );
    });

    it("does not grant the owner a collaborator row", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      asMock(WorkflowShare.findByToken).mockResolvedValue(makeShare({}));
      asMock(Workflow.get).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.accept({
        token: "tok_abc"
      });
      expect(result.workflow.id).toBe("wf-1");
      expect(WorkflowCollaborator.redeem).not.toHaveBeenCalled();
    });

    it("rejects revoked tokens", async () => {
      asMock(WorkflowShare.findByToken).mockResolvedValue(
        makeShare({ revoked_at: "2026-07-09T00:00:00Z" })
      );

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.accept({ token: "tok_abc" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("rejects unknown tokens", async () => {
      asMock(WorkflowShare.findByToken).mockResolvedValue(null);

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.accept({ token: "nope" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("public links", () => {
    it("accept refuses a public token instead of granting a role", async () => {
      asMock(WorkflowShare.findByToken).mockResolvedValue(
        makeShare({ role: "public" })
      );

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.accept({ token: "tok_abc" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(WorkflowCollaborator.redeem).not.toHaveBeenCalled();
    });

    it("duplicatePublic copies the workflow into the caller's account", async () => {
      const graph = {
        nodes: [
          {
            id: "n1",
            type: "nodetool.input.StringInput",
            data: {
              workflow_json: {
                graph: {
                  nodes: [
                    {
                      id: "bot",
                      type: "messaging.discord.DiscordBotTrigger",
                      data: { token: "FAKE_TEST_SECRET", message: "hello" }
                    }
                  ],
                  edges: []
                }
              }
            }
          }
        ],
        edges: []
      };
      asMock(WorkflowShare.findByToken).mockResolvedValue(
        makeShare({ role: "public" })
      );
      asMock(Workflow.get).mockResolvedValue(
        makeWorkflow({ id: "wf-1", user_id: "owner-1", name: "Shared", graph })
      );
      asMock(Workflow.insertNew).mockImplementation(
        async (row: Record<string, unknown>) => ({
          ...makeWorkflow({ id: "wf-copy" }),
          ...row,
          id: "wf-copy"
        })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.duplicatePublic({
        token: "tok_abc"
      });
      expect(result.id).toBe("wf-copy");
      expect(Workflow.insertNew).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          name: "Shared",
          access: "private",
          graph: {
            ...graph,
            nodes: [
              expect.objectContaining({
                data: {
                  workflow_json: {
                    graph: {
                      nodes: [
                        {
                          id: "bot",
                          type: "messaging.discord.DiscordBotTrigger",
                          data: { token: "", message: "hello" }
                        }
                      ],
                      edges: []
                    }
                  }
                }
              })
            ]
          }
        })
      );
      expect(JSON.stringify(result)).not.toContain("FAKE_TEST_SECRET");
      expect(graph.nodes[0].data.workflow_json.graph.nodes[0].data.token).toBe(
        "FAKE_TEST_SECRET"
      );
      expect(WorkflowCollaborator.upsert).not.toHaveBeenCalled();
    });

    it("duplicatePublic refuses a viewer token", async () => {
      asMock(WorkflowShare.findByToken).mockResolvedValue(
        makeShare({ role: "viewer" })
      );

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.duplicatePublic({ token: "tok_abc" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(Workflow.insertNew).not.toHaveBeenCalled();
    });

    it("duplicatePublic requires an account", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.workflows.sharing.duplicatePublic({ token: "tok_abc" })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("sharing.removeCollaborator", () => {
    it("owner removes a collaborator", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "user-1" });
      asMock(Workflow.get).mockResolvedValue(wf);
      asMock(WorkflowCollaborator.remove).mockResolvedValue(true);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.removeCollaborator({
        id: "wf-1",
        user_id: "user-2"
      });
      expect(result.ok).toBe(true);
      // The remover is passed so the removal holds against a kept link.
      expect(WorkflowCollaborator.remove).toHaveBeenCalledWith(
        "wf-1",
        "user-2",
        "user-1"
      );
    });

    it("a collaborator can remove themself without ownership", async () => {
      asMock(WorkflowCollaborator.remove).mockResolvedValue(true);

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.removeCollaborator({
        id: "wf-1",
        user_id: "user-1"
      });
      expect(result.ok).toBe(true);
      // Ownership was never checked — Workflow.get untouched.
      expect(Workflow.get).not.toHaveBeenCalled();
    });

    it("a non-owner cannot remove someone else", async () => {
      const wf = makeWorkflow({ id: "wf-1", user_id: "owner-1" });
      asMock(Workflow.get).mockResolvedValue(wf);

      const caller = createCaller(makeCtx());
      await expect(
        caller.workflows.sharing.removeCollaborator({
          id: "wf-1",
          user_id: "user-2"
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("sharing.sharedWithMe", () => {
    it("sharedWithMe lists granted workflows with roles", async () => {
      asMock(WorkflowCollaborator.listForUser).mockResolvedValue([
        makeGrant({ workflow_id: "wf-1", user_id: "user-1", role: "editor" }),
        makeGrant({ workflow_id: "wf-gone", user_id: "user-1", role: "viewer" })
      ]);
      asMock(Workflow.getMany).mockImplementation(async (ids: string[]) =>
        ids.includes("wf-1") ? [makeWorkflow({ id: "wf-1", user_id: "owner-1" })] : []
      );

      const caller = createCaller(makeCtx());
      const result = await caller.workflows.sharing.sharedWithMe({});
      expect(Workflow.getMany).toHaveBeenCalledTimes(1);
      expect(result.workflows).toHaveLength(1);
      expect(result.workflows[0].id).toBe("wf-1");
      expect(result.workflows[0].shared_role).toBe("editor");
    });
  });
});
