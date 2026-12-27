/**
 * NodeActor – per-node asynchronous execution.
 *
 * Port of src/nodetool/workflows/actor.py.
 *
 * Execution modes:
 *   1. Buffered: gather all inputs, call process() once.
 *   2. Streaming input: node drains inbox via iterInput / iterAny.
 *   3. Streaming output: call genProcess() which yields items.
 *   4. Controlled: accept control events, cache inputs for replay.
 *   5. Loop: `nodetool.control.Loop`, run by `runLoop` (loop.ts).
 *
 * Sync modes:
 *   - on_any: fire when ANY input handle has data.
 *   - zip_all: wait until ALL handles have data (with sticky semantics).
 */

import { createLogger } from "@nodetool-ai/config";
import { isBoolean, isNumber, isObjectValue, isString } from "./predicates.js";
import type {
  CorrelationLineage,
  NodeDescriptor,
  ControlEvent,
  NodeErrorDetail,
  MissingPackDetails
} from "@nodetool-ai/protocol";
import {
  EMPTY_LINEAGE,
  LOOP_NODE_TYPE,
  TypeMetadata,
  missingRuntimePackageOf,
  missingRuntimeDetailsOf,
  missingPackDetailsOf
} from "@nodetool-ai/protocol";

// Stryker disable next-line StringLiteral: logger name is a diagnostic label, not a behavioural contract
const log = createLogger("nodetool.kernel.actor");
import type {
  ProcessingContext,
  NodeExecutor,
  InvocationAccount,
  TriggerEvent
} from "./runtime-contract.js";
import {
  createInvocationAccount,
  inInvocationAccount,
  inNodeCostSlot,
  type NodeCostSlot,
  isContentFilterRefusal,
  isRecoverableNodeError,
  providerFailureDetail
} from "./runtime-contract.js";
import type {
  DecidedBy,
  Escalation,
  Intervention,
  Verdict
} from "@nodetool-ai/protocol";
import {
  computeAllowedActions,
  failureSignature,
  redactRecord,
  redactValue,
  type DecisionOutcome,
  type SupervisorHandle
} from "./supervisor.js";
import {
  hasFullValidatorCoverage,
  validateSubstituteOutputs
} from "./substitute-validator.js";
// Span helpers via the narrow `/tracing` subpath — keeps the runtime
// provider / python-bridge barrel out of thin (browser) bundles.
import { markSpanError, withNodeSpan } from "./tracing.js";
import { NodeInbox, type MessageEnvelope } from "./inbox.js";
import { NodeInputs, NodeOutputs } from "./io.js";
import type { NodeAnalysis } from "./correlation-analysis.js";
import { applyDynamicSlotTypes } from "./dynamic-slots.js";
import { runLoop } from "./loop.js";
import {
  iterationRootId,
  projectLineageKey,
  resolveOutputCorrelation,
  tryProjectLineageKey
} from "./correlation-analysis.js";

/**
 * Hints from the actor about how to route an invocation's outputs.
 * See runner.ts for the consumer.
 */
export interface OutputRoutingHints {
  /** Reject this controlled invocation while keeping the actor available for later calls. */
  controlError?: MissingPackDetails;
  invocationLineage?: CorrelationLineage;
  perSlotLineage?: Record<string, CorrelationLineage>;
  /**
   * Slots in this set are being dropped (lineage_done) for the given lineage,
   * not emitted with a value. §5. The runner sends `signalLineageDone` to
   * downstream inboxes instead of `put`.
   */
  lineageDoneSlots?: Set<string>;
  /**
   * A supervisor `skip` verdict: this invocation produced nothing. The runner
   * sends `lineage_done` on every outgoing data edge at `invocationLineage`,
   * *and* `lineage_scope_closed` for every child root the invocation would have
   * opened — `drop()` alone signals only the former, which leaves an aggregate
   * downstream waiting forever on a scope a skipped iterator never opened.
   * Design §5.2.
   */
  skipInvocation?: boolean;
}

export type { NodeExecutor };

/** Returned by the recovery loop when a `skip` verdict retired an invocation. */
const SKIPPED = Symbol("skipped");

/**
 * A failure that happened while routing values downstream, not while the node
 * was executing. It never escalates: `sendOutputs` delivers to each outgoing
 * edge in turn, so once edge 1 has the value, re-running the node would deliver
 * to it twice. Design §5.1.
 */
class RoutingError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "RoutingError";
  }
}

/**
 * Canonical lineage keys join `root=index` pairs with `,`. To compute the
 * parent key for a shorter scope, take the first `prefixLength` pairs.
 */
export function trimKey(key: string, prefixLength: number): string {
  // The three guards below are pure fast-paths: each returns exactly what the
  // final `parts.slice(0, prefixLength).join(",")` would compute, so mutating
  // any of them is equivalent.
  //   - prefixLength === 0 → slice(0,0).join("") === ""
  //   - key === ""         → split gives [""], 1 <= prefixLength → key === ""
  //   - parts.length <= prefixLength → slice keeps every part → join === key
  // Stryker disable next-line ConditionalExpression: equivalent fast-path (see above)
  if (prefixLength === 0) return "";
  // Stryker disable next-line ConditionalExpression,StringLiteral: equivalent fast-path (see above)
  if (key === "") return "";
  const parts = key.split(",");
  // Stryker disable next-line ConditionalExpression,EqualityOperator: equivalent fast-path (see above)
  if (parts.length <= prefixLength) return key;
  return parts.slice(0, prefixLength).join(",");
}

/**
 * Find every pending max-scope key in `maxBuckets` whose parent (trimmed to
 * `parentLength`) equals `parentKey`. Used when a strict-prefix sticky
 * arrival can unblock pending child firings.
 */
export function enumerateCandidateKeysForParent(
  maxBuckets: ReadonlyMap<string, ReadonlyMap<string, ReadonlyArray<unknown>>>,
  _dataHandles: ReadonlyArray<string>,
  _handleClass: ReadonlyMap<string, "max" | "prefix" | "empty">,
  _handleScope: ReadonlyMap<string, ReadonlyArray<string>>,
  _maxLength: number,
  parentKey: string,
  parentLength: number
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const buckets of maxBuckets.values()) {
    for (const key of buckets.keys()) {
      if (seen.has(key)) continue;
      if (trimKey(key, parentLength) === parentKey) {
        seen.add(key);
        out.push(key);
      }
    }
  }
  return out;
}

export function enumerateAllPendingKeys(
  maxBuckets: ReadonlyMap<string, ReadonlyMap<string, ReadonlyArray<unknown>>>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const buckets of maxBuckets.values()) {
    for (const key of buckets.keys()) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Actor result
// ---------------------------------------------------------------------------

export interface ActorResult {
  outputs: Record<string, unknown>;
  /**
   * The committed result of each correlated invocation, one per invocation
   * key in first-fired order. A fan-out fires a node once per item, so
   * `outputs` (the last result) holds only the final item. Absent for modes
   * that do not fire per key.
   */
  invocationOutputs?: Record<string, unknown>[];
  error?: string;
  errorDetail?: NodeErrorDetail;
}

/**
 * A resolved model property (`{type: "image_model", id, name, provider}`),
 * reduced to the fields that identify it. Which model ran is the one
 * generation setting that is never a scalar, and without it a saved asset
 * cannot say what produced it.
 */
function modelReference(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const ref = value as Record<string, unknown>;
  if (!isString(ref.type) || !ref.type.endsWith("_model")) return null;
  if (!isString(ref.id) || ref.id.length === 0) return null;
  const out: Record<string, unknown> = { type: ref.type, id: ref.id };
  if (isString(ref.name)) out.name = ref.name;
  if (isString(ref.provider)) out.provider = ref.provider;
  return out;
}

/**
 * Pick the persistable input properties from a resolved input dict: scalars
 * (string/number/boolean) plus model references, reduced by
 * {@link modelReference}. Drops every other nested object, array and binary
 * ref so the `generation_complete` event stays small and carries only
 * generation params (prompt, seed, model, …). Reserved keys
 * (`_control_context` and other `_`-prefixed internals) are stripped. Returns
 * `null` when nothing remains.
 */
function scalarInputProperties(
  inputs: Record<string, unknown>
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(inputs)) {
    if (key.startsWith("_")) continue;
    if (
      isString(value) ||
      isNumber(value) ||
      isBoolean(value)
    ) {
      out[key] = value;
      continue;
    }
    const model = modelReference(value);
    if (model) out[key] = model;
  }
  return Object.keys(out).length > 0 ? out : null;
}

// ---------------------------------------------------------------------------
// NodeActor
// ---------------------------------------------------------------------------

export class NodeActor {
  readonly node: NodeDescriptor;
  readonly inbox: NodeInbox;
  private _executor: NodeExecutor;

  /** Cached inputs for controlled-node replay. */
  private _cachedInputs: Record<string, unknown> | null = null;

  /** Properties from the latest control event. */
  private _currentControlProperties: Record<string, unknown> = {};

  /** Latest execution result. */
  private _latestResult: Record<string, unknown> | null = null;

  /**
   * Latest result per invocation key, in first-fired order. Within one key
   * the last result wins, so a chunk stream still collapses to its final
   * frame while each fanned-out item keeps its own entry.
   */
  private _invocationResults = new Map<string, Record<string, unknown>>();

  /** Collected non-null outputs for streaming-output nodes. */
  private _streamingCollectedOutputs: Record<string, unknown> | null = null;

  /** Handles where multiple upstream values should be collected into a list. */
  private _listInputHandles: Set<string>;

  /** Callback to route outputs downstream. */
  private _sendOutputs: (
    nodeId: string,
    outputs: Record<string, unknown>,
    hints?: OutputRoutingHints
  ) => Promise<void>;

  /**
   * Lineage of the current invocation. Set when the actor consumes input(s)
   * under the correlation flag and the inheritance case is unambiguous
   * (single-edge single-input handle).
   */
  private _currentInvocationLineage: CorrelationLineage | undefined;
  /**
   * A node fed by a streaming handle is invoked once per chunk, so logging
   * every invocation at INFO buries the run: one Preview on an agent's chunk
   * output produced 1112 of 1142 lines in a run whose plan, six tasks and
   * twelve steps took 30. The first invocation is the informative one.
   */
  private _executionsLogged = 0;

  /**
   * Most recent envelope consumed per handle during the current gather.
   * Reset before each invocation. Used to compute invocation lineage when
   * the correlation flag is on.
   */
  private _lastEnvelopes: Map<string, import("./inbox.js").MessageEnvelope> =
    new Map();

  /** Callback to emit processing messages (NodeUpdate, etc.). */
  private _emitMessage: (msg: unknown) => void;
  /** Optional execution context passed into node executors. */
  private _executionContext: ProcessingContext | undefined;
  private readonly _costSlot: NodeCostSlot = { cost: null };
  /** Control context for controller nodes (injected as _control_context input). */
  private _controlContext: Record<string, unknown> | null;

  /**
   * Static correlation analysis for this node, supplied by the runner.
   */
  private _correlation: NodeAnalysis | undefined;

  /**
   * Per-iteration-root, per-parent-key counter for actor-minted iteration
   * tokens. §2 — counters are scoped by `(root id, exact parent lineage)`
   * and never reset for repeated invocations with the same parent key.
   */
  private _iterationCounters = new Map<string, Map<string, number>>();

  /**
   * Run-level cancellation signal (aborted by `WorkflowRunner.cancel()`),
   * exposed to node code via `NodeInputs.signal`. Defaults to a
   * never-aborted signal for test fixtures.
   */
  private _cancelSignal: AbortSignal;

  /**
   * Callback wired by the runner to signal early end-of-stream for a single
   * output slot (`outputs.complete(slot)`). Marks the slot's downstream edges
   * done immediately, rather than waiting for the actor to finish.
   */
  private _signalSlotEos: ((nodeId: string, slot: string) => void) | undefined;

  /**
   * Supervisor for this run, if any. Absent means no escalation is ever
   * constructed and the actor behaves exactly as it did before — a clean run
   * with no supervisor costs nothing, because nothing runs.
   */
  private _supervisor: SupervisorHandle | undefined;

  /** Records every escalation/verdict pair for `RunResult.interventions`. */
  private _onIntervention: ((i: Intervention) => void) | undefined;

  constructor(opts: {
    node: NodeDescriptor;
    inbox: NodeInbox;
    executor: NodeExecutor;
    sendOutputs: (
      nodeId: string,
      outputs: Record<string, unknown>,
      hints?: OutputRoutingHints
    ) => Promise<void>;
    emitMessage: (msg: unknown) => void;
    executionContext?: ProcessingContext;
    listInputHandles?: Set<string>;
    controlContext?: Record<string, unknown> | null;
    correlation?: NodeAnalysis;
    cancelSignal?: AbortSignal;
    signalSlotEos?: (nodeId: string, slot: string) => void;
    supervisor?: SupervisorHandle;
    onIntervention?: (i: Intervention) => void;
  }) {
    this.node = opts.node;
    this.inbox = opts.inbox;
    this._executor = opts.executor;
    this._sendOutputs = opts.sendOutputs;
    this._emitMessage = opts.emitMessage;
    this._executionContext = opts.executionContext;
    this._listInputHandles = opts.listInputHandles ?? new Set();
    this._controlContext = opts.controlContext ?? null;
    this._correlation = opts.correlation;
    this._cancelSignal = opts.cancelSignal ?? new AbortController().signal;
    this._signalSlotEos = opts.signalSlotEos;
    this._supervisor = opts.supervisor;
    this._onIntervention = opts.onIntervention;
  }

  // -----------------------------------------------------------------------
  // Main execution entry point
  // -----------------------------------------------------------------------

  /**
   * Run the actor to completion.
   * Returns the last outputs produced.
   */
  async run(): Promise<ActorResult> {
    return withNodeSpan(
      // Stryker disable next-line ObjectLiteral: OpenTelemetry span attributes are observability, not a behavioural contract
      { nodeId: this.node.id, nodeType: this.node.type },
      (span) => inNodeCostSlot(this._costSlot, () => this._runImpl(span))
    );
  }

  private async _runImpl(span: Parameters<typeof markSpanError>[0]): Promise<ActorResult> {
    let errorMessage: string | undefined;
    let errorDetail: NodeErrorDetail | undefined;
    this._executionContext?.clearProviderCost?.();
    try {
      // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
      log.debug("Actor started", {
        nodeId: this.node.id,
        type: this.node.type
      });
      this._emitNodeStatus("running");

      if (this._executor.preProcess) {
        await this._executor.preProcess();
      }

      await this._runExecutionMode();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
      // The error is returned, not thrown, so `withNodeSpan` cannot see it.
      markSpanError(span, err);
      // A credential failure carries the provider and the key that failed,
      // so the editor can send the user straight to the screen that fixes it
      // instead of asking them to parse the message.
      const failure = providerFailureDetail(err);
      const runtimePackage = missingRuntimePackageOf(err);
      const missingPack = missingPackDetailsOf(err);
      if (missingPack) {
        errorDetail = { code: "missing_pack", missing_pack: missingPack };
      } else if (failure) {
        errorDetail = {
          code: failure.code,
          provider: failure.provider,
          secret_key: failure.secretKey
        };
      } else if (runtimePackage) {
        // The editor offers to install the package in place.
        errorDetail = {
          code: "missing_runtime_package",
          runtime_package: runtimePackage,
          missing_runtime: missingRuntimeDetailsOf(err)
        };
      }
      // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
      log.error("Actor failed", {
        nodeId: this.node.id,
        type: this.node.type,
        error: errorMessage
      });
    } finally {
      // Always finalize, even on error (Python parity: gap #13)
      if (this._executor.finalize) {
        try {
          await this._executor.finalize();
        } catch {
          // Swallow finalize errors — don't mask original error
        }
      }
    }

    if (errorMessage !== undefined) {
      this._emitNodeStatus("error", undefined, errorMessage, errorDetail);
      const result: ActorResult = { outputs: {}, error: errorMessage };
      if (errorDetail) {
        result.errorDetail = errorDetail;
      }
      return result;
    }

    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
    log.debug("Actor completed", {
      nodeId: this.node.id,
      type: this.node.type
    });
    // Skip attaching result for constant/input nodes: the client already
    // holds these values as properties, so echoing them back is redundant.
    const skipResult =
      this.node.type.startsWith("nodetool.constant.") ||
      this.node.type.startsWith("nodetool.input.");
    this._emitNodeStatus(
      "completed",
      skipResult ? undefined : (this._latestResult ?? {})
    );
    const result: ActorResult = { outputs: this._latestResult ?? {} };
    if (this._invocationResults.size > 0) {
      result.invocationOutputs = [...this._invocationResults.values()];
    }
    return result;
  }

  /**
   * Run the node in whichever of the four execution modes applies.
   *
   * Trigger entry comes first: when this run was started by a delivered
   * trigger event targeting this node, the node does not listen — it emits the
   * event payload on its declared outputs via emitTriggerEvent() and
   * completes. Runs without a trigger event (user pressed Run in the editor)
   * fall through to the normal modes below, preserving the in-editor
   * live-test experience.
   */
  private async _runExecutionMode(): Promise<void> {
    // A run cancelled before this actor started must not execute the node.
    if (this._cancelSignal.aborted) return;
    const triggerEvent = this._executionContext?.triggerEvent;
    if (
      this.node.is_trigger &&
      triggerEvent?.node_id === this.node.id &&
      this._executor.emitTriggerEvent
    ) {
      return this._runTriggerEntry(triggerEvent);
    }
    if (this.node.type === LOOP_NODE_TYPE) {
      return this._runLoopMode();
    }
    if (this.node.is_streaming_input) {
      return this._executor.run
        ? this._runStreamingInputMode()
        : this._runStreamingInputWithoutRun();
    }
    if (this.node.is_controlled) {
      // Controlled mode: wait for control events from inbox
      return this._runControlled();
    }
    if (!this._correlation) {
      throw new Error(
        `Missing correlation analysis for node "${this.node.id}"`
      );
    }
    return this._runCorrelated(this._correlation);
  }

  /**
   * Loop mode: the kernel owns iteration, feedback matching, and termination
   * for `nodetool.control.Loop`; the node's process() is never called.
   * docs/workflow-loops.md.
   */
  private async _runLoopMode(): Promise<void> {
    if (!this._correlation) {
      throw new Error(
        `Missing correlation analysis for node "${this.node.id}"`
      );
    }
    const result: Record<string, unknown> = {};
    await runLoop({
      node: this.node,
      inbox: this.inbox,
      analysis: this._correlation,
      emit: async (slot, value, lineage) => {
        result[slot] = value;
        await this._route({ [slot]: value }, { perSlotLineage: { [slot]: lineage } });
      },
      closeSlot: (slot) => this._signalSlotEos?.(this.node.id, slot),
      warn: (message) => this._emitNodeStatus("warning", undefined, message)
    });
    this._latestResult = result;
  }

  /**
   * Trigger entry: emit the delivered event's payload on the declared output
   * slots and complete. One committed result per trigger event (RFC §5 site
   * parity with the streaming-input run() path).
   */
  private async _runTriggerEntry(event: TriggerEvent): Promise<void> {
    const nodeOutputs = new NodeOutputs({
      sendFn: async (slot: string, value: unknown) => {
        await this._sendOutputs(this.node.id, { [slot]: value });
      },
      eosCallback: (slot: string) => {
        this._signalSlotEos?.(this.node.id, slot || "output");
      }
    });
    await this._executor.emitTriggerEvent!(event, nodeOutputs);
    this._latestResult = nodeOutputs.collected();
    this._emitGenerationComplete(this._latestResult);
  }

  /**
   * Streaming input mode with run(): the node drains the inbox via NodeInputs
   * and pushes outputs via NodeOutputs. Passing _lastEnvelopes as the tracker
   * lets unmigrated filters that call inputs.stream()+outputs.emit() inherit
   * lineage from the single-edge input automatically — matching the buffered
   * rule.
   */
  private async _runStreamingInputMode(): Promise<void> {
    const nodeInputs = new NodeInputs(
      this.inbox,
      this._lastEnvelopes,
      this._correlation,
      this._cancelSignal
    );
    const nodeOutputs = new NodeOutputs({
      sendFn: async (slot: string, value: unknown, opts) => {
        await this._route(
          { [slot]: value },
          this._streamingEmitHints(slot, opts?.lineage)
        );
      },
      emitGroupFn: async (values, opts) => {
        await this._emitGroup(values, opts?.lineage);
      },
      eosCallback: (slot: string) => {
        this._signalSlotEos?.(this.node.id, slot || "output");
      },
      dropFn: async (slot: string, envelope) => {
        // outputs.drop(slot, envelope) → send `lineage_done` on every
        // outgoing edge for `slot` at the envelope's projected key. §5. The
        // drop signal lets downstream joins move past keys that were
        // intentionally filtered out.
        await this._propagateLineageDone(slot, envelope.correlation_lineage);
      }
    });
    await this._runStreamingInput(nodeInputs, nodeOutputs);
    this._latestResult = nodeOutputs.collected();
    // Site #5 (RFC §5): streaming-input run() — one committed result.
    this._emitGenerationComplete(this._latestResult);
  }

  /**
   * Routing hints for one `outputs.emit()` from a streaming-input node.
   *
   * An explicit lineage from the caller wins outright — they own the lineage
   * shape (e.g. forward(), or a source seeding its own root). Otherwise the
   * emit inherits the invocation lineage, and the slot's own
   * `output_correlation` may override it for that one slot: an `aggregate`
   * output collapses a root from the consumed lineage (the static analyzer
   * drops it from the output scope; the runtime lineage must match), an
   * `iteration` output mints a token per (group, parent_key) so
   * `outputs.emit()` still attaches the new root. A slot declares one kind or
   * the other, so at most one of the two applies.
   */
  private _streamingEmitHints(
    slot: string,
    callerLineage: CorrelationLineage | undefined
  ): OutputRoutingHints {
    if (callerLineage !== undefined) {
      return { perSlotLineage: { [slot]: callerLineage } };
    }
    const hints: OutputRoutingHints = {};
    const inherited = this._computeInvocationLineage();
    if (inherited !== undefined) {
      hints.invocationLineage = inherited;
    }
    const perSlot =
      this._maybeCollapseForSlot(slot, hints) ??
      this._maybeMintForSlot(slot, hints);
    if (perSlot !== undefined) {
      hints.perSlotLineage = { [slot]: perSlot };
    }
    return hints;
  }

  /**
   * Streaming-input node declared without a run() implementation: call
   * process() once with the node's own property values, matching the defaults
   * merge every other execution path applies. process() reads no inbox data,
   * so any value queued on a connected data handle is dropped. Surface that
   * instead of completing silently: the node is misdeclared (registry says
   * is_streaming_input, implementation has no run()). Downgraded to a warning
   * rather than a hard error because existing fixtures rely on the fallback
   * firing with connected inputs.
   */
  private async _runStreamingInputWithoutRun(): Promise<void> {
    const droppedHandles = this.inbox
      .handles()
      .filter((h) => h !== "__control__");
    if (droppedHandles.length > 0) {
      const warning =
        `streaming-input node ${this.node.type} has no run() ` +
        `implementation but has connected inputs ` +
        `(${droppedHandles.join(", ")}); data would be silently dropped`;
      // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
      log.warn(warning, {
        nodeId: this.node.id,
        type: this.node.type
      });
      this._emitNodeStatus("warning", undefined, warning);
    }
    const outputs = await this._executor.process(
      this._applyDynamicSlots({
        ...(this.node.properties ?? {}),
        ...(this.node.dynamic_properties ?? {})
      }),
      this._executionContext
    );
    this._latestResult = outputs;
    await this._sendOutputs(this.node.id, outputs);
    // Site #3 (RFC §5): legacy single process() — one committed result.
    this._emitGenerationComplete(outputs);
  }

  // -----------------------------------------------------------------------
  // Correlated buffered scheduler (PR 3 of docs/correlation-design.md)
  // -----------------------------------------------------------------------

  /**
   * Project an envelope's lineage onto a static scope, returning the
   * canonical key or `null` if the lineage is incomplete for the scope.
   */
  private _projectKey(
    envelope: MessageEnvelope,
    scope: ReadonlyArray<string>
  ): string | null {
    return tryProjectLineageKey(envelope.correlation_lineage, scope);
  }

  /**
   * Mint the next token index for `rootId` under `parentKey` and remember it.
   * Counters never reset within one workflow run, matching §2's rule that
   * repeated invocations with the same parent key continue numbering instead
   * of restarting at 0.
   */
  private _mintIterationToken(rootId: string, parentKey: string): number {
    let perRoot = this._iterationCounters.get(rootId);
    if (!perRoot) {
      perRoot = new Map();
      this._iterationCounters.set(rootId, perRoot);
    }
    const next = perRoot.get(parentKey) ?? 0;
    perRoot.set(parentKey, next + 1);
    return next;
  }

  /**
   * Correlated buffered scheduler — replaces `_runBuffered` under
   * correlation.
   *
   * Algorithm (v1 of §4):
   *  1. Classify each connected data handle by its static scope:
   *       - max-scope: scope length == invocation scope length → bucket per key
   *       - strict-prefix sticky: shorter non-empty scope → sticky per projected
   *         parent key
   *       - empty: empty scope → single sticky entry
   *  2. Find the repeating driver, if any: at most one max-scope handle may be
   *     `repeats_per_key`. Static validation already rejects more than one.
   *  3. Pull envelopes via `iterAnyWithEnvelope`. On each arrival:
   *       - record into the right bucket,
   *       - re-evaluate the keys that could now be ready.
   *  4. For each ready key, gather values and call `_executeWithInputs`.
   *
   * Source nodes (no connected data handles) fire once with empty inputs.
   */
  private async _runCorrelated(analysis: NodeAnalysis): Promise<void> {
    this._inCorrelatedBuffered = true;
    try {
      await this._runCorrelatedImpl(analysis);
    } finally {
      this._inCorrelatedBuffered = false;
    }
  }

  private async _runCorrelatedImpl(analysis: NodeAnalysis): Promise<void> {
    const dataHandles = this.inbox.handles().filter((h) => h !== "__control__");

    if (dataHandles.length === 0) {
      // Source node: fire once with empty inputs at empty scope.
      await this._executeWithInputs({});
      return;
    }

    type HandleClass = "max" | "prefix" | "empty";

    const handleScope = new Map<string, ReadonlyArray<string>>();
    const handleClass = new Map<string, HandleClass>();
    const handleRepeats = new Map<string, boolean>();
    const invocationScope = analysis.invocationScope;

    for (const h of dataHandles) {
      const info = analysis.inputs.get(h);
      const scope = info?.scope ?? [];
      handleScope.set(h, scope);
      handleRepeats.set(h, info?.repeatsPerKey ?? false);
      // A repeating handle at the invocation scope is always "max" so the
      // driver machinery fires once per envelope — including at root scope
      // (both lengths 0, e.g. a chunk stream consumed at top level), where
      // classifying it "empty" would make every chunk overwrite a single
      // sticky slot and the node fire once with only the last chunk.
      if (
        scope.length === invocationScope.length &&
        (scope.length > 0 || handleRepeats.get(h))
      ) {
        handleClass.set(h, "max");
      } else if (scope.length === 0) {
        handleClass.set(h, "empty");
      } else {
        handleClass.set(h, "prefix");
      }
    }

    const driverHandle = (() => {
      for (const h of dataHandles) {
        if (handleClass.get(h) === "max" && handleRepeats.get(h)) {
          return h;
        }
      }
      return null;
    })();

    // Buckets keyed by canonical projected key.
    const maxBuckets = new Map<string, Map<string, MessageEnvelope[]>>();
    const prefixSticky = new Map<string, Map<string, MessageEnvelope>>();
    const emptySticky = new Map<string, MessageEnvelope>();
    // Handles already warned about empty-scope overwrite (§11): warn once per
    // handle per run so an unmigrated stream collapsing to last-value-wins is
    // visible without flooding the log.
    const emptyStickyWarned = new Set<string>();
    // Multi-edge list inputs accumulate every envelope instead of
    // overwriting; drained as an array when the node fires.
    const emptyListEnvelopes = new Map<string, MessageEnvelope[]>();
    const prefixListBuckets = new Map<string, Map<string, MessageEnvelope[]>>();

    const isListInput = (h: string): boolean => this._listInputHandles.has(h);

    // A list-typed handle's declared element type is itself a list only for
    // deliberate batch-of-batches properties (e.g. "list[list[int]]"); per-edge
    // list values stay nested as one entry each in that case.
    const isNestedListHandle = (h: string): boolean => {
      const propertyTypes = this.node.propertyTypes;
      const typeStr =
        propertyTypes && Object.hasOwn(propertyTypes, h)
          ? propertyTypes[h]
          : undefined;
      if (!typeStr) return false;
      const meta = TypeMetadata.fromString(typeStr);
      return meta.isListType() && meta.args.length > 0 && meta.args[0].isListType();
    };

    // Aggregate per-edge values into one list for a list-typed handle. A list
    // value arriving on a single edge (e.g. an upstream Image List's Output
    // feeding another Image List's collect input) is spread into the result
    // so its items propagate, rather than nesting the whole list as a single
    // entry — unless the handle's declared type is itself a list of lists.
    const aggregateListValues = (h: string, items: unknown[]): unknown[] => {
      if (isNestedListHandle(h)) return items;
      return items.flatMap((item) => (Array.isArray(item) ? item : [item]));
    };

    for (const h of dataHandles) {
      const cls = handleClass.get(h);
      if (cls === "max") maxBuckets.set(h, new Map());
      else if (cls === "prefix") {
        prefixSticky.set(h, new Map());
        if (isListInput(h)) prefixListBuckets.set(h, new Map());
      } else if (cls === "empty" && isListInput(h)) {
        emptyListEnvelopes.set(h, []);
      }
    }

    const isMissingRequiredDynamicInput = (h: string): boolean => {
      if (this.node.dynamic_inputs?.[h]?.required !== true) return false;
      const props = this.node.properties;
      const dynProps = this.node.dynamic_properties;
      const hasProp =
        props !== undefined &&
        Object.hasOwn(props, h) &&
        props[h] !== undefined;
      const hasDynProp =
        dynProps !== undefined &&
        Object.hasOwn(dynProps, h) &&
        dynProps[h] !== undefined;
      return !hasProp && !hasDynProp;
    };

    const fired = new Set<string>();

    const isReady = (key: string): boolean => {
      for (const h of dataHandles) {
        const cls = handleClass.get(h);
        if (cls === "max") {
          const bucket = maxBuckets.get(h)!.get(key);
          if (!bucket || bucket.length === 0) {
            // Not ready. v1 has no side-input sticky at max scope: a
            // non-driver max handle must still have produced for this exact
            // key, so the answer is `false` with or without a repeating
            // driver.
            return false;
          }
          // Multi-edge list inputs aggregate every envelope: wait for the
          // handle to close so we capture the full set.
          if (isListInput(h) && this.inbox.isOpen(h)) return false;
        } else if (cls === "prefix") {
          const parentScope = handleScope.get(h)!;
          const parentKey = trimKey(key, parentScope.length);
          if (isListInput(h)) {
            // Multi-edge list at prefix scope: wait for close so every
            // envelope routed to this parentKey is captured.
            if (this.inbox.isOpen(h)) return false;
            const bucket = prefixListBuckets.get(h)!.get(parentKey);
            if (!bucket || bucket.length === 0) return false;
          } else {
            const stickyMap = prefixSticky.get(h)!;
            if (!stickyMap.has(parentKey)) return false;
          }
        } else {
          // Empty scope: a multi-edge list waits for close to aggregate. A
          // sticky handle without an envelope falls back to the node's
          // declared default (_executeWithInputs merges properties and
          // dynamic_properties) once it has no open upstream.
          const awaitsInput = isListInput(h) || !emptySticky.has(h);
          if (awaitsInput && this.inbox.isOpen(h)) return false;
          if (
            !isListInput(h) &&
            !emptySticky.has(h) &&
            isMissingRequiredDynamicInput(h)
          ) {
            return false;
          }
        }
      }
      return true;
    };

    const collect = (
      key: string
    ) => {
      const values: Record<string, unknown> = {};
      const envelopes = new Map<string, MessageEnvelope>();
      for (const h of dataHandles) {
        const cls = handleClass.get(h);
        if (cls === "max") {
          const bucket = maxBuckets.get(h)!.get(key);
          if (!bucket || bucket.length === 0) continue;
          if (isListInput(h)) {
            // Drain every envelope into a list; pick the last for lineage.
            const drained = bucket.splice(0);
            envelopes.set(h, drained[drained.length - 1]);
            values[h] = aggregateListValues(
              h,
              drained.map((e) => e.data)
            );
            maxBuckets.get(h)!.delete(key);
          } else {
            const stickySideInput = driverHandle !== null && h !== driverHandle;
            const env = stickySideInput ? bucket[0] : bucket.shift()!;
            envelopes.set(h, env);
            values[h] = env.data;
            if (!stickySideInput && bucket.length === 0) {
              maxBuckets.get(h)!.delete(key);
            }
          }
        } else if (cls === "prefix") {
          const parentScope = handleScope.get(h)!;
          const parentKey = trimKey(key, parentScope.length);
          if (isListInput(h)) {
            const bucket = prefixListBuckets.get(h)!.get(parentKey);
            if (bucket && bucket.length > 0) {
              envelopes.set(h, bucket[bucket.length - 1]);
              values[h] = aggregateListValues(
                h,
                bucket.map((e) => e.data)
              );
            }
          } else {
            const env = prefixSticky.get(h)!.get(parentKey);
            if (env) {
              envelopes.set(h, env);
              values[h] = env.data;
            }
          }
        } else {
          if (isListInput(h)) {
            const envs = emptyListEnvelopes.get(h) ?? [];
            if (envs.length > 0) {
              envelopes.set(h, envs[envs.length - 1]);
              values[h] = aggregateListValues(
                h,
                envs.map((e) => e.data)
              );
            }
          } else {
            const env = emptySticky.get(h);
            if (env) {
              envelopes.set(h, env);
              values[h] = env.data;
            }
          }
        }
      }
      return { values, envelopes };
    };

    const tryFire = async (candidateKeys: Iterable<string>): Promise<void> => {
      for (const key of candidateKeys) {
        if (driverHandle === null) {
          if (fired.has(key)) {
            // For non-repeating drivers each key fires at most once because
            // bucket consumption strips it. The fired set protects against
            // double-fire when the same key comes from multiple notifications.
            continue;
          }
          if (!isReady(key)) continue;
          const { values, envelopes } = collect(key);
          // Set per-invocation envelopes so output routing can derive lineage.
          this._lastEnvelopes = envelopes;
          await this._executeWithInputs(values);
          fired.add(key);
        } else {
          // Repeating driver: drain the whole backlog for this key, not just
          // one envelope. Envelopes can pile up while a sticky input blocks
          // readiness; firing once per notification would strand the rest in
          // the actor-local bucket (silent data loss). collect() consumes one
          // driver envelope per pass, so this loop terminates.
          while (isReady(key)) {
            const { values, envelopes } = collect(key);
            this._lastEnvelopes = envelopes;
            await this._executeWithInputs(values);
          }
        }
      }
    };

    // Pull envelopes with tryPopAnyWithEnvelope() + waitForActivity() instead
    // of iterAnyWithEnvelope(): markSourceDone() wakes waiters without
    // queueing an envelope, and closing an empty-scope or multi-edge list
    // handle can unblock pending max-scope keys while another handle (e.g. a
    // Loop's `value` or a live stream) remains open.
    for (;;) {
      const popped = this.inbox.tryPopAnyWithEnvelope();
      if (popped) {
        const [handle, envelope] = popped;
        if (handle === "__control__") continue;
        const cls = handleClass.get(handle);
        if (cls === undefined) continue;

        if (cls === "max") {
          const scope = handleScope.get(handle)!;
          const key = this._projectKey(envelope, scope) ?? "";
          const handleBuckets = maxBuckets.get(handle)!;
          let bucket = handleBuckets.get(key);
          if (!bucket) {
            if (handleBuckets.size >= this.inbox.maxPendingKeys) {
              throw new Error(
                `Inbox for node "${this.node.id}" exceeded max_pending_keys ` +
                  `(${this.inbox.maxPendingKeys}) on handle "${handle}". ` +
                  `Likely missing upstream close — see docs/correlation-design.md §6.`
              );
            }
            bucket = [];
            handleBuckets.set(key, bucket);
          }
          if (bucket.length >= this.inbox.maxPendingMessagesPerKey) {
            throw new Error(
              `Inbox for node "${this.node.id}" exceeded ` +
                `max_pending_messages_per_key (` +
                `${this.inbox.maxPendingMessagesPerKey}) on handle "${handle}" ` +
                `for key "${key}".`
            );
          }
          bucket.push(envelope);
          await tryFire([key]);
        } else if (cls === "prefix") {
          const parentScope = handleScope.get(handle)!;
          const parentKey = this._projectKey(envelope, parentScope) ?? "";
          if (isListInput(handle)) {
            const handleBuckets = prefixListBuckets.get(handle)!;
            let bucket = handleBuckets.get(parentKey);
            if (!bucket) {
              bucket = [];
              handleBuckets.set(parentKey, bucket);
            }
            bucket.push(envelope);
          } else {
            prefixSticky.get(handle)!.set(parentKey, envelope);
          }
          // Try firing any max-scope keys whose parent matches this parentKey.
          const candidates = enumerateCandidateKeysForParent(
            maxBuckets,
            dataHandles,
            handleClass,
            handleScope,
            invocationScope.length,
            parentKey,
            parentScope.length
          );
          await tryFire(candidates);
        } else {
          if (isListInput(handle)) {
            emptyListEnvelopes.get(handle)!.push(envelope);
          } else {
            if (emptySticky.has(handle) && !emptyStickyWarned.has(handle)) {
              emptyStickyWarned.add(handle);
              // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
              log.warn(
                `Node "${this.node.id}" handle "${handle}" received multiple ` +
                  // Stryker disable next-line StringLiteral: diagnostic log args only
                  `values at empty scope; only the last is kept. Declare ` +
                  // Stryker disable next-line StringLiteral: diagnostic log args only
                  `output_correlation (chunk/iteration) on the upstream output ` +
                  // Stryker disable next-line StringLiteral: diagnostic log args only
                  `to preserve the stream.`,
                // Stryker disable next-line ObjectLiteral: diagnostic log args only
                { nodeId: this.node.id, handle }
              );
            }
            emptySticky.set(handle, envelope);
          }
          // Empty-scope arrival can unblock any pending max-scope key.
          const candidates = enumerateAllPendingKeys(maxBuckets);
          await tryFire(candidates);
        }
        continue;
      }

      // No envelope buffered right now. Re-evaluate pending keys before
      // parking or exiting: a handle may have just closed via markSourceDone()
      // (unblocking multi-edge list inputs or empty-scope defaults).
      const pendingKeys = enumerateAllPendingKeys(maxBuckets);
      if (pendingKeys.length > 0) {
        const openSnapshot = dataHandles.map((h) => this.inbox.isOpen(h));
        await tryFire(pendingKeys);
        if (
          this.inbox.hasAny() ||
          dataHandles.some((h, i) => this.inbox.isOpen(h) !== openSnapshot[i])
        ) {
          continue;
        }
      }

      if (this.inbox.isFullyDrained() || this.inbox.isClosed()) {
        break;
      }

      await this.inbox.waitForActivity();
    }

    // If the node has no max-scope inputs (all empty / prefix), fire once.
    if ([...handleClass.values()].every((c) => c !== "max") && !fired.has("")) {
      // Build values from sticky state.
      const values: Record<string, unknown> = {};
      const envelopes = new Map<string, MessageEnvelope>();
      let readyOrAllowed = true;
      for (const h of dataHandles) {
        if (handleClass.get(h) === "prefix") {
          if (isListInput(h)) {
            // Aggregate every envelope across all parentKeys.
            const handleBuckets = prefixListBuckets.get(h)!;
            const drained: MessageEnvelope[] = [];
            for (const bucket of handleBuckets.values()) {
              drained.push(...bucket);
            }
            if (drained.length === 0) continue;
            envelopes.set(h, drained[drained.length - 1]);
            values[h] = aggregateListValues(
              h,
              drained.map((e) => e.data)
            );
          } else {
            // Use the only sticky entry, if any.
            const sticky = prefixSticky.get(h)!;
            if (sticky.size === 0) {
              // No value arrived; defaults will apply in _executeWithInputs.
              continue;
            }
            const first = sticky.values().next().value as MessageEnvelope;
            envelopes.set(h, first);
            values[h] = first.data;
          }
        } else if (isListInput(h)) {
          const envs = emptyListEnvelopes.get(h) ?? [];
          if (envs.length > 0) {
            envelopes.set(h, envs[envs.length - 1]);
            values[h] = aggregateListValues(
              h,
              envs.map((e) => e.data)
            );
          } else if (this.inbox.isOpen(h)) {
            readyOrAllowed = false;
          }
        } else {
          const env = emptySticky.get(h);
          if (env) {
            envelopes.set(h, env);
            values[h] = env.data;
          } else if (this.inbox.isOpen(h)) {
            readyOrAllowed = false;
          }
        }
      }
      // A node wired to data inputs that received nothing on any of them is on
      // an untaken branch: its upstreams all closed without emitting (an `If`
      // emits only the taken handle, a filter can emit nothing at all). Firing
      // it here would run it on its declared defaults — an Agent node with an
      // empty prompt burning a model call, the untaken half of every
      // conditional doing work nobody asked for. Skip instead, which closes
      // this node's outputs with nothing and cascades the skip downstream.
      //
      // Partial input still fires: a node that got a value on one handle and
      // nothing on another runs with defaults for the missing one, as before.
      // Only "wired to something, received nothing" is treated as untaken.
      const missingRequiredInput = dataHandles.some(
        (h) =>
          !envelopes.has(h) &&
          !this.inbox.isOpen(h) &&
          isMissingRequiredDynamicInput(h)
      );
      const receivedNothing = dataHandles.length > 0 && envelopes.size === 0;
      if (receivedNothing || missingRequiredInput) {
        // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
        log.debug("Skipping node on untaken branch", {
          nodeId: this.node.id,
          type: this.node.type
        });
      } else if (readyOrAllowed) {
        this._lastEnvelopes = envelopes;
        await this._executeWithInputs(values);
        fired.add("");
      }
    }

    // Envelopes still stranded in actor-local buckets at close are invisible to
    // the runner's post-run pending-inbox check (they were already popped). §12.
    // With no repeating driver a key fires at most once, so a second max-scope
    // envelope for an already-fired key is dropped silently; a key that never
    // reached readiness keeps its envelopes too. Warn for both so the loss is
    // not silent. Scheduling is unchanged.
    for (const [handle, buckets] of maxBuckets) {
      for (const [key, bucket] of buckets) {
        if (bucket.length === 0) continue;
        if (fired.has(key)) {
          // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
          log.warn(
            `Node "${this.node.id}" dropped ${bucket.length} envelope(s) on ` +
              // Stryker disable next-line StringLiteral: diagnostic log args only
              `handle "${handle}" for key "${key}" already fired without a ` +
              // Stryker disable next-line StringLiteral: diagnostic log args only
              `repeating driver; declare output_correlation to fan out per ` +
              // Stryker disable next-line StringLiteral: diagnostic log args only
              `item.`,
            // Stryker disable next-line ObjectLiteral: diagnostic log args only
            { nodeId: this.node.id, handle, key, count: bucket.length }
          );
        } else {
          // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
          log.warn(
            `Node "${this.node.id}" left ${bucket.length} envelope(s) on ` +
              // Stryker disable next-line StringLiteral: diagnostic log args only
              `handle "${handle}" for key "${key}" unfired at close; its ` +
              // Stryker disable next-line StringLiteral: diagnostic log args only
              `inputs never completed for this key.`,
            // Stryker disable next-line ObjectLiteral: diagnostic log args only
            { nodeId: this.node.id, handle, key, count: bucket.length }
          );
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // Correlated invocation lineage and output routing
  // -----------------------------------------------------------------------

  /**
   * Under the correlated scheduler the invocation lineage is the projected
   * lineage of the consumed max-scope envelopes, written canonically. PR 2's
   * fallback (single non-list handle) still applies when the analyzer is not
   * available.
   */
  private _correlatedInvocationLineage(): CorrelationLineage | undefined {
    if (!this._correlation) return undefined;
    const invocationScope = this._correlation.invocationScope;
    if (invocationScope.length === 0) {
      // For empty-scope nodes the lineage is also empty.
      return EMPTY_LINEAGE;
    }
    // Build a lineage from the longest projection any consumed envelope
    // supplies. Max-scope envelopes have the complete projection; prefix
    // envelopes contribute parent roots only.
    const out: Record<string, { index: number }> = {};
    for (const env of this._lastEnvelopes.values()) {
      for (const root of invocationScope) {
        if (root in env.correlation_lineage) {
          out[root] = env.correlation_lineage[root];
        }
      }
    }
    return out;
  }

  /**
   * Build the per-slot lineage map for an emission. Single/forward/chunk
   * outputs inherit the invocation lineage; iteration outputs mint a token
   * per group per frame.
   */
  private _correlatedOutputLineage(
    invocationLineage: CorrelationLineage,
    emittedHandles: ReadonlyArray<string>
  ): Record<string, CorrelationLineage> | undefined {
    if (!this._correlation) return undefined;
    const perSlot: Record<string, CorrelationLineage> = {};
    const groupTokens = new Map<string, number>();
    const invocationScope = this._correlation.invocationScope;
    const parentKey = invocationScope.length
      ? projectLineageKey(invocationLineage, invocationScope)
      : "";

    for (const handle of emittedHandles) {
      const corr = resolveOutputCorrelation(this.node, handle);
      if (!corr) {
        perSlot[handle] = invocationLineage;
        continue;
      }
      if (corr.kind === "iteration") {
        const root = iterationRootId(this.node.id, handle, corr.group);
        let index = groupTokens.get(root);
        if (index === undefined) {
          // Reuse the token already minted for this frame, if any
          // (`_mintIterationFrameOverrides` mints before _sendOutputs runs).
          const fromFrame = this._lastMintedFrameTokens.get(root);
          if (fromFrame !== undefined) {
            index = fromFrame;
          } else {
            index = this._mintIterationToken(root, parentKey);
          }
          groupTokens.set(root, index);
        }
        perSlot[handle] = { ...invocationLineage, [root]: { index } };
      } else {
        // single/forward/chunk all inherit invocation lineage in v1.
        // forward outputs route their source envelope's lineage via
        // outputs.forward(); the static path is invocation lineage.
        perSlot[handle] = invocationLineage;
      }
    }
    return perSlot;
  }

  /**
   * Coerce and check every input that has a declared dynamic slot on this
   * node (`dynamic_inputs`). Slots without a declaration are untyped and
   * pass through untouched. Throws on a value that cannot fit its declared
   * type; the caller's catch turns that into a node error.
   */
  private _applyDynamicSlots(
    inputs: Record<string, unknown>
  ): Record<string, unknown> {
    return applyDynamicSlotTypes(this.node, inputs);
  }

  /**
   * Put the node's static list items after the connected items on the handles
   * the executor names in `appendStaticInputs`. Every other edge input still
   * replaces the node's own property value.
   */
  private _appendStaticItems(
    edgeInputs: Record<string, unknown>
  ): Record<string, unknown> {
    const handles = this._executor.appendStaticInputs;
    if (!handles || handles.length === 0) return edgeInputs;
    let result = edgeInputs;
    for (const handle of handles) {
      if (!Object.prototype.hasOwnProperty.call(edgeInputs, handle)) continue;
      const staticItems = this.node.properties?.[handle];
      if (!Array.isArray(staticItems) || staticItems.length === 0) continue;
      const incoming = edgeInputs[handle];
      const incomingItems =
        incoming === null || incoming === undefined
          ? []
          : Array.isArray(incoming)
            ? incoming
            : [incoming];
      result = { ...result, [handle]: [...incomingItems, ...staticItems] };
    }
    return result;
  }

  /**
   * Execute process or genProcess with the given inputs.
   */
  /**
   * Run one invocation under the supervisor, if there is one.
   *
   * The catch wraps node execution and nothing else. `sendOutputs` routes to
   * downstream inboxes sequentially, so if edge 1 delivered and edge 2 threw, a
   * retry would duplicate edge 1's delivery — routing failures therefore fail
   * the node without escalation. Design §5.1.
   *
   * Returns the outputs to route, or `SKIPPED` when the invocation was retired
   * without emitting.
   */
  private async _invokeWithRecovery(
    inputs: Record<string, unknown>,
    invoke: () => Promise<Record<string, unknown>>
  ): Promise<Record<string, unknown> | typeof SKIPPED> {
    for (let attempt = 1; ; attempt++) {
      // A fresh account per attempt: what the previous try spent is not what
      // this one spent.
      const account = createInvocationAccount();
      try {
        return await inInvocationAccount(account, invoke);
      } catch (err) {
        if (this.node.is_controlled && missingPackDetailsOf(err)) {
          throw err;
        }
        if (!this._supervisor) {
          if (!this._degradeOnContentFilter(err, false)) throw err;
          await this._skipInvocation();
          return SKIPPED;
        }

        const verdict = await this._escalate(err, inputs, attempt, account, {
          streamingOutput: false,
          streamingInput: false,
          emitted: false
        });

        switch (verdict.action) {
          case "retry":
            continue;
          // `_escalate` only returns `substitute` for outputs that passed
          // validation, so what comes back here is ready to route.
          case "substitute":
            return verdict.outputs;
          case "skip":
            await this._skipInvocation();
            return SKIPPED;
          default:
            throw err;
        }
      }
    }
  }

  /**
   * Build the escalation, ask the supervisor, and enforce the allowed set
   * against whatever comes back. The schema shown to an agent is UX; this check
   * is the guarantee — a buggy or third-party handle returning `retry` for an
   * unsafe node gets `fail`.
   */
  private async _escalate(
    err: unknown,
    inputs: Record<string, unknown>,
    attempt: number,
    account: InvocationAccount | undefined,
    mode: {
      streamingOutput: boolean;
      streamingInput: boolean;
      emitted: boolean;
    }
  ): Promise<Verdict> {
    const escalation = this._buildEscalation(
      err,
      inputs,
      attempt,
      account,
      mode
    );
    this._emitMessage({
      type: "supervisor_escalation",
      node_id: this.node.id,
      node_name: this.node.name ?? this.node.type,
      escalation
    });

    let outcome: DecisionOutcome;
    try {
      outcome = await this._supervisor!.decide(escalation, this._cancelSignal);
    } catch {
      // A failure *of* the supervisor, which is what the bounds exist to
      // absorb — same class, and so the same label, as a timed-out decision.
      outcome = { verdict: { action: "fail" }, decidedBy: "bounds" };
    }

    // The record has to name who produced the verdict that was *applied*. When
    // the kernel overrules a handle, crediting the handle would hide exactly
    // the case worth finding: a buggy or hostile supervisor. A repair whose
    // values do not match the node's declared outputs is overruled here, not
    // after the fact: the intervention must record what happened, and a
    // rejected repair is a `fail`, not a repair.
    const allowed =
      escalation.allowedActions.includes(outcome.verdict.action) &&
      (outcome.verdict.action !== "substitute" ||
        (await this._validateSubstitute(outcome.verdict.outputs)));
    const verdict = allowed ? outcome.verdict : ({ action: "fail" } as Verdict);
    const decidedBy: DecidedBy = allowed ? outcome.decidedBy : "kernel";

    this._emitMessage({
      type: "supervisor_decision",
      node_id: this.node.id,
      node_name: this.node.name ?? this.node.type,
      escalation,
      verdict,
      decided_by: decidedBy,
      cost: outcome.costUsd ?? null
    });
    this._onIntervention?.({
      escalation,
      verdict,
      decidedBy,
      costUsd: outcome.costUsd
    });
    return verdict;
  }

  /**
   * Mint the escalation record. Redaction happens *here*, not at some later
   * prompt: `Escalation` is public — it becomes a message, lands in
   * `RunResult.interventions`, and crosses the websocket — so no unredacted
   * instance may exist anywhere in the system. Design §6.1.
   */
  private _buildEscalation(
    err: unknown,
    inputs: Record<string, unknown>,
    attempt: number,
    account: InvocationAccount | undefined,
    mode: {
      streamingOutput: boolean;
      streamingInput: boolean;
      emitted: boolean;
    }
  ): Escalation {
    const secrets =
      this._executionContext?.getResolvedSecretValues?.() ?? new Set<string>();
    const lineage = this._currentInvocationLineage ?? EMPTY_LINEAGE;
    const invocationScope = this._correlation?.invocationScope ?? [];
    const invocationKey = invocationScope.length
      ? projectLineageKey(lineage, invocationScope)
      : "";
    const recoverable = isRecoverableNodeError(err) ? err : undefined;
    const candidateOutput = recoverable
      ? redactValue(recoverable.candidateOutput, secrets)
      : undefined;

    const allowedActions = computeAllowedActions({
      retrySafe: this.node.retry_safe === true,
      spentCostUsd: account?.costUsd ?? 0,
      createdAssets: account?.createdAssets ?? false,
      hasCandidateOutput: recoverable !== undefined,
      validatorCoverage: hasFullValidatorCoverage(
        this.node.outputs ?? {},
        // Resolving a reference against run storage needs a resolver the
        // kernel does not have yet, so reference-typed outputs are not
        // substitutable — better than accepting an unresolvable ref.
        false
      ),
      ...mode
    });

    return {
      nodeId: this.node.id,
      nodeType: this.node.type,
      correlationLineage: invocationKey === "" ? [] : invocationKey.split(","),
      invocationKey,
      allowedActions,
      detail: String(
        redactValue(err instanceof Error ? err.message : String(err), secrets)
      ),
      failureSignature: recoverable?.code ?? failureSignature(err),
      candidateOutput,
      inputs: redactRecord(inputs, secrets),
      declaredOutputs: this.node.outputs ?? {},
      attempt,
      spentCostUsd: account?.costUsd ?? 0,
      createdAssets: account?.createdAssets ?? false,
      retrySafe: this.node.retry_safe === true,
      emitted: mode.emitted
    };
  }

  /**
   * A repaired value is type-checked against the node's declared outputs
   * before it enters the graph. An invalid repair is not a repair.
   */
  private async _validateSubstitute(
    outputs: Record<string, unknown>
  ): Promise<boolean> {
    const declared = this.node.outputs ?? {};
    const result = await validateSubstituteOutputs(outputs, {
      declaredOutputs: declared
    });
    if (!result.ok) {
      // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
      log.warn("Rejected supervisor substitution", {
        nodeId: this.node.id,
        issues: result.issues
      });
    }
    return result.ok;
  }

  /**
   * Retire this invocation without emitting: `lineage_done` plus scope closure
   * on every outgoing edge, so downstream joins move past the skipped key and
   * aggregates see the scopes the invocation would have opened get closed.
   */
  private async _skipInvocation(): Promise<void> {
    await this._sendOutputs(
      this.node.id,
      {},
      {
        skipInvocation: true,
        invocationLineage: this._currentInvocationLineage ?? EMPTY_LINEAGE
      }
    );
  }

  /**
   * Whether to drop this item instead of the run, after the provider's own
   * bounded retries failed to get past its content filter. The built-in policy
   * for an unsupervised run — a supervised one escalates instead, because
   * putting an agent on the failure path is what `--supervise` is for.
   *
   * Veo filtered one shot of a five-shot trailer on an ordinary cinematic
   * prompt. Failing the node there fails the run and discards the four shots
   * already generated and paid for, which is worse than delivering a four-shot
   * cut and saying which shot was refused.
   *
   * Only for an invocation that is one item of a fan-out: a non-empty
   * correlation lineage says an upstream item keyed this invocation, so the
   * siblings are real work a failure would throw away. A single-shot node has
   * no siblings to protect and still fails loudly. An invocation that already
   * emitted is out too — its partial output is downstream, so retiring the
   * lineage now would tell joins nothing arrived.
   */
  private _degradeOnContentFilter(err: unknown, emitted: boolean): boolean {
    if (emitted || !isContentFilterRefusal(err)) return false;
    const lineage = this._currentInvocationLineage;
    if (!lineage || Object.keys(lineage).length === 0) return false;

    const detail = err instanceof Error ? err.message : String(err);
    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
    log.warn("Dropping content-filtered item", {
      nodeId: this.node.id,
      type: this.node.type,
      detail
    });
    this._emitMessage({
      type: "log_update",
      node_id: this.node.id,
      node_name: this.node.name ?? this.node.type,
      severity: "warning",
      content: `Dropped one item: the provider's content filter refused it and retrying did not clear it. The rest of the run continues. ${detail}`
    });
    return true;
  }

  private async _executeWithInputs(
    inputs: Record<string, unknown>
  ): Promise<void> {
    // Cancel closes the inbox, which ends the scheduler loop with whatever
    // sticky values it holds. Firing on them would run the node on partial
    // input after the user stopped the run.
    if (this._cancelSignal.aborted) return;
    // Merge node properties as defaults — edge inputs override.
    // This matches Python's behavior where process() always receives
    // the node's own property values as baseline inputs.
    // Precedence: declared properties < dynamic_properties (user-typed) < edge inputs.
    if (this.node.properties || this.node.dynamic_properties) {
      inputs = {
        ...(this.node.properties ?? {}),
        ...(this.node.dynamic_properties ?? {}),
        ...this._appendStaticItems(inputs)
      };
    }
    inputs = this._applyDynamicSlots(inputs);

    // Inject _control_context for controller nodes (Python parity:
    // process_streaming_node_with_inputs / _is_controller / _build_control_context)
    if (this._controlContext) {
      inputs = { ...inputs, _control_context: this._controlContext };
    }

    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log args only
    (this._executionsLogged === 0 ? log.info : log.debug)("Executing node", {
      nodeId: this.node.id,
      type: this.node.type,
      inputHandles: Object.keys(inputs),
      invocation: this._executionsLogged + 1
    });
    this._executionsLogged += 1;

    this._currentInvocationLineage = this._computeInvocationLineage();

    if (this.node.is_streaming_output && this._executor.genProcess) {
      await this._executeStreaming(inputs);
      return;
    }

    const outputs = await this._invokeWithRecovery(inputs, () =>
      this._executor.process(inputs, this._executionContext)
    );
    if (outputs === SKIPPED) return;
    this._latestResult = outputs;
    this._commitInvocationResult(outputs);
    await this._sendOutputs(
      this.node.id,
      outputs,
      this._currentHints(Object.keys(outputs))
    );
    // Site #1 (RFC §5): correlated process() — one per ready key, so N/run
    // for a generator (the primary 6×-collapse fix).
    this._emitGenerationComplete(outputs, inputs);
  }

  /** Record one committed invocation result under its invocation key. */
  private _commitInvocationResult(outputs: Record<string, unknown>): void {
    const scope = this._correlation?.invocationScope ?? [];
    const key =
      scope.length > 0 && this._currentInvocationLineage
        ? (tryProjectLineageKey(this._currentInvocationLineage, scope) ?? "")
        : "";
    this._invocationResults.set(key, outputs);
  }

  /**
   * The streaming-output invocation, with its own recovery rules.
   *
   * Frames are routed inside the generator loop, so "retry" only means
   * something before the first emit — after that the coherent choices are
   * ending the stream (keeping what was produced) or failing. Design §5.4.
   */
  private async _executeStreaming(
    inputs: Record<string, unknown>
  ): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const account = createInvocationAccount();
      let emitted = false;
      this._streamingCollectedOutputs = {};
      try {
        await inInvocationAccount(account, async () => {
          for await (const partial of this._executor.genProcess!(
            inputs,
            this._executionContext
          )) {
            emitted = (await this._routeStreamingFrame(partial)) || emitted;
          }
        });
      } catch (err) {
        if (err instanceof RoutingError) throw err.cause;
        if (!this._supervisor) {
          if (!this._degradeOnContentFilter(err, emitted)) throw err;
          await this._skipInvocation();
          return;
        }
        const verdict = await this._escalate(err, inputs, attempt, account, {
          streamingOutput: true,
          streamingInput: false,
          emitted
        });
        switch (verdict.action) {
          case "retry":
            continue;
          case "skip":
            await this._skipInvocation();
            return;
          case "end_stream":
            this._completeOutputSlots();
            this._latestResult = { ...(this._streamingCollectedOutputs ?? {}) };
            this._commitInvocationResult(this._latestResult);
            // `end_stream` keeps what the stream produced, so the invocation
            // committed — it just committed early. Skipping the commit marker
            // would hide those outputs from replay and asset autosave, which
            // is the "silent data loss dressed as success" the PRD forbids.
            this._emitGenerationComplete(this._latestResult, inputs);
            return;
          default:
            throw err;
        }
      }
      this._latestResult = { ...(this._streamingCollectedOutputs ?? {}) };
      this._commitInvocationResult(this._latestResult);
      // Site #4 (RFC §5): genProcess stream-end — ONCE per stream, carrying the
      // overwrite-merged _streamingCollectedOutputs. Per-yield partials stay on
      // output_update (chunks); multi-artifact-per-output-slot streaming is OUT
      // OF SCOPE (RFC §5 invariant / Decision 1 corollary). Under correlation
      // this branch runs once per ready key → one generation_complete per key.
      this._emitGenerationComplete(this._latestResult, inputs);
      return;
    }
  }

  /**
   * The streaming-input invocation. A `run()` node drains its own inbox and may
   * have consumed messages long before it threw, across arbitrary lineages —
   * nothing is replayable and there is no single lineage for a skip to target.
   * So the verdict set here is exactly `end_stream` · `fail`. Design §5.4.
   */
  private async _runStreamingInput(
    nodeInputs: NodeInputs,
    nodeOutputs: NodeOutputs
  ): Promise<void> {
    const account = createInvocationAccount();
    try {
      await inInvocationAccount(account, () =>
        this._executor.run!(nodeInputs, nodeOutputs, this._executionContext)
      );
    } catch (err) {
      if (err instanceof RoutingError) throw err.cause;
      if (!this._supervisor) throw err;
      const verdict = await this._escalate(err, {}, 1, account, {
        streamingOutput: false,
        streamingInput: true,
        emitted: true
      });
      if (verdict.action !== "end_stream") throw err;
      this._completeOutputSlots();
    }
  }

  /** Route one yielded frame. Returns true when anything went downstream. */
  private async _routeStreamingFrame(
    partial: Record<string, unknown>
  ): Promise<boolean> {
    const routed = this._filterStreamingPartial(partial);
    if (Object.keys(routed).length === 0) return false;
    // Strip actor-reserved `index` from iteration groups before routing
    // (the actor mints the token index; node code is migrating away from
    // supplying it). §1 — under the correlation scheduler this becomes
    // a validation error after migration; for now we warn-and-overwrite.
    const overrides = this._mintIterationFrameOverrides(routed);
    this._streamingCollectedOutputs ??= {};
    Object.assign(this._streamingCollectedOutputs, routed);
    if (overrides) Object.assign(this._streamingCollectedOutputs, overrides);
    const emit = overrides ? { ...routed, ...overrides } : routed;
    this._latestResult = { ...this._streamingCollectedOutputs };
    await this._route(emit, this._currentHints(Object.keys(emit)));
    return true;
  }

  /**
   * Route values downstream, tagging any failure as a routing failure so the
   * recovery loops let it through instead of escalating a delivery problem as
   * if the node had failed.
   */
  private async _route(
    outputs: Record<string, unknown>,
    hints?: OutputRoutingHints
  ): Promise<void> {
    try {
      await this._sendOutputs(this.node.id, outputs, hints);
    } catch (err) {
      throw new RoutingError(err);
    }
  }

  /**
   * Close every output slot, keeping whatever the stream already emitted —
   * the `end_stream` verdict. Slots come from the node's declared outputs,
   * falling back to what the stream actually produced.
   */
  private _completeOutputSlots(): void {
    const declared = Object.keys(this.node.outputs ?? {});
    const slots = declared.length
      ? declared
      : Object.keys(this._streamingCollectedOutputs ?? {});
    for (const slot of slots) {
      this._signalSlotEos?.(this.node.id, slot || "output");
    }
  }

  /**
   * For each iteration group present in `frame`, mint or reuse a token. If
   * the frame supplies an `index` value for a group that has an `index`
   * sibling handle declared, overwrite it with the actor-minted index. §1.
   *
   * Returns the override map (only the slots that needed mutation) or null
   * when no iteration groups are in play.
   */
  private _mintIterationFrameOverrides(
    frame: Record<string, unknown>
  ): Record<string, unknown> | null {
    if (!this._correlation) return null;
    const invocationScope = this._correlation.invocationScope;
    const parentKey =
      invocationScope.length && this._currentInvocationLineage
        ? projectLineageKey(this._currentInvocationLineage, invocationScope)
        : "";

    // Collect groups whose handles appear in the frame.
    const groupHandles = new Map<string, string[]>(); // group root → handles
    for (const handle of Object.keys(frame)) {
      const corr = resolveOutputCorrelation(this.node, handle);
      if (!corr || corr.kind !== "iteration") continue;
      const root = iterationRootId(this.node.id, handle, corr.group);
      let arr = groupHandles.get(root);
      if (!arr) {
        arr = [];
        groupHandles.set(root, arr);
      }
      arr.push(handle);
    }
    if (groupHandles.size === 0) return null;

    // Each frame mints fresh tokens; clear last frame's bookkeeping.
    this._lastMintedFrameTokens.clear();
    const overrides: Record<string, unknown> = {};
    for (const [root, handles] of groupHandles) {
      const index = this._mintIterationToken(root, parentKey);
      for (const handle of handles) {
        if (handle === "index") {
          overrides[handle] = index;
        }
      }
      // Stash the minted token so _correlatedOutputLineage reuses it.
      this._lastMintedFrameTokens.set(root, index);
    }
    return Object.keys(overrides).length > 0 ? overrides : null;
  }

  /** Tokens minted for the most recent frame, reused by output lineage. */
  private _lastMintedFrameTokens = new Map<string, number>();

  /**
   * Atomically route a frame of values across multiple slots, minting one
   * shared token per iteration group so sibling handles in the same group
   * (e.g. Zip's `left` and `right`) end up as one logical item downstream.
   * §1, §7.
   *
   * Algorithm:
   *  1. Walk every slot in `values` and resolve its `output_correlation`.
   *  2. For each iteration group present in this frame, mint exactly one
   *     token (per (root, parent_key)) and remember it for the duration of
   *     this emit.
   *  3. Build a per-slot lineage map that attaches the same token to every
   *     sibling handle in a group. Non-iteration slots inherit the
   *     caller-supplied lineage (or the actor's invocation lineage).
   *  4. Hand the whole frame to `_sendOutputs` in one call so the runner
   *     routes them as a single atomic delivery.
   */
  private async _emitGroup(
    values: Record<string, unknown>,
    callerLineage?: CorrelationLineage
  ): Promise<void> {
    const parentLineage =
      callerLineage ?? this._computeInvocationLineage() ?? EMPTY_LINEAGE;
    const parentKey = this._correlation
      ? projectLineageKey(parentLineage, this._correlation.invocationScope)
      : "";

    const groupTokens = new Map<string, number>(); // root -> minted index
    const perSlotLineage: Record<string, CorrelationLineage> = {};
    for (const slot of Object.keys(values)) {
      const corr = resolveOutputCorrelation(this.node, slot);
      if (corr?.kind === "iteration") {
        const root = iterationRootId(this.node.id, slot, corr.group);
        let index = groupTokens.get(root);
        if (index === undefined) {
          index = this._mintIterationToken(root, parentKey);
          groupTokens.set(root, index);
        }
        perSlotLineage[slot] = { ...parentLineage, [root]: { index } };
      } else {
        perSlotLineage[slot] = parentLineage;
      }
    }
    await this._sendOutputs(this.node.id, values, {
      invocationLineage: parentLineage,
      perSlotLineage
    });
  }

  /**
   * For `aggregate(innermost)` outputs, drop the collapsed root from the
   * inherited lineage so the emitted envelope sits at the parent scope.
   * The static analyzer drops the root from the output scope at graph load;
   * this is the runtime mirror.
   *
   * Returns the rewritten lineage, or `undefined` when no collapse applies.
   */
  private _maybeCollapseForSlot(
    slot: string,
    hints: OutputRoutingHints
  ): CorrelationLineage | undefined {
    const corr = resolveOutputCorrelation(this.node, slot);
    if (!corr || corr.kind !== "aggregate") return undefined;
    if (corr.collapse !== "innermost") return undefined;
    if (!this._correlation) return undefined;

    // The source input handle's scope ends with the root to collapse.
    const sourceInput = this._correlation.inputs.get(corr.source);
    if (!sourceInput || sourceInput.scope.length === 0) return undefined;
    const collapsed = sourceInput.scope[sourceInput.scope.length - 1];

    const base = hints.invocationLineage ?? EMPTY_LINEAGE;
    if (!(collapsed in base)) return base;
    const out: Record<string, { index: number }> = { ...base };
    delete out[collapsed];
    return out;
  }

  /**
   * For stream-mode iteration outputs (e.g. `Zip.pair`), mint a fresh token
   * whenever `outputs.emit()` is called without an explicit lineage. Each
   * emit is a logical item, so the token advances per call. Sibling-handle
   * reuse within a single frame is handled by genProcess via
   * `_mintIterationFrameOverrides`, or by `outputs.emitGroup()` in stream
   * mode — see `_emitGroup` above.
   */
  private _maybeMintForSlot(
    slot: string,
    hints: OutputRoutingHints
  ): CorrelationLineage | undefined {
    const corr = resolveOutputCorrelation(this.node, slot);
    if (!corr || corr.kind !== "iteration") return undefined;
    const root = iterationRootId(this.node.id, slot, corr.group);
    const parentLineage = hints.invocationLineage ?? EMPTY_LINEAGE;
    const parentKey = this._correlation
      ? projectLineageKey(parentLineage, this._correlation.invocationScope)
      : "";
    const index = this._mintIterationToken(root, parentKey);
    return { ...parentLineage, [root]: { index } };
  }

  /**
   * For each outgoing edge that consumes `slot`, send `signalLineageDone` to
   * the downstream inbox with the envelope's projected key. §5/§6.
   */
  private async _propagateLineageDone(
    slot: string,
    lineage: CorrelationLineage
  ): Promise<void> {
    // The actor doesn't know the downstream inbox map directly; the runner
    // owns _sendOutputs. We extend the routing channel by passing a sentinel
    // value with `__lineage_done__` metadata so the runner can dispatch it.
    await this._sendOutputs(this.node.id, { [slot]: undefined }, {
      perSlotLineage: { [slot]: lineage },
      lineageDoneSlots: new Set([slot])
    } as OutputRoutingHints);
  }

  /**
   * True while `_runCorrelated` is the active execution path.
   */
  private _inCorrelatedBuffered = false;

  /**
   * Build routing hints for the current invocation.
   *
   * When correlation analysis is available and the invocation emitted handles,
   * the actor mints per-slot lineage for those outputs and pairs it with the
   * invocation lineage. Otherwise it forwards just the invocation lineage,
   * which the runner applies to outputs that inherit the invocation scope.
   * Returns undefined when no invocation lineage is known.
   */
  private _currentHints(
    emittedHandles?: ReadonlyArray<string>
  ): OutputRoutingHints | undefined {
    if (this._currentInvocationLineage === undefined) return undefined;
    if (this._correlation && emittedHandles && emittedHandles.length > 0) {
      const perSlot = this._correlatedOutputLineage(
        this._currentInvocationLineage,
        emittedHandles
      );
      if (perSlot) {
        return {
          invocationLineage: this._currentInvocationLineage,
          perSlotLineage: perSlot
        };
      }
    }
    return { invocationLineage: this._currentInvocationLineage };
  }

  /**
   * Compute the invocation lineage for the current set of consumed
   * envelopes. Returns undefined when the case is ambiguous.
   *
   * In correlated buffered mode the lineage comes from the correlation
   * scheduler. Otherwise the lineage is taken from the sole consumed data
   * envelope when exactly one non-control, non-list data handle was consumed;
   * any other arity is ambiguous and yields undefined.
   *
   * The map is NOT cleared here so that streaming-input nodes that emit
   * multiple times per consumed envelope continue to inherit lineage on
   * every emit. Buffered gather paths overwrite envelopes per handle on
   * each iteration, which naturally tracks the latest consumed envelope.
   */
  private _computeInvocationLineage(): CorrelationLineage | undefined {
    if (this._correlation && this._inCorrelatedBuffered) {
      return this._correlatedInvocationLineage();
    }

    const dataHandles = [...this._lastEnvelopes.keys()].filter(
      (h) => h !== "__control__" && !this._listInputHandles.has(h)
    );
    if (dataHandles.length !== 1) return undefined;
    return this._lastEnvelopes.get(dataHandles[0])?.correlation_lineage;
  }

  /**
   * Controlled execution: wait for control events on __control__ handle.
   *
   * Unlike the generic iterAny() approach, this iterates ONLY the
   * __control__ handle so that the loop terminates as soon as all
   * controllers signal EOS (markSourceDone). Data inputs are drained
   * from the inbox buffers before each execution and cached for replay.
   */
  private async _runControlled(): Promise<void> {
    // Identify data handles (non-control) that need to be populated
    const dataHandles = this.inbox.handles().filter((h) => h !== "__control__");

    // Wait for all data handles to have at least one value before
    // processing the first control event. This ensures that when an
    // upstream node feeds data into the controlled node, the data
    // arrives before we try to execute.
    if (dataHandles.length > 0 && !this._cachedInputs) {
      await this._waitForDataInputs(dataHandles);
    }

    for await (const item of this.inbox.iterInput("__control__")) {
      if (this._cancelSignal.aborted) break;
      const event = item as ControlEvent;
      if (event.event_type === "stop") {
        break;
      }
      if (event.event_type === "run") {
        this._currentControlProperties = event.properties;
        // Drain any buffered data inputs before processing (replay)
        this._cacheBufferedDataInputs();
        const inputs = this._cachedInputs ?? {};
        // Merge node properties as defaults (matching _executeWithInputs behavior)
        const baseProps = this.node.properties ?? {};
        const dynProps = this.node.dynamic_properties ?? {};
        const merged = this._applyDynamicSlots({
          ...baseProps,
          ...dynProps,
          ...this._appendStaticItems(inputs),
          ...this._currentControlProperties
        });
        let outputs: Record<string, unknown> | typeof SKIPPED;
        try {
          outputs = await this._invokeWithRecovery(merged, () =>
            this._executor.process(merged, this._executionContext)
          );
        } catch (error) {
          const missing = missingPackDetailsOf(error);
          if (!missing) {
            throw error;
          }
          this._emitNodeStatus("error", undefined, error instanceof Error ? error.message : String(error), { code: "missing_pack", missing_pack: missing });
          await this._sendOutputs(this.node.id, {}, {
            controlError: missing,
            skipInvocation: true,
            invocationLineage: this._currentInvocationLineage ?? EMPTY_LINEAGE
          });
          continue;
        }
        if (outputs === SKIPPED) continue;
        this._latestResult = outputs;
        await this._sendOutputs(this.node.id, outputs);
        // Site #2 (RFC §5): controlled-loop process() — one per "run" event.
        this._emitGenerationComplete(outputs);
      }
    }
  }

  /**
   * Wait until every data handle has at least one buffered value.
   * Drains items from the inbox as they arrive, caching them, until
   * all required handles are satisfied.
   */
  private async _waitForDataInputs(dataHandles: string[]): Promise<void> {
    const pending = new Set(dataHandles);

    // Check what's already buffered
    for (const handle of dataHandles) {
      if (this.inbox.hasBuffered(handle)) {
        pending.delete(handle);
      }
    }
    if (pending.size === 0) {
      this._cacheBufferedDataInputs();
      return;
    }

    // Drain items until every data handle has a value. A handle whose upstream
    // sources have all closed with nothing buffered can never be satisfied, so
    // drop it from `pending` and let the node's declared default apply —
    // mirroring how `_runCorrelatedImpl` treats a closed empty-scope handle.
    // Without this the wait blocks forever whenever an upstream completes
    // without emitting on a data handle (filter/conditional output), stranding
    // held control events and hanging any controller awaiting sendControlEvent.
    //
    // A close wakes the inbox's internal waiters but yields no envelope, so this
    // is a manual loop over `tryPopAnyWithEnvelope()` + `waitForActivity()`
    // rather than a for-await: the pruning below must re-run on a closure that
    // arrives while blocked.
    //
    // Control events that arrive first are held aside and re-queued after the
    // wait: prepending them back while still iterating would make the very next
    // pop return the same event again — an unbounded microtask spin that
    // starves the event loop and blocks the upstream data put() forever.
    const heldControlEvents: MessageEnvelope[] = [];
    for (;;) {
      for (const handle of [...pending]) {
        if (!this.inbox.isOpen(handle) && !this.inbox.hasBuffered(handle)) {
          pending.delete(handle);
        }
      }
      if (pending.size === 0) break;

      const popped = this.inbox.tryPopAnyWithEnvelope();
      if (popped) {
        const [handle, envelope] = popped;
        if (handle === "__control__") {
          heldControlEvents.push(envelope);
          continue;
        }
        if (!this._cachedInputs) this._cachedInputs = {};
        this._cachedInputs[handle] = envelope.data;
        pending.delete(handle);
        continue;
      }

      // Nothing left to pop. A closed inbox accepts no further writes, so the
      // still-pending handles can never be satisfied — stop waiting and let the
      // node's declared defaults apply, mirroring the iterators' `_closed`
      // check. Without this a cancelled run parks here forever: `closeAll()`
      // leaves `_openCounts` untouched, so the pruning above never fires.
      if (this.inbox.isClosed()) break;

      await this.inbox.waitForActivity();
    }
    // Re-queue held control events at the front, preserving arrival order,
    // so iterInput("__control__") consumes them next.
    for (let i = heldControlEvents.length - 1; i >= 0; i--) {
      this.inbox.prepend("__control__", heldControlEvents[i]);
    }
  }

  /**
   * Drain all buffered data (non-control) inputs and cache them.
   * Called before each controlled execution to pick up any data that
   * arrived while waiting for the next control event.
   */
  private _cacheBufferedDataInputs(): void {
    for (const handle of this.inbox.handles()) {
      if (handle === "__control__") continue;
      // Use the latest buffered value for each data handle. drainHandle()
      // (unlike popping the raw buffer) releases backpressure on producers
      // blocked in put() and keeps the arrival queue consistent.
      const drained = this.inbox.drainHandle(handle);
      if (drained.length === 0) continue;
      if (!this._cachedInputs) this._cachedInputs = {};
      this._cachedInputs[handle] = drained[drained.length - 1].data;
    }
  }

  // -----------------------------------------------------------------------
  // Status helpers
  // -----------------------------------------------------------------------

  private _emitNodeStatus(
    status: string,
    result?: Record<string, unknown>,
    error?: string,
    errorDetail?: NodeErrorDetail
  ): void {
    const head = {
      type: "node_update" as const,
      node_id: this.node.id,
      node_name: this.node.name ?? this.node.type,
      node_type: this.node.type,
      status,
      result: result ?? null,
      error: error ?? null
    };
    // `properties` echo the node's settings, which can be large (prompts,
    // code). The terminal update carries them, so progress updates leave them
    // out instead of repeating them on every frame.
    const progressOnly = status === "running" || status === "warning";
    const tail: Record<string, unknown> = {
      // This node's own charge. The context slot is shared by every actor.
      provider_cost: this._costSlot.cost
    };
    if (!progressOnly) {
      tail.properties = isObjectValue(this.node.properties)
        ? (this.node.properties as Record<string, unknown>)
        : null;
    }
    // Omitted (not null) when absent: every consumer treats a missing
    // detail as "no structured cause", and the reliability goldens pin
    // the node_update wire shape for ordinary runs.
    this._emitMessage(
      errorDetail
        ? { ...head, error_detail: errorDetail, ...tail }
        : { ...head, ...tail }
    );
  }

  /**
   * Emit a BARE `generation_complete` for one committed `process()` result
   * (RFC §4.2 / §5). Routes through the same `_emitMessage` path as
   * `node_update` (runner `_emit`), so it is NEVER edge-suppressed and is
   * retained for replay. The actor stamps NO `job_id` and NO `index` — both
   * are backfilled downstream by the relay (RFC Decision 8).
   *
   * Skips `nodetool.constant.*` / `nodetool.input.*` (the same set
   * `_emitNodeStatus`'s `skipResult` rule covers): those nodes have no
   * generation. List-valued results are carried as-is — no per-element
   * fan-out happens in the actor (RFC Decision 1).
   */
  private _emitGenerationComplete(
    outputs: Record<string, unknown>,
    inputs?: Record<string, unknown>
  ): void {
    if (
      this.node.type.startsWith("nodetool.constant.") ||
      this.node.type.startsWith("nodetool.input.")
    ) {
      return;
    }
    this._emitMessage({
      type: "generation_complete",
      node_id: this.node.id,
      node_name: this.node.name ?? this.node.type,
      node_type: this.node.type,
      outputs,
      // Resolved inputs (prompt, seed, model, …) ride along so the relay can
      // persist them into auto-saved asset metadata. Filtered to scalars plus
      // model references to keep the event small — binary refs and every other
      // nested object are dropped.
      properties: inputs ? scalarInputProperties(inputs) : null
      // NO job_id, NO index — the runner relay stamps them downstream.
    });
  }

  private _filterStreamingPartial(
    partial: Record<string, unknown>
  ) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(partial)) {
      if (value === null || value === undefined) continue;
      filtered[key] = value;
    }
    return filtered;
  }
}
