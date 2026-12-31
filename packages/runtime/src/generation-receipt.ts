/**
 * Generation receipts: what a provider learns about its own call while the
 * call is in flight — the request id it was given, and the charge it was told.
 *
 * Twenty-odd provider methods return media bytes and nothing else. Threading a
 * request id through every signature is a large diff for one field, so the
 * receipt travels the other way: the generation seam opens a scope around the
 * provider call, the provider records into whichever scope is on the async
 * stack, and the seam reads the receipt back after dispatch. Concurrent
 * generations each have their own scope, in any completion order — the same
 * property `invocation-account.ts` relies on.
 *
 * Design: docs/media-generation-tracking-design.md § D3.
 */

import type { GenerationReceipt } from "@nodetool-ai/protocol";
import { createLogger } from "@nodetool-ai/config";
import { AsyncLocalStorage } from "./async-local-storage.js";
import type { GenerationMediaSink } from "./streamed-media.js";

const log = createLogger("nodetool.runtime.generation-receipt");

/** One provider JSON result associated with the remote job that produced it. */
export interface RecordedProviderResult {
  readonly providerRequestId: string | null;
  readonly result: unknown;
}

/** Envelope carrying per-attempt provider results for multi-job batches. */
export interface AttemptProviderResultsEnvelope {
  readonly __nodetool_attempt_results__: readonly RecordedProviderResult[];
}

/** Extract per-attempt provider results from an envelope, or `null` for plain results. */
export function extractAttemptProviderResults(
  value: unknown
): readonly RecordedProviderResult[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = (value as Record<string, unknown>)
    .__nodetool_attempt_results__;
  if (!Array.isArray(candidate) || candidate.length === 0) return null;
  return candidate as readonly RecordedProviderResult[];
}

interface ReceiptScope {
  receipt: GenerationReceipt | null;
  providerResult?: unknown;
  readonly providerResults: RecordedProviderResult[];
  acceptanceHookFailed?: boolean;
  bindingHookFailed?: boolean;
  readonly boundSignatures: Set<string>;
  readonly providerRequestOptions?: GenerationProviderRequestOptions;
  readonly onSubmissionStarting?: (
    generationId?: string
  ) => void | Promise<void>;
  readonly onProviderRequestAccepted?: (
    submission: unknown
  ) => void | Promise<void>;
  readonly onProviderRequestBound?: (
    binding: unknown,
    generationId?: string
  ) => void | Promise<void>;
  readonly mediaSink?: GenerationMediaSink;
}

/** One downloaded output (primary or variation) attached to a returned buffer. */
export interface AttachedGenerationOutput {
  readonly kind: "image" | "video" | "audio";
  readonly bytes: Uint8Array;
  readonly mimeType?: string;
  readonly url?: string;
}

const ATTACHED_GENERATION_OUTPUTS = new WeakMap<
  Uint8Array,
  readonly AttachedGenerationOutput[]
>();

/**
 * Attach all downloaded outputs (primary + variations) to the primary buffer
 * returned by a single-output provider method so the generation seam persists
 * every variation as a real media Asset without breaking the return type.
 */
export function attachGenerationOutputs<T extends Uint8Array>(
  primary: T,
  outputs: readonly AttachedGenerationOutput[]
): T {
  if (outputs.length > 0) {
    ATTACHED_GENERATION_OUTPUTS.set(primary, outputs);
  }
  return primary;
}

/**
 * Read attached multi-output media descriptors from a returned buffer or
 * batch array of buffers (`Uint8Array | Uint8Array[]`), flattening attached
 * variations across every element while preserving raw buffers for elements
 * without attached descriptors.
 */
export function getAttachedGenerationOutputs(
  value: unknown
): readonly AttachedGenerationOutput[] | null {
  if (value instanceof Uint8Array) {
    return ATTACHED_GENERATION_OUTPUTS.get(value) ?? null;
  }
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => item instanceof Uint8Array)
  ) {
    let hasAttached = false;
    const flattened: AttachedGenerationOutput[] = [];
    for (const item of value) {
      const entries = ATTACHED_GENERATION_OUTPUTS.get(item);
      if (entries && entries.length > 0) {
        hasAttached = true;
        flattened.push(...entries);
      } else {
        flattened.push({ kind: "image", bytes: item });
      }
    }
    return hasAttached ? flattened : null;
  }
  return null;
}

/** Host-supplied callback data for the provider queue request. */
export interface GenerationProviderRequestOptions {
  readonly webhookUrl?: string;
  readonly callbackToken?: string;
  /** The durable host already owns this idempotency key. */
  readonly skipProvider?: boolean;
  /** Existing NodeTool generation to use when the idempotency key was reused. */
  readonly existingGenerationId?: string;
  /** NodeTool generation identity for concurrent binding callbacks. */
  readonly generationId?: string;
  /** This request is owned by a durable host and can be recovered after exit. */
  readonly durable?: boolean;
}

/** True only for a provider response that explicitly says it is terminal. */
export function isAuthoritativeProviderTerminalError(
  value: unknown
): value is { readonly authoritativeProviderTerminal: true } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.authoritativeProviderTerminal === true ||
    candidate.authoritativeTerminal === true ||
    candidate.serviceRejected === true ||
    candidate.schemaDrift === true
  );
}

/** True when the reply to a billable provider submission was lost. */
export function isSubmissionUnknownError(
  value: unknown
): value is { readonly submissionUnknown: true } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.submissionUnknown === true ||
    candidate.code === "submission_unknown" ||
    candidate.name === "McpSubmissionUnknownError"
  );
}

export interface GenerationReceiptScopeOptions {
  readonly providerRequestOptions?: GenerationProviderRequestOptions;
  readonly onSubmissionStarting?: (
    generationId?: string
  ) => void | Promise<void>;
  readonly onProviderRequestAccepted?: (
    submission: unknown
  ) => void | Promise<void>;
  readonly onProviderRequestBound?: (
    binding: unknown,
    generationId?: string
  ) => void | Promise<void>;
  /**
   * Where a provider streams a result download, when the seam saves the
   * result as an asset and the host can store a stream. See
   * `streamed-media.ts`.
   */
  readonly mediaSink?: GenerationMediaSink;
}

const store = new AsyncLocalStorage<ReceiptScope>();

/**
 * Record what the provider knows about the generation on the async stack.
 * Partial receipts merge: a request id recorded at submit and a charge
 * recorded after the poll land on one receipt. Outside a scope the call is a
 * no-op, logged at debug — a provider used from a path that is not a
 * generation (a probe, a listing) has nothing to attach to.
 */
export function recordGenerationReceipt(
  receipt: Partial<GenerationReceipt>
): void {
  const scope = store.getStore();
  if (!scope) {
    log.debug("Generation receipt recorded outside a generation scope", {
      provider_request_id: receipt.provider_request_id ?? null
    });
    return;
  }
  const current = scope.receipt ?? {};
  const merged: GenerationReceipt = { ...current };
  if (receipt.provider_request_id !== undefined) {
    merged.provider_request_id = receipt.provider_request_id;
  }
  if (receipt.cost !== undefined) {
    merged.cost = receipt.cost;
  }
  scope.receipt = merged;
}

/**
 * Retain a provider's JSON result before a caller-specific decoder runs.
 * In multi-job batches, associates each result with the active remote job ID
 * so every attempt records its own outputs independently (F89/F90).
 */
export function recordGenerationProviderResult(
  result: unknown,
  providerRequestId?: string | null
): void {
  const scope = store.getStore();
  if (!scope) return;
  scope.providerResult = result;
  const reqId =
    providerRequestId !== undefined
      ? providerRequestId
      : (scope.receipt?.provider_request_id ?? null);
  if (reqId !== null) {
    const existingIdx = scope.providerResults.findIndex(
      (entry) => entry.providerRequestId === reqId
    );
    if (existingIdx >= 0) {
      scope.providerResults[existingIdx] = {
        providerRequestId: reqId,
        result
      };
      return;
    }
  }
  scope.providerResults.push({ providerRequestId: reqId, result });
}

function aggregateScopeProviderResult(scope: ReceiptScope): unknown {
  if (scope.providerResults.length > 1) {
    const envelope: AttemptProviderResultsEnvelope = {
      __nodetool_attempt_results__: [...scope.providerResults]
    };
    return envelope;
  }
  if (scope.providerResults.length === 1) {
    return scope.providerResults[0]!.result;
  }
  return scope.providerResult;
}

/**
 * The provider's JSON result recorded so far on the async stack, or
 * undefined. A provider records it before it downloads the result files.
 */
export function currentGenerationProviderResult(): unknown {
  return store.getStore()?.providerResult;
}

/** Read callback data supplied by the durable host for the active generation. */
export function currentGenerationProviderRequestOptions(): GenerationProviderRequestOptions | null {
  return store.getStore()?.providerRequestOptions ?? null;
}

/**
 * The seam's sink for result downloads on the async stack, or null when the
 * seam keeps results in memory.
 */
export function currentGenerationMediaSink(): GenerationMediaSink | null {
  return store.getStore()?.mediaSink ?? null;
}

/**
 * True inside a generation seam, durable or not. A caller that would open its
 * own seam calls the provider directly instead, so the call records into the
 * enclosing generation and no second row opens.
 */
export function insideGenerationScope(): boolean {
  return store.getStore() !== undefined;
}

function extractBindingPayload(
  receipt: Partial<GenerationReceipt>,
  submission?: unknown
): Record<string, unknown> | null {
  const sub =
    submission && typeof submission === "object" && !Array.isArray(submission)
      ? (submission as Record<string, unknown>)
      : null;
  const providerRequestId =
    (typeof sub?.providerRequestId === "string" && sub.providerRequestId) ||
    (typeof sub?.requestId === "string" && sub.requestId) ||
    (typeof receipt.provider_request_id === "string" &&
      receipt.provider_request_id) ||
    null;
  if (!providerRequestId) return null;
  return {
    ...(sub ?? {}),
    providerRequestId
  };
}

function bindingSignature(binding: unknown): string {
  if (!binding || typeof binding !== "object") return String(binding);
  const record = binding as Record<string, unknown>;
  return JSON.stringify([
    record.providerRequestId ?? record.requestId ?? null,
    record.statusLocator ?? record.operationLocator ?? null,
    record.providerAccountRef ?? record.accountRef ?? null,
    record.endpoint ?? null
  ]);
}

/**
 * Notify the durable host right before sending a billable remote submission so
 * a multi-variation batch pre-allocates and leases an independent attempt row
 * before the RPC leaves the process (F89). No-op outside a durable scope.
 */
export async function prepareGenerationSubmissionAsync(): Promise<void> {
  const scope = store.getStore();
  if (!scope?.onSubmissionStarting) return;
  await scope.onSubmissionStarting(scope.providerRequestOptions?.generationId);
}

/**
 * Record a provider id and await the host's durable acceptance/binding hooks.
 * Providers use this at the submit boundary BEFORE polling so remote job ids
 * and locators are persisted immediately; no-op for ephemeral hosts.
 */
export async function recordGenerationReceiptAsync(
  receipt: Partial<GenerationReceipt>,
  submission?: unknown
): Promise<void> {
  recordGenerationReceipt(receipt);
  const scope = store.getStore();
  if (!scope) return;
  if (scope.onProviderRequestAccepted) {
    try {
      await scope.onProviderRequestAccepted(submission ?? receipt);
    } catch (error) {
      scope.acceptanceHookFailed = true;
      throw error;
    }
    return;
  }
  const bindingPayload = extractBindingPayload(receipt, submission);
  if (bindingPayload && scope.onProviderRequestBound) {
    const signature = bindingSignature(bindingPayload);
    if (!scope.boundSignatures.has(signature)) {
      try {
        await scope.onProviderRequestBound(
          bindingPayload,
          scope.providerRequestOptions?.generationId
        );
        scope.boundSignatures.add(signature);
      } catch (error) {
        scope.bindingHookFailed = true;
        throw error;
      }
    }
  }
}

/** Await the host's durable binding hook after a provider id is returned. */
export async function recordGenerationBindingAsync(
  binding: unknown
): Promise<void> {
  const scope = store.getStore();
  if (!scope?.onProviderRequestBound) return;
  const signature = bindingSignature(binding);
  if (scope.boundSignatures.has(signature)) return;
  try {
    await scope.onProviderRequestBound(
      binding,
      scope.providerRequestOptions?.generationId
    );
    scope.boundSignatures.add(signature);
  } catch (error) {
    scope.bindingHookFailed = true;
    throw error;
  }
}

/**
 * Run `fn` inside a fresh receipt scope and return its value together with
 * whatever the provider recorded. The receipt is returned even when `fn`
 * throws — a failed call may still carry a request id the reconciler needs —
 * by way of {@link GenerationScopeError}.
 */
export async function runWithGenerationReceipt<T>(
  fn: () => Promise<T>,
  options: GenerationReceiptScopeOptions = {}
): Promise<{
  value: T;
  receipt: GenerationReceipt | null;
  providerResult: unknown;
  providerResults: readonly RecordedProviderResult[];
}> {
  const scope: ReceiptScope = {
    receipt: null,
    providerResults: [],
    boundSignatures: new Set(),
    ...options
  };
  try {
    const value = await store.run(scope, fn);
    return {
      value,
      receipt: scope.receipt,
      providerResult: aggregateScopeProviderResult(scope),
      providerResults: [...scope.providerResults]
    };
  } catch (error) {
    throw new GenerationScopeError(
      error,
      scope.receipt,
      aggregateScopeProviderResult(scope),
      scope,
      [...scope.providerResults]
    );
  }
}

/**
 * Wraps the provider's error so the seam can read the receipt collected
 * before the failure. `cause` is the original error, rethrown unchanged to
 * every caller above the seam.
 */
export class GenerationScopeError extends Error {
  readonly cause: unknown;
  readonly receipt: GenerationReceipt | null;
  readonly providerResult: unknown;
  readonly providerResults: readonly RecordedProviderResult[];
  readonly acceptanceHookFailed: boolean;
  readonly bindingHookFailed: boolean;

  constructor(
    cause: unknown,
    receipt: GenerationReceipt | null,
    providerResult: unknown,
    phase?: { acceptanceHookFailed?: boolean; bindingHookFailed?: boolean },
    providerResults: readonly RecordedProviderResult[] = []
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "GenerationScopeError";
    this.cause = cause;
    this.receipt = receipt;
    this.providerResult = providerResult;
    this.providerResults = providerResults;
    this.acceptanceHookFailed = phase?.acceptanceHookFailed === true;
    this.bindingHookFailed = phase?.bindingHookFailed === true;
  }
}

/** The receipt on the async stack right now, if any. Test seam. */
export function currentGenerationReceipt(): GenerationReceipt | null {
  return store.getStore()?.receipt ?? null;
}
