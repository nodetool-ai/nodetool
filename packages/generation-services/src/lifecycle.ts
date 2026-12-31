/**
 * The durable fal lifecycle of a live generation, on the store port: the
 * generation and its first attempt are recorded before the provider call,
 * the provider's request id is bound to both when the provider returns it,
 * and each decoded output is recorded when the call settles. A lease marks
 * the live worker, so recovery leaves it alone while it renews.
 */
import { createHash, randomUUID } from "node:crypto";
import { DURABLE_QUEUE_PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  currentBoundMcpServer,
  extractAttemptProviderResults,
  type AppRunContext,
  type GenerationLeaseFence,
  type GenerationLifecycleHooks,
  type GenerationOutputRecord,
  type GenerationOutputState,
  type GenerationProviderRequestOptions,
  type GenerationRequest,
  type GenerationAttemptTransition,
  type GenerationTransition,
  type StagedAssetImport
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
  /**
   * Providers handled through the durable queue lifecycle. Defaults to
   * `fal_ai` for {@link createFalGenerationLifecycleHooks} and
   * {@link DURABLE_QUEUE_PROVIDERS} for {@link createDurableGenerationLifecycleHooks}.
   */
  readonly durableProviders?: ReadonlySet<string>;
  /** Resolve the account-ownership ref persisted on each durable attempt. */
  readonly resolveAccountRef?: (
    request: GenerationRequest
  ) => string | Promise<string>;
}

/** Providers whose async generation jobs can run on the durable queue path. */
export const DURABLE_QUEUE_PROVIDERS: ReadonlySet<string> = new Set(
  DURABLE_QUEUE_PROVIDER_IDS
);

/** Whether `providerId` is eligible for durable queue lifecycle tracking. */
export function isDurableQueueProvider(providerId: string): boolean {
  return DURABLE_QUEUE_PROVIDERS.has(providerId);
}

function defaultAccountRefForProvider(userId: string, provider: string): string {
  if (provider === "fal_ai") {
    return `user:${userId}:secret:FAL_API_KEY`;
  }
  return `user:${userId}:provider:${provider}`;
}

function isSubmissionUnknownMessage(error: string | undefined): boolean {
  if (!error) return false;
  const lower = error.toLowerCase();
  return (
    lower.includes("submission reply was lost") ||
    lower.includes("submission_unknown")
  );
}

interface BoundAttemptLease {
  readonly attemptId: string;
  readonly leaseVersion: number;
  providerRequestId: string | null;
}

interface OwnedDescriptor {
  readonly lease: BoundAttemptLease;
  readonly descriptor: FalOutputDescriptor;
}

interface FalGenerationState {
  readonly generationId: string;
  readonly attemptId: string;
  readonly provider: string;
  readonly accountRef: string;
  readonly workerId: string;
  readonly generationLeaseVersion: number;
  readonly attemptLeaseVersion: number;
  readonly heartbeat: LeaseHeartbeat;
  /** True once `onProviderRequestBound` persisted at least one remote request id. */
  boundProviderRequestId: boolean;
  /** First remote request id bound to the primary attempt. */
  primaryBoundRequestId: string | null;
  /** Remote request id -> bound attempt lease (primary + any batch siblings). */
  readonly boundAttempts: Map<string, BoundAttemptLease>;
  /** All leased attempts (primary + additional batch attempts) renewed by heartbeat. */
  readonly leasedAttempts: BoundAttemptLease[];
  /** Next attempt_number for additional paid submissions inside one batch generation. */
  nextAttemptNumber: number;
  /** Serializes concurrent variation bindings inside one generation scope. */
  bindQueue: Promise<void>;
  /** The provider result the live saves name their outputs from. */
  live?: LiveResult;
}

type RecordAdditionalAttemptFn = (args: {
  userId: string;
  generationId: string;
  provider: string;
  attemptNumber?: number;
  providerAccountRef?: string | null;
  endpoint?: string | null;
  submissionStatus?: string;
  providerStatus?: string;
}) => Promise<{ id: string }>;

interface LiveResult {
  readonly result: Record<string, unknown>;
  readonly entries: OwnedDescriptor[];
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
  leasedAttempts: ReadonlyArray<BoundAttemptLease>,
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
      const [generationRenewed, ...attemptsRenewed] = await Promise.all([
        store.renewGenerationLease({
          userId,
          id: generationId,
          workerId,
          leaseVersion: generationLeaseVersion,
          expiresAt
        }),
        ...leasedAttempts.map((entry) =>
          store.renewAttemptLease({
            userId,
            id: entry.attemptId,
            workerId,
            leaseVersion: entry.leaseVersion,
            expiresAt
          })
        )
      ]);
      if (
        !generationRenewed.ok ||
        attemptsRenewed.some((result) => !result.ok)
      ) {
        leaseLost = true;
      }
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
export function withGenerationAdmission<T extends GenerationLifecycleHooks>(
  hooks: T,
  admit: GenerationAdmission
): T {
  const accept = hooks.onGenerationAccepted;
  return {
    ...hooks,
    onGenerationAccepted: async (input) => {
      await admit(input.request, input.generationId);
      return accept ? accept(input) : undefined;
    }
  };
}

/** Durable lifecycle hooks with explicit heartbeat cleanup for shutdown/tests. */
export type DisposableGenerationLifecycleHooks = GenerationLifecycleHooks & {
  /** Stop all active live lease heartbeats without writing terminal state. */
  dispose(): void;
};

/**
 * Build the durable hooks used by workflow ProcessingContexts for any
 * queue-backed provider (FAL and MCP async job providers: Kling, Pika, Krea,
 * Runway, ElevenLabs).
 */
export function createDurableGenerationLifecycleHooks(
  options: FalGenerationLifecycleHooksOptions
): DisposableGenerationLifecycleHooks {
  const { store, userId } = options;
  const durableProviders = options.durableProviders ?? DURABLE_QUEUE_PROVIDERS;
  const states = new Map<string, FalGenerationState>();
  const publicUrl = callbackOrigin(options.publicUrl);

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
  const transitionSingleAttempt = async (
    state: FalGenerationState,
    lease: BoundAttemptLease,
    set: GenerationAttemptTransition
  ): Promise<boolean> =>
    (
      await store.transitionAttempt({
        userId,
        id: lease.attemptId,
        workerId: state.workerId,
        leaseVersion: lease.leaseVersion,
        set
      })
    ).ok;
  const fenceOf = (
    state: FalGenerationState,
    lease?: BoundAttemptLease
  ): GenerationLeaseFence => ({
    attemptId: lease?.attemptId ?? state.attemptId,
    workerId: state.workerId,
    leaseVersion: lease?.leaseVersion ?? state.attemptLeaseVersion
  });
  const recordOutput = (
    state: FalGenerationState,
    lease: BoundAttemptLease,
    descriptor: FalOutputDescriptor,
    rawResult: Record<string, unknown>
  ) =>
    store.recordGenerationOutput({
      userId,
      generationId: state.generationId,
      attemptId: lease.attemptId,
      outputKey: descriptor.outputKey,
      outputIndex: descriptor.outputIndex,
      outputType: descriptor.outputType,
      providerRef: descriptor.providerRef,
      rawResult
    });
  const resolveAttemptLease = (
    state: FalGenerationState,
    providerRequestId: string | null,
    fallbackIndex = 0
  ): BoundAttemptLease => {
    if (providerRequestId) {
      const bound = state.boundAttempts.get(providerRequestId);
      if (bound) return bound;
    }
    return state.leasedAttempts[fallbackIndex] ?? state.leasedAttempts[0]!;
  };
  const decodeOwnedOutputs = (
    state: FalGenerationState,
    output: unknown
  ): {
    entries: OwnedDescriptor[];
    perAttemptRaw: Map<string, unknown>;
    completedAttemptIds: Set<string>;
  } => {
    const attemptResults = extractAttemptProviderResults(output);
    const perAttemptRaw = new Map<string, unknown>();
    const completedAttemptIds = new Set<string>();
    if (attemptResults) {
      const entries: OwnedDescriptor[] = [];
      for (const [idx, item] of attemptResults.entries()) {
        const lease = resolveAttemptLease(state, item.providerRequestId, idx);
        completedAttemptIds.add(lease.attemptId);
        perAttemptRaw.set(lease.attemptId, item.result);
        const rec =
          item.result &&
          typeof item.result === "object" &&
          !Array.isArray(item.result)
            ? (item.result as Record<string, unknown>)
            : { result: item.result };
        for (const descriptor of decodeFalOutputs(rec)) {
          entries.push({ lease, descriptor });
        }
      }
      return { entries, perAttemptRaw, completedAttemptIds };
    }
    const primary = state.leasedAttempts[0]!;
    const outputRecord =
      output && typeof output === "object" && !Array.isArray(output)
        ? (output as Record<string, unknown>)
        : { result: output };
    perAttemptRaw.set(primary.attemptId, output);
    return {
      entries: decodeFalOutputs(outputRecord).map((descriptor) => ({
        lease: primary,
        descriptor
      })),
      perAttemptRaw,
      completedAttemptIds
    };
  };

  const onGenerationAccepted: NonNullable<
    GenerationLifecycleHooks["onGenerationAccepted"]
  > = async ({ generationId, request }) => {
    if (!durableProviders.has(request.provider)) {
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
    const providerId = request.provider;
    const boundMcp = currentBoundMcpServer();
    if (
      boundMcp?.authType === "oauth" &&
      (typeof boundMcp.accountRef !== "string" ||
        boundMcp.accountRef.trim().length === 0) &&
      !options.resolveAccountRef &&
      !options.providerAccountRef
    ) {
      throw new Error(
        `${boundMcp.name} account identity is not verified. Test or reconnect it in Settings before starting durable generation.`
      );
    }
    const accountRef = options.resolveAccountRef
      ? await options.resolveAccountRef(request)
      : (options.providerAccountRef ??
        boundMcp?.accountRef ??
        (boundMcp?.connectionId
          ? boundMcp.signInAt
            ? `mcp_conn:${boundMcp.connectionId}:${boundMcp.signInAt}`
            : `mcp_conn:${boundMcp.connectionId}`
          : defaultAccountRefForProvider(options.userId, providerId)));
    const origin = request.origin ?? {};
    const idempotencyKey = origin.request_id
      ? `${providerId}:${origin.request_id}`
      : generationId;
    const supportsWebhook = providerId === "fal_ai";
    const callbackToken =
      supportsWebhook &&
      options.callbacks !== false &&
      publicUrl &&
      options.encryptCallbackToken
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
        provider: providerId,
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
    const leasedAttempts: BoundAttemptLease[] = [
      {
        attemptId: accepted.attempt.id,
        leaseVersion: claimedAttempt.row.lease_version,
        providerRequestId: null
      }
    ];
    const heartbeat = startLiveLeaseHeartbeat(
      store,
      userId,
      accepted.generation.id,
      claimedGeneration.row.lease_version,
      leasedAttempts,
      workerId
    );
    states.set(generationId, {
      generationId: accepted.generation.id,
      attemptId: accepted.attempt.id,
      provider: providerId,
      accountRef,
      workerId,
      generationLeaseVersion: claimedGeneration.row.lease_version,
      attemptLeaseVersion: claimedAttempt.row.lease_version,
      heartbeat,
      boundProviderRequestId: false,
      primaryBoundRequestId: null,
      boundAttempts: new Map(),
      leasedAttempts,
      nextAttemptNumber: (accepted.attempt.attempt_number ?? 1) + 1,
      bindQueue: Promise.resolve()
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
        for (const entry of live.entries) {
          recorded.push(
            await recordOutput(
              state,
              entry.lease,
              entry.descriptor,
              jsonSafe(entry.descriptor.rawResult) as Record<string, unknown>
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
    const entry = live.entries[descriptorIndex];
    const recorded = await store.saveGenerationOutput({
      userId,
      id: row.id,
      state: {
        status: "saving",
        pending_import: staged,
        provider_ref: entry.descriptor.providerRef,
        raw_result: jsonSafe(entry.descriptor.rawResult) as Record<
          string,
          unknown
        >
      },
      fence: fenceOf(state, entry.lease)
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
    state.live ??= {
      result,
      entries: decodeOwnedOutputs(state, result).entries
    };
    const live = state.live;
    if (live.result !== result) return null;
    const mediaIndexes = live.entries.flatMap((entry, index) =>
      entry.descriptor.outputType === "media" ? [index] : []
    );
    const descriptorIndex = mediaIndexes[mediaIndex];
    if (descriptorIndex === undefined) return null;
    const entry = live.entries[descriptorIndex];
    return {
      id: stableGenerationOutputAssetId(
        state.generationId,
        entry.lease.attemptId,
        entry.descriptor.outputKey,
        entry.descriptor.outputIndex
      ),
      onStaged: (staged) =>
        recordStagedImport(state, live, descriptorIndex, staged)
    };
  };

  /**
   * Pre-allocate and lease a fresh sibling `GenerationAttempt` row before each
   * additional billable submission in a multi-variation batch so a lost
   * submission reply (`submission_unknown`, no remote ID) is persisted on its
   * own attempt without overwriting already-completed siblings (F89).
   */
  const onSubmissionStarting = async (generationId?: string): Promise<void> => {
    const state = generationId ? states.get(generationId) : undefined;
    if (!state) return;
    const runPrepare = async (): Promise<void> => {
      // Reuse any existing unbound attempt (e.g. primary attempt before its
      // first submission, or an already pre-allocated sibling).
      if (state.leasedAttempts.some((entry) => entry.providerRequestId === null)) {
        return;
      }
      const recordAdditional = (
        store as unknown as {
          recordGenerationAttempt?: RecordAdditionalAttemptFn;
        }
      ).recordGenerationAttempt;
      if (typeof recordAdditional !== "function") {
        return;
      }
      const attemptNumber = state.nextAttemptNumber++;
      const created = await recordAdditional({
        userId,
        generationId: state.generationId,
        provider: state.provider,
        attemptNumber,
        providerAccountRef: state.accountRef,
        submissionStatus: "submitting",
        providerStatus: "unknown"
      });
      const now = new Date();
      const claimed = await store.claimAttemptLease({
        userId,
        id: created.id,
        workerId: state.workerId,
        now: now.toISOString(),
        expiresAt: new Date(now.getTime() + LIVE_LEASE_MS).toISOString()
      });
      if (!claimed.ok) {
        throw new Error(
          `Durable sibling attempt lease could not be acquired before submission: ${claimed.error}`
        );
      }
      state.leasedAttempts.push({
        attemptId: created.id,
        leaseVersion: claimed.row.lease_version,
        providerRequestId: null
      });
    };
    const next = state.bindQueue.then(runPrepare, runPrepare);
    state.bindQueue = next.catch(() => undefined);
    await next;
  };

  const onProviderRequestBound = async (
    binding: unknown,
    generationId?: string
  ): Promise<void> => {
    const value = jsonSafe(binding);
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const requestId =
      typeof record.providerRequestId === "string" &&
      record.providerRequestId.length > 0
        ? record.providerRequestId
        : typeof record.requestId === "string" && record.requestId.length > 0
          ? record.requestId
          : null;
    if (!requestId) return;
    const state = generationId ? states.get(generationId) : undefined;
    if (!state) return;

    const statusLocator =
      typeof record.statusLocator === "string" &&
      record.statusLocator.length > 0
        ? record.statusLocator
        : typeof record.operationLocator === "string" &&
            record.operationLocator.length > 0
          ? record.operationLocator
          : null;
    const endpoint =
      typeof record.endpoint === "string" && record.endpoint.length > 0
        ? record.endpoint
        : null;
    const boundAccountRef =
      typeof record.providerAccountRef === "string" &&
      record.providerAccountRef.length > 0
        ? record.providerAccountRef
        : typeof record.accountRef === "string" && record.accountRef.length > 0
          ? record.accountRef
          : state.accountRef;

    const runBind = async (): Promise<void> => {
      const existingAttempt = state.boundAttempts.get(requestId);
      if (existingAttempt) {
        if (statusLocator || endpoint) {
          const updated = await store.transitionAttempt({
            userId,
            id: existingAttempt.attemptId,
            workerId: state.workerId,
            leaseVersion: existingAttempt.leaseVersion,
            set: {
              ...(statusLocator && { provider_execution_id: statusLocator }),
              ...(endpoint && { endpoint }),
              submission_status: "submitted",
              provider_status: "queued"
            }
          });
          if (!updated.ok) {
            throw new Error(
              `Durable attempt metadata update rejected for ${requestId}: ${updated.error}`
            );
          }
        }
        return;
      }

      if (!state.primaryBoundRequestId) {
        const [genBound, attBound] = await Promise.all([
          store.bindGenerationRequest({
            userId,
            id: state.generationId,
            workerId: state.workerId,
            leaseVersion: state.generationLeaseVersion,
            providerRequestId: requestId
          }),
          store.bindAttemptRequest({
            userId,
            id: state.attemptId,
            workerId: state.workerId,
            leaseVersion: state.attemptLeaseVersion,
            providerRequestId: requestId
          })
        ]);
        if (!genBound.ok || !attBound.ok) {
          throw new Error(
            `Durable provider request binding rejected for ${requestId}: ${
              !attBound.ok ? attBound.error : !genBound.ok ? genBound.error : "unknown"
            }`
          );
        }
        state.primaryBoundRequestId = requestId;
        state.boundProviderRequestId = true;
        const primaryLease = state.leasedAttempts[0]!;
        primaryLease.providerRequestId = requestId;
        state.boundAttempts.set(requestId, primaryLease);
        if (statusLocator || endpoint) {
          const updated = await store.transitionAttempt({
            userId,
            id: state.attemptId,
            workerId: state.workerId,
            leaseVersion: state.attemptLeaseVersion,
            set: {
              ...(statusLocator && { provider_execution_id: statusLocator }),
              ...(endpoint && { endpoint }),
              submission_status: "submitted",
              provider_status: "queued"
            }
          });
          if (!updated.ok) {
            throw new Error(
              `Durable attempt metadata update rejected for ${requestId}: ${updated.error}`
            );
          }
        }
        return;
      }

      // Reuse a sibling attempt pre-allocated by `onSubmissionStarting`, if one exists.
      const preAllocated = state.leasedAttempts.find(
        (entry) =>
          entry.attemptId !== state.attemptId &&
          entry.providerRequestId === null
      );
      if (preAllocated) {
        const bound = await store.bindAttemptRequest({
          userId,
          id: preAllocated.attemptId,
          workerId: state.workerId,
          leaseVersion: preAllocated.leaseVersion,
          providerRequestId: requestId
        });
        if (!bound.ok) {
          throw new Error(
            `Durable batch attempt binding rejected for ${requestId}: ${bound.error}`
          );
        }
        preAllocated.providerRequestId = requestId;
        state.boundAttempts.set(requestId, preAllocated);
        if (statusLocator || endpoint) {
          const updated = await store.transitionAttempt({
            userId,
            id: preAllocated.attemptId,
            workerId: state.workerId,
            leaseVersion: preAllocated.leaseVersion,
            set: {
              ...(statusLocator && { provider_execution_id: statusLocator }),
              ...(endpoint && { endpoint }),
              submission_status: "submitted",
              provider_status: "queued"
            }
          });
          if (!updated.ok) {
            throw new Error(
              `Durable batch attempt metadata update rejected for ${requestId}: ${updated.error}`
            );
          }
        }
        return;
      }

      // Multi-variation batch submission: a second/subsequent independent paid
      // remote job inside the same generation scope gets its own GenerationAttempt
      // row so every remote job ID is persisted and recoverable after a crash.
      const recordAdditional = (
        store as unknown as {
          recordGenerationAttempt?: RecordAdditionalAttemptFn;
        }
      ).recordGenerationAttempt;
      if (typeof recordAdditional !== "function") {
        throw new Error(
          `Durable store cannot persist additional batch attempt for remote job "${requestId}" (primary attempt already bound to "${state.primaryBoundRequestId}")`
        );
      }

      const attemptNumber = state.nextAttemptNumber++;
      const created = await recordAdditional({
        userId,
        generationId: state.generationId,
        provider: state.provider,
        attemptNumber,
        providerAccountRef: boundAccountRef,
        endpoint,
        submissionStatus: "submitting",
        providerStatus: "unknown"
      });
      const now = new Date();
      const claimed = await store.claimAttemptLease({
        userId,
        id: created.id,
        workerId: state.workerId,
        now: now.toISOString(),
        expiresAt: new Date(now.getTime() + LIVE_LEASE_MS).toISOString()
      });
      if (!claimed.ok) {
        throw new Error(
          `Durable batch attempt lease could not be acquired for ${requestId}: ${claimed.error}`
        );
      }
      const bound = await store.bindAttemptRequest({
        userId,
        id: created.id,
        workerId: state.workerId,
        leaseVersion: claimed.row.lease_version,
        providerRequestId: requestId
      });
      if (!bound.ok) {
        throw new Error(
          `Durable batch attempt binding rejected for ${requestId}: ${bound.error}`
        );
      }
      const lease: BoundAttemptLease = {
        attemptId: created.id,
        leaseVersion: claimed.row.lease_version,
        providerRequestId: requestId
      };
      state.leasedAttempts.push(lease);
      state.boundAttempts.set(requestId, lease);
      if (statusLocator || endpoint) {
        const updated = await store.transitionAttempt({
          userId,
          id: created.id,
          workerId: state.workerId,
          leaseVersion: claimed.row.lease_version,
          set: {
            ...(statusLocator && { provider_execution_id: statusLocator }),
            ...(endpoint && { endpoint }),
            submission_status: "submitted",
            provider_status: "queued"
          }
        });
        if (!updated.ok) {
          throw new Error(
            `Durable batch attempt metadata update rejected for ${requestId}: ${updated.error}`
          );
        }
      }
    };

    const next = state.bindQueue.then(runBind, runBind);
    state.bindQueue = next.catch(() => undefined);
    await next;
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
        !durableProviders.has(request.provider) &&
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
        const decoded = decodeOwnedOutputs(state, output);
        const savedAssetIds = assetIds.filter(
          (assetId): assetId is string => typeof assetId === "string"
        );
        const ownedEntries: OwnedDescriptor[] =
          savedAssetIds.length > 0 &&
          decoded.entries.every((e) => e.descriptor.outputType !== "media")
            ? savedAssetIds.map((_assetId, index) => {
                const candidate = decoded.entries[index];
                return {
                  lease:
                    candidate?.lease ??
                    state.leasedAttempts[index] ??
                    state.leasedAttempts[0]!,
                  descriptor: {
                    outputKey: candidate?.descriptor.outputKey ?? "outputs",
                    outputIndex: candidate?.descriptor.outputIndex ?? index,
                    outputType: "media" as const,
                    providerRef: candidate?.descriptor.providerRef ?? null,
                    rawResult: candidate?.descriptor.rawResult ?? {}
                  }
                };
              })
            : decoded.entries;
        const mediaCount = ownedEntries.filter(
          (entry) => entry.descriptor.outputType === "media"
        ).length;
        const needsRecovery = savedAssetIds.length < mediaCount;
        // The caller attaches the asset to its destination after this hook
        // returns, so the durable intent is still unapplied here. Keeping the
        // attempt scheduled is what lets recovery finish an attachment the
        // caller never committed; the attachment pass clears the schedule.
        const needsAttachment = Boolean(
          request.destination?.target_id || options.appRunContext
        );
        let mediaIndex = 0;
        for (const entry of ownedEntries) {
          const { lease, descriptor } = entry;
          const assetId =
            descriptor.outputType === "media"
              ? (assetIds[mediaIndex++] ?? null)
              : null;
          const saved = await recordOutput(
            state,
            lease,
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
            fence: fenceOf(state, lease)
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
        const attemptResults = await Promise.all(
          state.leasedAttempts.map((lease) =>
            transitionSingleAttempt(state, lease, {
              submission_status: "submitted",
              provider_status: "succeeded",
              next_check_at: nextCheckAt,
              raw_result_ref: needsRecovery
                ? JSON.stringify(
                    jsonSafe(decoded.perAttemptRaw.get(lease.attemptId) ?? output)
                  )
                : null
            })
          )
        );
        if (!attemptResults.every(Boolean)) {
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
        const decoded = recoveryOutput
          ? decodeOwnedOutputs(state, recoveryOutput)
          : null;
        const ownedEntries = decoded?.entries ?? [];
        const succeededAttemptIds = new Set<string>();
        for (const entry of ownedEntries) {
          const { lease, descriptor } = entry;
          succeededAttemptIds.add(lease.attemptId);
          const saved = await recordOutput(
            state,
            lease,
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
            fence: fenceOf(state, lease)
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
        if (ownedEntries.length > 0) {
          generationRecovery.submission_status = "submitted";
          generationRecovery.provider_status = "succeeded";
          generationRecovery.output_status = "retrying";
        }
        if (!(await transitionGeneration(state, generationRecovery))) {
          throw new Error(
            "Durable FAL generation lease fence rejected recovery scheduling"
          );
        }
        const attemptResults = await Promise.all(
          state.leasedAttempts.map((lease) => {
            const attemptRecovery: GenerationAttemptTransition = {
              last_error: error ?? null,
              next_check_at: nextCheckAt
            };
            if (succeededAttemptIds.has(lease.attemptId)) {
              attemptRecovery.submission_status = "submitted";
              attemptRecovery.provider_status = "succeeded";
              attemptRecovery.raw_result_ref = JSON.stringify(
                jsonSafe(decoded?.perAttemptRaw.get(lease.attemptId) ?? output)
              );
            }
            return transitionSingleAttempt(state, lease, attemptRecovery);
          })
        );
        if (!attemptResults.every(Boolean)) {
          throw new Error(
            "Durable FAL attempt lease fence rejected recovery scheduling"
          );
        }
      } else if (status === "failed" && isSubmissionUnknownMessage(error)) {
        const decoded = extractAttemptProviderResults(output)
          ? decodeOwnedOutputs(state, output)
          : null;
        const completedIds = decoded?.completedAttemptIds ?? new Set<string>();
        const savedAssetIds = assetIds.filter(
          (assetId): assetId is string => typeof assetId === "string"
        );
        const survivingSiblings = state.leasedAttempts.filter(
          (lease) =>
            completedIds.has(lease.attemptId) ||
            lease.providerRequestId !== null
        );
        if (survivingSiblings.length > 0) {
          const nextCheckAt = new Date(
            Date.now() + RECOVERY_RETRY_MS
          ).toISOString();
          let mediaIndex = 0;
          let needsRecovery = false;
          for (const entry of decoded?.entries ?? []) {
            if (!completedIds.has(entry.lease.attemptId)) continue;
            const assetId =
              entry.descriptor.outputType === "media"
                ? (assetIds[mediaIndex++] ?? null)
                : null;
            if (entry.descriptor.outputType === "media" && !assetId) {
              needsRecovery = true;
            }
            const saved = await recordOutput(
              state,
              entry.lease,
              entry.descriptor,
              jsonSafe(entry.descriptor.rawResult) as Record<string, unknown>
            );
            const persisted = await store.saveGenerationOutput({
              userId,
              id: saved.id,
              state: {
                status: assetId ? "ready" : "retrying",
                asset_id: assetId,
                provider_ref: entry.descriptor.providerRef,
                error: null,
                raw_result: jsonSafe(entry.descriptor.rawResult) as Record<
                  string,
                  unknown
                >
              },
              fence: fenceOf(state, entry.lease)
            });
            if (!persisted.ok) {
              throw new Error(
                "Durable output lease fence rejected partial batch preservation"
              );
            }
          }
          const hasInFlightBound = survivingSiblings.some(
            (lease) => !completedIds.has(lease.attemptId)
          );
          const hasUnboundUnknown = state.leasedAttempts.some(
            (lease) =>
              !completedIds.has(lease.attemptId) &&
              lease.providerRequestId === null
          );
          const recoverGeneration = needsRecovery || hasInFlightBound;
          if (
            !(await transitionGeneration(state, {
              status: hasUnboundUnknown
                ? "needs_attention"
                : recoverGeneration
                  ? "recovering"
                  : "completed",
              submission_status: hasUnboundUnknown
                ? "submission_unknown"
                : "submitted",
              provider_status: hasInFlightBound ? "queued" : "succeeded",
              output_status: recoverGeneration ? "retrying" : "ready",
              asset_ids: savedAssetIds,
              error: error ?? null,
              next_check_at: recoverGeneration ? nextCheckAt : null,
              completed_at:
                hasUnboundUnknown || recoverGeneration
                  ? null
                  : new Date().toISOString()
            }))
          ) {
            throw new Error(
              "Durable generation lease fence rejected partial batch preservation"
            );
          }
          const attemptResults = await Promise.all(
            state.leasedAttempts.map((lease) => {
              if (completedIds.has(lease.attemptId)) {
                return transitionSingleAttempt(state, lease, {
                  submission_status: "submitted",
                  provider_status: "succeeded",
                  raw_result_ref: needsRecovery
                    ? JSON.stringify(
                        jsonSafe(decoded?.perAttemptRaw.get(lease.attemptId))
                      )
                    : null,
                  next_check_at: needsRecovery ? nextCheckAt : null
                });
              }
              if (lease.providerRequestId !== null) {
                return transitionSingleAttempt(state, lease, {
                  submission_status: "submitted",
                  provider_status: "queued",
                  next_check_at: nextCheckAt
                });
              }
              return transitionSingleAttempt(state, lease, {
                submission_status: "submission_unknown",
                provider_status: "unknown",
                last_error: error ?? null,
                next_check_at: null
              });
            })
          );
          if (!attemptResults.every(Boolean)) {
            throw new Error(
              "Durable attempt lease fence rejected partial batch preservation"
            );
          }
        } else {
          if (
            !(await transitionGeneration(state, {
              status: "needs_attention",
              submission_status: "submission_unknown",
              provider_status: "unknown",
              output_status: "unavailable",
              error: error ?? null,
              next_check_at: null
            }))
          ) {
            throw new Error(
              "Durable generation lease fence rejected submission_unknown finalization"
            );
          }
          const attemptResults = await Promise.all(
            state.leasedAttempts.map((lease) =>
              transitionSingleAttempt(state, lease, {
                submission_status: "submission_unknown",
                provider_status: "unknown",
                last_error: error ?? null,
                next_check_at: null
              })
            )
          );
          if (!attemptResults.every(Boolean)) {
            throw new Error(
              "Durable attempt lease fence rejected submission_unknown finalization"
            );
          }
        }
      } else {
        const decoded =
          (status === "failed" || status === "cancelled") &&
          extractAttemptProviderResults(output)
            ? decodeOwnedOutputs(state, output)
            : null;
        const completedIds = decoded?.completedAttemptIds ?? new Set<string>();
        const savedAssetIds = assetIds.filter(
          (assetId): assetId is string => typeof assetId === "string"
        );
        if ((status === "failed" || status === "cancelled") && completedIds.size > 0) {
          const nextCheckAt = new Date(
            Date.now() + RECOVERY_RETRY_MS
          ).toISOString();
          let mediaIndex = 0;
          const attemptsNeedingRecovery = new Set<string>();
          for (const entry of decoded?.entries ?? []) {
            if (!completedIds.has(entry.lease.attemptId)) continue;
            const assetId =
              entry.descriptor.outputType === "media"
                ? (assetIds[mediaIndex++] ?? null)
                : null;
            if (entry.descriptor.outputType === "media" && !assetId) {
              attemptsNeedingRecovery.add(entry.lease.attemptId);
            }
            const saved = await recordOutput(
              state,
              entry.lease,
              entry.descriptor,
              jsonSafe(entry.descriptor.rawResult) as Record<string, unknown>
            );
            const persisted = await store.saveGenerationOutput({
              userId,
              id: saved.id,
              state: {
                status: assetId ? "ready" : "retrying",
                asset_id: assetId,
                provider_ref: entry.descriptor.providerRef,
                error: null,
                raw_result: jsonSafe(entry.descriptor.rawResult) as Record<
                  string,
                  unknown
                >
              },
              fence: fenceOf(state, entry.lease)
            });
            if (!persisted.ok) {
              throw new Error(
                "Durable output lease fence rejected completed sibling preservation"
              );
            }
          }
          const needsRecovery = attemptsNeedingRecovery.size > 0;
          if (
            !(await transitionGeneration(state, {
              status: needsRecovery ? "recovering" : "needs_attention",
              submission_status: "submitted",
              provider_status: "succeeded",
              output_status: needsRecovery ? "retrying" : "ready",
              asset_ids: savedAssetIds,
              error: error ?? null,
              next_check_at: needsRecovery ? nextCheckAt : null,
              completed_at: needsRecovery ? null : new Date().toISOString()
            }))
          ) {
            throw new Error(
              "Durable generation lease fence rejected completed sibling preservation"
            );
          }
          const attemptResults = await Promise.all(
            state.leasedAttempts.map((lease) => {
              if (completedIds.has(lease.attemptId)) {
                const attemptNeedsRecovery = attemptsNeedingRecovery.has(
                  lease.attemptId
                );
                return transitionSingleAttempt(state, lease, {
                  submission_status: "submitted",
                  provider_status: "succeeded",
                  raw_result_ref: attemptNeedsRecovery
                    ? JSON.stringify(
                        jsonSafe(decoded?.perAttemptRaw.get(lease.attemptId))
                      )
                    : null,
                  next_check_at: attemptNeedsRecovery ? nextCheckAt : null
                });
              }
              return transitionSingleAttempt(state, lease, {
                submission_status: lease.providerRequestId
                  ? "submitted"
                  : "accepted",
                provider_status: status === "cancelled" ? "cancelled" : "failed",
                last_error: error ?? null,
                next_check_at: null
              });
            })
          );
          if (!attemptResults.every(Boolean)) {
            throw new Error(
              "Durable attempt lease fence rejected completed sibling preservation"
            );
          }
        } else {
          const finalSubmissionStatus = state.boundProviderRequestId
            ? "submitted"
            : "accepted";
          if (
            !(await transitionGeneration(state, {
              status,
              submission_status: finalSubmissionStatus,
              provider_status: status === "cancelled" ? "cancelled" : "failed",
              output_status: "unavailable",
              error: error ?? null,
              next_check_at: null,
              completed_at: new Date().toISOString()
            }))
          ) {
            throw new Error(
              "Durable FAL generation lease fence rejected finalization"
            );
          }
          const attemptResults = await Promise.all(
            state.leasedAttempts.map((lease) =>
              transitionSingleAttempt(state, lease, {
                submission_status: lease.providerRequestId
                  ? "submitted"
                  : "accepted",
                provider_status:
                  status === "cancelled" ? "cancelled" : "failed",
                last_error: error ?? null,
                next_check_at: null
              })
            )
          );
          if (!attemptResults.every(Boolean)) {
            throw new Error(
              "Durable FAL attempt lease fence rejected finalization"
            );
          }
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

  const dispose = (): void => {
    for (const state of states.values()) {
      state.heartbeat.stop();
    }
    states.clear();
  };

  return {
    onGenerationAccepted,
    onSubmissionStarting,
    onProviderRequestBound,
    onGenerationTerminal,
    generationOutputAsset,
    dispose
  };
}

/**
 * Compatibility wrapper for durable lifecycle callers. Defaults
 * `durableProviders` to {@link DURABLE_QUEUE_PROVIDERS} (FAL + MCP async job
 * providers) so every production workflow, session, and app-run caller gets
 * durable tracking across all queue-backed providers.
 */
export function createFalGenerationLifecycleHooks(
  options: FalGenerationLifecycleHooksOptions
): DisposableGenerationLifecycleHooks {
  return createDurableGenerationLifecycleHooks({
    ...options,
    durableProviders: options.durableProviders ?? DURABLE_QUEUE_PROVIDERS
  });
}
