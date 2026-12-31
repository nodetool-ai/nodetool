/**
 * The durable fal lifecycle of a live generation lives in
 * `@nodetool-ai/generation-services` on the store port. This module binds it
 * to the Drizzle records and the app-run bookkeeping of a full host, for the
 * callers that have no port of their own, and keeps the models-based lease
 * helper that provider workers use directly.
 */
import {
  createFalGenerationLifecycleHooks as createStoreLifecycleHooks,
  withGenerationAdmission,
  type DisposableGenerationLifecycleHooks,
  type FalGenerationLifecycleHooksOptions as StoreLifecycleHooksOptions,
  type GenerationAdmission,
  type GenerationLeaseWindow,
  type GenerationStore
} from "@nodetool-ai/generation-services";
import {
  GenerationAttempt,
  Prediction,
  type DurableAcceptance,
  type DurableGenerationInput,
  type DurableGenerationTransition,
  type GenerationAttemptObservation,
  type GenerationOutputSaveState,
  type GenerationAttachmentTransition,
  type GenerationAttemptLeaseFence,
  GenerationOutput,
  GenerationAttachment
} from "@nodetool-ai/models";
import { modelsAppRunHooks } from "./app-run-generation.js";
import { drizzleGenerationRecords } from "./generation-store.js";

export { withGenerationAdmission };
export type {
  DisposableGenerationLifecycleHooks,
  GenerationAdmission,
  GenerationLeaseWindow
};

export interface DurableGenerationAcceptance extends DurableAcceptance {
  attempt: GenerationAttempt;
}

/** The shared options, with the store and the app-run hooks defaulted. */
export type FalGenerationLifecycleHooksOptions = Omit<
  StoreLifecycleHooksOptions,
  "store"
> & {
  readonly store?: GenerationStore;
};

/**
 * The durable fal hooks over the Drizzle records, with the app-run
 * bookkeeping of a full host. A host with a port passes its own `store`.
 */
export function createFalGenerationLifecycleHooks(
  options: FalGenerationLifecycleHooksOptions
): DisposableGenerationLifecycleHooks {
  return createStoreLifecycleHooks({
    appRuns: modelsAppRunHooks,
    ...options,
    store: options.store ?? drizzleGenerationRecords()
  });
}

/**
 * Persistence/orchestration seam for provider workers. It deliberately has no
 * provider or storage dependency: providers submit only after `accept()` and
 * workers use the fenced version returned from `claim()` for every write.
 */
export class DurableGenerationLifecycle {
  async accept(
    input: DurableGenerationInput
  ): Promise<DurableGenerationAcceptance> {
    return Prediction.acceptGenerationWithAttempt(input);
  }

  async claim(
    generationId: string,
    workerId: string,
    window: GenerationLeaseWindow
  ): Promise<Prediction | null> {
    return Prediction.claimGenerationLease(
      generationId,
      workerId,
      window.now,
      window.expiresAt
    );
  }

  async renew(
    generationId: string,
    workerId: string,
    leaseVersion: number,
    expiresAt: string
  ): Promise<boolean> {
    return Prediction.renewGenerationLease(
      generationId,
      workerId,
      leaseVersion,
      expiresAt
    );
  }

  async claimAttempt(
    attemptId: string,
    workerId: string,
    window: GenerationLeaseWindow
  ): Promise<GenerationAttempt | null> {
    return GenerationAttempt.claimLease(
      attemptId,
      workerId,
      window.now,
      window.expiresAt
    );
  }

  async renewAttempt(
    attemptId: string,
    workerId: string,
    leaseVersion: number,
    expiresAt: string
  ): Promise<boolean> {
    return GenerationAttempt.renewLease(
      attemptId,
      workerId,
      leaseVersion,
      expiresAt
    );
  }

  async bindProviderRequest(
    generationId: string,
    workerId: string,
    leaseVersion: number,
    providerRequestId: string
  ): Promise<boolean> {
    return Prediction.bindProviderRequest(
      generationId,
      workerId,
      leaseVersion,
      providerRequestId
    );
  }

  async bindAttemptProviderRequest(
    attemptId: string,
    workerId: string,
    leaseVersion: number,
    providerRequestId: string
  ): Promise<boolean> {
    return GenerationAttempt.bindProviderRequest(
      attemptId,
      workerId,
      leaseVersion,
      providerRequestId
    );
  }

  async transitionAttempt(
    attemptId: string,
    workerId: string,
    leaseVersion: number,
    update: GenerationAttemptObservation
  ): Promise<GenerationAttempt | null> {
    return GenerationAttempt.transition(
      attemptId,
      workerId,
      leaseVersion,
      update as Record<string, unknown>
    );
  }

  async transition(
    generationId: string,
    workerId: string,
    leaseVersion: number,
    update: DurableGenerationTransition
  ): Promise<Prediction | null> {
    return Prediction.transitionDurable(
      generationId,
      workerId,
      leaseVersion,
      update
    );
  }

  async recordAttemptObservation(
    attemptId: string,
    workerId: string,
    leaseVersion: number,
    observation: GenerationAttemptObservation
  ): Promise<GenerationAttempt | null> {
    return GenerationAttempt.recordObservation(
      attemptId,
      workerId,
      leaseVersion,
      observation
    );
  }

  async saveOutput(
    outputId: string,
    state: GenerationOutputSaveState,
    fence?: GenerationAttemptLeaseFence
  ): Promise<GenerationOutput | null> {
    return GenerationOutput.transition(outputId, state, fence);
  }

  async attachOutput(
    attachmentId: string,
    change: GenerationAttachmentTransition
  ): Promise<GenerationAttachment | null> {
    return GenerationAttachment.transition(attachmentId, change);
  }

  async recover(now: string, limit = 100): Promise<Prediction[]> {
    return Prediction.recoverableGenerations(now, limit);
  }
}

export function createDurableGenerationLifecycle(): DurableGenerationLifecycle {
  return new DurableGenerationLifecycle();
}
