/**
 * The durable fal recovery worker, on the store port. It finishes the
 * generations a stopped process left open: it reads stored webhook
 * deliveries first (full server only), then polls the due attempts, saves
 * their outputs through an injected finalizer and applies their attachment
 * intents through an injected attacher. Every write is fenced by the
 * generation and attempt leases.
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "@nodetool-ai/config";
import type {
  DueGenerationAttempt,
  FalQueueOperations,
  GenerationAttachmentChange,
  GenerationAttachmentRecord,
  GenerationLeaseFence,
  GenerationOutputRecord,
  GenerationOutputState,
  GenerationRecord
} from "@nodetool-ai/runtime";
import type { GenerationAppRunHooks } from "./app-runs.js";
import {
  decodeFalOutputs,
  deterministicFalStorageKey,
  type FalOutputDescriptor
} from "./fal-output-decoder.js";
import type { GenerationStore } from "./store.js";
import type {
  GenerationWebhookDeliveryRecord,
  GenerationWebhookInbox
} from "./webhook-inbox.js";

const log = createLogger("nodetool.generation-services.recovery");

/** An attempt and the user who owns its generation. */
export type RecoveryAttempt = DueGenerationAttempt;

export interface DurableRecoveryProvider {
  queueFor(
    attempt: RecoveryAttempt
  ): FalQueueOperations | Promise<FalQueueOperations>;
}

export interface DurableRecoverySubmission {
  readonly providerRequestId: string;
  readonly endpoint?: string | null;
  readonly gatewayRequestId?: string | null;
}

/** What a finalizer gets for one output whose media is not saved yet. */
export interface RecoveryOutputInput {
  /** The recovery read: `parameters` is not loaded. */
  readonly generation: GenerationRecord;
  readonly attempt: RecoveryAttempt;
  readonly payload: Record<string, unknown>;
  readonly descriptor: FalOutputDescriptor;
  /** The output row, in state `saving`, with any recorded `pending_import`. */
  readonly output: GenerationOutputRecord;
  /** The attempt lease every output write of this pass is fenced by. */
  readonly fence: GenerationLeaseFence;
}

export interface DurableGenerationRecoveryOptions {
  readonly store: GenerationStore;
  /**
   * Recover only this user's generations. Unset or null: every user the
   * store serves, for a host-wide worker.
   */
  readonly userId?: string | null;
  readonly provider: DurableRecoveryProvider;
  /**
   * Stored webhook deliveries, read before the poll. A host with no public
   * address receives none and leaves it out.
   */
  readonly inbox?: GenerationWebhookInbox;
  /** The full server's app-run bookkeeping. */
  readonly appRuns?: GenerationAppRunHooks;
  readonly workerId?: string;
  readonly batchSize?: number;
  readonly leaseMs?: number;
  readonly now?: () => Date;
  /** Submit an accepted, never-submitted attempt. Never call this for
   * `submitting` or `submission_unknown`, because the paid POST is ambiguous.
   * `generation` is read with its `parameters`. */
  readonly submitAccepted?: (
    generation: GenerationRecord,
    attempt: RecoveryAttempt
  ) => Promise<DurableRecoverySubmission>;
  /**
   * Persist provider media and return the output's state. A `ready` state
   * names the asset, and the worker confirms it with
   * `confirmGenerationOutput`, which is safe to replay. A finalizer that
   * stages an import records it on `input.output` under `input.fence` first.
   */
  readonly finalizeOutput?: (
    input: RecoveryOutputInput
  ) => Promise<GenerationOutputState>;
  /** Apply a destination-specific mutation after an output is saved. Returning
   * null leaves the durable attachment intent pending for a later adapter.
   * `generation` is the recovery read, so `parameters` is not loaded. */
  readonly attachOutput?: (input: {
    readonly generation: GenerationRecord;
    readonly attempt: RecoveryAttempt;
    readonly output: GenerationOutputRecord;
    readonly attachment: GenerationAttachmentRecord;
  }) => Promise<GenerationAttachmentChange | null>;
}

export interface DurableRecoveryRunResult {
  readonly deliveries: number;
  readonly polledAttempts: number;
  readonly completed: number;
  readonly failed: number;
  readonly skipped: number;
}

/**
 * How long recovery keeps re-checking an attempt it cannot resolve: a
 * submission that never returned a provider request ID, or a bound request
 * whose status read keeps failing. After this the generation is marked
 * `needs_attention` and the attempt is no longer polled. A provider webhook
 * can still finalize it, because webhook rows are processed independently.
 */
export const UNRESOLVED_ATTEMPT_DEADLINE_MS = 24 * 60 * 60_000;

/** Upper bound of the backoff between re-checks of an unresolved attempt. */
export const UNRESOLVED_ATTEMPT_MAX_BACKOFF_MS = 30 * 60_000;

/** The instant a lease is claimed and when that claim expires. */
interface RecoveryLeaseWindow {
  readonly nowIso: string;
  readonly expiresAt: string;
}

interface LeaseHeartbeat {
  lost(): boolean;
  stop(): void;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parsedRecord(
  value: string | null | undefined
): Record<string, unknown> | null {
  if (!value) return null;
  try {
    return record(JSON.parse(value));
  } catch {
    return null;
  }
}

/** A 400 or 422 queue answer: the provider refused the request itself. */
function isProviderRejection(error: unknown): boolean {
  const status = record(error)?.status;
  return status === 400 || status === 422;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function statusError(value: Record<string, unknown>): string | null {
  const error = value.error ?? value.error_type ?? value.payload_error;
  if (error == null || error === "") return null;
  return typeof error === "string" ? error : JSON.stringify(error);
}

const TERMINAL_ATTACHMENT_STATUSES = new Set([
  "attached",
  "superseded",
  "target_deleted"
]);

function attachmentIntents(
  generation: GenerationRecord
): Array<Record<string, unknown>> {
  return Array.isArray(generation.metadata?.attachments)
    ? generation.metadata.attachments
        .map(record)
        .filter((value): value is Record<string, unknown> => value !== null)
    : [];
}

function isTerminalProjection(generation: GenerationRecord): boolean {
  return (
    (generation.status === "completed" &&
      generation.provider_status === "succeeded" &&
      generation.output_status === "ready") ||
    generation.status === "failed" ||
    generation.status === "cancelled"
  );
}

/**
 * Bounded, lease-fenced finalization. Webhook rows are consumed before queue
 * polling, so a callback that arrived during a process restart wins without
 * spending another provider read. Every write is idempotent and guarded by
 * the generation and attempt lease versions.
 */
export class DurableGenerationRecoveryWorker {
  private readonly store: GenerationStore;
  private readonly userId: string | null;
  private readonly inbox?: GenerationWebhookInbox;
  private readonly appRuns?: GenerationAppRunHooks;
  private readonly provider: DurableRecoveryProvider;
  private readonly workerId: string;
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly now: () => Date;
  private readonly finalizeOutput?: DurableGenerationRecoveryOptions["finalizeOutput"];
  private readonly submitAccepted?: DurableGenerationRecoveryOptions["submitAccepted"];
  private readonly attachOutput?: DurableGenerationRecoveryOptions["attachOutput"];
  private pass: Promise<DurableRecoveryRunResult> | null = null;

  constructor(options: DurableGenerationRecoveryOptions) {
    this.store = options.store;
    this.userId = options.userId ?? null;
    this.inbox = options.inbox;
    this.appRuns = options.appRuns;
    this.provider = options.provider;
    this.workerId = options.workerId ?? `generation-recovery:${randomUUID()}`;
    this.batchSize = Math.max(1, Math.min(options.batchSize ?? 50, 500));
    this.leaseMs = Math.max(
      5_000,
      Math.min(options.leaseMs ?? 60_000, 15 * 60_000)
    );
    this.now = options.now ?? (() => new Date());
    this.finalizeOutput = options.finalizeOutput;
    this.submitAccepted = options.submitAccepted;
    this.attachOutput = options.attachOutput;
  }

  /**
   * One pass at a time per instance. A pass polls the provider item by item,
   * so it can outlast the interval the host runs it on; a second overlapping
   * pass would reclaim leases the first still holds and redo its work.
   */
  async runOnce(): Promise<DurableRecoveryRunResult> {
    if (this.pass) return this.pass;
    this.pass = this.runPass().finally(() => {
      this.pass = null;
    });
    return this.pass;
  }

  /** A lease window measured at the moment of the claim it fences. A batch
   * can take longer than one lease, so a window minted for the whole batch
   * hands its last items an expiry that has already passed. */
  private leaseWindow(): RecoveryLeaseWindow {
    const now = this.now();
    return {
      nowIso: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.leaseMs).toISOString()
    };
  }

  private fenceOf(attempt: RecoveryAttempt): GenerationLeaseFence {
    return {
      attemptId: attempt.id,
      workerId: this.workerId,
      leaseVersion: attempt.lease_version
    };
  }

  private async findAttempt(
    userId: string,
    id: string
  ): Promise<RecoveryAttempt | null> {
    const attempt = await this.store.getGenerationAttempt({ userId, id });
    return attempt ? { ...attempt, user_id: userId } : null;
  }

  private findGeneration(
    userId: string,
    id: string
  ): Promise<GenerationRecord | null> {
    return this.store.getGeneration({ userId, id });
  }

  private async claimAttempt(
    attempt: RecoveryAttempt,
    nowIso: string,
    expiresAt: string
  ): Promise<RecoveryAttempt | null> {
    const claimed = await this.store.claimAttemptLease({
      userId: attempt.user_id,
      id: attempt.id,
      workerId: this.workerId,
      now: nowIso,
      expiresAt
    });
    return claimed.ok ? { ...claimed.row, user_id: attempt.user_id } : null;
  }

  private async claimGeneration(
    generation: GenerationRecord,
    nowIso: string,
    expiresAt: string
  ): Promise<GenerationRecord | null> {
    const claimed = await this.store.claimGenerationLease({
      userId: generation.user_id,
      id: generation.id,
      workerId: this.workerId,
      now: nowIso,
      expiresAt
    });
    return claimed.ok ? claimed.row : null;
  }

  private async transitionAttempt(
    attempt: RecoveryAttempt,
    leaseVersion: number,
    set: Parameters<GenerationStore["transitionAttempt"]>[0]["set"]
  ): Promise<boolean> {
    const written = await this.store.transitionAttempt({
      userId: attempt.user_id,
      id: attempt.id,
      workerId: this.workerId,
      leaseVersion,
      set
    });
    return written.ok;
  }

  private async transitionGeneration(
    generation: GenerationRecord,
    leaseVersion: number,
    set: Parameters<GenerationStore["transitionGeneration"]>[0]["set"]
  ): Promise<boolean> {
    const written = await this.store.transitionGeneration({
      userId: generation.user_id,
      id: generation.id,
      workerId: this.workerId,
      leaseVersion,
      set
    });
    return written.ok;
  }

  private async saveOutput(
    attempt: RecoveryAttempt,
    outputId: string,
    state: GenerationOutputState
  ): Promise<GenerationOutputRecord | null> {
    const fence = this.fenceOf(attempt);
    const written =
      state.status === "ready" && state.asset_id
        ? await this.store.confirmGenerationOutput({
            userId: attempt.user_id,
            id: outputId,
            assetId: state.asset_id,
            ...(state.storage_key !== undefined && {
              storageKey: state.storage_key
            }),
            fence
          })
        : await this.store.saveGenerationOutput({
            userId: attempt.user_id,
            id: outputId,
            state,
            fence
          });
    return written.ok ? written.row : null;
  }

  private outputs(attempt: RecoveryAttempt): Promise<GenerationOutputRecord[]> {
    return this.store.listGenerationOutputs({
      userId: attempt.user_id,
      attemptId: attempt.id
    });
  }

  private async runPass(): Promise<DurableRecoveryRunResult> {
    const result = {
      deliveries: 0,
      polledAttempts: 0,
      completed: 0,
      failed: 0,
      skipped: 0
    };
    const inbox = this.inbox;
    const deliveries = inbox
      ? await inbox.pending(this.now().toISOString(), this.batchSize)
      : [];
    for (const delivery of deliveries) {
      const { nowIso, expiresAt } = this.leaseWindow();
      const claimed = inbox
        ? await inbox.claim(delivery.id, this.workerId, nowIso, expiresAt)
        : null;
      if (!claimed) {
        result.skipped++;
        continue;
      }
      result.deliveries++;
      let outcome: "completed" | "failed" | "skipped";
      try {
        outcome = await this.finalizeDelivery(
          inbox as GenerationWebhookInbox,
          claimed,
          nowIso,
          expiresAt
        );
      } catch (error) {
        // Storage/finalizer failures are retryable infrastructure failures,
        // not provider failures. Leave the leased delivery for its expiry so
        // another bounded pass can retry it.
        log.warn("Could not finalize FAL webhook delivery", {
          deliveryId: claimed.id,
          error: error instanceof Error ? error.message : String(error)
        });
        outcome = "skipped";
      }
      if (outcome === "completed") result.completed++;
      else if (outcome === "failed") result.failed++;
      else result.skipped++;
    }

    const remaining = Math.max(0, this.batchSize - result.deliveries);
    if (remaining > 0) {
      const attempts = await this.store.listDueGenerationAttempts({
        userId: this.userId,
        now: this.now().toISOString(),
        limit: remaining
      });
      for (const attempt of attempts) {
        const { nowIso, expiresAt } = this.leaseWindow();
        let outcome: "completed" | "failed" | "skipped";
        try {
          outcome = await this.pollAttempt(attempt, nowIso, expiresAt);
        } catch (error) {
          log.warn("Could not finalize FAL recovery attempt", {
            attemptId: attempt.id,
            error: error instanceof Error ? error.message : String(error)
          });
          outcome = "skipped";
        }
        result.polledAttempts++;
        if (outcome === "completed") result.completed++;
        else if (outcome === "failed") result.failed++;
        else result.skipped++;
      }
    }
    return result;
  }

  private async finalizeDelivery(
    inbox: GenerationWebhookInbox,
    delivery: GenerationWebhookDeliveryRecord,
    nowIso: string,
    expiresAt: string
  ): Promise<"completed" | "failed" | "skipped"> {
    const target = await inbox.resolve(delivery);
    let attempt =
      target && (this.userId === null || target.userId === this.userId)
        ? await this.findAttempt(target.userId, target.attemptId)
        : null;
    if (!attempt) {
      await inbox.markProcessed(
        delivery.id,
        this.workerId,
        delivery.lease_version,
        "generation attempt no longer exists"
      );
      return "skipped";
    }
    const existingGeneration = await this.findGeneration(
      attempt.user_id,
      attempt.generation_id
    );
    const deliveryStatus = asString(record(delivery.observation)?.status);
    const contradictoryTerminal = existingGeneration
      ? (existingGeneration.status === "completed" &&
          deliveryStatus === "ERROR") ||
        ((existingGeneration.status === "failed" ||
          existingGeneration.status === "cancelled") &&
          deliveryStatus === "OK")
      : false;
    if (contradictoryTerminal) {
      if (!attempt.provider_request_id) return "skipped";
      let recheck: string;
      try {
        const queue = await this.provider.queueFor(attempt);
        const binding = await queue.bind({
          provider: "fal_ai",
          endpoint: attempt.endpoint ?? "",
          providerRequestId: attempt.provider_request_id,
          requestId: attempt.provider_request_id
        });
        const observation = await queue.wait(binding, {
          signal: AbortSignal.timeout(5_000),
          pollIntervalMs: 500
        });
        recheck = `provider recheck reported ${observation.state}`;
      } catch (error) {
        const state =
          error && typeof error === "object" && "state" in error
            ? asString(error.state)
            : null;
        if (!state) return "skipped";
        recheck = `provider recheck reported ${state}`;
      }
      await inbox.markConflictProcessed(
        delivery.id,
        this.workerId,
        delivery.lease_version,
        `callback status ${deliveryStatus} contradicts terminal generation ${existingGeneration?.status}; ${recheck}`
      );
      return "skipped";
    }
    if (existingGeneration && isTerminalProjection(existingGeneration)) {
      if (
        attempt.provider_request_id &&
        attempt.provider_request_id !== delivery.provider_request_id
      ) {
        await inbox.markConflictProcessed(
          delivery.id,
          this.workerId,
          delivery.lease_version,
          "callback request ID conflicts with the bound attempt"
        );
        return "skipped";
      }
      const claimed = await this.claimAttempt(attempt, nowIso, expiresAt);
      if (!claimed) return "skipped";
      const outputs = await this.outputs(claimed);
      const attachments = await this.retryPendingAttachments(
        claimed,
        existingGeneration,
        outputs
      );
      if (attachments === "skipped") return "skipped";
      await this.settleAttachmentProjection(existingGeneration, attachments);
      const nextCheckAt =
        attachments === "pending"
          ? new Date(this.now().getTime() + this.leaseMs).toISOString()
          : null;
      if (
        !(await this.transitionAttempt(claimed, claimed.lease_version, {
          submission_status: "submitted",
          provider_status:
            existingGeneration.status === "completed"
              ? "succeeded"
              : existingGeneration.status === "cancelled"
                ? "cancelled"
                : "failed",
          last_error: existingGeneration.error ?? null,
          next_check_at: nextCheckAt
        }))
      )
        return "skipped";
      await inbox.markProcessed(
        delivery.id,
        this.workerId,
        delivery.lease_version,
        null
      );
      return "skipped";
    }
    const claimed = await this.claimAttempt(attempt, nowIso, expiresAt);
    if (!claimed) return "skipped";
    attempt = claimed;
    let observation: unknown = delivery.observation;
    if (!attempt.provider_request_id) {
      try {
        const generation = await this.findGeneration(
          attempt.user_id,
          attempt.generation_id
        );
        if (!generation) return "skipped";
        const queue = await this.provider.queueFor(attempt);
        const binding = await queue.bind({
          provider: "fal_ai",
          endpoint: attempt.endpoint ?? "",
          providerRequestId: delivery.provider_request_id,
          requestId: delivery.provider_request_id
        });
        const verified = await queue.wait(binding, {
          signal: AbortSignal.timeout(5_000),
          pollIntervalMs: 500
        });
        const adopted = (
          await this.store.bindAttemptRequest({
            userId: attempt.user_id,
            id: attempt.id,
            workerId: this.workerId,
            leaseVersion: attempt.lease_version,
            providerRequestId: delivery.provider_request_id
          })
        ).ok;
        if (!adopted) {
          const current = await this.findAttempt(attempt.user_id, attempt.id);
          if (current?.provider_request_id !== delivery.provider_request_id) {
            await inbox.markConflictProcessed(
              delivery.id,
              this.workerId,
              delivery.lease_version,
              "callback request ID could not be authenticated to the attempt"
            );
            return "skipped";
          }
        }
        observation = verified;
        attempt =
          (await this.findAttempt(attempt.user_id, attempt.id)) ?? attempt;
      } catch {
        return "skipped";
      }
    } else if (attempt.provider_request_id !== delivery.provider_request_id) {
      await inbox.markConflictProcessed(
        delivery.id,
        this.workerId,
        delivery.lease_version,
        "callback request ID conflicts with the bound attempt"
      );
      return "skipped";
    }
    const callback = record(observation);
    const callbackStatus = asString(callback?.status);
    // fal OK callbacks can omit the result or report payload_error. They are
    // success evidence, not provider failures. Re-read the authoritative
    // result through the attempt's authenticated queue adapter.
    if (
      callbackStatus === "OK" &&
      (callback?.payload_error != null ||
        (!record(callback?.payload) &&
          !record(callback?.result) &&
          !record(callback?.data)))
    ) {
      try {
        const providerRequestId = attempt.provider_request_id;
        if (!providerRequestId) return "skipped";
        const queue = await this.provider.queueFor(attempt);
        const binding = await queue.bind({
          provider: "fal_ai",
          endpoint: attempt.endpoint ?? "",
          providerRequestId,
          requestId: providerRequestId
        });
        observation = await queue.wait(binding, {
          signal: AbortSignal.timeout(5_000),
          pollIntervalMs: 500
        });
      } catch {
        return "skipped";
      }
    }
    const outcome = await this.finalizeAttempt(
      attempt,
      observation,
      nowIso,
      expiresAt,
      true
    );
    if (outcome === "skipped") return "skipped";
    await inbox.markProcessed(
      delivery.id,
      this.workerId,
      delivery.lease_version,
      outcome === "failed" ? "provider returned an error" : null
    );
    return outcome;
  }

  private async pollAttempt(
    attempt: RecoveryAttempt,
    nowIso: string,
    expiresAt: string
  ): Promise<"completed" | "failed" | "skipped"> {
    const claimed = await this.claimAttempt(attempt, nowIso, expiresAt);
    if (!claimed) return "skipped";
    const generation = await this.findGeneration(
      claimed.user_id,
      claimed.generation_id
    );
    if (!generation) return "skipped";
    if (isTerminalProjection(generation)) {
      const storedOutputs = await this.outputs(claimed);
      const attachments = await this.retryPendingAttachments(
        claimed,
        generation,
        storedOutputs
      );
      if (attachments === "skipped") return "skipped";
      await this.settleAttachmentProjection(generation, attachments);
      await this.transitionAttempt(claimed, claimed.lease_version, {
        submission_status: "submitted",
        provider_status:
          generation.status === "completed"
            ? "succeeded"
            : generation.status === "cancelled"
              ? "cancelled"
              : "failed",
        last_error: generation.error ?? null,
        next_check_at:
          attachments === "pending"
            ? new Date(this.now().getTime() + this.leaseMs).toISOString()
            : null
      });
      return "skipped";
    }
    const storedRetry = await this.retryStoredOutputs(
      claimed,
      generation,
      nowIso,
      expiresAt
    );
    if (storedRetry !== null) return storedRetry;
    if (!claimed.provider_request_id) {
      if (claimed.submission_status === "accepted" && this.submitAccepted) {
        const submitting = await this.transitionAttempt(
          claimed,
          claimed.lease_version,
          { submission_status: "submitting", next_check_at: null }
        );
        if (!submitting) return "skipped";
        try {
          // Recovery reads leave out the parameters, which can embed media.
          // Only a resubmission needs them.
          const submission = await this.submitAccepted(
            (await this.store.getGeneration({
              userId: claimed.user_id,
              id: generation.id,
              includeParameters: true
            })) ?? generation,
            claimed
          );
          if (!submission.providerRequestId)
            throw new Error("submission did not return a request ID");
          const bound = (
            await this.store.bindAttemptRequest({
              userId: claimed.user_id,
              id: claimed.id,
              workerId: this.workerId,
              leaseVersion: claimed.lease_version,
              providerRequestId: submission.providerRequestId
            })
          ).ok;
          if (!bound) return "skipped";
          if (
            !(await this.transitionAttempt(claimed, claimed.lease_version, {
              provider_request_id: submission.providerRequestId,
              gateway_request_id: submission.gatewayRequestId ?? null,
              submission_status: "submitted",
              provider_status: "queued",
              next_check_at: null
            }))
          )
            return "skipped";
          return "skipped";
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          return this.rescheduleUnresolved(
            claimed,
            generation,
            "submission_unknown",
            message,
            nowIso,
            expiresAt
          );
        }
      }
      return this.rescheduleUnresolved(
        claimed,
        generation,
        "submission_unknown",
        claimed.last_error ??
          "Submission ended without a provider request ID",
        nowIso,
        expiresAt
      );
    }
    if (generation.cancel_requested_at || claimed.cancel_requested_at) {
      try {
        const queue = await this.provider.queueFor(claimed);
        if (claimed.endpoint) {
          const binding = await queue.bind({
            provider: "fal_ai",
            endpoint: claimed.endpoint,
            providerRequestId: claimed.provider_request_id,
            requestId: claimed.provider_request_id
          });
          await queue.cancel(binding);
        }
      } catch (error) {
        log.warn("Could not cancel FAL request during recovery", {
          generationId: claimed.generation_id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
    let lastState: string | null = null;
    try {
      const queue = await this.provider.queueFor(claimed);
      const binding = await queue.bind({
        provider: "fal_ai",
        endpoint: claimed.endpoint ?? "",
        providerRequestId: claimed.provider_request_id,
        requestId: claimed.provider_request_id
      });
      const observation = await queue.wait(binding, {
        signal: AbortSignal.timeout(5_000),
        pollIntervalMs: 500,
        onUpdate: (update) => {
          lastState = update.state;
        }
      });
      return this.finalizeAttempt(
        claimed,
        observation,
        nowIso,
        expiresAt,
        true
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // fal answers 400 or 422 for a request it rejected, such as input its
      // content checker flagged. Every later read answers the same, so the
      // generation has failed rather than become unreadable.
      if (isProviderRejection(error)) {
        return this.finalizeAttempt(
          claimed,
          { state: "failed", error: message },
          nowIso,
          expiresAt,
          true
        );
      }
      // The bounded wait times out on any request still in the provider's
      // queue. That is progress, not an unresolved read.
      const inProgress = lastState as string | null;
      if (inProgress === "queued" || inProgress === "running") {
        await this.transitionAttempt(claimed, claimed.lease_version, {
          submission_status: "submitted",
          provider_status: inProgress,
          check_attempts: 0,
          last_error: null,
          next_check_at: new Date(
            this.now().getTime() + Math.min(this.leaseMs, 60_000)
          ).toISOString()
        });
        return "skipped";
      }
      // A bound request remains submitted when a status/result read fails.
      // Only an ambiguous submit is submission_unknown.
      return this.rescheduleUnresolved(
        claimed,
        generation,
        "submitted",
        message,
        nowIso,
        expiresAt
      );
    }
  }

  /**
   * Re-check an attempt recovery cannot resolve with exponential backoff, and
   * stop once it is older than {@link UNRESOLVED_ATTEMPT_DEADLINE_MS}. A
   * stopped attempt's generation becomes `needs_attention` with the reason,
   * so it shows up for a person instead of being polled forever.
   */
  private async rescheduleUnresolved(
    attempt: RecoveryAttempt,
    generation: GenerationRecord,
    submissionStatus: "submitted" | "submission_unknown",
    reason: string,
    nowIso: string,
    expiresAt: string
  ): Promise<"skipped"> {
    const checks = (attempt.check_attempts ?? 0) + 1;
    const nowMs = this.now().getTime();
    const createdMs = Date.parse(attempt.created_at);
    const expired =
      Number.isFinite(createdMs) &&
      nowMs - createdMs >= UNRESOLVED_ATTEMPT_DEADLINE_MS;
    if (expired) {
      const generationLease = await this.claimGeneration(
        generation,
        nowIso,
        expiresAt
      );
      // Another worker holds the generation. Keep the attempt scheduled and
      // stop it on a later pass rather than leave the two rows disagreeing.
      if (generationLease) {
        const error =
          submissionStatus === "submission_unknown"
            ? `Provider submission could not be confirmed within 24 hours: ${reason}`
            : `Provider status could not be read within 24 hours: ${reason}`;
        const projected = await this.transitionGeneration(
          generation,
          generationLease.lease_version,
          {
            status: "needs_attention",
            submission_status: submissionStatus,
            error,
            next_check_at: null
          }
        );
        if (projected) {
          await this.transitionAttempt(attempt, attempt.lease_version, {
            submission_status: submissionStatus,
            provider_status: "unresolved",
            check_attempts: checks,
            last_error: error,
            next_check_at: null
          });
          log.warn("Stopped recovering an unresolved FAL attempt", {
            generationId: generation.id,
            attemptId: attempt.id,
            checks,
            error
          });
          return "skipped";
        }
      }
    }
    // `lookup_generations` answers from the generation row, so the row names
    // the unknown submission too. A held generation lease leaves it for a later pass.
    if (
      submissionStatus === "submission_unknown" &&
      generation.submission_status !== submissionStatus
    ) {
      const generationLease = await this.claimGeneration(
        generation,
        nowIso,
        expiresAt
      );
      if (generationLease) {
        await this.transitionGeneration(
          generation,
          generationLease.lease_version,
          { submission_status: submissionStatus }
        );
      }
    }
    const backoffMs = Math.min(
      this.leaseMs * 2 ** Math.min(checks - 1, 16),
      Math.max(this.leaseMs, UNRESOLVED_ATTEMPT_MAX_BACKOFF_MS)
    );
    await this.transitionAttempt(attempt, attempt.lease_version, {
      submission_status: submissionStatus,
      provider_status: "unknown",
      check_attempts: checks,
      last_error: reason,
      next_check_at: new Date(nowMs + backoffMs).toISOString()
    });
    return "skipped";
  }

  private async finalizeAttempt(
    attempt: RecoveryAttempt,
    rawObservation: unknown,
    nowIso: string,
    expiresAt: string,
    attemptAlreadyClaimed = false
  ): Promise<"completed" | "failed" | "skipped"> {
    const generation = await this.findGeneration(
      attempt.user_id,
      attempt.generation_id
    );
    if (!generation) return "skipped";
    const observation = record(rawObservation) ?? {};
    const status = asString(observation.status);
    const error =
      status === "ERROR" ? statusError(observation) : statusError(observation);
    const payload =
      observation.payload ?? observation.result ?? observation.data;
    const attemptLease = attemptAlreadyClaimed
      ? attempt
      : await this.claimAttempt(attempt, nowIso, expiresAt);
    if (!attemptLease) return "skipped";
    const generationLease = await this.claimGeneration(
      generation,
      nowIso,
      expiresAt
    );
    if (!generationLease) return "skipped";
    const heartbeat = this.startLeaseRenewal(attemptLease, generationLease);
    try {
      return await this.finalizeAttemptWithLeases(
        attempt,
        generation,
        observation,
        status,
        error,
        payload,
        nowIso,
        attemptLease,
        generationLease,
        heartbeat
      );
    } finally {
      heartbeat.stop();
    }
  }


  /** The descriptor of a stored output row, with its deterministic storage key. */
  private storedDescriptor(
    generation: GenerationRecord,
    attempt: RecoveryAttempt,
    output: GenerationOutputRecord,
    rawResult: Record<string, unknown>
  ): FalOutputDescriptor {
    return {
      outputKey: output.output_key,
      outputIndex: output.output_index,
      outputType: output.output_type === "structured" ? "structured" : "media",
      providerRef: output.provider_ref,
      rawResult,
      storageKey: deterministicFalStorageKey(
        generation.id,
        attempt.id,
        output.output_key,
        output.output_index
      ),
      // A finalizer can use these to make a storage retry reuse a
      // deterministic object rather than uploading a second copy.
      existingStorageKey: output.storage_key,
      existingAssetId: output.asset_id
    };
  }

  /**
   * Save one output's media: mark the row `saving`, run the finalizer, and
   * write the state it answers. A finalizer failure leaves the row
   * `retrying`. Null means a lease fence refused a write, so the pass stops.
   */
  private async saveOneOutput(
    generation: GenerationRecord,
    attempt: RecoveryAttempt,
    output: GenerationOutputRecord,
    payload: Record<string, unknown>,
    descriptor: FalOutputDescriptor,
    heartbeat: { lost: () => boolean }
  ): Promise<{
    state: GenerationOutputState;
    row: GenerationOutputRecord | null;
  } | null> {
    const finalizeOutput = this.finalizeOutput;
    const saving = await this.saveOutput(attempt, output.id, {
      status: "saving",
      provider_ref: descriptor.providerRef,
      raw_result: descriptor.rawResult
    });
    if (!saving || heartbeat.lost()) return null;
    if (!finalizeOutput) {
      return { state: { status: "saving" }, row: saving };
    }
    let state: GenerationOutputState;
    try {
      state = await finalizeOutput({
        generation,
        attempt,
        payload,
        descriptor,
        output: saving,
        fence: this.fenceOf(attempt)
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const retrying = await this.saveOutput(attempt, output.id, {
        status: "retrying",
        error: message,
        provider_ref: descriptor.providerRef,
        raw_result: descriptor.rawResult
      });
      if (!retrying) return null;
      return { state: { status: "retrying", error: message }, row: retrying };
    }
    const saved = await this.saveOutput(attempt, output.id, state);
    if (!saved || heartbeat.lost()) return null;
    return { state, row: saved };
  }

  /** Retry durable output saves from the committed raw result before asking
   * fal for a queue result. This is important after result retention expires
   * or after a crash between object upload and the output-row CAS. */
  private async retryStoredOutputs(
    attempt: RecoveryAttempt,
    generation: GenerationRecord,
    nowIso: string,
    expiresAt: string
  ): Promise<"completed" | "failed" | "skipped" | null> {
    const outputs = await this.outputs(attempt);
    if (outputs.length === 0) return null;
    const retryable = outputs.filter(
      (output) =>
        output.status !== "ready" &&
        output.status !== "unavailable" &&
        output.raw_result !== null &&
        this.finalizeOutput !== undefined
    );
    if (retryable.length === 0) {
      const attachments = await this.retryPendingAttachments(
        attempt,
        generation,
        outputs
      );
      if (attachments === "skipped") return "skipped";
      return this.repairFromStoredOutputs(
        attempt,
        generation,
        outputs,
        attachments,
        nowIso,
        expiresAt
      );
    }
    const generationLease = await this.claimGeneration(
      generation,
      nowIso,
      expiresAt
    );
    if (!generationLease) return "skipped";
    const heartbeat = this.startLeaseRenewal(attempt, generationLease);
    try {
      const states = new Map<string, GenerationOutputState>();
      for (const output of outputs) {
        if (output.status === "ready") {
          states.set(output.id, {
            status: "ready",
            storage_key: output.storage_key,
            asset_id: output.asset_id,
            provider_ref: output.provider_ref,
            raw_result: output.raw_result
          });
          continue;
        }
        if (output.status === "unavailable") {
          states.set(output.id, {
            status: "unavailable",
            error: output.error,
            provider_ref: output.provider_ref,
            raw_result: output.raw_result
          });
          continue;
        }
        if (!output.raw_result || !this.finalizeOutput) {
          states.set(output.id, {
            status: output.status as GenerationOutputState["status"]
          });
          continue;
        }
        if (heartbeat.lost()) return "skipped";
        const saved = await this.saveOneOutput(
          generation,
          attempt,
          output,
          output.raw_result,
          this.storedDescriptor(generation, attempt, output, output.raw_result),
          heartbeat
        );
        if (!saved) return "skipped";
        states.set(output.id, saved.state);
      }
      const allReady =
        outputs.length > 0 &&
        outputs.every((output) => states.get(output.id)?.status === "ready");
      const hasRetrying = [...states.values()].some(
        (state) => state.status === "retrying"
      );
      const hasUnavailable = [...states.values()].some(
        (state) => state.status === "unavailable"
      );
      const refreshedOutputs = await this.outputs(attempt);
      const attachments = await this.retryPendingAttachments(
        attempt,
        generation,
        refreshedOutputs
      );
      if (attachments === "skipped") return "skipped";
      const nextCheckAt =
        hasRetrying || attachments === "pending"
          ? new Date(this.now().getTime() + this.leaseMs).toISOString()
          : null;
      const stagedNextCheckAt =
        nextCheckAt ??
        new Date(this.now().getTime() + this.leaseMs).toISOString();
      if (heartbeat.lost()) return "skipped";
      if (
        !(await this.transitionAttempt(attempt, attempt.lease_version, {
          provider_status: "succeeded",
          submission_status: "submitted",
          next_check_at: stagedNextCheckAt
        }))
      )
        return "skipped";
      if (heartbeat.lost()) return "skipped";
      if (
        !(await this.transitionGeneration(
          generation,
          generationLease.lease_version,
          {
            status: allReady ? "completed" : "recovering",
            provider_status: "succeeded",
            output_status: allReady
              ? "ready"
              : hasUnavailable
                ? "unavailable"
                : hasRetrying
                  ? "retrying"
                  : "saving",
            attachment_status:
              attachments === "complete" ? "attached" : "pending",
            asset_ids: [...states.values()]
              .map((state) => state.asset_id)
              .filter((id): id is string => typeof id === "string"),
            next_check_at: nextCheckAt,
            completed_at: allReady ? this.now().toISOString() : null
          }
        ))
      )
        return "skipped";
      if (!nextCheckAt) {
        if (
          !(await this.transitionAttempt(attempt, attempt.lease_version, {
            next_check_at: null
          }))
        ) {
          return "skipped";
        }
      }
      return allReady
        ? "completed"
        : hasUnavailable && !hasRetrying
          ? "failed"
          : "skipped";
    } finally {
      heartbeat.stop();
    }
  }

  /**
   * Commit the terminal generation from output rows that are already settled.
   * The attempt's recorded provider result is the manifest of a complete
   * result: every output identity it names must have a ready or unavailable row
   * before the generation is projected, so a crash halfway through recording a
   * multi-output result still falls back to the provider. Returning null means
   * the state could not be repaired locally.
   */
  private async repairFromStoredOutputs(
    attempt: RecoveryAttempt,
    generation: GenerationRecord,
    outputs: GenerationOutputRecord[],
    attachments: "pending" | "complete" | "skipped" | null,
    nowIso: string,
    expiresAt: string
  ): Promise<"completed" | "failed" | "skipped" | null> {
    const manifest = parsedRecord(attempt.raw_result_ref);
    if (!manifest) return null;
    const byIdentity = new Map(
      outputs.map((output) => [
        `${output.output_key}:${output.output_index}`,
        output
      ])
    );
    const expected = decodeFalOutputs(manifest);
    if (expected.length === 0) {
      return null;
    }
    const resolved = expected.map((descriptor) =>
      byIdentity.get(`${descriptor.outputKey}:${descriptor.outputIndex}`)
    );
    if (
      resolved.some(
        (output) =>
          !output ||
          (output.status !== "ready" && output.status !== "unavailable")
      )
    ) {
      return null;
    }
    const settledOutputs = resolved as GenerationOutputRecord[];
    const allReady = settledOutputs.every(
      (output) => output.status === "ready"
    );
    const generationLease = await this.claimGeneration(
      generation,
      nowIso,
      expiresAt
    );
    if (!generationLease) return "skipped";
    const nextCheckAt =
      attachments === "pending"
        ? new Date(this.now().getTime() + this.leaseMs).toISOString()
        : null;
    if (
      !(await this.transitionGeneration(
        generation,
        generationLease.lease_version,
        {
          status: allReady ? "completed" : "recovering",
          submission_status: "submitted",
          provider_status: "succeeded",
          provider_request_id: attempt.provider_request_id,
          output_status: allReady ? "ready" : "unavailable",
          attachment_status:
            attachments === "complete" ? "attached" : "pending",
          error: null,
          asset_ids: settledOutputs
            .filter((output) => output.status === "ready")
            .map((output) => output.asset_id)
            .filter((id): id is string => typeof id === "string"),
          next_check_at: nextCheckAt,
          completed_at: allReady ? this.now().toISOString() : null
        }
      ))
    )
      return "skipped";
    if (
      !(await this.transitionAttempt(attempt, attempt.lease_version, {
        submission_status: "submitted",
        provider_status: "succeeded",
        last_error: null,
        next_check_at: nextCheckAt
      }))
    )
      return "skipped";
    return allReady ? "completed" : "failed";
  }

  private startLeaseRenewal(
    attempt: RecoveryAttempt,
    generation: GenerationRecord
  ): LeaseHeartbeat {
    let leaseLost = false;
    let stopped = false;
    let renewing = false;
    const renew = async (): Promise<void> => {
      if (stopped || renewing || leaseLost) return;
      renewing = true;
      try {
        const expiresAt = new Date(
          this.now().getTime() + this.leaseMs
        ).toISOString();
        const [attemptRenewed, generationRenewed] = await Promise.all([
          this.store.renewAttemptLease({
            userId: attempt.user_id,
            id: attempt.id,
            workerId: this.workerId,
            leaseVersion: attempt.lease_version,
            expiresAt
          }),
          this.store.renewGenerationLease({
            userId: generation.user_id,
            id: generation.id,
            workerId: this.workerId,
            leaseVersion: generation.lease_version,
            expiresAt
          })
        ]);
        if (!attemptRenewed.ok || !generationRenewed.ok) leaseLost = true;
      } catch {
        leaseLost = true;
      } finally {
        renewing = false;
      }
    };
    const timer = setInterval(
      () => void renew(),
      Math.max(1_000, Math.floor(this.leaseMs / 3))
    );
    return {
      lost: () => leaseLost,
      stop: () => {
        stopped = true;
        clearInterval(timer);
      }
    };
  }

  private async finalizeAttemptWithLeases(
    attempt: RecoveryAttempt,
    generation: GenerationRecord,
    observation: Record<string, unknown>,
    status: string | null,
    error: string | null,
    payload: unknown,
    nowIso: string,
    attemptLease: RecoveryAttempt,
    generationLease: GenerationRecord,
    heartbeat: { lost: () => boolean }
  ): Promise<"completed" | "failed" | "skipped"> {
    if (heartbeat.lost()) return "skipped";
    const queueState = asString(observation.state);
    const terminalFailure =
      status === "ERROR" ||
      queueState === "failed" ||
      queueState === "cancelled";
    const terminalError =
      error ??
      (queueState === "failed"
        ? "provider queue reported failure"
        : queueState === "cancelled"
          ? "provider request was cancelled"
          : status === "ERROR"
            ? "provider returned an error"
            : null);
    if (terminalFailure && terminalError) {
      if (
        !(await this.transitionGeneration(
          generation,
          generationLease.lease_version,
          {
            status: queueState === "cancelled" ? "cancelled" : "failed",
            provider_status:
              queueState === "cancelled" ? "cancelled" : "failed",
            output_status: "unavailable",
            error: terminalError,
            completed_at: nowIso
          }
        ))
      )
        return "skipped";
      if (heartbeat.lost()) return "skipped";
      if (
        !(await this.transitionAttempt(attempt, attemptLease.lease_version, {
          submission_status: "submitted",
          provider_status: queueState === "cancelled" ? "cancelled" : "failed",
          last_error: terminalError,
          next_check_at: null
        }))
      )
        return "skipped";
      return queueState === "cancelled" ? "skipped" : "failed";
    }
    if (queueState === "queued" || queueState === "running") {
      await this.transitionAttempt(attempt, attemptLease.lease_version, {
        submission_status: "submitted",
        provider_status: queueState,
        next_check_at: new Date(
          this.now().getTime() + Math.min(this.leaseMs, 60_000)
        ).toISOString()
      });
      return "skipped";
    }
    if (error) return "skipped";

    const output = record(payload);
    if (!output) {
      log.warn("FAL generation completed without an object payload", {
        generationId: generation.id
      });
      await this.transitionAttempt(attemptLease, attemptLease.lease_version, {
        provider_status: "succeeded",
        next_check_at: new Date(
          this.now().getTime() + this.leaseMs
        ).toISOString()
      });
      return "skipped";
    }
    const descriptors = decodeFalOutputs(output);
    // Record the complete provider result before the first output row is
    // written. A later pass reads it back as the manifest of what this result
    // contains, so a crash before the generation projection can be repaired
    // from the saved rows instead of another paid provider read.
    if (
      !(await this.transitionAttempt(attempt, attemptLease.lease_version, {
        raw_result_ref: JSON.stringify(output)
      }))
    )
      return "skipped";
    const outputStates: GenerationOutputState[] = [];
    const recordedOutputs: GenerationOutputRecord[] = [];
    for (const descriptor of descriptors) {
      const persisted = await this.store.recordGenerationOutput({
        userId: attempt.user_id,
        generationId: generation.id,
        attemptId: attempt.id,
        outputKey: descriptor.outputKey,
        outputIndex: descriptor.outputIndex,
        outputType: descriptor.outputType,
        providerRef: descriptor.providerRef,
        rawResult: descriptor.rawResult
      });
      // A restart after the storage commit must reuse the existing output and
      // asset instead of downloading or creating another asset.
      if (persisted.status === "ready") {
        recordedOutputs.push(persisted);
        outputStates.push({
          status: "ready",
          provider_ref: persisted.provider_ref,
          raw_result: persisted.raw_result,
          storage_key: persisted.storage_key,
          asset_id: persisted.asset_id
        });
        continue;
      }
      if (persisted.status === "unavailable") {
        recordedOutputs.push(persisted);
        outputStates.push({
          status: "unavailable",
          provider_ref: persisted.provider_ref,
          raw_result: persisted.raw_result,
          error: persisted.error
        });
        continue;
      }
      const saved = await this.saveOneOutput(
        generation,
        attemptLease,
        persisted,
        output,
        {
          ...descriptor,
          storageKey: deterministicFalStorageKey(
            generation.id,
            attempt.id,
            descriptor.outputKey,
            descriptor.outputIndex
          ),
          existingStorageKey: persisted.storage_key,
          existingAssetId: persisted.asset_id
        },
        heartbeat
      );
      if (!saved) return "skipped";
      if (saved.row) recordedOutputs.push(saved.row);
      outputStates.push(saved.state);
    }
    const attachments = await this.retryPendingAttachments(
      attemptLease,
      generation,
      recordedOutputs
    );
    if (attachments === "skipped") return "skipped";
    const hasRetryingOutput = outputStates.some(
      (state) => state.status === "retrying"
    );
    const hasUnavailableOutput = outputStates.some(
      (state) => state.status === "unavailable"
    );
    const allReady = outputStates.every((state) => state.status === "ready");
    const nextCheckAt =
      hasRetryingOutput || attachments === "pending"
        ? new Date(this.now().getTime() + this.leaseMs).toISOString()
        : null;
    // Keep the attempt scheduled until the generation projection commits. If
    // a crash or lease loss happens between these writes, the next pass can
    // repair the terminal generation instead of losing the attempt forever.
    const stagedNextCheckAt =
      nextCheckAt ??
      new Date(this.now().getTime() + this.leaseMs).toISOString();
    if (heartbeat.lost()) return "skipped";
    if (
      !(await this.transitionAttempt(attempt, attemptLease.lease_version, {
        submission_status: "submitted",
        provider_status: "succeeded",
        last_error: null,
        next_check_at: stagedNextCheckAt
      }))
    )
      return "skipped";
    if (heartbeat.lost()) return "skipped";
    const projected = await this.transitionGeneration(
      generation,
      generationLease.lease_version,
      {
        status: allReady ? "completed" : "recovering",
        provider_status: "succeeded",
        provider_request_id: attempt.provider_request_id,
        output_status: allReady
          ? "ready"
          : hasUnavailableOutput
            ? "unavailable"
            : hasRetryingOutput
              ? "retrying"
              : "saving",
        // Intent creation is not a destination mutation. Keep it pending
        // until a destination-specific adapter commits the attachment.
        attachment_status:
          attachments === "complete" ? "attached" : "pending",
        error: null,
        asset_ids: outputStates
          .map((state) => state.asset_id)
          .filter((id): id is string => typeof id === "string"),
        next_check_at: nextCheckAt,
        completed_at: allReady ? nowIso : null
      }
    );
    if (!projected) {
      const current = await this.findGeneration(
        generation.user_id,
        generation.id
      );
      const alreadyProjected = current
        ? hasRetryingOutput
          ? current.provider_status === "succeeded" &&
            current.output_status === "retrying"
          : hasUnavailableOutput
            ? current.provider_status === "succeeded" &&
              current.output_status === "unavailable"
            : current.provider_status === "succeeded" &&
              current.output_status === "ready"
        : false;
      if (!alreadyProjected) return "skipped";
    }
    if (!nextCheckAt) {
      if (
        !(await this.transitionAttempt(attempt, attemptLease.lease_version, {
          next_check_at: null
        }))
      )
        return "skipped";
    }
    return allReady ? "completed" : hasUnavailableOutput ? "failed" : "skipped";
  }

  /** Record on the generation that its destination work is done. A generation
   * whose media is saved and ready is terminal and holds no lease, so the
   * projection cannot ride on a fenced transition. */
  private async settleAttachmentProjection(
    generation: GenerationRecord,
    attachments: "pending" | "complete" | "skipped" | null
  ): Promise<void> {
    if (attachments !== "complete") return;
    if (generation.attachment_status === "attached") return;
    await this.store.settleGenerationAttachments({
      userId: generation.user_id,
      id: generation.id,
      status: "attached"
    });
  }

  /** Apply each destination intent independently. A ready output can be
   * retried after its generation is terminal, so attachment work must not be
   * coupled to provider polling or storage retries. */
  private async retryPendingAttachments(
    attempt: RecoveryAttempt,
    generation: GenerationRecord,
    outputs: GenerationOutputRecord[]
  ): Promise<"pending" | "complete" | "skipped" | null> {
    await this.appRuns?.attachOutputs(
      generation,
      outputs.filter((output) => output.status === "ready")
    );
    const intents = attachmentIntents(generation);
    if (intents.length === 0 || !this.attachOutput) return null;
    let pendingCount = 0;
    let unavailableCount = 0;
    for (const intent of intents) {
      const targetType = asString(intent.target_type);
      const targetId = asString(intent.target_id);
      if (!targetType || !targetId) continue;
      const outputKey = asString(intent.output_key);
      const outputIndex =
        typeof intent.output_index === "number" ? intent.output_index : 0;
      // An intent without an output key means "the media this generation
      // produced". A structured row carries no asset, so attaching it could
      // never succeed and would reschedule the attempt forever.
      const output = outputKey
        ? outputs.find(
            (candidate) =>
              candidate.output_key === outputKey &&
              candidate.output_index === outputIndex
          )
        : (outputs.find(
            (candidate) =>
              candidate.output_type === "media" && Boolean(candidate.asset_id)
          ) ??
          outputs.find((candidate) => candidate.output_type === "media") ??
          outputs[0]);
      if (output?.status === "unavailable") {
        unavailableCount++;
        continue;
      }
      if (!output || output.status !== "ready") {
        pendingCount++;
        continue;
      }
      const attachment = await this.store.trackGenerationAttachment({
        userId: generation.user_id,
        generationId: generation.id,
        outputId: output.id,
        targetType,
        targetId,
        selected: intent.selected === true
      });
      if (TERMINAL_ATTACHMENT_STATUSES.has(attachment.status)) continue;
      pendingCount++;
      let change: GenerationAttachmentChange | null;
      try {
        change = await this.attachOutput({
          generation,
          attempt,
          output,
          attachment
        });
      } catch (error) {
        change = {
          status: "retrying",
          error: error instanceof Error ? error.message : String(error)
        };
      }
      if (!change || change.status === "pending") continue;
      const transitioned = await this.store.transitionGenerationAttachment({
        userId: generation.user_id,
        id: attachment.id,
        change,
        fence: this.fenceOf(attempt)
      });
      if (!transitioned.ok) return "skipped";
      if (TERMINAL_ATTACHMENT_STATUSES.has(transitioned.row.status)) {
        pendingCount--;
      }
    }
    if (pendingCount > 0) return "pending";
    if (unavailableCount > 0) return null;
    return "complete";
  }
}
