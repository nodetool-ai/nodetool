/**
 * The app instance state and its reducer.
 *
 * One state object backs one open app. It is split into four namespaces
 * instead of a single flat value bag, so a widget-local value can never
 * collide with a workflow output and an output of one operation can never
 * collide with the same node in another. Invocations are tracked separately
 * and every streamed value carries the invocation that produced it — that is
 * what keeps a second tab, an overlapping run, or a graph-editor run from
 * contaminating what the app shows. Outputs and variables follow the same
 * ownership rule: the newest run that writes a slot owns it, and a chunk from
 * a run that a newer one superseded is dropped instead of folded in.
 *
 * Every function here is pure. The React store, the CLI harness, and the eval
 * suites all drive the same reducer.
 *
 * Beside the four value namespaces the state carries what a run reports about
 * itself: invocation status/progress/error, and `activity` — the latest
 * human-readable label a streaming agent emitted (the tool it is calling, the
 * planning phase it is in, the task step it is on). Without it an app over an
 * agent workflow shows a spinner and nothing else. `transcripts` keeps the
 * whole account: the text the agent wrote and every tool call it made, in
 * order, so a widget can show the work rather than its latest step.
 */

import { getOwn, hasOwn, isString, setOwn } from "./predicates.js";

export type InvocationStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface InvocationState {
  /** Equals the run's `job_id`. */
  id: string;
  operationId: string;
  status: InvocationStatus;
  progress?: number;
  error?: string;
  startedAt: number;
  /** Output-mapped variables that this run is responsible for producing. */
  variableKeys?: ReadonlyArray<string>;
}

/** How far one tool call of an agent has got. */
export type ActivityToolStatus = "running" | "done" | "error";

/** One entry of an agent's account of a run. `source` names the agent loop. */
/** One graph node's state within a run. */
export interface NodeRunState {
  status: string;
  error?: string;
  /** 0 to 1 while the node reports progress. */
  progress?: number;
}

export type ActivityEntry =
  | { kind: "text"; text: string; source?: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      label: string;
      status: ActivityToolStatus;
      args?: Record<string, unknown>;
      result?: string;
      source?: string;
    };

/**
 * The most entries one run keeps. A long agent run drops its oldest entries
 * rather than growing the state without bound.
 */
export const MAX_TRANSCRIPT_ENTRIES = 200;

export interface InputSlot {
  value: unknown;
  /** True once a widget (rather than a seed or a default) wrote the value. */
  dirty: boolean;
  revision: number;
}

export type OutputStatus = "empty" | "pending" | "streaming" | "done";

export interface OutputSlot {
  value: unknown;
  invocationId: string | null;
  status: OutputStatus;
  revision: number;
}

export interface AppInstanceState {
  /** Keyed `opId:nodeId` (and `opId:nodeId#prop` for node-property bindings). */
  inputs: Record<string, InputSlot>;
  /** Keyed `opId:nodeId`. */
  outputs: Record<string, OutputSlot>;
  /** Keyed by variable id. */
  variables: Record<string, unknown>;
  /** Keyed `componentId:prop`. Widget-local, never persisted. */
  view: Record<string, unknown>;
  /** Keyed by invocation id (== job id). */
  invocations: Record<string, InvocationState>;
  /** Most recent invocation per operation id. */
  activeInvocation: Record<string, string>;
  /** Client reservations promoted to provider job ids. */
  invocationAliases: Record<string, string>;
  /** Keyed by invocation id: the latest activity label the run reported. */
  activity: Record<string, string>;
  /** Keyed by invocation id: the agent text and tool calls the run reported. */
  transcripts: Record<string, ReadonlyArray<ActivityEntry>>;
  /** Keyed by invocation id, then node id: what each graph node last reported. */
  nodeRuns: Record<string, Record<string, NodeRunState>>;
  /**
   * Keyed by variable id: the invocation whose stream last appended to it —
   * the variable's current owner. A later run starts a fresh value instead of
   * appending to the previous run's; an earlier one is superseded and dropped.
   */
  variableWriters: Record<string, string>;
}

export const createInstanceState = (): AppInstanceState => ({
  inputs: {},
  outputs: {},
  variables: {},
  view: {},
  invocations: {},
  activeInvocation: {},
  invocationAliases: {},
  activity: {},
  transcripts: {},
  nodeRuns: {},
  variableWriters: {}
});

/** How a streamed value combines with what the slot already holds. */
export type Disposition = "append" | "replace";

export type AppStateEvent =
  /** Seed values that have not been set yet (defaults); never clobbers. */
  | { type: "seedInputs"; values: Record<string, unknown> }
  /**
   * Seed declared variable defaults (or a restored user-scoped value) into any
   * variable that has none yet; never clobbers, same as `seedInputs`.
   */
  | { type: "seedVariables"; values: Record<string, unknown> }
  | { type: "setInput"; key: string; value: unknown; dirty?: boolean }
  | {
      type: "setVariable";
      variableId: string;
      value: unknown;
      /**
       * "append" accumulates the way an output slot does, so a streamed output
       * mapped to a variable builds up instead of flickering one chunk at a
       * time. Defaults to "replace" — a widget writing a variable overwrites.
       */
      disposition?: Disposition;
      /**
       * The run doing the appending: a newer run restarts the accumulation, a
       * superseded one is dropped. Absent for widget writes.
       */
      invocationId?: string;
    }
  | { type: "toggleVariable"; variableId: string }
  | { type: "setView"; key: string; value: unknown }
  /** Validate → snapshot → create invocation → mark outputs pending, atomically. */
  | {
      type: "runStarted";
      invocation: InvocationState;
      outputKeys: ReadonlyArray<string>;
      variableKeys?: ReadonlyArray<string>;
      /**
       * A run queued behind a live one: registered so it reads as running,
       * but it leaves the operation's slots to its predecessor. A second
       * `runStarted` for the same invocation, once the predecessor settles,
       * claims them.
       */
      queued?: boolean;
    }
  | {
      type: "invocationAlias";
      aliasId: string;
      invocationId: string;
    }
  | {
      type: "invocationStatus";
      invocationId: string;
      status: InvocationStatus;
      error?: string;
    }
  | { type: "invocationProgress"; invocationId: string; progress?: number }
  /** A node reported an error; the run may still be in flight. */
  | { type: "invocationError"; invocationId: string; error: string }
  /** The run reported what it is doing right now (tool, phase, step). */
  | { type: "invocationActivity"; invocationId: string; label: string }
  /**
   * The run reported agent text or a tool call. Text continues the entry
   * before it when both come from one source; a tool entry with a known id
   * updates that call.
   */
  | { type: "invocationTranscript"; invocationId: string; entry: ActivityEntry }
  /** A graph node reported a status, an error, or progress. */
  | {
      type: "invocationNode";
      invocationId: string;
      nodeId: string;
      status?: string;
      error?: string;
      progress?: number;
    }
  | {
      type: "outputValue";
      key: string;
      invocationId: string;
      value: unknown;
      disposition: Disposition;
      done?: boolean;
    }
  | { type: "reset" };

const asString = (value: unknown): string =>
  isString(value) ? value : value == null ? "" : String(value);

/**
 * Append semantics, matching the protocol: streamed text concatenates (one
 * streamed string must render as one Markdown block, not N), while structured
 * items collect into a list — one entry per emitted item.
 */
// HOLDOUT (anti-slop/no-unknown-returns): app state holds workflow values —
// whatever a node emitted — and this fold answers in the same open domain.
export const appendValue = (previous: unknown, next: unknown) => {
  if (isString(next)) return asString(previous) + next;
  if (previous === undefined) return next;
  if (Array.isArray(previous)) return [...previous, next];
  return [previous, next];
};

/** Resolve client reservation aliases to their canonical invocation id. */
const resolveInvocationId = (
  state: AppInstanceState,
  invocationId: string
): string => {
  let current = invocationId;
  const visited = new Set<string>();
  while (hasOwn(state.invocationAliases, current) && !visited.has(current)) {
    visited.add(current);
    const next = getOwn(state.invocationAliases, current);
    if (!next) break;
    current = next;
  }
  return current;
};

/** Resolve an operation's active invocation id through any reservation alias. */
const activeInvocationId = (
  state: AppInstanceState,
  operationId: string
): string | undefined => {
  const id = getOwn(state.activeInvocation, operationId);
  return id === undefined ? undefined : resolveInvocationId(state, id);
};

/**
 * Whether `candidate` has been superseded by `incumbent`, the run that
 * currently owns a slot. Decidable only when this instance knows both runs;
 * an unknown run has no start time to order by and is not treated as stale.
 */
const isSupersededBy = (
  state: AppInstanceState,
  candidateId: string,
  incumbentId: string | undefined
): boolean => {
  if (incumbentId === undefined) return false;
  const resolvedCandidate = resolveInvocationId(state, candidateId);
  const resolvedIncumbent = resolveInvocationId(state, incumbentId);
  if (resolvedIncumbent === resolvedCandidate) return false;
  const candidate = getOwn(state.invocations, resolvedCandidate);
  const incumbent = getOwn(state.invocations, resolvedIncumbent);
  if (!candidate || !incumbent) return false;
  return candidate.startedAt < incumbent.startedAt;
};

/** Fold one entry into a transcript. */
const appendTranscript = (
  entries: ReadonlyArray<ActivityEntry>,
  entry: ActivityEntry
): ReadonlyArray<ActivityEntry> => {
  const last = entries[entries.length - 1];
  if (entry.kind === "text") {
    if (last?.kind === "text" && last.source === entry.source) {
      return [...entries.slice(0, -1), { ...last, text: last.text + entry.text }];
    }
  } else {
    const index = entries.findIndex(
      (candidate) => candidate.kind === "tool" && candidate.id === entry.id
    );
    if (index >= 0) {
      // A result settles the call it answers: the call keeps its label and
      // arguments, and takes the status and result.
      const previous = entries[index];
      const next =
        previous.kind === "tool"
          ? {
              ...previous,
              status: entry.status,
              ...(entry.result !== undefined && { result: entry.result })
            }
          : entry;
      return [...entries.slice(0, index), next, ...entries.slice(index + 1)];
    }
  }
  return [...entries, entry].slice(-MAX_TRANSCRIPT_ENTRIES);
};

export const applyEvent = (
  state: AppInstanceState,
  event: AppStateEvent
): AppInstanceState => {
  switch (event.type) {
    case "seedInputs": {
      let changed = false;
      const inputs = { ...state.inputs };
      for (const [key, value] of Object.entries(event.values)) {
        if (value === undefined || getOwn(inputs, key) !== undefined) continue;
        setOwn(inputs, key, { value, dirty: false, revision: 0 });
        changed = true;
      }
      return changed ? { ...state, inputs } : state;
    }

    case "seedVariables": {
      let changed = false;
      const variables = { ...state.variables };
      for (const [id, value] of Object.entries(event.values)) {
        if (value === undefined || getOwn(variables, id) !== undefined) continue;
        setOwn(variables, id, value);
        changed = true;
      }
      return changed ? { ...state, variables } : state;
    }

    case "setInput": {
      const previous = getOwn(state.inputs, event.key);
      return {
        ...state,
        inputs: {
          ...state.inputs,
          [event.key]: {
            value: event.value,
            dirty: event.dirty ?? true,
            revision: (previous?.revision ?? 0) + 1
          }
        }
      };
    }

    case "setVariable": {
      const canonicalId =
        event.invocationId === undefined
          ? undefined
          : resolveInvocationId(state, event.invocationId);
      const rawWriter = getOwn(state.variableWriters, event.variableId);
      const writer =
        rawWriter === undefined ? undefined : resolveInvocationId(state, rawWriter);
      // Execution-originated writes use the same ownership rule for both
      // dispositions. A late replacement must not bypass the guard that
      // protects streamed appends from a superseded invocation.
      if (canonicalId !== undefined) {
        const operationId = getOwn(state.invocations, canonicalId)?.operationId;
        const active =
          operationId === undefined
            ? undefined
            : activeInvocationId(state, operationId);
        if (
          isSupersededBy(state, canonicalId, writer) ||
          isSupersededBy(state, canonicalId, active)
        ) {
          return state;
        }
      }

      if (event.disposition !== "append") {
        const { [event.variableId]: _dropped, ...variableWriters } =
          state.variableWriters;
        return {
          ...state,
          variables: { ...state.variables, [event.variableId]: event.value },
          variableWriters:
            canonicalId === undefined
              ? variableWriters
              : { ...variableWriters, [event.variableId]: canonicalId }
        };
      }
      // Run identity, the rule the `outputValue` case applies to output slots:
      // the newest run that writes a variable owns it. A chunk from a run that
      // a newer one superseded — either the writer that took the variable over
      // or a newer invocation of the chunk's own operation, which is what a
      // "replace" policy produces — is dropped, so a cancelled run's tail
      // cannot overwrite the live run's value. Ordering is by `startedAt`, the
      // only ordering the reducer has; when either run is unknown to this
      // instance there is nothing to compare and the write counts as a new run
      // starting a fresh value.
      const sameRun = canonicalId !== undefined && writer === canonicalId;
      const previous = sameRun ? getOwn(state.variables, event.variableId) : undefined;
      return {
        ...state,
        variables: {
          ...state.variables,
          [event.variableId]: appendValue(previous, event.value)
        },
        variableWriters:
          canonicalId === undefined
            ? state.variableWriters
            : {
                ...state.variableWriters,
                [event.variableId]: canonicalId
              }
      };
    }

    case "toggleVariable":
      return {
        ...state,
        variables: {
          ...state.variables,
          [event.variableId]: !getOwn(state.variables, event.variableId)
        }
      };

    case "setView":
      return { ...state, view: { ...state.view, [event.key]: event.value } };

    case "runStarted": {
      if (event.queued) {
        return {
          ...state,
          invocations: {
            ...state.invocations,
            [event.invocation.id]: event.invocation
          }
        };
      }
      const outputs = { ...state.outputs };
      const variables = { ...state.variables };
      const variableWriters = { ...state.variableWriters };
      for (const key of event.outputKeys) {
        setOwn(outputs, key, {
          value: undefined,
          invocationId: event.invocation.id,
          status: "pending",
          revision: (getOwn(state.outputs, key)?.revision ?? 0) + 1
        });
      }
      for (const key of event.variableKeys ?? []) {
        if (hasOwn(variables, key)) delete variables[key];
        if (hasOwn(variableWriters, key)) delete variableWriters[key];
      }
      const invocation = event.variableKeys
        ? { ...event.invocation, variableKeys: event.variableKeys }
        : event.invocation;
      return {
        ...state,
        outputs,
        variables,
        variableWriters,
        invocations: {
          ...state.invocations,
          [invocation.id]: invocation
        },
        activeInvocation: {
          ...state.activeInvocation,
          [invocation.operationId]: invocation.id
        }
      };
    }

    case "invocationAlias": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      if (
        event.aliasId === canonicalId ||
        !hasOwn(state.invocations, event.aliasId) ||
        !hasOwn(state.invocations, canonicalId)
      ) {
        return state;
      }
      const outputs = Object.fromEntries(
        Object.entries(state.outputs).map(([key, slot]) =>
          slot.invocationId === event.aliasId
            ? [key, { ...slot, invocationId: canonicalId }]
            : [key, slot]
        )
      );
      const variableWriters = Object.fromEntries(
        Object.entries(state.variableWriters).map(([key, writer]) =>
          writer === event.aliasId ? [key, canonicalId] : [key, writer]
        )
      );
      const activeInvocation = Object.fromEntries(
        Object.entries(state.activeInvocation).map(([opId, activeId]) =>
          activeId === event.aliasId ? [opId, canonicalId] : [opId, activeId]
        )
      );
      const invocationAliases = Object.fromEntries(
        Object.entries(state.invocationAliases).map(([id, target]) =>
          target === event.aliasId ? [id, canonicalId] : [id, target]
        )
      );
      setOwn(invocationAliases, event.aliasId, canonicalId);
      const aliasInvocation = getOwn(state.invocations, event.aliasId);
      const targetInvocation = getOwn(state.invocations, canonicalId);
      const invocations =
        aliasInvocation?.variableKeys &&
        !targetInvocation?.variableKeys &&
        targetInvocation
          ? {
              ...state.invocations,
              [canonicalId]: {
                ...targetInvocation,
                variableKeys: aliasInvocation.variableKeys
              }
            }
          : state.invocations;
      const aliasActivity = getOwn(state.activity, event.aliasId);
      const activity =
        aliasActivity !== undefined && !hasOwn(state.activity, canonicalId)
          ? { ...state.activity, [canonicalId]: aliasActivity }
          : state.activity;
      const aliasTranscript = getOwn(state.transcripts, event.aliasId);
      const transcripts =
        aliasTranscript !== undefined && !hasOwn(state.transcripts, canonicalId)
          ? { ...state.transcripts, [canonicalId]: aliasTranscript }
          : state.transcripts;
      const aliasNodeRuns = getOwn(state.nodeRuns, event.aliasId);
      const nodeRuns =
        aliasNodeRuns !== undefined && !hasOwn(state.nodeRuns, canonicalId)
          ? { ...state.nodeRuns, [canonicalId]: aliasNodeRuns }
          : state.nodeRuns;
      return {
        ...state,
        outputs,
        variableWriters,
        activeInvocation,
        invocationAliases,
        invocations,
        activity,
        transcripts,
        nodeRuns
      };
    }

    case "invocationStatus": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      const invocation = getOwn(state.invocations, canonicalId);
      if (!invocation) return state;
      const nextInvocation = {
        ...invocation,
        status: event.status,
        error: event.error ?? invocation.error,
        // A settled run has no progress left to report.
        progress:
          event.status === "pending" || event.status === "running"
            ? invocation.progress
            : undefined
      };
      const variables = { ...state.variables };
      const variableWriters = { ...state.variableWriters };
      const aliasIds = Object.keys(state.invocationAliases).filter(
        (id) => resolveInvocationId(state, id) === canonicalId
      );
      if (event.status === "failed" || event.status === "cancelled") {
        const variableKeys = new Set<string>(invocation.variableKeys ?? []);
        for (const aliasId of aliasIds) {
          for (const key of getOwn(state.invocations, aliasId)?.variableKeys ?? []) {
            variableKeys.add(key);
          }
        }
        for (const key of variableKeys) {
          const writer = getOwn(variableWriters, key);
          if (
            writer === undefined ||
            resolveInvocationId(state, writer) !== canonicalId
          ) {
            continue;
          }
          delete variables[key];
          delete variableWriters[key];
        }
      }
      const aliases = Object.fromEntries(
        aliasIds.map((id) => [id, nextInvocation])
      );
      return {
        ...state,
        variables,
        variableWriters,
        invocations: {
          ...state.invocations,
          [canonicalId]: nextInvocation,
          ...aliases
        }
      };
    }

    case "invocationProgress": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      const invocation = getOwn(state.invocations, canonicalId);
      if (!invocation) return state;
      const nextInvocation = { ...invocation, progress: event.progress };
      const aliases = Object.fromEntries(
        Object.keys(state.invocationAliases)
          .filter((id) => resolveInvocationId(state, id) === canonicalId)
          .map((id) => [id, nextInvocation])
      );
      return {
        ...state,
        invocations: {
          ...state.invocations,
          [canonicalId]: nextInvocation,
          ...aliases
        }
      };
    }

    case "invocationError": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      const invocation = getOwn(state.invocations, canonicalId);
      if (!invocation) return state;
      const nextInvocation = { ...invocation, error: event.error };
      const aliases = Object.fromEntries(
        Object.keys(state.invocationAliases)
          .filter((id) => resolveInvocationId(state, id) === canonicalId)
          .map((id) => [id, nextInvocation])
      );
      return {
        ...state,
        invocations: {
          ...state.invocations,
          [canonicalId]: nextInvocation,
          ...aliases
        }
      };
    }

    case "invocationActivity": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      if (!hasOwn(state.invocations, canonicalId)) return state;
      if (getOwn(state.activity, canonicalId) === event.label) return state;
      return {
        ...state,
        activity: { ...state.activity, [canonicalId]: event.label }
      };
    }

    case "invocationNode": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      if (!hasOwn(state.invocations, canonicalId)) return state;
      const nodes = getOwn(state.nodeRuns, canonicalId) ?? {};
      const previous = getOwn(nodes, event.nodeId);
      // A new status ends the progress of the status before it.
      const progress =
        event.progress ??
        (event.status && event.status !== previous?.status
          ? undefined
          : previous?.progress);
      const run: NodeRunState = {
        status: event.status ?? previous?.status ?? "running"
      };
      const error = event.error ?? previous?.error;
      if (error) run.error = error;
      if (progress !== undefined) run.progress = progress;
      return {
        ...state,
        nodeRuns: {
          ...state.nodeRuns,
          [canonicalId]: { ...nodes, [event.nodeId]: run }
        }
      };
    }

    case "invocationTranscript": {
      const canonicalId = resolveInvocationId(state, event.invocationId);
      if (!hasOwn(state.invocations, canonicalId)) return state;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [canonicalId]: appendTranscript(
            getOwn(state.transcripts, canonicalId) ?? [],
            event.entry
          )
        }
      };
    }

    case "outputValue": {
      // Run identity is the whole point: a message from an invocation this
      // instance did not start, or from one superseded by a newer run on the
      // same slot, is dropped rather than folded in.
      const canonicalId = resolveInvocationId(state, event.invocationId);
      if (!hasOwn(state.invocations, canonicalId)) return state;
      const slot = getOwn(state.outputs, event.key);
      const slotOwner = slot?.invocationId
        ? resolveInvocationId(state, slot.invocationId)
        : null;
      if (slotOwner && slotOwner !== canonicalId) {
        return state;
      }
      const previous =
        slot && slotOwner === canonicalId ? slot.value : undefined;
      return {
        ...state,
        outputs: {
          ...state.outputs,
          [event.key]: {
            value:
              event.disposition === "replace"
                ? event.value
                : appendValue(previous, event.value),
            invocationId: canonicalId,
            status: event.done ? "done" : "streaming",
            revision: (slot?.revision ?? 0) + 1
          }
        }
      };
    }

    case "reset":
      return createInstanceState();
  }
};

export const applyEvents = (
  state: AppInstanceState,
  events: ReadonlyArray<AppStateEvent>
): AppInstanceState => events.reduce(applyEvent, state);

/** Live invocations of an operation, newest first. */
export const invocationsOf = (
  state: AppInstanceState,
  operationId: string
): InvocationState[] =>
  Object.entries(state.invocations)
    .filter(
      ([id, invocation]) =>
        invocation.operationId === operationId &&
        !Object.prototype.hasOwnProperty.call(state.invocationAliases, id)
    )
    .map(([, invocation]) => invocation)
    .sort((a, b) => b.startedAt - a.startedAt);

export const isLiveInvocation = (invocation: InvocationState): boolean =>
  invocation.status === "pending" || invocation.status === "running";

/** Invocations of an operation that have not settled yet, newest first. */
export const liveInvocations = (
  state: AppInstanceState,
  operationId: string
): InvocationState[] => invocationsOf(state, operationId).filter(isLiveInvocation);

export const isOperationRunning = (
  state: AppInstanceState,
  operationId: string
): boolean => liveInvocations(state, operationId).length > 0;

/** Aggregate progress of the operation's active invocation, if any. */
export const operationProgress = (
  state: AppInstanceState,
  operationId: string
): number | undefined => {
  const id = activeInvocationId(state, operationId);
  return id ? getOwn(state.invocations, id)?.progress : undefined;
};

export const operationError = (
  state: AppInstanceState,
  operationId: string
): string | undefined => {
  const id = activeInvocationId(state, operationId);
  return id ? getOwn(state.invocations, id)?.error : undefined;
};

/** One shared empty transcript, so a store selector reads a stable value. */
const NO_TRANSCRIPT: ReadonlyArray<ActivityEntry> = [];

/** The agent text and tool calls of the operation's active invocation. */
const NO_NODE_RUNS: Record<string, NodeRunState> = {};

/** What each graph node of the operation's active invocation last reported. */
export const operationNodeRuns = (
  state: AppInstanceState,
  operationId: string
): Record<string, NodeRunState> => {
  const id = activeInvocationId(state, operationId);
  return (id ? getOwn(state.nodeRuns, id) : undefined) ?? NO_NODE_RUNS;
};

export const operationTranscript = (
  state: AppInstanceState,
  operationId: string
): ReadonlyArray<ActivityEntry> => {
  const id = activeInvocationId(state, operationId);
  return (id ? getOwn(state.transcripts, id) : undefined) ?? NO_TRANSCRIPT;
};

/** What the operation's active invocation last reported it was doing. */
export const operationActivity = (
  state: AppInstanceState,
  operationId: string
): string | undefined => {
  const id = activeInvocationId(state, operationId);
  return id ? getOwn(state.activity, id) : undefined;
};
