/** Capability invocation validates arguments and runs the single permission gate. */

import type {
  BaseProvider,
  ProcessingContext,
  ProcessingContextModelInterfaces,
  RunBudget,
  ProviderTool
} from "@nodetool-ai/runtime";
import { SpanStatusCode } from "@opentelemetry/api";
import { getTracer, getRunTraceScope, suppressRunTraceContent, stringifyTraceContent } from "@nodetool-ai/runtime";
import { budgetFromContext } from "@nodetool-ai/runtime";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { VectorCollection } from "@nodetool-ai/vectorstore";
import { injectUserMessageField } from "../tools/base-tool.js";
import { invokeGated } from "./invoke-gate.js";
import { capabilitySpec, capabilityForName, capabilityModuleOf } from "./registry.js";
import type {
  AvailableSecretsResolver,
  CapabilityExport,
  CapabilityGate,
  CapabilityLoaders,
  CapabilityRun,
  CapabilitySpec,
  ClientToolRouter,
  SecretPrompt,
  SubAgentRuntime
} from "./types.js";
import type {
  ExampleWorkflowCatalog,
  ModelCatalogs,
  PackageAssetLister,
  ProjectDeleter,
  WorkflowDslExporter,
  WorkflowEnvironmentProvider
} from "../tools/mcp-tools.js";

export { capabilityAlwaysAsks, resolveCapabilityMessage } from "./invoke-gate.js";

/** Explicit ungated compatibility runs still use normal validation. */
export const UNGATED: CapabilityGate = {
  mode: "auto",
  sessionAllow: new Set<string>(),
  requestApproval: async () => "allow"
};

/** Compatibility consumers reuse one context-only run per context. */
const ungatedRuns = new WeakMap<ProcessingContext, CapabilityRun>();

export function ungatedCapabilityRun(
  context: ProcessingContext
): CapabilityRun {
  let run = ungatedRuns.get(context);
  if (!run) {
    run = createCapabilityRun({
      context,
      gate: UNGATED,
      availableSecrets: contextSecretAvailability(context)
    });
    ungatedRuns.set(context, run);
  }
  return run;
}

/**
 * The availability callback for a run whose context can reach a secret store,
 * and `undefined` for one that cannot.
 *
 * Every host resolves the same way BaseNode's secret injection does — a key
 * with a non-empty value is available — so this is the one implementation
 * instead of one per host. It reads values, but only to test them: nothing
 * leaves the callback except the set of names that resolved.
 */
export function contextSecretAvailability(
  context: ProcessingContext
): AvailableSecretsResolver | undefined {
  if (!context.hasSecretResolver) return undefined;
  return async (keys) => {
    const found = new Set<string>();
    for (const key of keys) {
      if (await context.getSecret(key)) found.add(key);
    }
    return found;
  };
}

export interface CreateCapabilityRunOptions {
  context: ProcessingContext;
  /** Invocation-local cancellation without copying the processing context. */
  signal?: AbortSignal;
  gate: CapabilityGate;
  client?: ClientToolRouter;
  /** The project this run works in; see {@link CapabilityRun.projectId}. */
  projectId?: string;
  /** Opens the bespoke secret dialog; see {@link CapabilityRun.secretPrompt}. */
  secretPrompt?: SecretPrompt;
  subAgent?: SubAgentRuntime;
  /** The run's budget; see {@link CapabilityRun.budget}. */
  budget?: RunBudget;
  /**
   * Which declared credentials this install holds; see
   * {@link CapabilityRun.availableSecrets}. Build it with
   * {@link contextSecretAvailability} — a host that omits it turns off
   * `validate_workflow`'s `missing_secret` check rather than reporting every
   * declared key as absent.
   */
  availableSecrets?: AvailableSecretsResolver;
  nodeRegistry?: NodeRegistry;
  providers?: Record<string, BaseProvider>;
  examples?: ExampleWorkflowCatalog;
  exportDsl?: WorkflowDslExporter;
  modelCatalogs?: ModelCatalogs;
  listPackageAssets?: PackageAssetLister;
  /** See {@link CapabilityRun.deleteProject}. */
  deleteProject?: ProjectDeleter;
  /** The collection the `vector_*` capabilities act on; see {@link CapabilityRun}. */
  vectorCollection?: VectorCollection;
  workflowEnvironment?: WorkflowEnvironmentProvider;
  loaders?: CapabilityLoaders;
  /** See {@link CapabilityRun.store}. */
  store?: ProcessingContextModelInterfaces;
  /**
   * Capabilities this run serves beyond the registry — the subsystem-dependent
   * ones a host constructs itself today (`run_node`, `run_subtask`, the vector
   * tools), and the fakes a test registers. Checked before the registry, so a
   * host can also override one.
   */
  capabilities?: Iterable<CapabilityExport>;
  /**
   * The only capability names this run serves, when the host limits them
   * (`surfaceServerTools`). `invoke` refuses every other name, so a sandbox
   * import cannot reach a capability the belt left out.
   */
  allowedNames?: ReadonlySet<string>;
}

/** Build a run whose `invoke` runs the gate before every implementation. */
export function createCapabilityRun(
  options: CreateCapabilityRunOptions
): CapabilityRun {
  const local = new Map<string, CapabilityExport>();
  for (const entry of options.capabilities ?? []) {
    local.set(entry.spec.name, entry);
  }

  const run: CapabilityRun = {
    context: options.context,
    signal: options.signal,
    gate: options.gate,
    client: options.client,
    projectId: options.projectId ?? options.context.projectId ?? undefined,
    secretPrompt: options.secretPrompt,
    subAgent: options.subAgent,
    budget: options.budget ?? budgetFromContext(options.context),
    availableSecrets: options.availableSecrets,
    nodeRegistry: options.nodeRegistry,
    providers: options.providers,
    examples: options.examples,
    exportDsl: options.exportDsl,
    modelCatalogs: options.modelCatalogs,
    listPackageAssets: options.listPackageAssets,
    deleteProject: options.deleteProject,
    vectorCollection: options.vectorCollection,
    workflowEnvironment: options.workflowEnvironment,
    loaders: options.loaders,
    store: options.store,
    invoke: async (name, args) => {
      if (options.allowedNames && !options.allowedNames.has(name)) {
        throw new Error(`"${name}" is not available in this assistant`);
      }
      const entry =
        local.get(name) ??
        (capabilitySpec(name) ? capabilityForName(name) : undefined);
      if (entry === undefined) {
        throw new Error(`no capability is registered for "${name}"`);
      }
      return invokeCapability(run, entry, args ?? {});
    },
    withSignal: (signal) =>
      createCapabilityRun({
        ...options,
        availableSecrets: options.availableSecrets,
        signal
      })
  };

  return run;
}

/**
 * The one decide/ask/block ladder: the read-class fast path first (a read is
 * never prompted and never consulted by the monitor, even when one is wired
 * in), then the mode decision, then the session allow-set, then the approval
 * round trip.
 */
export async function invokeCapability(
  run: CapabilityRun,
  entry: CapabilityExport,
  rawArgs: Record<string, unknown>
): Promise<unknown> {
  const moduleName = capabilityModuleOf(entry.spec.name);
  if (moduleName === "google" || moduleName === "browser") {
    suppressRunTraceContent();
  }
  const tracer = getTracer();
  const invoke = (): Promise<unknown> => invokeGated(run, entry, rawArgs);
  if (!tracer) {
    return invoke();
  }
  return tracer.startActiveSpan("capability.call", async (span) => {
    span.setAttribute("capability.name", entry.spec.name);
    span.setAttribute("tool.argument_names", Object.keys(rawArgs));
    const scope = getRunTraceScope();
    if (scope && scope.origin !== "public" && !scope.policy.contentSuppressed) {
      span.setAttribute("tool.arguments", stringifyTraceContent(rawArgs));
    }
    try {
      const result = await invoke();
      const failed = result !== null && typeof result === "object" && "error" in result;
      span.setStatus({ code: failed ? SpanStatusCode.ERROR : SpanStatusCode.OK });
      if (scope && scope.origin !== "public" && !scope.policy.contentSuppressed) {
        span.setAttribute("tool.result", stringifyTraceContent(result));
      }
      return result;
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.recordException(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Provider declarations need metadata, not a legacy Tool instance. */
export function capabilityProviderTool(spec: CapabilitySpec): ProviderTool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: injectUserMessageField(spec.inputSchema)
  };
}
