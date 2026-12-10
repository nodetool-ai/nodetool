/**
 * Provider-spend ledger: the write half of `nodetool costs`, on the store
 * port.
 *
 * `BaseProvider` accounts for chat and stream in tokens, and the host writes
 * that row. Image, video and audio generation reach a ledger row here:
 *
 * - A node that knows its own charge calls `context.setProviderCost()`, which
 *   rides out on the completed `node_update` as `provider_cost`. The number
 *   comes from the provider, so it wins. When the provider also exposes a
 *   request-keyed billing API, the estimate is reconciled to the actual
 *   charge in the background.
 * - Everything else goes through the generation seam, which emits a
 *   `prediction` message carrying provider, model, capability and the job's
 *   parameters. The tracker prices it against `@nodetool-ai/model-pricing`.
 *
 * A model in no catalog still gets a row, with `cost` left null rather than
 * set to zero: the call is visible in `nodetool costs`, and a null is
 * countable as unpriced instead of summing as free.
 */

import { createLogger } from "@nodetool-ai/config";
import type { ProcessingMessage, ProviderCost } from "@nodetool-ai/protocol";
import {
  getCostReconciler,
  type AppRunContext,
  type GenerationRecord
} from "@nodetool-ai/runtime/generation";
import {
  appRunGenerationMetadata,
  type GenerationAppRunHooks
} from "./app-runs.js";
import { priceGeneration, type GenerationSpend } from "./pricing.js";
import {
  createTrackerState,
  providerBillingSecretKey,
  trackPredictionMessage,
  type GenerationLedgerStore,
  type GenerationTrackerState
} from "./tracker.js";

const log = createLogger("nodetool.generation-services.ledger");

/** What a ledger row records about how its cost was arrived at. */
interface GenerationMetadata {
  capability: string | null;
  price_source?: "model-catalog";
  price_breakdown?: string;
  price_assumptions?: string[];
  unpriced_reason?: string;
}

/**
 * Write one generation to the ledger. Best-effort: a host with no store (a
 * hermetic run, an eval) must not fail because accounting could not be
 * persisted. The generation already happened and was already billed.
 */
export async function recordGenerationSpend(
  store: GenerationLedgerStore,
  spend: GenerationSpend
): Promise<GenerationRecord | null> {
  const priced = priceGeneration(spend);
  const metadata: GenerationMetadata = {
    capability: spend.capability ?? null
  };
  if (priced) {
    metadata.price_source = "model-catalog";
    if (priced.breakdown) metadata.price_breakdown = priced.breakdown;
    if (priced.assumptions) metadata.price_assumptions = priced.assumptions;
  } else {
    metadata.unpriced_reason = `No unit price for ${spend.provider}/${spend.model} in the model catalogs`;
  }

  try {
    const created = await store.createGenerationRecord({
      userId: spend.userId,
      row: {
        provider: spend.provider,
        model: spend.model,
        node_id: spend.nodeId ?? "",
        node_type: spend.nodeType ?? "",
        workflow_id: spend.workflowId ?? null,
        project_id: spend.projectId ?? null,
        document_id: spend.documentId ?? null,
        status: "completed",
        cost: priced ? priced.cost : null,
        billing_unit: priced ? priced.billing_unit : (spend.capability ?? null),
        quantity: priced ? priced.quantity : (spend.quantity ?? 1),
        unit_price: priced ? priced.unit_price : null,
        currency: priced ? priced.currency : null,
        duration: spend.durationMs != null ? spend.durationMs / 1000 : null,
        metadata: { ...metadata }
      }
    });
    return created.ok ? created.row : null;
  } catch (err) {
    log.debug("Generation spend not recorded", {
      provider: spend.provider,
      model: spend.model,
      error: err instanceof Error ? err.message : String(err)
    });
    return null;
  }
}

/** A charge a node reported for itself, as it rides out on `node_update`. */
export interface NodeCostSpend {
  appRunContext?: AppRunContext;
  userId: string;
  cost: ProviderCost;
  nodeId: string;
  nodeType: string;
  workflowId: string | null;
  /** The project this run belongs to, when it has one. */
  projectId?: string | null;
  /** The project document this run is producing, when it names one. */
  documentId?: string | null;
  /** Resolves the provider API key used to look the actual charge up, when one exists. */
  resolveSecret?: (key: string) => Promise<string | null | undefined>;
}

/**
 * Write a node-reported provider charge to the ledger, then refine it into
 * the provider's actual billed amount in the background when that provider
 * registered a reconciler. Best-effort throughout.
 */
export async function recordNodeProviderCost(
  store: GenerationLedgerStore,
  spend: NodeCostSpend
): Promise<GenerationRecord | null> {
  const { cost } = spend;
  // A NaN/Infinity amount from a buggy provider call can't be stored: SQLite
  // has no representation for it and JSON turns it into `null`.
  if (!Number.isFinite(cost.amount)) return null;
  try {
    const created = await store.createGenerationRecord({
      userId: spend.userId,
      row: {
        provider: cost.provider,
        model: cost.model ?? spend.nodeType,
        node_type: spend.nodeType,
        node_id: spend.nodeId,
        workflow_id: spend.workflowId,
        project_id: spend.projectId ?? null,
        document_id: spend.documentId ?? null,
        status: "completed",
        metadata: appRunGenerationMetadata(
          cost.input_tokens != null || cost.output_tokens != null
            ? undefined
            : spend.appRunContext
        ),
        cost: cost.amount,
        currency: cost.currency ?? cost.unit ?? null,
        billing_unit: cost.billing_unit ?? null,
        quantity: cost.quantity ?? null,
        unit_price: cost.unit_price ?? null,
        provider_request_id: cost.provider_request_id ?? null,
        // Set by a token-billed call (an LLM node reporting a `generateLoop`
        // delta), left null by a per-output generation that counts no tokens.
        input_tokens: cost.input_tokens ?? null,
        output_tokens: cost.output_tokens ?? null,
        cached_tokens: cost.cached_tokens ?? null
      }
    });
    if (!created.ok) return null;
    if (cost.provider_request_id) {
      void reconcileProviderCost(store, created.row, spend);
    }
    return created.row;
  } catch (err) {
    log.debug("Node provider cost not recorded", {
      provider: cost.provider,
      error: err instanceof Error ? err.message : String(err)
    });
    return null;
  }
}

/**
 * Replace an estimated charge with the provider's actual billed amount,
 * looked up by request id. Runs detached; leaves the estimate in place when
 * no actual is available.
 */
async function reconcileProviderCost(
  store: GenerationLedgerStore,
  row: GenerationRecord,
  spend: NodeCostSpend
): Promise<void> {
  const reconciler = getCostReconciler(spend.cost.provider);
  if (!reconciler || !spend.cost.provider_request_id) return;
  try {
    const secretKey = providerBillingSecretKey(spend.cost.provider);
    const apiKey = await spend.resolveSecret?.(secretKey);
    const actual = await reconciler({
      requestId: spend.cost.provider_request_id,
      endpointId: spend.cost.model ?? null,
      secrets: apiKey ? { [secretKey]: apiKey } : {}
    });
    if (!actual) return;
    await store.updateGenerationRecord({
      userId: row.user_id,
      id: row.id,
      set: {
        cost: actual.cost,
        currency: actual.currency ?? row.currency ?? null,
        quantity: actual.quantity ?? row.quantity ?? null,
        unit_price: actual.unit_price ?? row.unit_price ?? null
      }
    });
  } catch (err) {
    log.warn("Failed to reconcile provider cost", {
      provider: spend.cost.provider,
      error: err instanceof Error ? err.message : String(err)
    });
  }
}

export interface RunCostLedgerOptions {
  /** Where the rows go: the host's store port. */
  store: GenerationLedgerStore;
  appRunContext?: AppRunContext;
  /** The full server's app-run bookkeeping. A host without app runs leaves it out. */
  appRuns?: GenerationAppRunHooks;
  userId: string;
  workflowId: string | null;
  /**
   * The project this run belongs to. Left unset outside a project, and the
   * row then carries a null rather than being attributed to the loose bucket.
   */
  projectId?: string | null;
  /** The project document this run is producing, when the host names one. */
  documentId?: string | null;
  /** Node type for a node id, so a row names the node that spent the money. */
  nodeType?: (nodeId: string) => string;
  resolveSecret?: (key: string) => Promise<string | null | undefined>;
}

/**
 * A `nodeType` lookup built once per run. Scanning the node list per message
 * would be O(nodes × messages), which a 20 000-node graph feels.
 */
export function nodeTypeLookup(
  nodes: ReadonlyArray<{ id: string; type: string }>
): (nodeId: string) => string {
  const types = new Map(
    nodes.map((node): [string, string] => [node.id, node.type])
  );
  return (nodeId) => types.get(nodeId) ?? "";
}

/** The slice of `ProcessingContext` the ledger listens on. */
export interface CostLedgerSource {
  addMessageListener(listener: (msg: ProcessingMessage) => void): () => void;
}

/**
 * Record every generation a run pays for. Returns the detach function.
 *
 * Listens on the context rather than on a host's outbound message loop so
 * each surface records once, from the same seam, and cannot drift.
 */
export interface RunCostLedgerHandle {
  /** Detach the listener. */
  (): void;
  /**
   * Resolve once every write the listener has started so far has landed.
   * The listener fires and forgets; a caller that reads the row right after
   * the generation returned (a direct RPC answering its client) waits here.
   */
  settled(): Promise<void>;
}

export function attachRunCostLedger(
  context: CostLedgerSource,
  options: RunCostLedgerOptions
): RunCostLedgerHandle {
  const state = createTrackerState();
  const pending = new Set<Promise<void>>();
  const generationWrites = new Map<string, Promise<void>>();
  const detach = context.addMessageListener((msg) => {
    const isCostMessage =
      msg.type === "prediction" ||
      (msg.type === "node_update" &&
        msg.status === "completed" &&
        Boolean(msg.provider_cost));
    if (!isCostMessage) return;

    const generationId = msg.type === "prediction" ? msg.id : null;
    let operation: Promise<void>;
    if (generationId) {
      const previous = generationWrites.get(generationId);
      operation = previous
        ? previous.then(() => recordFromMessage(msg, options, state))
        : recordFromMessage(msg, options, state);
    } else if (pending.size > 0) {
      const priorWrites = [...pending];
      operation = Promise.all(priorWrites).then(() =>
        recordFromMessage(msg, options, state)
      );
    } else {
      operation = recordFromMessage(msg, options, state);
    }

    const write = operation
      .catch(() => undefined)
      .finally(() => {
        pending.delete(write);
        if (generationId && generationWrites.get(generationId) === write) {
          generationWrites.delete(generationId);
        }
      });
    if (generationId) {
      generationWrites.set(generationId, write);
    }
    pending.add(write);
  });
  return Object.assign(detach, {
    settled: async (): Promise<void> => {
      await Promise.all([...pending]);
    }
  });
}

/**
 * Ledger one run message: a node's self-reported charge, or a unit-billed
 * prediction. Anything else is not spend and writes nothing.
 */
export async function recordFromMessage(
  msg: ProcessingMessage,
  options: RunCostLedgerOptions,
  state: GenerationTrackerState = createTrackerState()
): Promise<void> {
  if (msg.type === "node_update" && msg.status === "completed") {
    if (!msg.provider_cost) return;
    // A node that went through the generation seam and whose provider stated
    // its charge already has a row with that charge (design § 6.5). Its own
    // `provider_cost` is the same money a second time.
    if (state.receiptCostNodes.has(msg.node_id)) {
      state.receiptCostNodes.delete(msg.node_id);
      return;
    }
    // Some nodes name their type, not their id, on the seam request.
    const seamKey = [msg.node_id, msg.node_type].find(
      (key) => key && state.seamRows.has(key)
    );
    const seamRowId = seamKey ? state.seamRows.get(seamKey) : undefined;
    if (seamKey && seamRowId) {
      state.seamRows.delete(seamKey);
      // The node measured what it produced, so its figure replaces the
      // catalog estimate on the row the seam already wrote.
      const cost = msg.provider_cost;
      await options.store
        .updateGenerationRecord({
          userId: options.userId,
          id: seamRowId,
          set: {
            cost: cost.amount,
            currency: cost.currency ?? "USD",
            quantity: cost.quantity ?? null,
            unit_price: cost.unit_price ?? null
          }
        })
        .catch(() => undefined);
      return;
    }
    await recordNodeProviderCost(options.store, {
      userId: options.userId,
      appRunContext: options.appRunContext,
      cost: msg.provider_cost,
      nodeId: msg.node_id,
      nodeType: msg.node_type || options.nodeType?.(msg.node_id) || "",
      workflowId: options.workflowId,
      projectId: options.projectId,
      documentId: options.documentId,
      resolveSecret: options.resolveSecret
    });
    return;
  }

  if (msg.type !== "prediction") return;
  // The tracker opens the row on `running` and closes it on the terminal
  // message, so every state of a generation is a row state.
  await trackPredictionMessage(msg, options, state);
}
