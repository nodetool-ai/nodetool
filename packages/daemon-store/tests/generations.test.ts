import { beforeEach, describe, expect, it } from "vitest";

import type { GenerationAcceptInput, ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import { ACCEPTED_RECOVERY_GRACE_MS, createDaemonStore } from "../src/index.js";
import { FakeDaemon, OWNER, type Row } from "./fake-daemon.js";

const NOW = "2026-03-01T10:00:00.000Z";
const LATER = "2026-03-01T10:05:00.000Z";

function required<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`${what} is missing`);
  return value;
}

function setup(): { daemon: FakeDaemon; store: ProcessingContextModelInterfaces; clock: { now: Date } } {
  const daemon = new FakeDaemon();
  const clock = { now: new Date(NOW) };
  let next = 0;
  const store = createDaemonStore(daemon.call, OWNER, {
    newId: () => (++next).toString(16).padStart(32, "0"),
    now: () => clock.now
  });
  return { daemon, store, clock };
}

const INPUT: GenerationAcceptInput = {
  provider: "fal_ai",
  model: "fal-ai/flux",
  idempotency_key: "fal_ai:req-1",
  input_fingerprint: "fp-1",
  node_id: "n1",
  node_type: "fal.Flux",
  project_id: null,
  request_id: "req-1",
  parameters: { prompt: "a fox" },
  endpoint: "fal-ai/flux/dev",
  request_payload: { prompt: "a fox" }
};

describe("acceptGeneration", () => {
  it("records the generation and its first attempt in one batch, and a repeat finds them", async () => {
    const { daemon, store } = setup();
    const accept = required(store.acceptGeneration, "acceptGeneration");
    const first = await accept({ userId: OWNER, input: INPUT });
    expect(first.created).toBe(true);
    expect(first.generation).toMatchObject({
      user_id: OWNER,
      status: "pending",
      lifecycle_owner: "durable",
      submission_status: "accepted",
      provider_status: "unknown",
      output_status: "pending",
      attachment_status: "pending",
      accepted_at: NOW,
      next_check_at: new Date(Date.parse(NOW) + ACCEPTED_RECOVERY_GRACE_MS).toISOString(),
      lease_version: 0
    });
    expect(first.attempt).toMatchObject({
      generation_id: first.generation.id,
      attempt_number: 1,
      provider: "fal_ai",
      endpoint: "fal-ai/flux/dev",
      input_fingerprint: "fp-1",
      created_at: NOW
    });
    expect(daemon.sent("rows.batch")).toHaveLength(1);
    expect(daemon.row("generation_attempt", first.attempt.id)?.submission_idempotency_key).toBe("fal_ai:req-1");

    const again = await accept({ userId: OWNER, input: INPUT });
    expect(again).toEqual({ created: false, generation: first.generation, attempt: first.attempt });
    expect(daemon.sent("rows.batch")).toHaveLength(1);
  });

  it("refuses a used key with other input, and a call without a key", async () => {
    const { store } = setup();
    const accept = required(store.acceptGeneration, "acceptGeneration");
    await accept({ userId: OWNER, input: INPUT });
    await expect(accept({ userId: OWNER, input: { ...INPUT, input_fingerprint: "fp-2" } })).rejects.toThrow(/different input/);
    await expect(accept({ userId: OWNER, input: { ...INPUT, idempotency_key: "" } })).rejects.toThrow(/requires idempotency_key/);
  });

  it("answers the winner of a race on the idempotency key", async () => {
    const { daemon, store } = setup();
    daemon.beforeWrite = (method) => {
      if (method !== "rows.batch") return;
      daemon.beforeWrite = undefined;
      daemon.tables.prediction.push({ ...rowOfWinner(), id: "winner" });
      daemon.tables.generation_attempt.push({ id: "winner-attempt", generation_id: "winner", attempt_number: 1, provider: "fal_ai", created_at: NOW, updated_at: NOW });
    };
    const accepted = await required(store.acceptGeneration, "acceptGeneration")({ userId: OWNER, input: INPUT });
    expect(accepted.created).toBe(false);
    expect(accepted.generation.id).toBe("winner");
    expect(accepted.attempt.id).toBe("winner-attempt");
    expect(daemon.tables.prediction).toHaveLength(1);
  });

  it("adds the first attempt of an accepted generation that has none", async () => {
    const { daemon, store } = setup();
    daemon.tables.prediction.push({ ...rowOfWinner(), id: "g-old" });
    const accepted = await required(store.acceptGeneration, "acceptGeneration")({ userId: OWNER, input: INPUT });
    expect(accepted.created).toBe(false);
    expect(accepted.attempt.generation_id).toBe("g-old");
    expect(daemon.tables.generation_attempt).toHaveLength(1);
  });
});

function rowOfWinner(): Row {
  return {
    user_id: OWNER,
    provider: "fal_ai",
    model: "fal-ai/flux",
    status: "pending",
    lifecycle_owner: "durable",
    submission_status: "accepted",
    provider_status: "unknown",
    output_status: "pending",
    attachment_status: "pending",
    idempotency_key: "fal_ai:req-1",
    input_fingerprint: "fp-1",
    lease_version: 0,
    attempt_count: 0,
    reconcile_attempts: 0
  };
}

describe("generation leases", () => {
  let daemon: FakeDaemon;
  let store: ProcessingContextModelInterfaces;
  let id: string;
  beforeEach(async () => {
    ({ daemon, store } = setup());
    id = (await required(store.acceptGeneration, "acceptGeneration")({ userId: OWNER, input: INPUT })).generation.id;
  });

  it("reads a generation, with its parameters only on request", async () => {
    const get = required(store.getGeneration, "getGeneration");
    expect((await get({ userId: OWNER, id }))?.parameters).toBeUndefined();
    expect((await get({ userId: OWNER, id, includeParameters: true }))?.parameters).toEqual({ prompt: "a fox" });
    expect(await get({ userId: OWNER, id: "missing" })).toBeNull();
  });

  it("leaves the parameters column out of the read of a generation without them", async () => {
    const get = required(store.getGeneration, "getGeneration");
    const full = await get({ userId: OWNER, id, includeParameters: true });
    const lean = await get({ userId: OWNER, id });
    const [leanRead, fullRead] = [daemon.sent("rows.list").at(-1), daemon.sent("rows.list").at(-2)];
    expect(fullRead?.params.columns).toBeUndefined();
    expect(leanRead?.params.columns).toEqual(expect.any(Array));
    expect(leanRead?.params.columns).not.toContain("parameters");
    const { parameters, ...rest } = required(full, "generation");
    expect(parameters).toEqual({ prompt: "a fox" });
    expect(lean).toEqual(rest);
  });

  it("claims a free lease once, and again only after it expires", async () => {
    const claim = required(store.claimGenerationLease, "claimGenerationLease");
    const first = await claim({ userId: OWNER, id, workerId: "w1", now: NOW, expiresAt: LATER });
    expect(first.ok && first.row).toMatchObject({ lease_owner: "w1", lease_expires_at: LATER, lease_version: 1 });
    expect(await claim({ userId: OWNER, id, workerId: "w2", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
    const expired = await claim({ userId: OWNER, id, workerId: "w2", now: LATER, expiresAt: "2026-03-01T10:10:00.000Z" });
    expect(expired.ok && expired.row.lease_version).toBe(2);
    expect(await claim({ userId: OWNER, id: "missing", workerId: "w1", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "not_found" });
    const patch = daemon.sent("rows.patch")[0];
    expect(patch?.payload).toMatchObject({
      kind: "prediction",
      id,
      expect: { lifecycle_owner: "durable", lease_owner: null, lease_expires_at: null, lease_version: 0, status: "pending" },
      set: { lease_owner: "w1", lease_expires_at: LATER, lease_version: 1 }
    });
  });

  it("loses a claim to a worker that claimed between the read and the write", async () => {
    const claim = required(store.claimGenerationLease, "claimGenerationLease");
    daemon.beforeWrite = () => {
      daemon.beforeWrite = undefined;
      Object.assign(required(daemon.row("prediction", id), "row"), { lease_owner: "w0", lease_expires_at: LATER, lease_version: 1 });
    };
    expect(await claim({ userId: OWNER, id, workerId: "w1", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
    expect(daemon.row("prediction", id)?.lease_owner).toBe("w0");
  });

  it("claims a settled generation only while its output is not ready and succeeded", async () => {
    const claim = required(store.claimGenerationLease, "claimGenerationLease");
    const row = required(daemon.row("prediction", id), "row");
    Object.assign(row, { status: "completed", output_status: "ready", provider_status: "succeeded" });
    expect(await claim({ userId: OWNER, id, workerId: "w1", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
    row.output_status = "saving";
    expect((await claim({ userId: OWNER, id, workerId: "w1", now: NOW, expiresAt: LATER })).ok).toBe(true);
    Object.assign(row, { lifecycle_owner: "legacy", lease_owner: null, status: "running" });
    expect(await claim({ userId: OWNER, id, workerId: "w1", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
  });

  it("renews, binds and transitions under the held lease version only", async () => {
    const claimed = await required(store.claimGenerationLease, "claimGenerationLease")({ userId: OWNER, id, workerId: "w1", now: NOW, expiresAt: LATER });
    expect(claimed.ok).toBe(true);
    const fence = { userId: OWNER, id, workerId: "w1", leaseVersion: 1 };
    const renew = required(store.renewGenerationLease, "renewGenerationLease");
    expect(await renew({ ...fence, expiresAt: "2026-03-01T10:09:00.000Z" })).toEqual({ ok: true });
    expect(await renew({ ...fence, leaseVersion: 0, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
    const bind = required(store.bindGenerationRequest, "bindGenerationRequest");
    expect(await bind({ ...fence, providerRequestId: "fal-1" })).toEqual({ ok: true });
    expect(daemon.row("prediction", id)).toMatchObject({ provider_request_id: "fal-1", submission_status: "submitted", provider_status: "queued" });
    expect(await bind({ ...fence, providerRequestId: "fal-2" })).toEqual({ ok: false, error: "conflict" });
    const transition = required(store.transitionGeneration, "transitionGeneration");
    const moved = await transition({ ...fence, set: { status: "running", provider_status: "running", error: undefined } });
    expect(moved.ok && moved.row.status).toBe("running");
    const unchanged = await transition({ ...fence, set: {} });
    expect(unchanged.ok && unchanged.row.status).toBe("running");
    expect(await transition({ ...fence, workerId: "w2", set: {} })).toEqual({ ok: false, error: "conflict" });
    expect(await transition({ ...fence, workerId: "w2", set: { status: "failed" } })).toEqual({ ok: false, error: "conflict" });
    expect(await transition({ ...fence, id: "missing", set: {} })).toEqual({ ok: false, error: "not_found" });
  });

  it("settles the attachments of a durable generation that still has them open", async () => {
    const settle = required(store.settleGenerationAttachments, "settleGenerationAttachments");
    expect(await settle({ userId: OWNER, id, status: "attached" })).toEqual({ ok: true });
    expect(daemon.row("prediction", id)).toMatchObject({ attachment_status: "attached", next_check_at: null });
    expect(await settle({ userId: OWNER, id, status: "superseded" })).toEqual({ ok: false, error: "conflict" });
    expect(await settle({ userId: OWNER, id: "missing", status: "attached" })).toEqual({ ok: false, error: "not_found" });
  });

  it("records a cancellation request of an open durable generation", async () => {
    const cancel = required(store.requestGenerationCancellation, "requestGenerationCancellation");
    expect(await cancel({ userId: OWNER, id, now: LATER })).toEqual({ ok: true });
    expect(daemon.row("prediction", id)?.cancel_requested_at).toBe(LATER);
    required(daemon.row("prediction", id), "row").status = "completed";
    expect(await cancel({ userId: OWNER, id, now: LATER })).toEqual({ ok: false, error: "conflict" });
    expect(await cancel({ userId: OWNER, id: "missing", now: LATER })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("attempt leases", () => {
  let daemon: FakeDaemon;
  let store: ProcessingContextModelInterfaces;
  let attemptId: string;
  beforeEach(async () => {
    ({ daemon, store } = setup());
    attemptId = (await required(store.acceptGeneration, "acceptGeneration")({ userId: OWNER, input: INPUT })).attempt.id;
  });

  it("reads, claims, renews, binds and transitions an attempt", async () => {
    expect((await required(store.getGenerationAttempt, "getGenerationAttempt")({ userId: OWNER, id: attemptId }))?.id).toBe(attemptId);
    expect(await required(store.getGenerationAttempt, "getGenerationAttempt")({ userId: OWNER, id: "missing" })).toBeNull();
    const claim = required(store.claimAttemptLease, "claimAttemptLease");
    const claimed = await claim({ userId: OWNER, id: attemptId, workerId: "w1", now: NOW, expiresAt: LATER });
    expect(claimed.ok && claimed.row).toMatchObject({ lease_owner: "w1", lease_version: 1, updated_at: NOW });
    expect(await claim({ userId: OWNER, id: attemptId, workerId: "w2", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
    expect(await claim({ userId: OWNER, id: "missing", workerId: "w2", now: NOW, expiresAt: LATER })).toEqual({ ok: false, error: "not_found" });
    const fence = { userId: OWNER, id: attemptId, workerId: "w1", leaseVersion: 1 };
    expect(await required(store.renewAttemptLease, "renewAttemptLease")({ ...fence, expiresAt: LATER })).toEqual({ ok: true });
    expect(await required(store.renewAttemptLease, "renewAttemptLease")({ ...fence, leaseVersion: 9, expiresAt: LATER })).toEqual({ ok: false, error: "conflict" });
    const bind = required(store.bindAttemptRequest, "bindAttemptRequest");
    expect(await bind({ ...fence, providerRequestId: "fal-1" })).toEqual({ ok: true });
    expect(await bind({ ...fence, providerRequestId: "fal-2" })).toEqual({ ok: false, error: "conflict" });
    expect(daemon.row("generation_attempt", attemptId)).toMatchObject({ provider_request_id: "fal-1", provider_status: "queued" });
    const moved = await required(store.transitionAttempt, "transitionAttempt")({ ...fence, set: { provider_status: "succeeded", check_attempts: 2 } });
    expect(moved.ok && moved.row).toMatchObject({ provider_status: "succeeded", check_attempts: 2 });
    expect(await required(store.transitionAttempt, "transitionAttempt")({ ...fence, leaseVersion: 0, set: {} })).toEqual({ ok: false, error: "conflict" });
  });
});

describe("listDueGenerationAttempts", () => {
  it("merges the unfinished and the succeeded due attempts in check order", async () => {
    const { daemon, store } = setup();
    daemon.tables.prediction.push({ ...rowOfWinner(), id: "g" });
    const attempt = (id: string, fields: Row): void => {
      daemon.tables.generation_attempt.push({
        id,
        generation_id: "g",
        attempt_number: daemon.tables.generation_attempt.length + 1,
        provider: "fal_ai",
        submission_status: "submitted",
        provider_status: "queued",
        lease_version: 0,
        created_at: "2026-03-01T09:00:00.000Z",
        updated_at: "2026-03-01T09:00:00.000Z",
        ...fields
      });
    };
    attempt("a-null", { next_check_at: null });
    attempt("a-early", { next_check_at: "2026-03-01T09:30:00.000Z" });
    attempt("a-now", { next_check_at: NOW, provider_status: "succeeded" });
    attempt("a-late", { next_check_at: LATER });
    attempt("a-done", { next_check_at: null, provider_status: "succeeded" });
    attempt("a-held", { next_check_at: null, lease_owner: "w", lease_expires_at: LATER });
    attempt("a-expired", { next_check_at: "2026-03-01T09:45:00.000Z", lease_owner: "w", lease_expires_at: NOW });
    attempt("a-other", { next_check_at: null, provider: "replicate" });
    attempt("a-closed", { next_check_at: null, submission_status: "failed" });
    const due = required(store.listDueGenerationAttempts, "listDueGenerationAttempts");
    const found = await due({ userId: null, now: NOW, limit: 10 });
    expect(found.map((row) => row.id)).toEqual(["a-null", "a-early", "a-expired", "a-now"]);
    expect(found.every((row) => row.user_id === OWNER)).toBe(true);
    expect((await due({ userId: OWNER, now: NOW, limit: 2 })).map((row) => row.id)).toEqual(["a-null", "a-early"]);
    const lists = daemon.sent("rows.list").map((entry) => entry.params);
    expect(lists[1]).toMatchObject({
      kind: "generation_attempt",
      where: [
        { column: "provider", op: "=", value: "fal_ai" },
        { column: "submission_status", op: "in" },
        { column: "provider_status", op: "=", value: "succeeded" },
        { column: "next_check_at", op: "<", value: `${NOW}\u0000` }
      ],
      order: [{ column: "next_check_at" }, { column: "created_at" }]
    });
  });
});

describe("outputs and attachments", () => {
  let daemon: FakeDaemon;
  let store: ProcessingContextModelInterfaces;
  let generationId: string;
  let attemptId: string;
  const fence = (): { attemptId: string; workerId: string; leaseVersion: number } => ({ attemptId, workerId: "w1", leaseVersion: 1 });

  beforeEach(async () => {
    ({ daemon, store } = setup());
    const accepted = await required(store.acceptGeneration, "acceptGeneration")({ userId: OWNER, input: INPUT });
    generationId = accepted.generation.id;
    attemptId = accepted.attempt.id;
    await required(store.claimAttemptLease, "claimAttemptLease")({ userId: OWNER, id: attemptId, workerId: "w1", now: NOW, expiresAt: LATER });
  });

  const record = async (key = "images", index = 0) =>
    required(store.recordGenerationOutput, "recordGenerationOutput")({
      userId: OWNER,
      generationId,
      attemptId,
      outputKey: key,
      outputIndex: index,
      outputType: "image",
      providerRef: `https://fal.media/${key}-${index}.png`
    });

  it("records an output once by its identity and lists the outputs of an attempt", async () => {
    const first = await record("images", 1);
    expect(first).toMatchObject({ generation_id: generationId, attempt_id: attemptId, output_index: 1, status: "pending", output_type: "image" });
    expect(await record("images", 1)).toEqual(first);
    await record("images", 0);
    expect(daemon.tables.generation_output).toHaveLength(2);
    const listed = await required(store.listGenerationOutputs, "listGenerationOutputs")({ userId: OWNER, attemptId });
    expect(listed.map((row) => row.output_index)).toEqual([0, 1]);
  });

  it("throws for an output whose attempt belongs to another generation", async () => {
    daemon.tables.prediction.push({ ...rowOfWinner(), id: "g2", idempotency_key: "other" });
    daemon.tables.generation_attempt.push({ id: "a2", generation_id: "g2", attempt_number: 1, provider: "fal_ai", created_at: NOW, updated_at: NOW });
    await expect(
      required(store.recordGenerationOutput, "recordGenerationOutput")({ userId: OWNER, generationId, attemptId: "a2", outputKey: "images" })
    ).rejects.toThrow("Output attempt does not belong to generation");
  });

  it("answers the row of a racing record of the same output", async () => {
    daemon.beforeWrite = (method, body) => {
      if (method !== "rows.put") return;
      daemon.beforeWrite = undefined;
      daemon.tables.generation_output.push({ ...(body.row as Row), id: "raced" });
    };
    expect((await record()).id).toBe("raced");
  });

  it("saves output state under the attempt lease, and keeps a ready output ready", async () => {
    const output = await record();
    const save = required(store.saveGenerationOutput, "saveGenerationOutput");
    const staged = { handle: "h1", assetId: "asset-1" };
    const saving = await save({ userId: OWNER, id: output.id, state: { status: "saving", pending_import: staged }, fence: fence() });
    expect(saving.ok && saving.row).toMatchObject({ status: "saving", pending_import: staged, updated_at: NOW });
    expect(await save({ userId: OWNER, id: output.id, state: { status: "saving" }, fence: { ...fence(), leaseVersion: 7 } })).toEqual({ ok: false, error: "conflict" });
    expect(await save({ userId: OWNER, id: output.id, state: { status: "saving" }, fence: { ...fence(), attemptId: "other" } })).toEqual({ ok: false, error: "conflict" });
    expect(await save({ userId: OWNER, id: "missing", state: { status: "saving" }, fence: fence() })).toEqual({ ok: false, error: "not_found" });
    required(daemon.row("generation_output", output.id), "row").status = "ready";
    expect(await save({ userId: OWNER, id: output.id, state: { status: "retrying" }, fence: fence() })).toEqual({ ok: false, error: "conflict" });
  });

  it("confirms the staged import once, and a replay of the same asset changes nothing", async () => {
    const output = await record();
    const save = required(store.saveGenerationOutput, "saveGenerationOutput");
    await save({ userId: OWNER, id: output.id, state: { status: "saving", pending_import: { handle: "h1", assetId: "asset-1" } }, fence: fence() });
    const confirm = required(store.confirmGenerationOutput, "confirmGenerationOutput");
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-2", fence: fence() })).toEqual({ ok: false, error: "conflict" });
    const confirmed = await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", storageKey: "asset-1.png", fence: fence() });
    expect(confirmed.ok && confirmed.row).toMatchObject({ status: "ready", asset_id: "asset-1", pending_import: null, storage_key: "asset-1.png", error: null });
    const replay = await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: fence() });
    expect(replay.ok).toBe(true);
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: { ...fence(), leaseVersion: 9 } })).toEqual({ ok: false, error: "conflict" });
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-3", fence: fence() })).toEqual({ ok: false, error: "conflict" });
    expect(await confirm({ userId: OWNER, id: "missing", assetId: "asset-1", fence: fence() })).toEqual({ ok: false, error: "not_found" });
  });

  it("refuses a replayed confirm of a ready output once the lease moved on", async () => {
    const output = await record();
    const confirm = required(store.confirmGenerationOutput, "confirmGenerationOutput");
    expect((await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: fence() })).ok).toBe(true);
    Object.assign(required(daemon.row("generation_attempt", attemptId), "attempt"), { lease_owner: "w2", lease_version: 2 });
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: fence() })).toEqual({ ok: false, error: "conflict" });
  });

  it("keeps a pending import that a save wrote after the confirm read the output", async () => {
    const output = await record();
    const save = required(store.saveGenerationOutput, "saveGenerationOutput");
    await save({ userId: OWNER, id: output.id, state: { status: "saving", pending_import: { handle: "h1", assetId: "asset-1" } }, fence: fence() });
    const newer = { handle: "h2", assetId: "asset-1" };
    daemon.beforeWrite = (method) => {
      if (method !== "rows.batch") return;
      daemon.beforeWrite = undefined;
      // The daemon's patch of a save adds 1 to row_version.
      const row = required(daemon.row("generation_output", output.id), "row");
      Object.assign(row, { pending_import: newer, updated_at: LATER, row_version: Number(row.row_version) + 1 });
    };
    const confirm = required(store.confirmGenerationOutput, "confirmGenerationOutput");
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: fence() })).toEqual({ ok: false, error: "conflict" });
    expect(daemon.row("generation_output", output.id)).toMatchObject({ status: "saving", pending_import: newer });
  });

  it("keeps a pending import that a save wrote in the same millisecond after the confirm read the output", async () => {
    const output = await record();
    const save = required(store.saveGenerationOutput, "saveGenerationOutput");
    await save({ userId: OWNER, id: output.id, state: { status: "saving", pending_import: { handle: "h1", assetId: "asset-1" } }, fence: fence() });
    const newer = { handle: "h2", assetId: "asset-1" };
    daemon.beforeWrite = (method) => {
      if (method !== "rows.batch") return;
      daemon.beforeWrite = undefined;
      // The daemon's patch of a save: updated_at stays NOW, row_version adds 1.
      const row = required(daemon.row("generation_output", output.id), "row");
      Object.assign(row, { pending_import: newer, updated_at: NOW, row_version: Number(row.row_version) + 1 });
    };
    const confirm = required(store.confirmGenerationOutput, "confirmGenerationOutput");
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: fence() })).toEqual({ ok: false, error: "conflict" });
    expect(daemon.row("generation_output", output.id)).toMatchObject({ status: "saving", pending_import: newer });
  });

  it("answers a confirm that lost a race to a confirm of the same asset as a replay", async () => {
    const output = await record();
    const racedBy = (id: string, assetId: string): void => {
      daemon.beforeWrite = (method) => {
        if (method !== "rows.batch") return;
        daemon.beforeWrite = undefined;
        Object.assign(required(daemon.row("generation_output", id), "row"), { status: "ready", asset_id: assetId, updated_at: LATER });
      };
    };
    const confirm = required(store.confirmGenerationOutput, "confirmGenerationOutput");
    racedBy(output.id, "asset-1");
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: fence() })).toMatchObject({
      ok: true,
      row: { status: "ready", asset_id: "asset-1" }
    });
    const other = await record("images", 1);
    racedBy(other.id, "asset-2");
    expect(await confirm({ userId: OWNER, id: other.id, assetId: "asset-3", fence: fence() })).toEqual({ ok: false, error: "conflict" });
    expect(daemon.row("generation_output", other.id)?.asset_id).toBe("asset-2");
  });

  it("refuses a confirm under a stale lease", async () => {
    const output = await record();
    const confirm = required(store.confirmGenerationOutput, "confirmGenerationOutput");
    expect(await confirm({ userId: OWNER, id: output.id, assetId: "asset-1", fence: { ...fence(), workerId: "w2" } })).toEqual({ ok: false, error: "conflict" });
    expect(daemon.row("generation_output", output.id)?.status).toBe("pending");
  });

  it("tracks an attachment once and moves it under the attempt lease", async () => {
    const output = await record();
    const track = required(store.trackGenerationAttachment, "trackGenerationAttachment");
    const attachment = await track({ userId: OWNER, generationId, outputId: output.id, targetType: "timeline", targetId: "tl1", selected: true });
    expect(attachment).toMatchObject({ output_id: output.id, status: "pending", selected: true });
    expect(await track({ userId: OWNER, generationId, outputId: output.id, targetType: "timeline", targetId: "tl1" })).toEqual(attachment);
    await expect(track({ userId: OWNER, generationId, outputId: "missing", targetType: "timeline", targetId: "tl1" })).rejects.toThrow(
      "Attachment output does not belong to generation"
    );
    const move = required(store.transitionGenerationAttachment, "transitionGenerationAttachment");
    const moved = await move({ userId: OWNER, id: attachment.id, change: { status: "attached" }, fence: fence() });
    expect(moved.ok && moved.row.status).toBe("attached");
    expect(await move({ userId: OWNER, id: attachment.id, change: { status: "target_deleted" }, fence: { ...fence(), leaseVersion: 3 } })).toEqual({ ok: false, error: "conflict" });
    expect(await move({ userId: OWNER, id: attachment.id, change: { status: "target_deleted" }, fence: { ...fence(), attemptId: "other" } })).toEqual({ ok: false, error: "conflict" });
    expect(await move({ userId: OWNER, id: "missing", change: { status: "target_deleted" }, fence: fence() })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("ledger rows", () => {
  it("creates a legacy row, updates it under its expect, and reads it by request id", async () => {
    const { daemon, store, clock } = setup();
    const create = required(store.createGenerationRecord, "createGenerationRecord");
    const created = await create({ userId: OWNER, row: { id: "l1", provider: "openai", model: "gpt", status: "running", request_id: "r1", cost: 0.5 } });
    expect(created.ok && created.row).toMatchObject({ id: "l1", user_id: OWNER, lifecycle_owner: "legacy", created_at: NOW, cost: 0.5 });
    expect(await create({ userId: OWNER, row: { id: "l1", provider: "openai", model: "gpt", status: "running" } })).toEqual({ ok: false, error: "conflict" });
    clock.now = new Date(LATER);
    await create({ userId: OWNER, row: { id: "l2", provider: "openai", model: "gpt", status: "running", request_id: "r1" } });
    await create({ userId: OWNER, row: { id: "l3", provider: "openai", model: "gpt", status: "running", request_id: "r2", parameters: { a: 1 } } });

    const update = required(store.updateGenerationRecord, "updateGenerationRecord");
    const closed = await update({ userId: OWNER, id: "l1", set: { status: "completed", asset_ids: ["x"] }, expect: { status: "running" } });
    expect(closed.ok && closed.row).toMatchObject({ status: "completed", asset_ids: ["x"] });
    expect(await update({ userId: OWNER, id: "l1", set: { status: "failed" }, expect: { status: "running" } })).toEqual({ ok: false, error: "conflict" });
    expect(await update({ userId: OWNER, id: "missing", set: { status: "failed" } })).toEqual({ ok: false, error: "not_found" });
    const read = await update({ userId: OWNER, id: "l1", set: {}, expect: { status: "completed" } });
    expect(read.ok).toBe(true);

    const byRequest = required(store.listGenerationsByRequestIds, "listGenerationsByRequestIds");
    expect((await byRequest({ userId: OWNER, requestIds: ["r1", "r2", "r1"] })).map((row) => row.id)).toEqual(["l3", "l2", "l1"]);
    expect((await byRequest({ userId: OWNER, requestIds: ["r2"], includeParameters: true }))[0]?.parameters).toEqual({ a: 1 });
    expect(await byRequest({ userId: OWNER, requestIds: [] })).toEqual([]);
    expect(daemon.sent("rows.list").at(-1)?.params).toMatchObject({ order: [{ column: "created_at", direction: "desc" }] });
  });

  it("lists the settled rows to reconcile and the interrupted rows of an exited process", async () => {
    const { daemon, store } = setup();
    const base = { user_id: OWNER, provider: "fal_ai", model: "m", lease_version: 0, reconcile_attempts: 0 };
    daemon.tables.prediction.push(
      { ...base, id: "r-ok", status: "completed", provider_request_id: "p1", created_at: "2026-03-01T01:00:00.000Z", lifecycle_owner: "legacy" },
      { ...base, id: "r-none", status: "completed", provider_request_id: null, created_at: "2026-03-01T02:00:00.000Z", lifecycle_owner: "legacy" },
      { ...base, id: "r-done", status: "failed", provider_request_id: "p2", reconciled_at: NOW, created_at: "2026-03-01T03:00:00.000Z", lifecycle_owner: "legacy" },
      { ...base, id: "r-tried", status: "failed", provider_request_id: "p3", reconcile_attempts: 5, created_at: "2026-03-01T04:00:00.000Z", lifecycle_owner: "legacy" },
      { ...base, id: "r-open", status: "running", provider_request_id: "p4", created_at: "2026-03-01T05:00:00.000Z", lifecycle_owner: "legacy" },
      { ...base, id: "i-old", status: "running", started_at: "2026-03-01T06:00:00.000Z", lifecycle_owner: "legacy" },
      { ...base, id: "i-durable", status: "running", started_at: "2026-03-01T06:00:00.000Z", lifecycle_owner: "durable" },
      { ...base, id: "i-new", status: "running", started_at: LATER, lifecycle_owner: "legacy" }
    );
    const reconcile = required(store.listGenerationsToReconcile, "listGenerationsToReconcile");
    expect((await reconcile({ userId: null, maxAttempts: 5, limit: 10 })).map((row) => row.id)).toEqual(["r-ok"]);
    const interrupted = required(store.listInterruptedGenerations, "listInterruptedGenerations");
    const found = await interrupted({ userId: null, startedBefore: NOW, limit: 10 });
    expect(found.map((row) => row.id)).toEqual(["i-old"]);
  });
});
