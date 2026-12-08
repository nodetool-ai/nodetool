/**
 * The Drizzle side of the store port's durable generation, asset-source and
 * timeline methods (docs/plans/native-apps/sidecar.md, section 3.4). The
 * daemon side answers the same calls through generic rows and must pass the
 * same cases.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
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

describe("fenced writes against their owner, lease and read", () => {
  it("refuses another user's write with a valid lease and leaves the rows unchanged", async () => {
    const accepted = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    const generationId = accepted.generation.id;
    const now = new Date().toISOString();
    const expiresAt = inHours(1);
    const generationClaim = await ifaces.claimGenerationLease!({
      userId: USER,
      id: generationId,
      workerId: "worker-a",
      now,
      expiresAt
    });
    if (!generationClaim.ok) throw new Error(generationClaim.error);
    const attemptClaim = await ifaces.claimAttemptLease!({
      userId: USER,
      id: accepted.attempt.id,
      workerId: "worker-a",
      now,
      expiresAt
    });
    if (!attemptClaim.ok) throw new Error(attemptClaim.error);
    const lease = { workerId: "worker-a", leaseVersion: generationClaim.row.lease_version };
    const fence: GenerationLeaseFence = {
      attemptId: accepted.attempt.id,
      workerId: "worker-a",
      leaseVersion: attemptClaim.row.lease_version
    };
    const attemptLease = { workerId: fence.workerId, leaseVersion: fence.leaseVersion };
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images"
    });
    const attachment = await ifaces.trackGenerationAttachment!({
      userId: USER,
      generationId,
      outputId: output.id,
      targetType: "timeline_clip",
      targetId: "clip-1"
    });
    const later = inHours(5);
    const notFound = { ok: false, error: "not_found" };

    const writes = [
      ifaces.renewGenerationLease!({ userId: OTHER, id: generationId, ...lease, expiresAt: later }),
      ifaces.bindGenerationRequest!({ userId: OTHER, id: generationId, ...lease, providerRequestId: "req-x" }),
      ifaces.transitionGeneration!({ userId: OTHER, id: generationId, ...lease, set: { status: "failed" } }),
      ifaces.renewAttemptLease!({ userId: OTHER, id: fence.attemptId, ...attemptLease, expiresAt: later }),
      ifaces.bindAttemptRequest!({ userId: OTHER, id: fence.attemptId, ...attemptLease, providerRequestId: "req-x" }),
      ifaces.transitionAttempt!({ userId: OTHER, id: fence.attemptId, ...attemptLease, set: { provider_status: "failed" } }),
      ifaces.saveGenerationOutput!({ userId: OTHER, id: output.id, state: { status: "unavailable", error: "x" }, fence }),
      ifaces.transitionGenerationAttachment!({ userId: OTHER, id: attachment.id, change: { status: "target_deleted" }, fence })
    ];
    for (const write of writes) {
      expect(await write).toEqual(notFound);
    }

    expect(await ifaces.getGeneration!({ userId: USER, id: generationId })).toMatchObject({
      status: accepted.generation.status,
      lease_expires_at: expiresAt,
      provider_request_id: null
    });
    expect(await ifaces.getGenerationAttempt!({ userId: USER, id: fence.attemptId })).toMatchObject({
      provider_status: accepted.attempt.provider_status,
      lease_expires_at: expiresAt,
      provider_request_id: null
    });
    const [stored] = await ifaces.listGenerationOutputs!({ userId: USER, attemptId: fence.attemptId });
    expect(stored).toMatchObject({ status: "pending", error: null });
    expect(
      (await ifaces.trackGenerationAttachment!({
        userId: USER,
        generationId,
        outputId: output.id,
        targetType: "timeline_clip",
        targetId: "clip-1"
      })).status
    ).toBe("pending");
  });

  it("refuses a claim after the holder renewed the lease it read as expired", async () => {
    const accepted = await ifaces.acceptGeneration!({ userId: USER, input: input() });
    const read = new Date().toISOString();
    // Worker A holds leases that expire at the moment worker B reads them.
    for (const [claim, renew, id] of [
      ["claimGenerationLease", "renewGenerationLease", accepted.generation.id],
      ["claimAttemptLease", "renewAttemptLease", accepted.attempt.id]
    ] as const) {
      const held = await ifaces[claim]!({ userId: USER, id, workerId: "worker-a", now: read, expiresAt: read });
      if (!held.ok) throw new Error(held.error);
      expect(
        await ifaces[renew]!({
          userId: USER,
          id,
          workerId: "worker-a",
          leaseVersion: held.row.lease_version,
          expiresAt: inHours(1)
        })
      ).toEqual({ ok: true });
      expect(
        await ifaces[claim]!({ userId: USER, id, workerId: "worker-b", now: read, expiresAt: inHours(1) })
      ).toEqual({ ok: false, error: "conflict" });
    }
    expect(await ifaces.getGeneration!({ userId: USER, id: accepted.generation.id })).toMatchObject({
      lease_owner: "worker-a",
      lease_version: 1
    });
    expect(await ifaces.getGenerationAttempt!({ userId: USER, id: accepted.attempt.id })).toMatchObject({
      lease_owner: "worker-a",
      lease_version: 1
    });
  });

  it("lists another user's due attempt when the first user's attempts fill the limit", async () => {
    for (const key of ["take-1", "take-2", "take-3"]) {
      await ifaces.acceptGeneration!({ userId: USER, input: input({ idempotency_key: key }) });
    }
    const other = await ifaces.acceptGeneration!({
      userId: OTHER,
      input: input({ idempotency_key: "take-other" })
    });
    const due = await ifaces.listDueGenerationAttempts!({ userId: OTHER, now: inHours(1), limit: 1 });
    expect(due.map((attempt) => [attempt.id, attempt.user_id])).toEqual([[other.attempt.id, OTHER]]);
  });

  it("confirms one of two racing confirms of different assets", async () => {
    const { generationId, fence } = await claimedAttempt();
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images"
    });
    const results = await Promise.all(
      ["asset-a", "asset-b"].map((assetId) =>
        ifaces.confirmGenerationOutput!({ userId: USER, id: output.id, assetId, fence })
      )
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, error: "conflict" }]);
    const winner = results.find((result) => result.ok);
    const [stored] = await ifaces.listGenerationOutputs!({ userId: USER, attemptId: fence.attemptId });
    expect(stored?.asset_id).toBe(winner?.ok ? winner.row.asset_id : "");
  });

  it("answers ok to both of two racing confirms of the same asset", async () => {
    const { generationId, fence } = await claimedAttempt();
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images"
    });
    const results = await Promise.all(
      [1, 2].map(() =>
        ifaces.confirmGenerationOutput!({ userId: USER, id: output.id, assetId: "asset-a", fence })
      )
    );
    expect(results).toMatchObject([
      { ok: true, row: { status: "ready", asset_id: "asset-a" } },
      { ok: true, row: { status: "ready", asset_id: "asset-a" } }
    ]);
  });

  it("keeps a pending import that a save wrote after the confirm read the output", async () => {
    const { generationId, fence } = await claimedAttempt();
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images"
    });
    const first = { handle: "stage-1", assetId: "asset-1" };
    const newer = { handle: "stage-2", assetId: "asset-1" };
    await ifaces.saveGenerationOutput!({
      userId: USER,
      id: output.id,
      state: { status: "saving", pending_import: first },
      fence
    });
    const [confirmed, saved] = await Promise.all([
      ifaces.confirmGenerationOutput!({ userId: USER, id: output.id, assetId: "asset-1", fence }),
      ifaces.saveGenerationOutput!({
        userId: USER,
        id: output.id,
        state: { status: "saving", pending_import: newer },
        fence
      })
    ]);
    expect(saved.ok).toBe(true);
    expect(confirmed).toEqual({ ok: false, error: "conflict" });
    const [stored] = await ifaces.listGenerationOutputs!({ userId: USER, attemptId: fence.attemptId });
    expect(stored).toMatchObject({ status: "saving", pending_import: newer });
  });

  it("refuses a replayed confirm from a worker whose lease moved on", async () => {
    const { generationId, fence } = await claimedAttempt();
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId,
      attemptId: fence.attemptId,
      outputKey: "images"
    });
    const confirm = { userId: USER, id: output.id, assetId: "asset-1" };
    expect((await ifaces.confirmGenerationOutput!({ ...confirm, fence })).ok).toBe(true);
    // The lease expires, and worker B claims the attempt.
    await ifaces.renewAttemptLease!({
      userId: USER,
      id: fence.attemptId,
      workerId: fence.workerId,
      leaseVersion: fence.leaseVersion,
      expiresAt: new Date(Date.now() - 1000).toISOString()
    });
    const taken = await ifaces.claimAttemptLease!({
      userId: USER,
      id: fence.attemptId,
      workerId: "worker-b",
      now: new Date().toISOString(),
      expiresAt: inHours(1)
    });
    if (!taken.ok) throw new Error(taken.error);
    expect(await ifaces.confirmGenerationOutput!({ ...confirm, fence })).toEqual({
      ok: false,
      error: "conflict"
    });
    expect(
      (await ifaces.confirmGenerationOutput!({
        ...confirm,
        fence: { ...fence, workerId: "worker-b", leaseVersion: taken.row.lease_version }
      })).ok
    ).toBe(true);
  });

  it("refuses an output or attachment that names a row of another generation", async () => {
    const first = await claimedAttempt("worker-a", "take-1");
    const second = await claimedAttempt("worker-a", "take-2");
    await expect(
      ifaces.recordGenerationOutput!({
        userId: USER,
        generationId: first.generationId,
        attemptId: second.fence.attemptId,
        outputKey: "images"
      })
    ).rejects.toThrow("Output attempt does not belong to generation");
    const output = await ifaces.recordGenerationOutput!({
      userId: USER,
      generationId: second.generationId,
      attemptId: second.fence.attemptId,
      outputKey: "images"
    });
    await expect(
      ifaces.trackGenerationAttachment!({
        userId: USER,
        generationId: first.generationId,
        outputId: output.id,
        targetType: "timeline_clip",
        targetId: "clip-1"
      })
    ).rejects.toThrow("Attachment output does not belong to generation");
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

  it("refuses a stream that yields text instead of bytes, and creates no asset", async () => {
    const { project } = await projectWithFolder(USER, "Film");
    vi.stubEnv("NODETOOL_MAX_UPLOAD_BYTES", "4");
    async function* text(): AsyncGenerator<string> {
      // A Node readable with an encoding yields strings, which have no byteLength.
      yield "far more than four bytes";
    }

    await expect(
      ifaces.createAssetFromStream!({
        userId: USER,
        projectId: project.id,
        name: "take.txt",
        contentType: "text/plain",
        stream: text() as unknown as AsyncIterable<Uint8Array>
      })
    ).rejects.toThrow(TypeError);
    expect(await Asset.getChildren(USER, USER, 100)).toEqual([]);
  });

  it("stops at an abort while the source waits on its next chunk, and removes its scratch folder", async () => {
    const { project } = await projectWithFolder(USER, "Film");
    const temp = await mkdtemp(join(scratch, "tmp-"));
    vi.stubEnv("TMPDIR", temp);
    let released = false;
    let reads = 0;
    const stream: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          reads++ === 0
            ? Promise.resolve({ done: false, value: new Uint8Array(2) })
            : new Promise<IteratorResult<Uint8Array>>(() => undefined),
        return: async () => {
          released = true;
          return { done: true, value: undefined };
        }
      })
    };
    const controller = new AbortController();
    const saving = ifaces.createAssetFromStream!({
      userId: USER,
      projectId: project.id,
      name: "take.bin",
      contentType: "application/octet-stream",
      stream,
      signal: controller.signal
    });
    setTimeout(() => controller.abort(), 50);

    await expect(
      Promise.race([saving, sleep(3000).then(() => "still pending")])
    ).rejects.toThrow(/abort/i);
    expect(released).toBe(true);
    expect(await readdir(temp)).toEqual([]);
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
