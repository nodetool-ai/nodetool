/**
 * The inbox of provider webhook deliveries. The full server receives fal
 * callbacks on its public address and stores them. The recovery worker reads
 * this inbox before it polls the provider, so a callback that arrived during
 * a restart wins without another provider read. A host with no public address
 * (the sidecar) receives no callbacks and passes no inbox.
 */

/** One stored callback, as the inbox answers it. */
export interface GenerationWebhookDeliveryRecord {
  readonly id: string;
  readonly provider: string;
  readonly provider_account_ref: string;
  readonly provider_request_id: string;
  /** The attempt the callback token named, when the delivery carries one. */
  readonly attempt_id: string | null;
  /** The provider's callback body, decoded. */
  readonly observation: Record<string, unknown> | null;
  readonly lease_version: number;
}

/** The attempt a delivery belongs to and the user who owns its generation. */
export interface GenerationWebhookTarget {
  readonly userId: string;
  readonly attemptId: string;
}

export interface GenerationWebhookInbox {
  /** Deliveries not yet processed whose lease is free at `now`. */
  pending(now: string, limit: number): Promise<GenerationWebhookDeliveryRecord[]>;
  /** Claim one delivery until `expiresAt`. Null when another worker holds it. */
  claim(
    id: string,
    workerId: string,
    now: string,
    expiresAt: string
  ): Promise<GenerationWebhookDeliveryRecord | null>;
  /**
   * The attempt a delivery names: by its attempt id, or by its provider,
   * account and request id. Null when no attempt matches.
   */
  resolve(
    delivery: GenerationWebhookDeliveryRecord
  ): Promise<GenerationWebhookTarget | null>;
  /** Close a delivery under its lease. `error` null means it was applied. */
  markProcessed(
    id: string,
    workerId: string,
    leaseVersion: number,
    error: string | null
  ): Promise<boolean>;
  /** Close a delivery that contradicts the stored generation. */
  markConflictProcessed(
    id: string,
    workerId: string,
    leaseVersion: number,
    reason: string
  ): Promise<boolean>;
}
