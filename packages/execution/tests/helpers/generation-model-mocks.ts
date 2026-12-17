/**
 * A generation store and webhook inbox over a bag of model mocks, for tests
 * that script the old model calls one by one. Each port method calls the
 * model method the recovery worker called before it moved onto the port,
 * with no ownership check, so the scripted answers keep their meaning. The
 * owner of every row is `MOCK_USER_ID`.
 */
import type {
  GenerationStore,
  GenerationWebhookInbox
} from "@nodetool-ai/generation-services";

export const MOCK_USER_ID = "user-1";

type Fn = (...args: never[]) => unknown;
type MockBag = Record<string, Record<string, Fn>>;

function call<T>(fn: Fn, ...args: unknown[]): Promise<T> {
  return Promise.resolve((fn as (...values: unknown[]) => unknown)(...args)) as Promise<T>;
}

function rowWrite<T>(row: T | null | undefined) {
  return row
    ? ({ ok: true as const, row: row as never })
    : ({ ok: false as const, error: "conflict" as const });
}

function write(done: unknown) {
  return done
    ? ({ ok: true as const })
    : ({ ok: false as const, error: "conflict" as const });
}

/** The store and inbox to spread into the recovery worker's options. */
export function mockGenerationStores(models: MockBag): {
  store: GenerationStore;
  inbox: GenerationWebhookInbox;
} {
  const { GenerationAttempt, GenerationWebhookDelivery, Prediction } = models;
  const { GenerationOutput, GenerationAttachment } = models;
  const owned = <T extends object | null | undefined>(row: T) =>
    row ? { user_id: MOCK_USER_ID, ...row } : null;
  const store = {
    getGeneration: async ({ id, includeParameters }: { id: string; includeParameters?: boolean }) =>
      owned(
        await call<object | null>(
          includeParameters ? Prediction.find : Prediction.findForRecovery,
          id
        )
      ),
    getGenerationAttempt: async ({ id }: { id: string }) =>
      call(GenerationAttempt.findById, id),
    claimAttemptLease: async (a: { id: string; workerId: string; now: string; expiresAt: string }) =>
      rowWrite(await call(GenerationAttempt.claimLease, a.id, a.workerId, a.now, a.expiresAt)),
    claimGenerationLease: async (a: { id: string; workerId: string; now: string; expiresAt: string }) =>
      rowWrite(
        owned(
          await call<object | null>(
            Prediction.claimGenerationLease,
            a.id,
            a.workerId,
            a.now,
            a.expiresAt
          )
        )
      ),
    renewAttemptLease: async (a: { id: string; workerId: string; leaseVersion: number; expiresAt: string }) =>
      write(await call(GenerationAttempt.renewLease, a.id, a.workerId, a.leaseVersion, a.expiresAt)),
    renewGenerationLease: async (a: { id: string; workerId: string; leaseVersion: number; expiresAt: string }) =>
      write(await call(Prediction.renewGenerationLease, a.id, a.workerId, a.leaseVersion, a.expiresAt)),
    bindAttemptRequest: async (a: { id: string; workerId: string; leaseVersion: number; providerRequestId: string }) =>
      write(
        await call(
          GenerationAttempt.bindProviderRequest,
          a.id,
          a.workerId,
          a.leaseVersion,
          a.providerRequestId
        )
      ),
    transitionAttempt: async (a: { id: string; workerId: string; leaseVersion: number; set: unknown }) =>
      rowWrite(await call(GenerationAttempt.transition, a.id, a.workerId, a.leaseVersion, a.set)),
    transitionGeneration: async (a: { id: string; workerId: string; leaseVersion: number; set: unknown }) =>
      rowWrite(await call(Prediction.transitionDurable, a.id, a.workerId, a.leaseVersion, a.set)),
    settleGenerationAttachments: async (a: { id: string; status: string }) =>
      write((await call(Prediction.settleAttachments, a.id, a.status)) ?? true),
    listDueGenerationAttempts: async (a: { now: string; limit: number }) =>
      ((await call<object[] | undefined>(GenerationAttempt.recoverable, a.now, a.limit)) ?? []).map(
        (attempt) => ({ user_id: MOCK_USER_ID, ...attempt })
      ),
    recordGenerationOutput: async (a: {
      generationId: string;
      attemptId: string;
      outputKey: string;
      outputIndex?: number;
      outputType?: string;
      providerRef?: string | null;
      rawResult?: Record<string, unknown> | null;
    }) =>
      call(GenerationOutput.upsertOutput, {
        generation_id: a.generationId,
        attempt_id: a.attemptId,
        output_key: a.outputKey,
        output_index: a.outputIndex,
        output_type: a.outputType,
        provider_ref: a.providerRef,
        raw_result: a.rawResult
      }),
    listGenerationOutputs: async ({ attemptId }: { attemptId: string }) =>
      (await call<unknown[] | undefined>(GenerationOutput.forAttempt, attemptId)) ?? [],
    saveGenerationOutput: async (a: { id: string; state: unknown; fence: unknown }) =>
      rowWrite(await call(GenerationOutput.transition, a.id, a.state, a.fence)),
    confirmGenerationOutput: async (a: {
      id: string;
      assetId: string;
      storageKey?: string | null;
      fence: unknown;
    }) =>
      rowWrite(
        await call(
          GenerationOutput.transition,
          a.id,
          {
            status: "ready",
            asset_id: a.assetId,
            ...(a.storageKey !== undefined && { storage_key: a.storageKey })
          },
          a.fence
        )
      ),
    trackGenerationAttachment: async (a: {
      generationId: string;
      outputId: string;
      targetType: string;
      targetId: string;
      selected?: boolean;
    }) =>
      call(GenerationAttachment.upsertAttachment, {
        generation_id: a.generationId,
        output_id: a.outputId,
        target_type: a.targetType,
        target_id: a.targetId,
        selected: a.selected
      }),
    transitionGenerationAttachment: async (a: { id: string; change: unknown; fence: unknown }) =>
      rowWrite(await call(GenerationAttachment.transition, a.id, a.change, a.fence))
  } as unknown as GenerationStore;
  const inbox: GenerationWebhookInbox = {
    pending: async (now, limit) =>
      (await call(GenerationWebhookDelivery.pending, now, limit)) ?? [],
    claim: async (id, workerId, now, expiresAt) =>
      call(GenerationWebhookDelivery.claim, id, workerId, now, expiresAt),
    resolve: async (delivery) => {
      const attempt = await call<{ id: string } | null>(
        delivery.attempt_id
          ? GenerationAttempt.findById
          : GenerationAttempt.findByProviderRequest,
        ...(delivery.attempt_id
          ? [delivery.attempt_id]
          : [
              delivery.provider,
              delivery.provider_account_ref,
              delivery.provider_request_id
            ])
      );
      return attempt ? { userId: MOCK_USER_ID, attemptId: attempt.id } : null;
    },
    markProcessed: async (id, workerId, leaseVersion, error) =>
      Boolean(
        await call(GenerationWebhookDelivery.markProcessed, id, workerId, leaseVersion, error)
      ),
    markConflictProcessed: async (id, workerId, leaseVersion, reason) =>
      Boolean(
        await call(
          GenerationWebhookDelivery.markConflictProcessed,
          id,
          workerId,
          leaseVersion,
          reason
        )
      )
  };
  return { store, inbox };
}
