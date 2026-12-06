/**
 * The durable fal lifecycle of a live generation, on the store port: the
 * generation and its first attempt are recorded before the provider call,
 * the provider's request id is bound to both when the provider returns it,
 * and each decoded output is recorded when the call settles. A lease marks
 * the live worker, so recovery leaves it alone while it renews.
 */
import { createHash, randomUUID } from "node:crypto";
import type {
  AppRunContext,
  GenerationLeaseFence,
  GenerationLifecycleHooks,
  GenerationOutputRecord,
  GenerationOutputState,
  GenerationProviderRequestOptions,
  GenerationRequest,
  GenerationAttemptTransition,
  GenerationTransition,
  StagedAssetImport
} from "@nodetool-ai/runtime";
import {
  appRunGenerationMetadata,
  type GenerationAppRunHooks
} from "./app-runs.js";
import {
  decodeFalOutputs,
  stableGenerationOutputAssetId,
  type FalOutputDescriptor
} from "./fal-output-decoder.js";
import { isUnitBilledCapability } from "./pricing.js";
import type { GenerationStore } from "./store.js";
import { finalizeAcceptedAppRunGeneration } from "./tracker.js";

/** How a host lets fal call back on its public address. */
export interface GenerationCallbackOptions {
  /**
   * Public HTTPS origin of the server. Unset, or not an `https:` URL: no
   * webhook is built, and recovery uses the lease and the poll.
   */
  readonly publicUrl?: string | null;
  /** Encrypt a callback token before it is persisted. Unset: no webhook. */
  readonly encryptCallbackToken?: (
    token: string,
    userId: string
  ) => string | null | undefined;
}

export interface GenerationLeaseWindow {
  now: string;
  expiresAt: string;
}

export interface FalGenerationLifecycleHooksOptions
  extends GenerationCallbackOptions {
  /** Where the generation records go: the host's store port. */
  readonly store: GenerationStore;
  readonly userId: string;
  readonly appRunContext?: AppRunContext;
  /** The full server's app-run bookkeeping. */
  readonly appRuns?: GenerationAppRunHooks;
  readonly jobId?: string | null;
  readonly projectId?: string | null;
  readonly providerAccountRef?: string | null;
  /** Disable callback generation while retaining durable queue tracking. */
  readonly callbacks?: boolean;
}

interface FalGenerationState {
  readonly generationId: string;
  readonly attemptId: string;
  readonly workerId: string;
  readonly generationLeaseVersion: number;
  readonly attemptLeaseVersion: number;
  readonly heartbeat: LeaseHeartbeat;
  /** The provider result the live saves name their outputs from. */
  live?: LiveResult;
}

interface LiveResult {
  readonly result: Record<string, unknown>;
  readonly descriptors: FalOutputDescriptor[];
  /** The output rows of every descriptor, recorded at the first staged import. */
  rows?: Promise<GenerationOutputRecord[]>;
}

interface LeaseHeartbeat {
  lost(): boolean;
  stop(): void;
}

const LIVE_LEASE_MS = 120_000;
const RECOVERY_RETRY_MS = 60_000;

function startLiveLeaseHeartbeat(
  store: GenerationStore,
  userId: string,
  generationId: string,
  generationLeaseVersion: number,
  attemptId: string,
  attemptLeaseVersion: number,
  workerId: string
): LeaseHeartbeat {
  let stopped = false;
  let renewing = false;
  let leaseLost = false;
  const renew = async (): Promise<void> => {
    if (stopped || renewing || leaseLost) return;
    renewing = true;
    try {
      const expiresAt = new Date(Date.now() + LIVE_LEASE_MS).toISOString();
      const [generationRenewed, attemptRenewed] = await Promise.all([
        store.renewGenerationLease({
          userId,
          id: generationId,
          workerId,
          leaseVersion: generationLeaseVersion,
          expiresAt
        }),
        store.renewAttemptLease({
          userId,
          id: attemptId,
          workerId,
          leaseVersion: attemptLeaseVersion,
          expiresAt
        })
      ]);
      if (!generationRenewed.ok || !attemptRenewed.ok) leaseLost = true;
    } catch {
      leaseLost = true;
    } finally {
      renewing = false;
    }
  };
  const timer = setInterval(() => void renew(), LIVE_LEASE_MS / 3);
  return {
    lost: () => leaseLost,
    stop: () => {
      stopped = true;
      clearInterval(timer);
    }
  };
}

type JsonSafeValue =
  | null
  | boolean
  | number
  | string
  | undefined
  | JsonSafeValue[]
  | { [key: string]: JsonSafeValue };

function jsonSafe(value: unknown): JsonSafeValue {
  if (value instanceof Uint8Array) {
    return {
      byte_length: value.byteLength,
      sha256: createHash("sha256").update(value).digest("hex")
    };
  }
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, jsonSafe(entry)])
    );
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }
  return String(value);
}

/** Strings at least this long that start with `data:` are inline media. */
const INLINE_MEDIA_MIN_LENGTH = 1024;

/**
 * The persisted copy of a provider request, with each inline media data URI
 * replaced by its media type, length and SHA-256. The provider still receives
 * the full request. Inline base64 inputs made single rows tens of megabytes,
 * and the recovery worker reads these rows on every pass. Nothing reads the
 * media back: the input fingerprint is computed from the live request.
 */
function withoutInlineMedia(value: JsonSafeValue): JsonSafeValue {
  if (typeof value === "string") {
    if (value.length < INLINE_MEDIA_MIN_LENGTH || !value.startsWith("data:")) {
      return value;
    }
    const comma = value.indexOf(",");
    const mediaType =
      (comma > 5 ? value.slice(5, comma).split(";", 1)[0] : "") ||
      "application/octet-stream";
    const digest = createHash("sha256").update(value).digest("hex");
    return `[inline ${mediaType} omitted: ${value.length} chars, sha256 ${digest}]`;
  }
  if (Array.isArray(value)) return value.map(withoutInlineMedia);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        withoutInlineMedia(entry)
      ])
    );
  }
  return value;
}

function callbackOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString().replace(/\/$/u, "");
  } catch {
    return null;
  }
}

function falRequestFingerprint(request: GenerationRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        provider: request.provider,
        model: request.model,
        capability: request.capability,
        params: jsonSafe(request.params ?? {})
      })
    )
    .digest("hex");
}

/**
 * Decide, before a provider is called, whether a generation may start.
 * Throwing refuses it: the seam records the generation as failed with that
 * message, and nothing is sent to the provider.
 */
export type GenerationAdmission = (
  request: GenerationRequest,
  /** The seam's id for this generation, as its `prediction` messages carry. */
  generationId: string
) => Promise<void>;

/**
 * Put `admit` in front of every generation `hooks` would accept. A host whose
 * entrance has no run-level admission (an MCP session, an app run started
 * from MCP) checks credits and quotas here, per call, with the provider and
 * model the call resolved.
 */
export function withGenerationAdmission(
  hooks: GenerationLifecycleHooks,
  admit: GenerationAdmission
): GenerationLifecycleHooks {
  const accept = hooks.onGenerationAccepted;
  return {
    ...hooks,
    onGenerationAccepted: async (input) => {
      await admit(input.request, input.generationId);
      return accept ? accept(input) : undefined;
    }
  };
}

/**
 * Build the durable hooks used by workflow ProcessingContexts.
 *
 * Runtime stays independent of persistence: the records go through the
 * store port. Durable provider submission and recovery remain FAL-only.
 * App runs also persist their association before other providers start; those
 * providers retain the existing receipt, output persistence, and billing path.
 */
export function createFalGenerationLifecycleHooks(
  options: FalGenerationLifecycleHooksOptions
): GenerationLifecycleHooks {
  const { store, userId } = options;
  const states = new Map<string, FalGenerationState>();
  const publicUrl = callbackOrigin(options.publicUrl);
  const accountRef =
    options.providerAccountRef ?? `user:${options.userId}:secret:FAL_API_KEY`;

  const transitionGeneration = async (
    state: FalGenerationState,
    set: GenerationTransition
  ): Promise<boolean> =>
    (
      await store.transitionGeneration({
        userId,
        id: state.generationId,
        workerId: state.workerId,
        leaseVersion: state.generationLeaseVersion,
        set
      })
    ).ok;
  const transitionAttempt = async (
    state: FalGenerationState,
    set: GenerationAttemptTransition
  ): Promise<boolean> =>
    (
      await store.transitionAttempt({
        userId,
        id: state.attemptId,
        workerId: state.workerId,
        leaseVersion: state.attemptLeaseVersion,
        set
      })
    ).ok;
  const fenceOf = (state: FalGenerationState): GenerationLeaseFence => ({
    attemptId: state.attemptId,
    workerId: state.workerId,
    leaseVersion: state.attemptLeaseVersion
  });
  const recordOutput = (
    state: FalGenerationState,
    descriptor: FalOutputDescriptor,
    rawResult: Record<string, unknown>
  ) =>
    store.recordGenerationOutput({
      userId,
      generationId: state.generationId,
      attemptId: state.attemptId,
      outputKey: descriptor.outputKey,
      outputIndex: descriptor.outputIndex,
      outputType: descriptor.outputType,
      providerRef: descriptor.providerRef,
      rawResult
    });

  const onGenerationAccepted: NonNullable<
    GenerationLifecycleHooks["onGenerationAccepted"]
  > = async ({ generationId, request }) => {
    if (request.provider !== "fal_ai") {
      if (options.appRunContext && isUnitBilledCapability(request.capability)) {
        const created = await store.createGenerationRecord({
          userId,
          row: {
            id: generationId,
            provider: request.provider,
            model: request.model,
            capability: request.capability,
            node_id: request.nodeId ?? "",
            workflow_id: request.workflowId ?? null,
            job_id: options.jobId ?? null,
            status: "running",
            started_at: new Date().toISOString(),
            metadata: appRunGenerationMetadata(options.appRunContext)
          }
        });
        if (!created.ok) {
          throw new Error(
            `The app-run generation ${generationId} could not be recorded: ${created.error}`
          );
        }
      }
      return undefined;
    }
    const origin = request.origin ?? {};
    const idempotencyKey = origin.request_id
      ? `fal_ai:${origin.request_id}`
      : generationId;
    const callbackToken =
      options.callbacks !== false && publicUrl && options.encryptCallbackToken
        ? randomUUID()
        : null;
    const callbackTokenCiphertext = callbackToken
      ? (options.encryptCallbackToken?.(callbackToken, options.userId) ?? null)
      : null;
    const metadata = {
      origin: jsonSafe(origin),
      ...appRunGenerationMetadata(options.appRunContext)
    };
    if (request.destination) {
      Object.assign(metadata, {
        attachments: [jsonSafe(request.destination)]
      });
    }
    const persistedParams = withoutInlineMedia(
      jsonSafe(request.params ?? {})
    ) as Record<string, unknown>;
    const accepted = await store.acceptGeneration({
      userId,
      input: {
        id: generationId,
        provider: "fal_ai",
        model: request.model,
        idempotency_key: idempotencyKey,
        input_fingerprint: falRequestFingerprint(request),
        node_id: request.nodeId,
        capability: request.capability,
        workflow_id: request.workflowId ?? null,
        surface: origin.surface ?? null,
        thread_id: origin.thread_id ?? null,
        tool_call_id: origin.tool_call_id ?? null,
        request_id: origin.request_id ?? null,
        job_id: options.jobId ?? request.workflowId ?? null,
        project_id: options.projectId ?? null,
        parameters: persistedParams,
        metadata,
        document_id: request.destination?.document_id ?? null,
        provider_account_ref: accountRef,
        endpoint: request.model,
        callback_token_hash: callbackToken
          ? createHash("sha256").update(callbackToken).digest("hex")
          : null,
        callback_token_ciphertext: callbackTokenCiphertext,
        request_payload: persistedParams
      }
    });

    if (!accepted.created) {
      return {
        skipProvider: true,
        existingGenerationId: accepted.generation.id
      } as GenerationProviderRequestOptions & {
        existingGenerationId: string;
      };
    }

    const workerId = `generation:${randomUUID()}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + LIVE_LEASE_MS).toISOString();
    const claimedGeneration = await store.claimGenerationLease({
      userId,
      id: accepted.generation.id,
      workerId,
      now: now.toISOString(),
      expiresAt
    });
    const claimedAttempt = await store.claimAttemptLease({
      userId,
      id: accepted.attempt.id,
      workerId,
      now: now.toISOString(),
      expiresAt
    });
    if (!claimedGeneration.ok || !claimedAttempt.ok) {
      throw new Error("Durable FAL generation lease could not be acquired");
    }
    await store.transitionAttempt({
      userId,
      id: claimedAttempt.row.id,
      workerId,
      leaseVersion: claimedAttempt.row.lease_version,
      set: { submission_status: "submitting", provider_status: "unknown" }
    });
    await store.transitionGeneration({
      userId,
      id: accepted.generation.id,
      workerId,
      leaseVersion: claimedGeneration.row.lease_version,
      set: {
        status: "pending",
        submission_status: "submitting",
        provider_status: "unknown"
      }
    });
    const heartbeat = startLiveLeaseHeartbeat(
      store,
      userId,
      accepted.generation.id,
      claimedGeneration.row.lease_version,
      accepted.attempt.id,
      claimedAttempt.row.lease_version,
      workerId
    );
    states.set(generationId, {
      generationId: accepted.generation.id,
      attemptId: accepted.attempt.id,
      workerId,
      generationLeaseVersion: claimedGeneration.row.lease_version,
      attemptLeaseVersion: claimedAttempt.row.lease_version,
      heartbeat
    });
    const callbackOptions: Record<string, string> = {};
    if (callbackToken && callbackTokenCiphertext && publicUrl) {
      callbackOptions.webhookUrl = `${publicUrl}/api/providers/fal/webhook/${callbackToken}`;
      callbackOptions.callbackToken = callbackToken;
    }
    return {
      ...callbackOptions,
      generationId: accepted.generation.id,
      durable: true
    } as GenerationProviderRequestOptions & { generationId: string };
  };

  /**
   * Record a staged live import on its output under the attempt lease, as the
   * recovery finalizer does. The first one records a row for every output of
   * the result: recovery takes the stored rows of an attempt as its whole
   * result, so a stop between two saves must leave a row for each.
   */
  const recordStagedImport = async (
    state: FalGenerationState,
    live: LiveResult,
    descriptorIndex: number,
    staged: StagedAssetImport
  ): Promise<void> => {
    if (!live.rows) {
      const rows = (async () => {
        const recorded: GenerationOutputRecord[] = [];
        for (const descriptor of live.descriptors) {
          recorded.push(
            await recordOutput(
              state,
              descriptor,
              jsonSafe(descriptor.rawResult) as Record<string, unknown>
            )
          );
        }
        return recorded;
      })();
      live.rows = rows;
      // A failed record publishes nothing, and the next save records again.
      rows.catch(() => {
        if (live.rows === rows) live.rows = undefined;
      });
    }
    const row = (await live.rows)[descriptorIndex];
    const descriptor = live.descriptors[descriptorIndex];
    const recorded = await store.saveGenerationOutput({
      userId,
      id: row.id,
      state: {
        status: "saving",
        pending_import: staged,
        provider_ref: descriptor.providerRef,
        raw_result: jsonSafe(descriptor.rawResult) as Record<string, unknown>
      },
      fence: fenceOf(state)
    });
    if (!recorded.ok) {
      throw new Error(
        `The staged import could not be recorded: ${recorded.error}`
      );
    }
  };

  /**
   * Name the asset of live media output `mediaIndex` as recovery names it, so
   * a stop between the asset write and the terminal write leaves one asset.
   * The media are counted in the order the terminal write maps `assetIds` to
   * them. The identities name the first result the seam saves from: a later
   * result of the same generation gets no identity, so its assets cannot
   * take the ids of the first one.
   */
  const generationOutputAsset: NonNullable<
    GenerationLifecycleHooks["generationOutputAsset"]
  > = ({ generationId, providerResult, mediaIndex }) => {
    const state = states.get(generationId);
    if (
      !state ||
      typeof providerResult !== "object" ||
      providerResult === null ||
      Array.isArray(providerResult)
    ) {
      return null;
    }
    const result = providerResult as Record<string, unknown>;
    state.live ??= { result, descriptors: decodeFalOutputs(result) };
    const live = state.live;
    if (live.result !== result) return null;
    const mediaIndexes = live.descriptors.flatMap((descriptor, index) =>
      descriptor.outputType === "media" ? [index] : []
    );
    const descriptorIndex = mediaIndexes[mediaIndex];
    if (descriptorIndex === undefined) return null;
    const descriptor = live.descriptors[descriptorIndex];
    return {
      id: stableGenerationOutputAssetId(
        state.generationId,
        state.attemptId,
        descriptor.outputKey,
        descriptor.outputIndex
      ),
      onStaged: (staged) =>
        recordStagedImport(state, live, descriptorIndex, staged)
    };
  };

  const onProviderRequestBound = async (
    binding: unknown,
    generationId?: string
  ): Promise<void> => {
    const value = jsonSafe(binding);
    if (!value || typeof value !== "object") return;
    const requestId = (value as Record<string, unknown>).providerRequestId;
    if (typeof requestId !== "string" || requestId.length === 0) return;
    const state = generationId ? states.get(generationId) : undefined;
    if (!state) return;
    await store.bindGenerationRequest({
      userId,
      id: state.generationId,
      workerId: state.workerId,
      leaseVersion: state.generationLeaseVersion,
      providerRequestId: requestId
    });
    await store.bindAttemptRequest({
      userId,
      id: state.attemptId,
      workerId: state.workerId,
      leaseVersion: state.attemptLeaseVersion,
      providerRequestId: requestId
    });
  };

  const onGenerationTerminal: NonNullable<
    GenerationLifecycleHooks["onGenerationTerminal"]
  > = async ({
    generationId,
    request,
    status,
    error,
    receipt,
    assetIds,
    output,
    delivery
  }) => {
    if (!generationId) return;
    const state = states.get(generationId);
    if (!state) {
      if (
        options.appRunContext &&
        request.provider !== "fal_ai" &&
        status !== "recovering"
      ) {
        await finalizeAcceptedAppRunGeneration(
          {
            type: "prediction",
            id: generationId,
            status,
            error,
            user_id: userId,
            provider: request.provider,
            model: request.model,
            capability: request.capability,
            node_id: request.nodeId ?? "",
            params: request.params ?? {},
            receipt,
            asset_ids: assetIds.filter(
              (assetId): assetId is string => assetId !== null
            ),
            origin: {
              ...request.origin,
              surface: request.origin?.surface ?? "workflow",
              job_id: request.origin?.job_id ?? options.jobId ?? null
            },
            ...(delivery && { data: { delivery } })
          },
          {
            store,
            userId,
            workflowId: request.workflowId ?? null,
            appRunContext: options.appRunContext,
            appRuns: options.appRuns
          }
        );
      }
      return;
    }
    try {
      if (state.heartbeat.lost()) {
        throw new Error(
          "Durable FAL generation lease was lost before finalization"
        );
      }
      if (status === "completed") {
        const outputRecord =
          output && typeof output === "object" && !Array.isArray(output)
            ? (output as Record<string, unknown>)
            : { result: output };
        const descriptors = decodeFalOutputs(outputRecord);
        const mediaCount = descriptors.filter(
          (descriptor) => descriptor.outputType === "media"
        ).length;
        const savedAssetIds = assetIds.filter(
          (assetId): assetId is string => typeof assetId === "string"
        );
        const needsRecovery = savedAssetIds.length < mediaCount;
        // The caller attaches the asset to its destination after this hook
        // returns, so the durable intent is still unapplied here. Keeping the
        // attempt scheduled is what lets recovery finish an attachment the
        // caller never committed; the attachment pass clears the schedule.
        const needsAttachment = Boolean(
          request.destination?.target_id || options.appRunContext
        );
        let mediaIndex = 0;
        const fence = fenceOf(state);
        for (const descriptor of descriptors) {
          const assetId =
            descriptor.outputType === "media"
              ? (assetIds[mediaIndex++] ?? null)
              : null;
          const saved = await recordOutput(
            state,
            descriptor,
            jsonSafe(descriptor.rawResult) as Record<string, unknown>
          );
          const outputState: GenerationOutputState = {
            status:
              assetId ||
              (!needsRecovery && descriptor.outputType === "structured")
                ? "ready"
                : "retrying",
            asset_id: assetId,
            provider_ref: descriptor.providerRef,
            error: null,
            raw_result: jsonSafe(descriptor.rawResult) as Record<
              string,
              unknown
            >
          };
          // The asset is published, so a staged import of it is done.
          if (assetId) outputState.pending_import = null;
          const transitioned = await store.saveGenerationOutput({
            userId,
            id: saved.id,
            state: outputState,
            fence
          });
          if (transitioned.ok && options.appRuns) {
            await options.appRuns.attachOutputs(
              (await store.getGeneration({ userId, id: state.generationId })) ??
                (() => {
                  throw new Error("Durable FAL generation disappeared");
                })(),
              [transitioned.row]
            );
          }
          if (!transitioned.ok) {
            throw new Error(
              "Durable FAL output lease fence rejected finalization"
            );
          }
        }
        const nextCheckAt =
          needsRecovery || needsAttachment
            ? new Date(Date.now() + RECOVERY_RETRY_MS).toISOString()
            : null;
        const completed: GenerationTransition = {
          status: needsRecovery ? "recovering" : "completed",
          submission_status: "submitted",
          provider_status: "succeeded",
          output_status: needsRecovery ? "retrying" : "ready",
          attachment_status: "pending",
          asset_ids: savedAssetIds,
          error: null,
          next_check_at: nextCheckAt,
          completed_at: needsRecovery ? null : new Date().toISOString()
        };
        if (delivery) {
          completed.metadata = {
            ...(await store.getGeneration({ userId, id: state.generationId }))
              ?.metadata,
            delivery
          };
        }
        if (!(await transitionGeneration(state, completed))) {
          throw new Error(
            "Durable FAL generation lease fence rejected finalization"
          );
        }
        if (
          !(await transitionAttempt(state, {
            submission_status: "submitted",
            provider_status: "succeeded",
            next_check_at: nextCheckAt,
            raw_result_ref: needsRecovery ? JSON.stringify(jsonSafe(output)) : null
          }))
        ) {
          throw new Error(
            "Durable FAL attempt lease fence rejected finalization"
          );
        }
      } else if (status === "recovering") {
        const recoveryOutput =
          output &&
          typeof output === "object" &&
          !Array.isArray(output) &&
          !(output instanceof Uint8Array)
            ? (output as Record<string, unknown>)
            : null;
        const descriptors = recoveryOutput
          ? decodeFalOutputs(recoveryOutput)
          : [];
        const fence = fenceOf(state);
        for (const descriptor of descriptors) {
          const saved = await recordOutput(
            state,
            descriptor,
            descriptor.rawResult
          );
          const scheduled = await store.saveGenerationOutput({
            userId,
            id: saved.id,
            state: {
              status: "retrying",
              provider_ref: descriptor.providerRef,
              raw_result: descriptor.rawResult,
              error: error ?? null
            },
            fence
          });
          if (!scheduled.ok) {
            throw new Error(
              "Durable FAL output lease fence rejected recovery scheduling"
            );
          }
        }
        const nextCheckAt = new Date(
          Date.now() + RECOVERY_RETRY_MS
        ).toISOString();
        const generationRecovery: GenerationTransition = {
          status: "recovering",
          error: error ?? null,
          next_check_at: nextCheckAt
        };
        if (descriptors.length > 0) {
          generationRecovery.submission_status = "submitted";
          generationRecovery.provider_status = "succeeded";
          generationRecovery.output_status = "retrying";
        }
        if (!(await transitionGeneration(state, generationRecovery))) {
          throw new Error(
            "Durable FAL generation lease fence rejected recovery scheduling"
          );
        }
        const attemptRecovery: GenerationAttemptTransition = {
          last_error: error ?? null,
          next_check_at: nextCheckAt
        };
        if (descriptors.length > 0) {
          attemptRecovery.submission_status = "submitted";
          attemptRecovery.provider_status = "succeeded";
          attemptRecovery.raw_result_ref = JSON.stringify(jsonSafe(output));
        }
        if (!(await transitionAttempt(state, attemptRecovery))) {
          throw new Error(
            "Durable FAL attempt lease fence rejected recovery scheduling"
          );
        }
      } else {
        if (
          !(await transitionGeneration(state, {
              status,
              submission_status: "submitted",
              provider_status: status === "cancelled" ? "cancelled" : "failed",
              output_status: "unavailable",
              error: error ?? null,
              completed_at: new Date().toISOString()
          }))
        ) {
          throw new Error(
            "Durable FAL generation lease fence rejected finalization"
          );
        }
        if (
          !(await transitionAttempt(state, {
            submission_status: "submitted",
            provider_status: status === "cancelled" ? "cancelled" : "failed",
            last_error: error ?? null,
            next_check_at: null
          }))
        ) {
          throw new Error(
            "Durable FAL attempt lease fence rejected finalization"
          );
        }
      }
      // Cost reconciliation remains independent, but leave the receipt available
      // to the existing ledger listener. It must not overwrite output state.
      void receipt;
    } finally {
      state.heartbeat.stop();
      states.delete(generationId);
    }
  };

  return {
    onGenerationAccepted,
    onProviderRequestBound,
    onGenerationTerminal,
    generationOutputAsset
  };
}
