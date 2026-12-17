/**
 * The stored fal webhook deliveries of a full host, as the recovery worker
 * reads them (`GenerationWebhookInbox` of the generation services).
 */
import {
  GenerationAttempt,
  GenerationWebhookDelivery,
  Prediction
} from "@nodetool-ai/models";
import type {
  GenerationWebhookDeliveryRecord,
  GenerationWebhookInbox
} from "@nodetool-ai/generation-services";

function deliveryRecord(
  row: GenerationWebhookDelivery
): GenerationWebhookDeliveryRecord {
  return {
    id: row.id,
    provider: row.provider,
    provider_account_ref: row.provider_account_ref,
    provider_request_id: row.provider_request_id,
    attempt_id: row.attempt_id ?? null,
    observation: row.observation ?? null,
    lease_version: row.lease_version
  };
}

export const modelsWebhookInbox: GenerationWebhookInbox = {
  pending: async (now, limit) =>
    (await GenerationWebhookDelivery.pending(now, limit)).map(deliveryRecord),
  claim: async (id, workerId, now, expiresAt) => {
    const claimed = await GenerationWebhookDelivery.claim(
      id,
      workerId,
      now,
      expiresAt
    );
    return claimed ? deliveryRecord(claimed) : null;
  },
  resolve: async (delivery) => {
    const attempt = delivery.attempt_id
      ? await GenerationAttempt.findById(delivery.attempt_id)
      : await GenerationAttempt.findByProviderRequest(
          delivery.provider,
          delivery.provider_account_ref,
          delivery.provider_request_id
        );
    if (!attempt) return null;
    const generation = await Prediction.findForRecovery(attempt.generation_id);
    return generation
      ? { userId: generation.user_id, attemptId: attempt.id }
      : null;
  },
  markProcessed: async (id, workerId, leaseVersion, error) =>
    Boolean(
      await GenerationWebhookDelivery.markProcessed(
        id,
        workerId,
        leaseVersion,
        error
      )
    ),
  markConflictProcessed: async (id, workerId, leaseVersion, reason) =>
    Boolean(
      await GenerationWebhookDelivery.markConflictProcessed(
        id,
        workerId,
        leaseVersion,
        reason
      )
    )
};
