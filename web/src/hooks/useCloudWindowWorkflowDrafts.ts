/**
 * In the desktop app's cloud window, keeps every open workflow's unsent
 * edits in the local drafts store until its save lands (FR11). Does nothing
 * in any other window.
 *
 * When a workflow opens with a waiting draft from an earlier session, the
 * editor takes the draft up again and marks itself changed, so its own save
 * sends it on the latest revision: the draft wins, as in the native apps,
 * and the server keeps the revision it replaces as a version. A draft the
 * server refused (unsent) is left as it is and never overwritten.
 *
 * The workflow editor saves on command or on its autosave timer. In the
 * cloud window a workflow's waiting changes are sent through that autosave
 * once they are stored, paced by `CloudSendPacer`, so they reach the server
 * within seconds and again as soon as the computer is back online.
 */
import { useEffect } from "react";
import type { WorkflowOperation } from "@nodetool-ai/protocol";

import { CloudDraftMirror, type EditorSnapshot } from "../lib/cloud/CloudDraftMirror";
import { CloudSendPacer } from "../lib/cloud/CloudSendPacer";
import { registerCloudWindowFlush } from "../lib/cloud/cloudWindowClosing";
import { CLOUD_WINDOW } from "../lib/cloud/cloudWindow";
import { SAVER_TICK_MS, type CloudDocumentKey, type StoredDraft } from "../lib/cloud/CloudDocumentSaver";
import { desktopCloudLocalDraftsClient, LocalDraftStore, serverKeyOf } from "../lib/cloud/localDraftStore";
import { cloudSyncStatusKey, reportCloudSyncStatus } from "../stores/CloudSyncStatusStore";
import { reportDocumentConflicts } from "../stores/documentConflictReporter";
import { graphEdgeToReactFlowEdge } from "../stores/graphEdgeToReactFlowEdge";
import { graphNodeToReactFlowNode } from "../stores/graphNodeToReactFlowNode";
import type { NodeStore, NodeStoreState } from "../stores/NodeStore";
import { useSettingsStore } from "../stores/SettingsStore";
import type { WorkflowManagerStore } from "../stores/WorkflowManagerStore";
import type { Workflow } from "../stores/ApiTypes";
import { autosaveIfDirty } from "./useWorkflowAutosave";

interface SnapshotGenerationTracker {
  generation: number;
  editGeneration: number;
  liveEditGeneration: number;
  liveRevision: number | null;
  livePending: boolean;
  liveFailedCount: number;
  liveRecoveryError: string | null;
  livePendingCount: number;
  optimisticDoc: Workflow | null;
}

const snapshotGenerationTrackers = new WeakMap<
  NodeStore,
  SnapshotGenerationTracker
>();

/** True while the workflow holds local, pending live, or failed/recovery edits. */
export function hasUnsavedWorkflowChanges(nodeStore: NodeStore): boolean {
  const state = nodeStore.getState();
  const session = state.liveSession;
  const activeSession = session && !session.isDisposed() ? session : null;
  return Boolean(
    state.workflowIsDirty ||
      state.liveHasPendingMutations ||
      (state.liveFailedCount ?? 0) > 0 ||
      Boolean(state.liveRecoveryError) ||
      state.hasUnsavedChanges?.() ||
      activeSession?.hasPendingMutations() ||
      activeSession?.hasUnsavedChanges()
  );
}

function nextSnapshotGeneration(nodeStore: NodeStore): number {
  const state = nodeStore.getState();
  const session = state.liveSession;
  const activeSession = session && !session.isDisposed() ? session : null;
  const editGeneration = state.editGeneration;
  const liveEditGeneration = state.liveEditGeneration ?? 0;
  const liveRevision = state.liveRevision ?? null;
  const livePending = Boolean(
    state.liveHasPendingMutations || activeSession?.hasPendingMutations()
  );
  const liveFailedCount = state.liveFailedCount ?? 0;
  const liveRecoveryError = state.liveRecoveryError ?? null;
  const livePendingCount = activeSession?.getStateSnapshot()?.pendingCount ?? 0;
  const optimisticDoc = activeSession?.getOptimisticDoc() ?? null;

  const existing = snapshotGenerationTrackers.get(nodeStore);
  if (!existing) {
    const initialGeneration = editGeneration + liveEditGeneration;
    snapshotGenerationTrackers.set(nodeStore, {
      generation: initialGeneration,
      editGeneration,
      liveEditGeneration,
      liveRevision,
      livePending,
      liveFailedCount,
      liveRecoveryError,
      livePendingCount,
      optimisticDoc
    });
    return initialGeneration;
  }

  const changed =
    existing.editGeneration !== editGeneration ||
    existing.liveEditGeneration !== liveEditGeneration ||
    existing.liveRevision !== liveRevision ||
    existing.livePending !== livePending ||
    existing.liveFailedCount !== liveFailedCount ||
    existing.liveRecoveryError !== liveRecoveryError ||
    existing.livePendingCount !== livePendingCount ||
    existing.optimisticDoc !== optimisticDoc;

  if (changed) {
    existing.generation = Math.max(
      existing.generation + 1,
      editGeneration + liveEditGeneration
    );
    existing.editGeneration = editGeneration;
    existing.liveEditGeneration = liveEditGeneration;
    existing.liveRevision = liveRevision;
    existing.livePending = livePending;
    existing.liveFailedCount = liveFailedCount;
    existing.liveRecoveryError = liveRecoveryError;
    existing.livePendingCount = livePendingCount;
    existing.optimisticDoc = optimisticDoc;
  }
  return existing.generation;
}

/** The draft of a workflow: its graph and name, as the native saver reads it. */
export function workflowSnapshot(nodeStore: NodeStore): EditorSnapshot {
  const state = nodeStore.getState();
  const session = state.liveSession;
  const activeSession = session && !session.isDisposed() ? session : null;
  const updatedAt = state.workflow.updated_at ?? "";
  const revision =
    activeSession &&
    state.liveRevision !== null &&
    state.liveRevision !== undefined
      ? `${updatedAt}#rev:${state.liveRevision}`
      : updatedAt;

  return {
    dirty: hasUnsavedWorkflowChanges(nodeStore),
    revision,
    generation: nextSnapshotGeneration(nodeStore),
    document: () => {
      const current = nodeStore.getState();
      const currentSession = current.liveSession;
      const liveDoc =
        currentSession && !currentSession.isDisposed()
          ? currentSession.getOptimisticDoc()
          : null;
      const workflow = liveDoc ?? current.getWorkflow();
      return JSON.stringify({
        graph: workflow.graph ?? { nodes: [], edges: [] },
        name: workflow.name
      });
    }
  };
}

export interface WorkflowDraftRestoreBaseline {
  readonly editGeneration: number;
  readonly liveEditGeneration: number;
  readonly nodes: NodeStoreState["nodes"];
  readonly edges: NodeStoreState["edges"];
  readonly links: NodeStoreState["links"];
  readonly workflowUpdatedAt: string | undefined;
  readonly liveRevision: number | null;
}

/** Captures the store's graph and revision state before an async draft lookup. */
export function captureWorkflowRestoreBaseline(
  nodeStore: NodeStore
): WorkflowDraftRestoreBaseline {
  const state = nodeStore.getState();
  return {
    editGeneration: state.editGeneration,
    liveEditGeneration: state.liveEditGeneration ?? 0,
    nodes: state.nodes,
    edges: state.edges,
    links: state.links,
    workflowUpdatedAt: state.workflow.updated_at,
    liveRevision: state.liveRevision ?? null
  };
}

function parseRevisionToken(token: string | undefined): {
  readonly updatedAt: string;
  readonly liveRevision: number | null;
} | null {
  if (!token) {
    return null;
  }
  const marker = "#rev:";
  const markerIdx = token.indexOf(marker);
  if (markerIdx === -1) {
    return { updatedAt: token, liveRevision: null };
  }
  const updatedAt = token.slice(0, markerIdx);
  const revStr = token.slice(markerIdx + marker.length);
  const parsedRev = Number(revStr);
  if (!updatedAt || !Number.isInteger(parsedRev) || parsedRev < 0) {
    return null;
  }
  return { updatedAt, liveRevision: parsedRev };
}

/**
 * True only when the stored draft's recorded server base matches the loaded
 * workflow's revision baseline. Prevents stale drafts from silently replacing
 * newer server revisions that landed before draft lookup started.
 */
export function isWorkflowDraftBaseCompatible(
  stored: StoredDraft,
  baseline: WorkflowDraftRestoreBaseline
): boolean {
  const parsedBase = parseRevisionToken(stored.base?.updatedAt);
  if (!parsedBase || !baseline.workflowUpdatedAt) {
    return false;
  }
  if (parsedBase.updatedAt !== baseline.workflowUpdatedAt) {
    return false;
  }
  if (
    parsedBase.liveRevision !== null &&
    baseline.liveRevision !== parsedBase.liveRevision
  ) {
    return false;
  }
  return true;
}

/** True only when no local edits, pending live ops, or graph/revision changes occurred since `baseline`, and `stored` (if given) matches the loaded server base. */
export function canAutoRestoreWorkflowDraft(
  nodeStore: NodeStore,
  baseline: WorkflowDraftRestoreBaseline,
  stored?: StoredDraft
): boolean {
  const state = nodeStore.getState();
  if (hasUnsavedWorkflowChanges(nodeStore)) {
    return false;
  }
  if (stored && !isWorkflowDraftBaseCompatible(stored, baseline)) {
    return false;
  }
  return (
    state.editGeneration === baseline.editGeneration &&
    (state.liveEditGeneration ?? 0) === baseline.liveEditGeneration &&
    state.nodes === baseline.nodes &&
    state.edges === baseline.edges &&
    state.links === baseline.links &&
    state.workflow.updated_at === baseline.workflowUpdatedAt &&
    (state.liveRevision ?? null) === baseline.liveRevision
  );
}

interface ParsedWorkflowDraft {
  readonly graph: NonNullable<Workflow["graph"]>;
  readonly name?: string;
}

function parseWorkflowDraftPayload(draft: StoredDraft): ParsedWorkflowDraft | null {
  let parsed: {
    graph?: Workflow["graph"];
    name?: unknown;
    nodes?: unknown;
    edges?: unknown;
  };
  try {
    parsed = JSON.parse(draft.draft);
  } catch {
    return null;
  }
  // SAFETY: a draft is stored as `{ graph, name? }` or as the bare graph. The
  // array checks below reject any other shape before the graph is used.
  const graph = (parsed.graph ?? parsed) as Workflow["graph"];
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return null;
  }
  const result: ParsedWorkflowDraft =
    typeof parsed.name === "string" && parsed.name.length > 0
      ? { graph, name: parsed.name }
      : { graph };
  return result;
}

/**
 * Puts a stored draft's graph into the editor as unsaved edits. When an active
 * live session is attached, submits a revision-aware `replaceGraph` operation
 * (and metadata update if renamed) through the live session so manual Save and
 * cloud snapshots persist the recovered graph instead of the stale server graph.
 * False when the draft is not a workflow graph or the live session rejects it.
 */
export function resumeWorkflowDraft(nodeStore: NodeStore, draft: StoredDraft): boolean {
  const parsed = parseWorkflowDraftPayload(draft);
  if (!parsed) {
    return false;
  }
  const { graph, name } = parsed;
  const state = nodeStore.getState();
  const liveSession =
    state.liveSession && !state.liveSession.isDisposed()
      ? state.liveSession
      : null;

  if (liveSession) {
    const graphPayload: Extract<WorkflowOperation, { op: "replaceGraph" }>["graph"] = {
      nodes: graph.nodes as Extract<WorkflowOperation, { op: "replaceGraph" }>["graph"]["nodes"],
      edges: graph.edges as Extract<WorkflowOperation, { op: "replaceGraph" }>["graph"]["edges"]
    };
    if (graph.links) {
      graphPayload.links = graph.links;
    }
    const ops: WorkflowOperation[] = [
      {
        op: "replaceGraph",
        graph: graphPayload
      }
    ];
    if (name && name !== state.workflow.name) {
      ops.push({ op: "setWorkflowMeta", name });
    }
    const wasReady =
      typeof liveSession.isReady === "function" ? liveSession.isReady() : true;
    const result =
      ops.length === 1
        ? liveSession.applyOp(ops[0]!, { label: "Restore cloud draft" })
        : liveSession.applyBatch(ops, { label: "Restore cloud draft" });
    if (wasReady && result && !result.ok) {
      return false;
    }
    if (!wasReady) {
      const workflow: Workflow = { ...state.workflow, graph };
      if (name) {
        workflow.name = name;
      }
      state.applyExternalGraph(
        graph.nodes.map((node) => graphNodeToReactFlowNode(workflow, node)),
        graph.edges.map((edge) => graphEdgeToReactFlowEdge(edge)),
        undefined,
        graph.links ?? []
      );
    }
    return true;
  }

  const workflow: Workflow = { ...state.workflow, graph };
  if (name) {
    workflow.name = name;
  }
  state.applyExternalGraph(
    graph.nodes.map((node) => graphNodeToReactFlowNode(workflow, node)),
    graph.edges.map((edge) => graphEdgeToReactFlowEdge(edge)),
    undefined,
    graph.links ?? []
  );
  state.setWorkflowDirty(true);
  return true;
}

export type CloudWorkflowEntry =
  | { mirror: CloudDraftMirror; pacer: CloudSendPacer }
  | { mirror: null; pendingDraft?: StoredDraft };

/**
 * Loads any waiting cloud draft for an open workflow without clobbering edits
 * made while the lookup was in flight. Diverged drafts are retained for
 * explicit reconciliation instead of replacing the current graph automatically.
 */
export async function openWorkflowDraftEntry(
  id: string,
  nodeStore: NodeStore,
  manager: WorkflowManagerStore,
  store: LocalDraftStore,
  key: CloudDocumentKey,
  entries: Map<string, CloudWorkflowEntry>
): Promise<void> {
  const baseline = captureWorkflowRestoreBaseline(nodeStore);
  const loaded = await store.load(key);
  if (!loaded || manager.getState().nodeStores[id] !== nodeStore) {
    // The store did not answer, or the tab closed meanwhile. The next tick asks again.
    return;
  }
  const stored = loaded.draft;
  if (stored && stored.state === "unsent") {
    entries.set(id, { mirror: null });
    return;
  }
  const parsedDraft = stored ? parseWorkflowDraftPayload(stored) : null;
  if (stored && parsedDraft) {
    const offerDraftConflict = (): void => {
      entries.set(id, { mirror: null, pendingDraft: stored });
      reportDocumentConflicts(
        `workflow:${id}`,
        [
          {
            unit: {
              kind: "document",
              id: `cloud-draft:${stored.draftId}`,
              label: "Recovered cloud draft"
            },
            external: parsedDraft.graph,
            reason: "replaced"
          }
        ],
        {
          onAccept: () => {
            if (manager.getState().nodeStores[id] !== nodeStore) {
              return;
            }
            if (!resumeWorkflowDraft(nodeStore, stored)) {
              return;
            }
            entries.set(id, {
              mirror: new CloudDraftMirror(store, key, {
                draftId: stored.draftId,
                base: stored.base
              }),
              pacer: new CloudSendPacer()
            });
          },
          onDiscard: () => {
            if (manager.getState().nodeStores[id] !== nodeStore) {
              return;
            }
            entries.set(id, {
              mirror: new CloudDraftMirror(store, key, {
                draftId: stored.draftId,
                base: stored.base
              }),
              pacer: new CloudSendPacer()
            });
          }
        }
      );
    };
    if (!canAutoRestoreWorkflowDraft(nodeStore, baseline, stored)) {
      offerDraftConflict();
      return;
    }
    if (!resumeWorkflowDraft(nodeStore, stored)) {
      offerDraftConflict();
      return;
    }
    entries.set(id, {
      mirror: new CloudDraftMirror(store, key, {
        draftId: stored.draftId,
        base: stored.base
      }),
      pacer: new CloudSendPacer()
    });
    return;
  }
  entries.set(id, {
    mirror: new CloudDraftMirror(store, key, null),
    pacer: new CloudSendPacer()
  });
}

/**
 * Flush one workflow before closing the cloud window: await pending live
 * session mutations first, and persist a recoverable local snapshot when live
 * acknowledgment fails or fallback edits remain dirty.
 */
export async function flushCloudWindowWorkflow(
  nodeStore: NodeStore,
  mirror: CloudDraftMirror | null | undefined
): Promise<boolean> {
  const state = nodeStore.getState();
  const session = state.liveSession;
  const activeLive = session && !session.isDisposed() ? session : null;
  let liveFlushFailed = false;
  if (
    activeLive &&
    (state.liveHasPendingMutations ||
      activeLive.hasPendingMutations() ||
      activeLive.hasUnsavedChanges())
  ) {
    try {
      await activeLive.flush();
    } catch {
      liveFlushFailed = true;
    }
  }
  const snapshot = workflowSnapshot(nodeStore);
  const effectiveSnapshot = liveFlushFailed
    ? { ...snapshot, dirty: true }
    : snapshot;
  return mirror
    ? mirror.flush(effectiveSnapshot)
    : !effectiveSnapshot.dirty;
}

/** Sends the workflow's waiting changes when its pacer says a save is due. */
export function sendWhenDue(
  nodeStore: NodeStore,
  manager: WorkflowManagerStore,
  mirror: CloudDraftMirror,
  pacer: CloudSendPacer,
  nowMs: number,
  online: boolean
): Promise<void> | null {
  const state = nodeStore.getState();
  const hasActiveLive = Boolean(
    state.liveSession && !state.liveSession.isDisposed()
  );
  // Keep live recovery drafts separate from whole-graph autosave.
  if (hasActiveLive && !state.workflowIsDirty) {
    return null;
  }
  if (!pacer.due(nowMs, mirror.status(workflowSnapshot(nodeStore)) === "stored", online)) {
    return null;
  }
  pacer.started();
  const maxVersions = useSettingsStore.getState().settings.autosave?.maxVersionsPerWorkflow ?? 50;
  return autosaveIfDirty(nodeStore, manager, maxVersions)
    .catch(() => undefined)
    .finally(() => {
      pacer.finished(Date.now(), hasUnsavedWorkflowChanges(nodeStore));
    });
}

export const useCloudWindowWorkflowDrafts = (manager: WorkflowManagerStore): void => {
  useEffect(() => {
    const client = desktopCloudLocalDraftsClient();
    if (!CLOUD_WINDOW) {
      return;
    }
    if (!client) {
      return registerCloudWindowFlush(async () => {
        const results = await Promise.allSettled(
          Object.values(manager.getState().nodeStores).map((nodeStore) =>
            flushCloudWindowWorkflow(nodeStore, null)
          )
        );
        return results.every((result) => result.status === "fulfilled" && result.value);
      });
    }
    const origin = CLOUD_WINDOW;
    const store = new LocalDraftStore(client);
    const entries = new Map<string, CloudWorkflowEntry>();
    const loading = new Set<string>();
    let serverKey: string | null = null;
    void serverKeyOf(origin.server).then((key) => {
      serverKey = key;
    });

    const open = async (id: string, nodeStore: NodeStore, key: CloudDocumentKey): Promise<void> => {
      try {
        await openWorkflowDraftEntry(id, nodeStore, manager, store, key, entries);
      } finally {
        loading.delete(id);
      }
    };

    const tick = (): void => {
      if (!serverKey) {
        return;
      }
      const now = Date.now();
      const nodeStores = manager.getState().nodeStores;
      for (const [id, nodeStore] of Object.entries(nodeStores)) {
        const entry = entries.get(id);
        if (!entry) {
          if (!loading.has(id) && nodeStore.getState().workflow.updated_at) {
            loading.add(id);
            void open(id, nodeStore, { serverKey, accountId: origin.account, kind: "workflow", documentId: id });
          }
          continue;
        }
        if (entry.mirror) {
          const { mirror, pacer } = entry;
          void mirror.update(workflowSnapshot(nodeStore), now).then(() => {
            if (entries.get(id)?.mirror === mirror) {
              reportCloudSyncStatus(cloudSyncStatusKey("workflow", id), mirror.status(workflowSnapshot(nodeStore)));
              void sendWhenDue(nodeStore, manager, mirror, pacer, Date.now(), navigator.onLine);
            }
          });
        }
      }
      for (const id of [...entries.keys()]) {
        if (!nodeStores[id]) {
          // The tab closed. A draft that stays is taken up when the workflow opens again.
          entries.delete(id);
          reportCloudSyncStatus(cloudSyncStatusKey("workflow", id), null);
        }
      }
    };
    const reconnected = (): void => {
      for (const entry of entries.values()) {
        if (entry.mirror) {
          entry.pacer.reconnected();
        }
      }
      tick();
    };
    const timer = window.setInterval(tick, SAVER_TICK_MS);
    const unsubscribe = manager.subscribe(tick);
    window.addEventListener("online", reconnected);
    const unregister = registerCloudWindowFlush(async () => {
      const nodeStores = manager.getState().nodeStores;
      const results = await Promise.allSettled(
        Object.entries(nodeStores).map(async ([id, nodeStore]) =>
          flushCloudWindowWorkflow(nodeStore, entries.get(id)?.mirror)
        )
      );
      return results.every((result) => result.status === "fulfilled" && result.value);
    });
    return () => {
      unregister();
      window.clearInterval(timer);
      unsubscribe();
      window.removeEventListener("online", reconnected);
      for (const id of entries.keys()) {
        reportCloudSyncStatus(cloudSyncStatusKey("workflow", id), null);
      }
      entries.clear();
    };
  }, [manager]);
};
