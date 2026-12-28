import { act, renderHook } from "@testing-library/react";

import { useSettingsStore } from "../../stores/SettingsStore";
import type { NodeStore } from "../../stores/NodeStore";
import type { WorkflowManagerStore } from "../../stores/WorkflowManagerStore";
import { triggerAutosaveForWorkflow } from "../useAutosave";
import { autosaveIfDirty, useWorkflowAutosave } from "../useWorkflowAutosave";

jest.mock("../useAutosave");

interface FakeNodeState {
  workflowIsDirty: boolean;
  nodes: unknown[];
  edges: unknown[];
  workflow: { id: string; updated_at: string };
  getWorkflow: () => {
    id: string;
    updated_at: string;
    graph: { nodes: unknown[]; edges: unknown[] };
  };
  setWorkflowDirty: jest.Mock;
  setWorkflowUpdatedAt: jest.Mock;
}

const makeNodeStore = (dirty: boolean) => {
  const state: FakeNodeState = {
    workflowIsDirty: dirty,
    nodes: [{ id: "n1" }],
    edges: [],
    workflow: { id: "wf-1", updated_at: "2026-10-06T10:00:00Z" },
    getWorkflow: () => ({
      ...state.workflow,
      graph: { nodes: state.nodes, edges: state.edges }
    }),
    setWorkflowDirty: jest.fn(),
    setWorkflowUpdatedAt: jest.fn()
  };
  return { state, store: { getState: () => state } as unknown as NodeStore };
};

const makeManager = (
  overrides: { unsaved?: boolean; saving?: boolean } = {}
): WorkflowManagerStore =>
  ({
    getState: () => ({
      unsavedWorkflowIds: overrides.unsaved ? { "wf-1": true } : {},
      isSavingWorkflow: () => overrides.saving ?? false,
      queueWorkflowSave: async (
        _id: string,
        task: () => Promise<string | undefined>
      ) => {
        await task();
      }
    })
  }) as unknown as WorkflowManagerStore;

let mockNodeStore: NodeStore;
let mockManager: WorkflowManagerStore;
jest.mock("../../contexts/NodeContext", () => ({
  useNodeStoreRef: () => mockNodeStore
}));
jest.mock("../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManagerStore: () => mockManager
}));

const autosaveMock = jest.mocked(triggerAutosaveForWorkflow);

describe("autosaveIfDirty", () => {
  beforeEach(() => {
    autosaveMock.mockReset();
    autosaveMock.mockResolvedValue({
      updatedAt: "2026-10-06T10:05:00Z",
      etag: "etag-2",
      skipped: false
    });
  });

  it("does nothing when the workflow has no unsaved changes", async () => {
    const { store } = makeNodeStore(false);
    await autosaveIfDirty(store, makeManager(), 50);
    expect(autosaveMock).not.toHaveBeenCalled();
  });

  it("skips workflows that were never saved or have a save in flight", async () => {
    await autosaveIfDirty(
      makeNodeStore(true).store,
      makeManager({ unsaved: true }),
      50
    );
    await autosaveIfDirty(
      makeNodeStore(true).store,
      makeManager({ saving: true }),
      50
    );
    expect(autosaveMock).not.toHaveBeenCalled();
  });

  it("saves a dirty workflow as an autosave and marks it clean", async () => {
    const { state, store } = makeNodeStore(true);
    await autosaveIfDirty(store, makeManager(), 25);

    expect(autosaveMock).toHaveBeenCalledWith(
      "wf-1",
      { nodes: state.nodes, edges: [] },
      "autosave",
      { maxVersions: 25, expectedUpdatedAt: "2026-10-06T10:00:00Z" }
    );
    expect(state.setWorkflowUpdatedAt).toHaveBeenCalledWith(
      "2026-10-06T10:05:00Z",
      "etag-2"
    );
    expect(state.setWorkflowDirty).toHaveBeenCalledWith(false);
  });

  it("keeps the dirty flag when the graph changed during the save", async () => {
    const { state, store } = makeNodeStore(true);
    autosaveMock.mockImplementation(async () => {
      state.nodes = [...state.nodes, { id: "n2" }];
      return {
        updatedAt: "2026-10-06T10:05:00Z",
        etag: "etag-2",
        skipped: false
      };
    });
    await autosaveIfDirty(store, makeManager(), 50);

    expect(state.setWorkflowUpdatedAt).toHaveBeenCalled();
    expect(state.setWorkflowDirty).not.toHaveBeenCalled();
  });

  it("ASTRA-WEB-ST-8: keeps the dirty flag when a concurrent link-only edit lands during autosave", async () => {
    const state = {
      workflowIsDirty: true,
      editGeneration: 1,
      nodes: [{ id: "n1" }, { id: "n2" }],
      edges: [],
      links: [] as Array<{ id: string; source: string; target: string }>,
      workflow: { id: "wf-1", updated_at: "2026-10-06T10:00:00Z" },
      getWorkflow: () => {
        const graph: {
          nodes: unknown[];
          edges: unknown[];
          links?: Array<{ id: string; source: string; target: string }>;
        } = {
          nodes: state.nodes,
          edges: state.edges
        };
        if (state.links.length > 0) {
          graph.links = state.links;
        }
        return { ...state.workflow, graph };
      },
      setWorkflowDirty: jest.fn(),
      setWorkflowUpdatedAt: jest.fn()
    };
    const store = { getState: () => state } as unknown as NodeStore;

    autosaveMock.mockImplementation(async () => {
      // Simulate addLink(): nodes and edges stay identical, only links & editGeneration change.
      state.links = [{ id: "l".repeat(32), source: "n1", target: "n2" }];
      state.editGeneration += 1;
      return {
        updatedAt: "2026-10-06T10:05:00Z",
        etag: "etag-2",
        skipped: false
      };
    });

    await autosaveIfDirty(store, makeManager(), 50);

    expect(state.setWorkflowUpdatedAt).toHaveBeenCalledWith(
      "2026-10-06T10:05:00Z",
      "etag-2"
    );
    expect(state.setWorkflowDirty).not.toHaveBeenCalledWith(false);
  });

  it("keeps the dirty flag when the server rate limit skipped the write", async () => {
    const { state, store } = makeNodeStore(true);
    autosaveMock.mockResolvedValue({
      updatedAt: "2026-10-06T10:00:00Z",
      skipped: true
    });
    await autosaveIfDirty(store, makeManager(), 50);

    expect(state.setWorkflowUpdatedAt).not.toHaveBeenCalled();
    expect(state.setWorkflowDirty).not.toHaveBeenCalled();
  });

  it("keeps the dirty flag when the save fails", async () => {
    const { state, store } = makeNodeStore(true);
    autosaveMock.mockResolvedValue(null);
    await autosaveIfDirty(store, makeManager(), 50);

    expect(state.setWorkflowUpdatedAt).not.toHaveBeenCalled();
    expect(state.setWorkflowDirty).not.toHaveBeenCalled();
  });
});

describe("useWorkflowAutosave", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    autosaveMock.mockReset();
    autosaveMock.mockResolvedValue({
      updatedAt: "2026-10-06T10:05:00Z",
      etag: "etag-2",
      skipped: false
    });
    mockNodeStore = makeNodeStore(true).store;
    mockManager = makeManager();
    useSettingsStore.getState().resetSettings();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const setAutosave = (enabled: boolean, intervalMinutes: number) => {
    const { autosave } = useSettingsStore.getState().settings;
    useSettingsStore
      .getState()
      .updateSettings({ autosave: { ...autosave, enabled, intervalMinutes } });
  };

  it("autosaves on the configured interval", async () => {
    setAutosave(true, 2);
    renderHook(() => useWorkflowAutosave());

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(autosaveMock).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(autosaveMock).toHaveBeenCalledTimes(1);
  });

  it("does not autosave when autosave is disabled", async () => {
    setAutosave(false, 1);
    renderHook(() => useWorkflowAutosave());

    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    expect(autosaveMock).not.toHaveBeenCalled();
  });
});
