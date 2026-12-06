/**
 * The Drizzle side of the store port's durable generation, asset-source and
 * timeline methods (docs/plans/native-apps/sidecar.md, section 3.4). The
 * daemon side answers the same calls through generic rows and must pass the
 * same cases.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Asset, ModelObserver, initTestDb } from "@nodetool-ai/models";
import type {
  GenerationAcceptInput,
  GenerationLeaseFence,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { UploadTooLargeError } from "@nodetool-ai/storage";
import {
  resolveProjectWorkspace,
  setWorkspaceCloudStorage
} from "@nodetool-ai/execution/service";
import { serverModelInterfaces } from "../src/session/model-interfaces.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const USER = "user-1";
const OTHER = "user-2";
const HOUR_MS = 60 * 60 * 1000;

const inHours = (hours: number): string =>
  new Date(Date.now() + hours * HOUR_MS).toISOString();

function input(overrides: Partial<GenerationAcceptInput> = {}): GenerationAcceptInput {
  return {
    provider: "fal_ai",
    model: "fal-ai/flux/dev",
    idempotency_key: "take-1",
    input_fingerprint: "hash-a",
    ...overrides
  };
}

let ifaces: ProcessingContextModelInterfaces;

beforeEach(() => {
  initTestDb();
  ifaces = serverModelInterfaces();
});

afterEach(() => {
  ModelObserver.clear();
});

/** Accept a generation, and claim its first attempt for `workerId`. */
async function claimedAttempt(
  workerId = "worker-a",
  key = "take-1"
): Promise<{ generationId: string; fence: GenerationLeaseFence }> {
  const accepted = await ifaces.acceptGeneration!({
    userId: USER,
    input: input({ idempotency_key: key })
  });
  const claim = await ifaces.claimAttemptLease!({
    userId: USER,
    id: accepted.attempt.id,
    workerId,
    now: new Date().toISOString(),
    expiresAt: inHours(1)
  });
  if (!claim.ok) throw new Error(`claim refused: ${claim.error}`);
  return {
    generationId: accepted.generation.id,
    fence: {
      attemptId: claim.row.id,
      workerId,
      leaseVersion: claim.row.lease_version
    }
  };
}

describe("generation records", () => {
  it("accepts a request id once and answers the stored rows on a repeat", async () => {
    const first = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    expect(first.created).toBe(true);
    expect(first.generation.lifecycle_owner).toBe("durable");
    expect(first.attempt.generation_id).toBe(first.generation.id);
    expect(first.attempt.attempt_number).toBe(1);

    const repeat = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    expect(repeat.created).toBe(false);
    expect(repeat.generation.id).toBe(first.generation.id);
    expect(repeat.attempt.id).toBe(first.attempt.id);

    await expect(
      ifaces.acceptGeneration!({
        userId: USER,
        input: input({ input_fingerprint: "hash-b" })
      })
    ).rejects.toThrow();

    expect(
      await ifaces.getGeneration!({ userId: OTHER, id: first.generation.id })
    ).toBeNull();
    const read = await ifaces.getGeneration!({ userId: USER, id: first.generation.id });
    expect(read?.idempotency_key).toBe("take-1");
    expect(read && "parameters" in read).toBe(false);
  });

  it("binds a provider request once, under the lease", async () => {
    const accepted = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    const id = accepted.generation.id;
    const claim = await ifaces.claimGenerationLease!({
      userId: USER,
      id,
      workerId: "worker-a",
      now: new Date().toISOString(),
      expiresAt: inHours(1)
    });
    if (!claim.ok) throw new Error(claim.error);
    const leaseVersion = claim.row.lease_version;

    expect(
      await ifaces.bindGenerationRequest!({
        userId: USER,
        id,
        workerId: "worker-a",
        leaseVersion: leaseVersion - 1,
        providerRequestId: "req-stale"
      })
    ).toEqual({ ok: false, error: "conflict" });
    expect(
      await ifaces.bindGenerationRequest!({
        userId: USER,
        id,
        workerId: "worker-a",
        leaseVersion,
        providerRequestId: "req-1"
      })
    ).toEqual({ ok: true });
    expect(
      await ifaces.bindGenerationRequest!({
        userId: USER,
        id,
        workerId: "worker-a",
        leaseVersion,
        providerRequestId: "req-2"
      })
    ).toEqual({ ok: false, error: "conflict" });

    const bound = await ifaces.getGeneration!({ userId: USER, id });
    expect(bound?.provider_request_id).toBe("req-1");
    expect(bound?.submission_status).toBe("submitted");
    expect(bound?.provider_status).toBe("queued");

    const { fence } = await claimedAttempt("worker-b", "take-2");
    expect(
      await ifaces.bindAttemptRequest!({
        userId: USER,
        id: fence.attemptId,
        workerId: fence.workerId,
        leaseVersion: fence.leaseVersion,
        providerRequestId: "req-3"
      })
    ).toEqual({ ok: true });
    const attempt = await ifaces.getGenerationAttempt!({ userId: USER, id: fence.attemptId });
    expect(attempt?.provider_request_id).toBe("req-3");
    expect(
      await ifaces.bindAttemptRequest!({
        userId: OTHER,
        id: "missing",
        workerId: fence.workerId,
        leaseVersion: fence.leaseVersion,
        providerRequestId: "req-4"
      })
    ).toEqual({ ok: false, error: "not_found" });
  });

  it("gives one of two racing workers the lease and the other a conflict", async () => {
    const accepted = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    const now = new Date().toISOString();
    const race = (id: string, claim: "claimGenerationLease" | "claimAttemptLease") =>
      Promise.all(
        ["worker-a", "worker-b"].map((workerId) =>
          ifaces[claim]!({ userId: USER, id, workerId, now, expiresAt: inHours(1) })
        )
      );

    for (const results of [
      await race(accepted.generation.id, "claimGenerationLease"),
      await race(accepted.attempt.id, "claimAttemptLease")
    ]) {
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([
        { ok: false, error: "conflict" }
      ]);
    }

    expect(
      await ifaces.claimGenerationLease!({
        userId: OTHER,
        id: accepted.generation.id,
        workerId: "worker-c",
        now,
        expiresAt: inHours(1)
      })
    ).toEqual({ ok: false, error: "not_found" });
  });

  it("lists the attempts due for recovery, scoped to their owner", async () => {
    const accepted = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    const later = inHours(1);

    // An accepted attempt waits out its grace period before recovery looks.
    expect(
      await ifaces.listDueGenerationAttempts!({
        userId: USER,
        now: new Date().toISOString(),
        limit: 10
      })
    ).toEqual([]);
    const due = await ifaces.listDueGenerationAttempts!({
      userId: USER,
      now: later,
      limit: 10
    });
    expect(due.map((attempt) => attempt.id)).toEqual([accepted.attempt.id]);
    expect(
      (await ifaces.listDueGenerationAttempts!({ userId: null, now: later, limit: 10 }))
        .map((attempt) => attempt.id)
    ).toEqual([accepted.attempt.id]);
    expect(
      await ifaces.listDueGenerationAttempts!({ userId: OTHER, now: later, limit: 10 })
    ).toEqual([]);

    // A held lease hides the attempt until it expires.
    await ifaces.claimAttemptLease!({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "worker-a",
      now: new Date().toISOString(),
      expiresAt: inHours(2)
    });
    expect(
      await ifaces.listDueGenerationAttempts!({ userId: USER, now: later, limit: 10 })
    ).toEqual([]);
  });

  it("saves an output with a pending import, then confirms it", async () => {
    const { generationId, fence } = await claimedAttempt();
    const recorded = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images",
      outputType: "image"
    });
    expect(recorded.status).toBe("pending");
    expect(recorded.pending_import).toBeNull();
    const again = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images",
      outputType: "image"
    });
    expect(again.id).toBe(recorded.id);

    const staged = { handle: "stage-1", assetId: "asset-1" };
    const saving = await ifaces.saveGenerationOutput!({
      userId: USER,
      id: recorded.id,
      state: { status: "saving", pending_import: staged },
      fence
    });
    expect(saving.ok && saving.row.pending_import).toEqual(staged);
    expect(
      await ifaces.saveGenerationOutput!({
        userId: USER,
        id: recorded.id,
        state: { status: "saving" },
        fence: { ...fence, leaseVersion: fence.leaseVersion + 1 }
      })
    ).toEqual({ ok: false, error: "conflict" });

    expect(
      await ifaces.confirmGenerationOutput!({
        userId: USER,
        id: recorded.id,
        assetId: "asset-other",
        fence
      })
    ).toEqual({ ok: false, error: "conflict" });
    const confirmed = await ifaces.confirmGenerationOutput!({
      userId: USER,
      id: recorded.id,
      assetId: "asset-1",
      storageKey: "asset-1.png",
      fence
    });
    if (!confirmed.ok) throw new Error(confirmed.error);
    expect(confirmed.row).toMatchObject({
      status: "ready",
      asset_id: "asset-1",
      storage_key: "asset-1.png",
      pending_import: null,
      error: null
    });

    // A replayed confirm changes nothing, and a ready output stays ready.
    expect(
      await ifaces.confirmGenerationOutput!({
        userId: USER,
        id: recorded.id,
        assetId: "asset-1",
        fence
      })
    ).toMatchObject({ ok: true, row: { status: "ready", asset_id: "asset-1" } });
    expect(
      await ifaces.saveGenerationOutput!({
        userId: USER,
        id: recorded.id,
        state: { status: "retrying" },
        fence
      })
    ).toEqual({ ok: false, error: "conflict" });
    expect(
      await ifaces.confirmGenerationOutput!({
        userId: OTHER,
        id: recorded.id,
        assetId: "asset-1",
        fence
      })
    ).toEqual({ ok: false, error: "not_found" });

    const outputs = await ifaces.listGenerationOutputs!({
      userId: USER,
      attemptId: fence.attemptId
    });
    expect(outputs.map((output) => output.id)).toEqual([recorded.id]);
  });

  it("tracks an attachment once and moves it under the attempt lease", async () => {
    const { generationId, fence } = await claimedAttempt();
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "video"
    });
    const target = {
      userId: USER,
      generationId,
      outputId: output.id,
      targetType: "timeline_clip",
      targetId: "clip-1"
    };
    const tracked = await ifaces.trackGenerationAttachment!(target);
    expect(tracked.status).toBe("pending");
    expect(tracked.selected).toBe(false);
    expect((await ifaces.trackGenerationAttachment!(target)).id).toBe(tracked.id);
    await expect(
      ifaces.trackGenerationAttachment!({ ...target, userId: OTHER })
    ).rejects.toThrow();

    expect(
      await ifaces.transitionGenerationAttachment!({
        userId: USER,
        id: tracked.id,
        change: { status: "attached" },
        fence: { ...fence, workerId: "worker-stale" }
      })
    ).toEqual({ ok: false, error: "conflict" });
    const attached = await ifaces.transitionGenerationAttachment!({
      userId: USER,
      id: tracked.id,
      change: { status: "attached", selected: true },
      fence
    });
    expect(attached).toMatchObject({
      ok: true,
      row: { status: "attached", selected: true }
    });

    expect(
      await ifaces.settleGenerationAttachments!({
        userId: USER,
        id: generationId,
        status: "attached"
      })
    ).toEqual({ ok: true });
    expect(
      await ifaces.settleGenerationAttachments!({
        userId: USER,
        id: generationId,
        status: "superseded"
      })
    ).toEqual({ ok: false, error: "conflict" });
    const settled = await ifaces.getGeneration!({ userId: USER, id: generationId });
    expect(settled?.attachment_status).toBe("attached");
    expect(settled?.next_check_at).toBeNull();
  });
});

describe("assets from a file or a stream", () => {
  let folders: ProjectFolderFixture;
  let scratch: string;

  beforeEach(async () => {
    folders = await useProjectFolders([USER]);
    scratch = await mkdtemp(join(tmpdir(), "generation-asset-source-"));
    vi.stubEnv("NODETOOL_ENV", "development");
    vi.stubEnv("NODETOOL_WORKSPACE_STORAGE", "local");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    setWorkspaceCloudStorage(null);
    await folders.cleanup();
    await rm(scratch, { recursive: true, force: true });
  });

  async function fileInProject(projectId: string, path: string): Promise<string> {
    const folder = await resolveProjectWorkspace(projectId, USER);
    if (!folder.ok) throw new Error(folder.reason);
    const bytes = await folder.workspace.read(path);
    if (!bytes) throw new Error(`no file at ${path}`);
    return Buffer.from(bytes).toString("utf8");
  }

  it("copies a file into the project folder and leaves the source", async () => {
    const { project } = await projectWithFolder(USER, "Film");
    const source = join(scratch, "take.txt");
    await writeFile(source, "take one");

    const info = await ifaces.createAssetFromFile!({
      userId: USER,
      projectId: project.id,
      jobId: "job-1",
      name: "take.txt",
      contentType: "text/plain",
      filePath: source
    });

    expect(info.workspace_path).toBeTruthy();
    expect(await fileInProject(project.id, info.workspace_path!)).toBe("take one");
    expect(await readFile(source, "utf8")).toBe("take one");
    const row = await Asset.find(USER, info.id);
    expect(row?.project_id).toBe(project.id);
    expect(row?.job_id).toBe("job-1");
  });

  it("writes a stream into the project folder chunk by chunk", async () => {
    const { project } = await projectWithFolder(USER, "Film");
    const onStaged = vi.fn();
    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (const part of ["take ", "two"]) yield new TextEncoder().encode(part);
    }

    const info = await ifaces.createAssetFromStream!({
      userId: USER,
      projectId: project.id,
      name: "take.txt",
      contentType: "text/plain",
      stream: chunks(),
      onStaged
    });

    expect(await fileInProject(project.id, info.workspace_path!)).toBe("take two");
    expect(onStaged).not.toHaveBeenCalled();
    expect(await ifaces.importStagedAsset!({ userId: USER, handle: "stage-1" })).toEqual({
      ok: false,
      error: "not_found"
    });
  });

  it("stops a stream at the upload limit and creates no asset", async () => {
    const { project } = await projectWithFolder(USER, "Film");
    vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "4");
    let pulled = 0;
    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (let i = 0; i < 100; i++) {
        pulled++;
        yield new Uint8Array(3);
      }
    }

    await expect(
      ifaces.createAssetFromStream!({
        userId: USER,
        projectId: project.id,
        name: "big.bin",
        contentType: "application/octet-stream",
        stream: chunks()
      })
    ).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(pulled).toBeLessThan(100);
    expect(await Asset.getChildren(USER, USER, 100)).toEqual([]);
  });
});

describe("timeline save of a recovered take", () => {
  it("saves against the revision it read, and refuses a stale or foreign save", async () => {
    const created = (await ifaces.createTimelineSequence!({
      userId: USER,
      sequence: {
        projectId: "p1",
        name: "Cut",
        fps: 30,
        width: 1920,
        height: 1080,
        durationMs: 1000,
        tracks: [],
        clips: [],
        markers: []
      }
    })) as { id: string };

    const read = await ifaces.loadTimelineDocument!({ userId: USER, id: created.id });
    if (!read) throw new Error("timeline not found");
    expect(await ifaces.loadTimelineDocument!({ userId: OTHER, id: created.id })).toBeNull();

    const saved = await ifaces.saveTimelineDocument!({
      userId: USER,
      id: created.id,
      baseUpdatedAt: read.updatedAt,
      document: { ...read.document, scriptEnabled: true },
      ops: [{ tool: "ui_timeline_generatively_edit_clip", input: { clip_id: "c1" } }]
    });
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.updatedAt).not.toBe(read.updatedAt);
    expect(
      (await ifaces.loadTimelineDocument!({ userId: USER, id: created.id }))?.document
        .scriptEnabled
    ).toBe(true);

    expect(
      await ifaces.saveTimelineDocument!({
        userId: USER,
        id: created.id,
        baseUpdatedAt: read.updatedAt,
        document: read.document
      })
    ).toEqual({ ok: false, error: "conflict" });
    expect(
      await ifaces.saveTimelineDocument!({
        userId: OTHER,
        id: created.id,
        baseUpdatedAt: saved.updatedAt,
        document: read.document
      })
    ).toEqual({ ok: false, error: "not_found" });
  });
});
