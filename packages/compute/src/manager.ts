// WorkerManager — the orchestration layer over the per-target providers.
//
// It owns the profiles→instances identity model: profiles are declarative
// presets persisted in `worker_profiles`, instances are ephemeral,
// billing-sensitive handles persisted in `worker_instances`. All state lives in
// the DB (via the models accessors) — never only in memory — so the UI, CLI,
// and reaper share a single source of truth and a forgotten GPU pod is always
// recoverable from the registry.
//
// The manager resolves a per-target `WorkerProvider` (RunPod pod today, Vast in
// Group F), loading the provider's API key from the secret store with an env
// fallback. Every model accessor, the secret getter, and the provider factory
// are injectable so the lifecycle can be unit-tested with fakes.

import { COMFY_PRESETS } from "./comfy-presets.js";
import { comfyEndpointFromWsUrl } from "./comfy-server.js";
import { randomBytes } from "node:crypto";

import { createLogger } from "@nodetool-ai/config";
import {
  createWorkerInstance as realCreateWorkerInstance,
  createWorkerProfile as realCreateWorkerProfile,
  deleteWorkerProfile as realDeleteWorkerProfile,
  getSecret as realGetSecret,
  getWorkerInstance as realGetWorkerInstance,
  getWorkerProfile as realGetWorkerProfile,
  listWorkerInstances as realListWorkerInstances,
  listWorkerProfiles as realListWorkerProfiles,
  updateWorkerInstance as realUpdateWorkerInstance,
  Setting,
  type CreateWorkerInstanceInput,
  type CreateWorkerProfileInput,
  type ListWorkerInstancesOptions,
  type WorkerInstance,
  type WorkerInstancePatch,
  type WorkerProfile,
} from "@nodetool-ai/models";

import { RunpodPodProvider } from "./providers/runpod.js";
import {
  availabilityRank,
  fetchRunpodGpuAvailability,
  type RunpodGpuAvailability
} from "./providers/runpod-availability.js";
import { VastProvider } from "./providers/vast.js";
import { VerdaProvider } from "./providers/verda.js";
import type {
  WorkerCredentials,
  WorkerProvider,
  WorkerSpec,
  WorkerStatus,
  WorkerTarget,
} from "./providers/types.js";

const log = createLogger("nodetool.compute.manager");

/** Local desktop user id used for secret-store reads (shared with the CLI). */
const LOCAL_USER_ID = "1";

/**
 * Settings key holding the id of the worker instance the local NodeTool
 * instance has attached to. Singleton for the desktop MVP — any NodeTool
 * instance reads it to re-point its Python bridge.
 */
const ACTIVE_WORKER_KEY = "active_worker_instance_id";

/**
 * Secret-store keys each target authenticates with. Most targets take a single
 * API key; Verda takes an OAuth2 client id AND secret, so this is a list per
 * target rather than one name. A target is usable only when EVERY listed
 * secret resolves.
 */
const CREDENTIAL_SECRETS = {
  runpod: ["RUNPOD_API_KEY"],
  vast: ["VAST_API_KEY"],
  verda: ["VERDA_CLIENT_ID", "VERDA_CLIENT_SECRET"],
} satisfies Record<WorkerTarget, readonly string[]>;

/**
 * The connection info a caller applies to the Python bridge when attaching to
 * a worker — the worker's WebSocket URL and its bearer token (if any).
 */
export interface WorkerConnection {
  wsUrl: string;
  token: string | null;
}

/**
 * A provider-live worker that the DB registry doesn't track — a "true orphan"
 * billing out-of-band. Surfaced by `reconcile()` for one-click stop-all.
 */
export interface WorkerOrphan {
  target: WorkerTarget;
  providerRef: string;
  status: WorkerStatus;
}

/**
 * Result of an orphan reconcile pass: the untracked live workers, the number of
 * tracked instances still live, and their summed estimated cost.
 */
export interface ReconcileSummary {
  orphans: WorkerOrphan[];
  liveCount: number;
  estimatedCostUsd: number;
}

/** Construct the concrete provider for a target. */
function defaultProviderFactory(
  target: WorkerTarget,
  credentials: WorkerCredentials
): WorkerProvider {
  switch (target) {
    case "runpod":
      return new RunpodPodProvider(credentials.RUNPOD_API_KEY);
    case "vast":
      return new VastProvider(credentials.VAST_API_KEY);
    case "verda":
      return new VerdaProvider({
        clientId: credentials.VERDA_CLIENT_ID,
        clientSecret: credentials.VERDA_CLIENT_SECRET,
      });
    default:
      throw new Error(`Unsupported worker target: ${target}`);
  }
}

/**
 * The dependencies the manager delegates to — the models accessors, the secret
 * getter, and a provider factory. Defaults bind to the real `@nodetool-ai/models`
 * implementations; tests inject in-memory fakes.
 */
export interface WorkerManagerDeps {
  createWorkerProfile: (
    input: CreateWorkerProfileInput
  ) => Promise<WorkerProfile>;
  getWorkerProfile: (name: string) => Promise<WorkerProfile | null>;
  listWorkerProfiles: () => Promise<WorkerProfile[]>;
  deleteWorkerProfile: (name: string) => Promise<void>;
  createWorkerInstance: (
    input: CreateWorkerInstanceInput
  ) => Promise<WorkerInstance>;
  getWorkerInstance: (id: string) => Promise<WorkerInstance | null>;
  listWorkerInstances: (
    options?: ListWorkerInstancesOptions
  ) => Promise<WorkerInstance[]>;
  updateWorkerInstance: (
    id: string,
    patch: WorkerInstancePatch
  ) => Promise<WorkerInstance>;
  getSecret: (
    key: string,
    userId?: string,
    defaultValue?: string
  ) => Promise<string | null>;
  getSetting: (key: string) => Promise<string | null>;
  setSetting: (key: string, value: string) => Promise<void>;
  deleteSetting: (key: string) => Promise<void>;
  providerFactory: (
    target: WorkerTarget,
    credentials: WorkerCredentials
  ) => WorkerProvider;
  fetchGpuAvailability: (apiKey: string) => Promise<RunpodGpuAvailability[]>;
}

/** How long one RunPod stock reading is reused. */
const GPU_AVAILABILITY_TTL_MS = 30_000;

function defaultDeps(): WorkerManagerDeps {
  return {
    createWorkerProfile: realCreateWorkerProfile,
    getWorkerProfile: realGetWorkerProfile,
    listWorkerProfiles: realListWorkerProfiles,
    deleteWorkerProfile: realDeleteWorkerProfile,
    createWorkerInstance: realCreateWorkerInstance,
    getWorkerInstance: realGetWorkerInstance,
    listWorkerInstances: realListWorkerInstances,
    updateWorkerInstance: realUpdateWorkerInstance,
    getSecret: realGetSecret,
    fetchGpuAvailability: (apiKey) => fetchRunpodGpuAvailability(apiKey),
    getSetting: async (key) => {
      const setting = await Setting.find(LOCAL_USER_ID, key);
      return setting ? setting.getValue() : null;
    },
    setSetting: async (key, value) => {
      await Setting.upsert({ userId: LOCAL_USER_ID, key, value });
    },
    deleteSetting: async (key) => {
      await Setting.deleteSetting(LOCAL_USER_ID, key);
    },
    providerFactory: defaultProviderFactory,
  };
}

export class WorkerManager {
  private readonly deps: WorkerManagerDeps;
  private gpuAvailabilityCache: {
    at: number;
    value: Promise<RunpodGpuAvailability[]>;
  } | null = null;

  constructor(deps: Partial<WorkerManagerDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  // --- Profiles -----------------------------------------------------------

  createProfile(input: CreateWorkerProfileInput): Promise<WorkerProfile> {
    return this.deps.createWorkerProfile(input);
  }

  listProfiles(): Promise<WorkerProfile[]> {
    return this.deps.listWorkerProfiles();
  }

  deleteProfile(name: string): Promise<void> {
    return this.deps.deleteWorkerProfile(name);
  }

  // --- Instance lifecycle -------------------------------------------------

  /**
   * Provision a worker from a profile: resolve the provider, generate a token
   * when the profile's policy requires it, call the provider, and persist the
   * resulting instance transitioning `provisioning → running`.
   */
  async provision(
    profileName: string,
    options: { gpu?: string } = {}
  ): Promise<WorkerInstance> {
    const profile = await this.deps.getWorkerProfile(profileName);
    if (!profile) {
      throw new Error(`Worker profile not found: ${profileName}`);
    }

    const target = profile.target as WorkerTarget;
    const comfyPort = comfyPortOf(profile);
    if (comfyPort !== undefined && target !== "runpod") {
      throw new Error(
        `Target '${target}' does not support an unmodified ComfyUI image. Use runpod.`
      );
    }
    const provider = await this.resolveProvider(target);
    // An unmodified ComfyUI image has nothing that reads a worker token.
    const token =
      comfyPort === undefined && profile.token_policy === "generate"
        ? generateToken()
        : undefined;
    const spec = specFromProfile(profile, target, token);
    if (options.gpu !== undefined) {
      spec.gpu = options.gpu;
    }

    const result = await provider.provision(spec);

    // The provider now holds a billable resource. If persisting it to the
    // registry fails, the resource would be orphaned — untracked and billing,
    // recoverable only via reconcile(). Compensate by DESTROYING it (terminate,
    // not pause — a paused orphan still bills volume and is never tracked), then
    // re-throw the original DB error so the caller sees the real cause.
    try {
      const instance = await this.deps.createWorkerInstance({
        profile_name: profile.name,
        target,
        provider_ref: result.providerRef,
        ws_url: result.wsUrl,
        token: result.token ?? null,
        estimated_cost_usd: result.costUsd ?? null,
      });

      return await this.deps.updateWorkerInstance(instance.id, {
        status: result.status,
      });
    } catch (error) {
      log.error(
        "Failed to persist provisioned worker; tearing down the orphaned " +
          "provider resource to stop billing",
        { target, providerRef: result.providerRef, error }
      );
      try {
        await provider.terminate(result.providerRef);
      } catch (terminateError) {
        log.error(
          "Compensating terminate() of the orphaned provider resource also " +
            "failed; it may still be billing and require manual teardown",
          { target, providerRef: result.providerRef, error: terminateError }
        );
      }
      throw error;
    }
  }

  /**
   * Rent a pod for a one-click ComfyUI preset. The preset owns its profile, and
   * the next GPU is tried only when RunPod reports no capacity.
   */
  async startComfyPreset(presetId: string): Promise<WorkerInstance> {
    const preset = COMFY_PRESETS.find((candidate) => candidate.id === presetId);
    if (!preset) {
      throw new Error(`Unknown ComfyUI preset: ${presetId}`);
    }
    const existing = await this.deps.getWorkerProfile(preset.profileName);
    if (existing?.spec?.templateId !== preset.templateId) {
      if (existing) {
        await this.deps.deleteWorkerProfile(preset.profileName);
      }
      await this.deps.createWorkerProfile({
        name: preset.profileName,
        target: "runpod",
        image: `runpod-template:${preset.templateId}`,
        spec: { comfyPort: 8188, templateId: preset.templateId },
        token_policy: "generate",
        max_lifetime_minutes: preset.maxLifetimeMinutes,
      });
    }
    // Try the GPU with the most stock first. A failed stock read keeps the
    // preset order.
    const stock = await this.gpuAvailability().catch(
      () => [] as RunpodGpuAvailability[]
    );
    const rank = (gpu: string): number =>
      availabilityRank(stock.find((entry) => entry.id === gpu));
    const gpus = preset.gpus
      .map((gpu, index) => ({ gpu, index, rank: rank(gpu) }))
      .sort((a, b) => b.rank - a.rank || a.index - b.index)
      .map(({ gpu }) => gpu);
    for (const gpu of gpus) {
      try {
        return await this.provision(preset.profileName, { gpu });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !/no (?:longer any )?instances/i.test(error.message)
        ) {
          throw error;
        }
      }
    }
    throw new Error(
      `RunPod has no capacity for ${preset.label} now. Try again later.`
    );
  }

  /** The HTTP endpoint of a ComfyUI worker, or null for a NodeTool worker. */
  async comfyEndpoint(instanceId: string): Promise<string | null> {
    const instance = await this.requireInstance(instanceId);
    const profile = await this.deps.getWorkerProfile(instance.profile_name);
    return comfyPortOf(profile) === undefined
      ? null
      : comfyEndpointFromWsUrl(instance.ws_url);
  }

  /**
   * Pause a worker: release its GPU compute but keep its volume (and cached
   * models). Marks the instance `stopped` — resumable via `resume`. The volume
   * still bills a little while paused; `terminate` to stop all cost.
   */
  async stop(instanceId: string): Promise<WorkerInstance> {
    const instance = await this.requireInstance(instanceId);
    const provider = await this.resolveProvider(
      instance.target as WorkerTarget
    );
    await provider.stop(instance.provider_ref);
    await this.clearActivePointerIfMatches(instance.id);
    return this.deps.updateWorkerInstance(instance.id, { status: "stopped" });
  }

  /**
   * Resume a paused worker: bring it back to running and adopt its fresh
   * endpoint/cost (the URL can change across a stop/resume). Does NOT re-attach
   * the bridge — the caller attaches as a separate step. May throw if the
   * provider cannot re-allocate a GPU.
   */
  async resume(instanceId: string): Promise<WorkerInstance> {
    const instance = await this.requireInstance(instanceId);
    const provider = await this.resolveProvider(
      instance.target as WorkerTarget
    );
    const comfyPort = comfyPortOf(
      await this.deps.getWorkerProfile(instance.profile_name)
    );
    const result =
      comfyPort === undefined
        ? await provider.resume(instance.provider_ref)
        : await provider.resume(instance.provider_ref, { comfyPort });
    return this.deps.updateWorkerInstance(instance.id, {
      status: "running",
      // A resume can hand back a DIFFERENT provider handle: Verda releases the
      // machine on stop and boots a new one from the retained disk. Dropping
      // the new ref would leave the registry pointing at a dead instance and
      // the live one billing untracked.
      provider_ref: result.providerRef,
      ws_url: result.wsUrl,
      estimated_cost_usd: result.costUsd ?? instance.estimated_cost_usd,
      // Resuming is activity — reset the idle clock so the reaper doesn't
      // immediately re-stop it before any work runs.
      last_activity_at: new Date().toISOString(),
    });
  }

  /**
   * Destroy a worker AND its volume — the real teardown that stops all billing.
   * The cached models are gone for good. Marks the instance `terminated` (a
   * tombstone) and drops the active-worker pointer if it referenced it.
   */
  async terminate(instanceId: string): Promise<WorkerInstance> {
    const instance = await this.requireInstance(instanceId);
    const provider = await this.resolveProvider(
      instance.target as WorkerTarget
    );
    await provider.terminate(instance.provider_ref);
    await this.clearActivePointerIfMatches(instance.id);
    return this.deps.updateWorkerInstance(instance.id, {
      status: "terminated",
    });
  }

  /** Pause every instance that is still live (not stopped/terminated). */
  async stopAll(): Promise<void> {
    const instances = await this.deps.listWorkerInstances();
    const errors: unknown[] = [];
    for (const instance of instances) {
      if (instance.status === "stopped" || instance.status === "terminated") {
        continue;
      }
      try {
        await this.stop(instance.id);
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `Failed to stop ${errors.length} worker instance(s)`
      );
    }
  }

  /** Return all registered instances. */
  list(): Promise<WorkerInstance[]> {
    return this.deps.listWorkerInstances();
  }

  /**
   * Return one instance by id with its bearer token decrypted, or null. Use
   * this — not `list` — whenever the token is needed: bulk reads withhold it.
   */
  getInstance(instanceId: string): Promise<WorkerInstance | null> {
    return this.deps.getWorkerInstance(instanceId);
  }

  /** Refresh an instance's status from its provider. */
  async status(instanceId: string): Promise<WorkerStatus> {
    const instance = await this.requireInstance(instanceId);
    const provider = await this.resolveProvider(
      instance.target as WorkerTarget
    );
    return provider.status(instance.provider_ref);
  }

  /**
   * Reconcile the DB registry against what each provider reports live. Tracked
   * instances that are `running`/`attached` but absent from their provider's
   * live list died or were killed out-of-band — mark them `stopped`. Live
   * provider workers with no matching tracked instance are true orphans,
   * surfaced (with a live-count and estimated-cost summary) so the cost guard
   * can offer a one-click stop-all. Already-`stopped` rows are left untouched.
   */
  async reconcile(): Promise<ReconcileSummary> {
    const instances = await this.deps.listWorkerInstances();
    const targets = [
      ...new Set(instances.map((i) => i.target as WorkerTarget)),
    ];

    const orphans: WorkerOrphan[] = [];
    let liveCount = 0;
    let estimatedCostUsd = 0;

    for (const target of targets) {
      const provider = await this.resolveProvider(target);
      const live = await provider.list();
      const liveByRef = new Map(live.map((entry) => [entry.providerRef, entry]));
      const tracked = instances.filter((i) => i.target === target);
      const activeTrackedRefs = new Set<string>();

      // Tracked-but-dead: running/attached instances absent from the provider
      // or reported stopped/terminated/error died or were paused out-of-band.
      // Survivors count toward the live summary; stopped/terminated/error rows
      // are left untouched in the DB and excluded from `activeTrackedRefs` so a
      // live provider worker behind them is still surfaced as a billing orphan.
      for (const instance of tracked) {
        if (
          instance.status === "provisioning" ||
          instance.status === "stopping"
        ) {
          activeTrackedRefs.add(instance.provider_ref);
          continue;
        }
        if (instance.status !== "running" && instance.status !== "attached") {
          continue;
        }
        const entry = liveByRef.get(instance.provider_ref);
        if (entry && isProviderLiveStatus(entry.status)) {
          activeTrackedRefs.add(instance.provider_ref);
          liveCount += 1;
          estimatedCostUsd += instance.estimated_cost_usd ?? 0;
        } else {
          await this.clearActivePointerIfMatches(instance.id);
          await this.deps.updateWorkerInstance(instance.id, {
            status:
              entry?.status === "terminated" || entry?.status === "error"
                ? entry.status
                : "stopped",
          });
        }
      }

      // Live-but-untracked: provider workers with no actively-tracked instance
      // row. Only active entries are cost orphans — a stopped/paused,
      // terminated, or errored provider entry isn't burning live GPU compute.
      for (const entry of live) {
        if (activeTrackedRefs.has(entry.providerRef)) continue;
        if (!isProviderLiveStatus(entry.status)) {
          continue;
        }
        orphans.push({
          target,
          providerRef: entry.providerRef,
          status: entry.status,
        });
      }
    }

    return { orphans, liveCount, estimatedCostUsd };
  }

  // --- Attach pointer -----------------------------------------------------

  /**
   * Adopt an instance as the active worker: persist the singleton pointer,
   * mark the instance `attached`, and return its connection info for the
   * caller to apply to the Python bridge (`bridge.setTarget`). The manager
   * stays free of a runtime dependency — re-pointing is the caller's job.
   */
  async attach(instanceId: string): Promise<WorkerConnection> {
    const instance = await this.requireInstance(instanceId);
    const profile = await this.deps.getWorkerProfile(instance.profile_name);
    if (comfyPortOf(profile) !== undefined) {
      throw new Error(
        `Worker instance '${instance.id}' runs a ComfyUI server with no worker ` +
          "bridge, so it cannot attach. Use its endpoint in lib.comfy.RunWorkflow."
      );
    }
    if (instance.status !== "running" && instance.status !== "attached") {
      throw new Error(
        `Worker instance '${instance.id}' is '${instance.status}' and cannot attach.`
      );
    }
    const previous = await this.getActiveWorker();
    await this.deps.setSetting(ACTIVE_WORKER_KEY, instance.id);
    // Attaching is itself activity: reset the idle clock alongside the status.
    // A worker whose provision + attach outran its idle window still carries a
    // creation-time `last_activity_at` and has emitted no bridge frame yet, so
    // without this the reaper would stop the worker on its next pass before any
    // work runs.
    await this.deps.updateWorkerInstance(instance.id, {
      status: "attached",
      last_activity_at: new Date().toISOString(),
    });
    if (
      previous &&
      previous.id !== instance.id &&
      previous.status === "attached"
    ) {
      await this.deps.updateWorkerInstance(previous.id, { status: "running" });
    }
    return { wsUrl: instance.ws_url, token: instance.token };
  }

  /**
   * Read-only connection target for an instance — the same `{wsUrl, token}`
   * attach returns, but without mutating the attach pointer or status. Used to
   * health-probe a worker that is `running` but not yet attached.
   */
  async connectionInfo(instanceId: string): Promise<WorkerConnection> {
    const instance = await this.requireInstance(instanceId);
    return { wsUrl: instance.ws_url, token: instance.token };
  }

  /**
   * Release the active worker: clear the pointer and revert the
   * previously-attached instance to `running`. The caller points the bridge
   * back at its env/stdio default.
   */
  async detach(): Promise<void> {
    const active = await this.getActiveWorker();
    await this.deps.deleteSetting(ACTIVE_WORKER_KEY);
    if (active && active.status === "attached") {
      await this.deps.updateWorkerInstance(active.id, { status: "running" });
    }
  }

  /**
   * Return the currently-attached instance, or null when none is attached.
   * Never returns a stopped/dead instance: if the pointer references a row that
   * has since been stopped/terminated (or vanished), clear it and return null
   * so consumers don't re-point the bridge at a worker that is no longer live.
   */
  async getActiveWorker(): Promise<WorkerInstance | null> {
    const id = await this.deps.getSetting(ACTIVE_WORKER_KEY);
    if (!id) {
      return null;
    }
    const instance = await this.deps.getWorkerInstance(id);
    if (
      !instance ||
      instance.status === "stopped" ||
      instance.status === "terminated" ||
      instance.status === "error"
    ) {
      await this.deps.deleteSetting(ACTIVE_WORKER_KEY);
      return null;
    }
    return instance;
  }

  // --- Internals ----------------------------------------------------------

  /** Drop the active-worker pointer if it currently references `instanceId`. */
  private async clearActivePointerIfMatches(instanceId: string): Promise<void> {
    const activeId = await this.deps.getSetting(ACTIVE_WORKER_KEY);
    if (activeId === instanceId) {
      await this.deps.deleteSetting(ACTIVE_WORKER_KEY);
    }
  }

  private async requireInstance(instanceId: string): Promise<WorkerInstance> {
    const instance = await this.deps.getWorkerInstance(instanceId);
    if (!instance) {
      throw new Error(`Worker instance not found: ${instanceId}`);
    }
    return instance;
  }

  private async resolveProvider(target: WorkerTarget): Promise<WorkerProvider> {
    const credentials = await this.loadCredentials(target);
    return this.deps.providerFactory(target, credentials);
  }

  /**
   * Report whether each target's API key is available — store OR environment,
   * the SAME resolution `provision` uses. The UI must check this rather than the
   * secrets list alone, which only sees the store and so false-warns on an
   * env-provided key.
   */
  /**
   * RunPod GPU stock levels for hosts that can run the worker image. Empty
   * when no RunPod key is configured. One reading is reused for 30 seconds.
   */
  gpuAvailability(): Promise<RunpodGpuAvailability[]> {
    const cached = this.gpuAvailabilityCache;
    if (cached && Date.now() - cached.at < GPU_AVAILABILITY_TTL_MS) {
      return cached.value;
    }
    const value = (async () => {
      const apiKey = await this.resolveSecret("RUNPOD_API_KEY");
      return apiKey ? this.deps.fetchGpuAvailability(apiKey) : [];
    })();
    this.gpuAvailabilityCache = { at: Date.now(), value };
    // Do not keep a failed reading.
    value.catch(() => {
      if (this.gpuAvailabilityCache?.value === value) {
        this.gpuAvailabilityCache = null;
      }
    });
    return value;
  }

  async apiKeyStatus(): Promise<Record<WorkerTarget, boolean>> {
    const targets = Object.keys(CREDENTIAL_SECRETS) as WorkerTarget[];
    const entries = await Promise.all(
      targets.map(
        async (target) =>
          [target, (await this.missingSecrets(target)).length === 0] as const
      )
    );
    return Object.fromEntries(entries) as Record<WorkerTarget, boolean>;
  }

  /**
   * Load every secret a target authenticates with, from the secret store and
   * falling back to the environment when the keychain is unreachable
   * (headless/sandboxed). Throws naming ALL missing secrets, so a Verda user
   * fixing one credential is not sent back for the second.
   */
  private async loadCredentials(
    target: WorkerTarget
  ): Promise<WorkerCredentials> {
    const missing = await this.missingSecrets(target);
    if (missing.length > 0) {
      throw new Error(
        `${missing.join(" and ")} not found in the secret store or ` +
          `environment. Store with: ` +
          `${missing.map((name) => `nodetool secrets store ${name}`).join("; ")}`
      );
    }
    const names = CREDENTIAL_SECRETS[target];
    const entries = await Promise.all(
      names.map(
        async (name) => [name, (await this.resolveSecret(name)) ?? ""] as const
      )
    );
    return Object.fromEntries(entries);
  }

  /** The target's secrets that resolve nowhere. Empty means it is usable. */
  private async missingSecrets(target: WorkerTarget): Promise<string[]> {
    const names = CREDENTIAL_SECRETS[target];
    if (!names) {
      throw new Error(`No credential mapping for worker target: ${target}`);
    }
    const resolved = await Promise.all(
      names.map(
        async (name) => [name, await this.resolveSecret(name)] as const
      )
    );
    return resolved.filter(([, value]) => value === null).map(([name]) => name);
  }

  /**
   * Resolve one secret from the secret store, then the environment. Returns
   * `null` when neither has it (no throw).
   */
  private async resolveSecret(name: string): Promise<string | null> {
    const fromStore = await this.deps.getSecret(name, LOCAL_USER_ID);
    if (fromStore) {
      return fromStore;
    }
    return process.env[name] ?? null;
  }
}

/** The published ComfyUI port of a profile, when it runs an unmodified image. */
function comfyPortOf(profile: WorkerProfile | null): number | undefined {
  const port = profile?.spec?.comfyPort;
  return typeof port === "number" ? port : undefined;
}

/** Build a provision spec from a profile's declarative fields. */
function specFromProfile(
  profile: WorkerProfile,
  target: WorkerTarget,
  token: string | undefined
): WorkerSpec {
  const spec = profile.spec ?? {};
  return {
    name: profile.name,
    image: profile.image,
    target,
    gpu: typeof spec.gpu === "string" ? spec.gpu : undefined,
    region: typeof spec.region === "string" ? spec.region : undefined,
    osImage: typeof spec.osImage === "string" ? spec.osImage : undefined,
    vcpu: typeof spec.vcpu === "number" ? spec.vcpu : undefined,
    disk: typeof spec.disk === "number" ? spec.disk : undefined,
    env: isStringRecord(spec.env) ? spec.env : undefined,
    sshPublicKey:
      typeof spec.sshPublicKey === "string" ? spec.sshPublicKey : undefined,
    comfyPort: comfyPortOf(profile),
    templateId:
      typeof spec.templateId === "string" ? spec.templateId : undefined,
    token,
  };
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((v) => typeof v === "string")
  );
}

/** Whether a provider-reported worker status represents a live, active worker. */
function isProviderLiveStatus(status: WorkerStatus): boolean {
  return status !== "stopped" && status !== "terminated" && status !== "error";
}

/** Generate a high-entropy worker bearer token. */
function generateToken(): string {
  return randomBytes(32).toString("hex");
}
