import { renderHook, act } from "@testing-library/react";
import { stub, type PartialMembers } from "../../test-utils/doubles";
import { useFloatingToolbarActions } from "../useFloatingToolbarActions";
import {
  useWebsocketRunner,
  type WorkflowRunner
} from "../../stores/WorkflowRunner";
import { useNodes, useNodeStoreRef } from "../../contexts/NodeContext";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { useSettingsStore } from "../../stores/SettingsStore";
import { triggerAutosaveForWorkflow } from "../useAutosave";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { useBottomPanelStore } from "../../stores/BottomPanelStore";
import { useMiniMapStore } from "../../stores/MiniMapStore";
import { useRunWarningStore } from "../../stores/RunWarningStore";
import useRemoteSettingsStore from "../../stores/RemoteSettingStore";
import { useSearchProviderCalloutStore } from "../../stores/SearchProviderCalloutStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useProviderOnboardingStore } from "../../stores/ProviderOnboardingStore";
import useMetadataStore from "../../stores/MetadataStore";
import { selectFrom } from "../../__mocks__/fixtures";
import type {
  NodeMetadata,
  SettingWithValue,
  Workflow
} from "../../stores/ApiTypes";
import type { NodeData } from "../../stores/NodeData";
import type { NodeStore, NodeStoreState } from "../../stores/NodeStore";
import type { WorkflowManagerState } from "../../stores/WorkflowManagerStore";
import type { NodeMenuStore } from "../../stores/NodeMenuStore";
import { defaultSettings } from "../../stores/SettingsStore";
import { create } from "zustand";
import useTraceStore from "../../stores/TraceStore";


type SettingsState = ReturnType<typeof useSettingsStore.getState>;
type BottomPanelState = ReturnType<typeof useBottomPanelStore.getState>;
type MiniMapState = ReturnType<typeof useMiniMapStore.getState>;

/** A node-store ref whose `getState()` answers from a declared slice. */
const nodeStoreRef = (state: PartialMembers<NodeStoreState>): NodeStore => {
  const full = stub<NodeStoreState>(state);
  const store = create<NodeStoreState>()(() => full);
  return Object.assign(store, {
    temporal: stub<NodeStore["temporal"]>({})
  });
};

jest.mock("react-router-dom", () => ({
  useNavigate: jest.fn(() => jest.fn()),
  useLocation: jest.fn(() => ({ pathname: "/editor/workflow-123" }))
}));

jest.mock("../../stores/WorkflowRunner");
jest.mock("../useRunningJobs", () => ({
  useRunningJobs: jest.fn(() => ({ data: [] }))
}));
jest.mock("../../contexts/NodeContext");
jest.mock("../../contexts/WorkflowManagerContext");
jest.mock("../../stores/SettingsStore");
jest.mock("../useAutosave");
jest.mock("../../stores/NodeMenuStore");
jest.mock("../../stores/BottomPanelStore");
jest.mock("../../stores/MiniMapStore");

let mockLanguageReadiness = { ready: true, loading: false };
jest.mock("../useHasConfiguredProvider", () => ({
  useLanguageProviderReadiness: () => mockLanguageReadiness
}));

const mockUseWebsocketRunner = useWebsocketRunner as jest.MockedFunction<
  typeof useWebsocketRunner
>;
const mockUseNodes = useNodes as jest.MockedFunction<typeof useNodes>;
const mockUseNodeStoreRef = useNodeStoreRef as jest.MockedFunction<
  typeof useNodeStoreRef
>;
const mockUseWorkflowManager = useWorkflowManager as jest.MockedFunction<
  typeof useWorkflowManager
>;
const mockUseSettingsStore = useSettingsStore as jest.MockedFunction<
  typeof useSettingsStore
>;
const mockTriggerAutosave = triggerAutosaveForWorkflow as jest.MockedFunction<
  typeof triggerAutosaveForWorkflow
>;
const mockUseNodeMenuStore = useNodeMenuStore as jest.MockedFunction<
  typeof useNodeMenuStore
>;
const mockUseBottomPanelStore = useBottomPanelStore as jest.MockedFunction<
  typeof useBottomPanelStore
>;
const mockUseMiniMapStore = useMiniMapStore as jest.MockedFunction<
  typeof useMiniMapStore
>;

describe("useFloatingToolbarActions", () => {
  const mockWorkflow: Workflow = {
    id: "workflow-123",
    name: "Test Workflow",
    description: "",
    access: "private",
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    graph: { nodes: [], edges: [] }
  };

  const mockRun = jest.fn();
  const mockCancel = jest.fn();
  const mockSaveWorkflow = jest.fn();
  const mockQueueWorkflowSave = jest.fn(
    async (_id: string, task: () => Promise<string | undefined>) => {
      await task();
    }
  );
  const mockGetWorkflow = jest.fn(() => mockWorkflow);
  const mockAutoLayout = jest.fn();
  const mockWorkflowJSON = jest.fn(() => JSON.stringify(mockWorkflow));
  const mockOpenNodeMenu = jest.fn();
  const mockCloseNodeMenu = jest.fn();
  const mockToggleBottomPanel = jest.fn();
  const mockToggleMiniMap = jest.fn();

  const runnerInState = (state: WorkflowRunner["state"]) =>
    selectFrom<WorkflowRunner>({
      run: mockRun,
      cancel: mockCancel,
      state,
      queuePosition: null
    });

  beforeEach(() => {
    jest.clearAllMocks();

    mockUseWebsocketRunner.mockImplementation(runnerInState("idle"));

    mockUseNodes.mockImplementation(
      selectFrom<NodeStoreState>({
        workflow: mockWorkflow,
        autoLayout: mockAutoLayout,
        workflowJSON: mockWorkflowJSON
      })
    );

    mockUseNodeStoreRef.mockReturnValue(nodeStoreRef({ nodes: [], edges: [] }));

    mockUseWorkflowManager.mockImplementation(
      selectFrom<WorkflowManagerState>({
        getWorkflow: mockGetWorkflow,
        saveWorkflow: mockSaveWorkflow,
        queueWorkflowSave: mockQueueWorkflowSave
      })
    );
    mockSaveWorkflow.mockResolvedValue(undefined);

    // `confirmLargeRun: false` keeps the large-run confirmation out of the way
    // for every case except the ones that opt into it.
    mockUseSettingsStore.mockImplementation(
      selectFrom<SettingsState>({
        settings: {
          ...defaultSettings,
          confirmLargeRun: false,
          autosave: {
            ...defaultSettings.autosave,
            saveBeforeRun: false,
            maxVersionsPerWorkflow: 10
          }
        }
      })
    );

    mockUseNodeMenuStore.mockImplementation(
      selectFrom<NodeMenuStore>({
        openNodeMenu: mockOpenNodeMenu,
        closeNodeMenu: mockCloseNodeMenu,
        isMenuOpen: false
      })
    );

    mockUseBottomPanelStore.mockImplementation(
      selectFrom<BottomPanelState>({ handleViewChange: mockToggleBottomPanel })
    );

    mockUseMiniMapStore.mockImplementation(
      selectFrom<MiniMapState>({ toggleVisible: mockToggleMiniMap })
    );

    mockTriggerAutosave.mockResolvedValue(null);

    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("handleRun", () => {
    it("runs workflow when not already running", async () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockRun).toHaveBeenCalled();
    });

    it("asks for confirmation while running, then runs on confirm", async () => {
      mockUseWebsocketRunner.mockImplementation(runnerInState("running"));

      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleRun();
      });

      // Clicking Run while busy opens the concurrent-run confirmation
      // instead of starting a second run outright.
      expect(mockRun).not.toHaveBeenCalled();
      const warning = useRunWarningStore.getState();
      expect(warning.open).toBe(true);
      expect(warning.kind).toBe("concurrent");

      await act(async () => {
        useRunWarningStore.getState().confirm(false);
      });
      expect(mockRun).toHaveBeenCalled();
    });

    const searchNode: NodeStoreState["nodes"][number] = {
      id: "agent-1",
      type: "nodetool.agents.Agent",
      position: { x: 0, y: 0 },
      data: {
        properties: { tools: [{ type: "tool_name", name: "google_search" }] },
        selectable: true,
        dynamic_properties: {},
        workflow_id: mockWorkflow.id
      } satisfies NodeData
    };

    const mockNodeStoreWith = (nodes: NodeStoreState["nodes"]) => {
      mockUseNodeStoreRef.mockReturnValue(
        nodeStoreRef({
          nodes,
          edges: [],
          setSelectedNodes: jest.fn(),
          setShouldFitToScreen: jest.fn()
        })
      );
    };

    const setting = (
      env_var: string,
      value: string | null
    ): SettingWithValue => ({
      package_name: "",
      env_var,
      group: "Search",
      description: "",
      enum: null,
      value,
      is_secret: env_var !== "SERP_PROVIDER"
    });

    it("blocks the run and opens the search-provider dialog when a search tool has no provider", async () => {
      mockNodeStoreWith([searchNode]);
      useRemoteSettingsStore.setState({
        settings: [setting("SERP_PROVIDER", null)]
      });
      useSearchProviderCalloutStore.getState().dismiss();

      const { result } = renderHook(() => useFloatingToolbarActions());
      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockRun).not.toHaveBeenCalled();
      expect(useSearchProviderCalloutStore.getState().open).toBe(true);
      expect(useSearchProviderCalloutStore.getState().nodes).toEqual([
        { nodeId: "agent-1", nodeTitle: "Agent" }
      ]);
    });

    it("says which node needs a model when it blocks the run", async () => {
      useNotificationStore.getState().clearNotifications();
      useMetadataStore.getState().setMetadata({
        "nodetool.agents.Agent": {
          node_type: "nodetool.agents.Agent",
          title: "Agent",
          properties: [
            { name: "model", type: { type: "language_model", type_args: [] } }
          ]
        } as unknown as NodeMetadata
      });
      mockNodeStoreWith([
        {
          ...searchNode,
          data: { ...searchNode.data, properties: { model: {} } }
        }
      ]);

      const { result } = renderHook(() => useFloatingToolbarActions());
      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockRun).not.toHaveBeenCalled();
      expect(useNotificationStore.getState().notifications).toEqual([
        expect.objectContaining({
          type: "warning",
          alert: true,
          content: "Pick a model on Agent before running."
        })
      ]);
      useMetadataStore.getState().setMetadata({});
    });

    // UX research study 23: with no language model at all, the model menu
    // only led on to the connect dialog.
    it("opens the connect dialog when no provider can fill the missing model", async () => {
      mockLanguageReadiness = { ready: false, loading: false };
      useNotificationStore.getState().clearNotifications();
      useProviderOnboardingStore.getState().dismiss();
      useMetadataStore.getState().setMetadata({
        "nodetool.agents.Agent": {
          node_type: "nodetool.agents.Agent",
          title: "Agent",
          properties: [
            { name: "model", type: { type: "language_model", type_args: [] } }
          ]
        } as unknown as NodeMetadata
      });
      mockNodeStoreWith([
        {
          ...searchNode,
          data: { ...searchNode.data, properties: { model: {} } }
        }
      ]);

      const { result } = renderHook(() => useFloatingToolbarActions());
      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockRun).not.toHaveBeenCalled();
      expect(useProviderOnboardingStore.getState()).toEqual(
        expect.objectContaining({ open: true, capability: "generate_message" })
      );
      expect(useNotificationStore.getState().notifications).toEqual([]);
      useProviderOnboardingStore.getState().dismiss();
      useMetadataStore.getState().setMetadata({});
      mockLanguageReadiness = { ready: true, loading: false };
    });

    it("runs normally when the search provider is configured", async () => {
      mockNodeStoreWith([searchNode]);
      useRemoteSettingsStore.setState({
        settings: [
          setting("SERP_PROVIDER", "brave"),
          setting("BRAVE_API_KEY", "****")
        ]
      });
      useSearchProviderCalloutStore.getState().dismiss();

      const { result } = renderHook(() => useFloatingToolbarActions());
      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockRun).toHaveBeenCalled();
      expect(useSearchProviderCalloutStore.getState().open).toBe(false);
    });

    it("triggers autosave before running if enabled", async () => {
      mockUseSettingsStore.mockImplementation(
        selectFrom<SettingsState>({
          settings: {
            ...defaultSettings,
            confirmLargeRun: false,
            autosave: {
              ...defaultSettings.autosave,
              saveBeforeRun: true,
              maxVersionsPerWorkflow: 10
            }
          }
        })
      );

      mockGetWorkflow.mockReturnValue({
        ...mockWorkflow,
        graph: {
          nodes: [{ id: "node-1", type: "nodetool.agents.Agent" }],
          edges: []
        }
      });

      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockTriggerAutosave).toHaveBeenCalledWith(
        "workflow-123",
        expect.any(Object),
        "checkpoint",
        expect.objectContaining({
          description: "Before execution",
          force: true,
          maxVersions: 10
        })
      );
    });

    it("adopts the checkpoint's tokens without a conflict-prone stale etag", async () => {
      const setWorkflowUpdatedAt = jest.fn();
      mockUseNodeStoreRef.mockReturnValue(
        nodeStoreRef({ nodes: [], edges: [], setWorkflowUpdatedAt })
      );
      mockUseSettingsStore.mockImplementation(
        selectFrom<SettingsState>({
          settings: {
            ...defaultSettings,
            confirmLargeRun: false,
            autosave: {
              ...defaultSettings.autosave,
              saveBeforeRun: true,
              maxVersionsPerWorkflow: 10
            }
          }
        })
      );
      mockGetWorkflow.mockReturnValue({
        ...mockWorkflow,
        graph: {
          nodes: [{ id: "node-1", type: "nodetool.agents.Agent" }],
          edges: []
        }
      });
      mockTriggerAutosave.mockResolvedValue({
        updatedAt: "2026-10-09T10:00:00Z",
        etag: "checkpoint-etag",
        skipped: false
      });

      const { result } = renderHook(() => useFloatingToolbarActions());
      await act(async () => {
        await result.current.handleRun();
      });

      expect(mockQueueWorkflowSave).toHaveBeenCalledWith(
        "workflow-123",
        expect.any(Function)
      );
      expect(setWorkflowUpdatedAt).toHaveBeenCalledWith(
        "2026-10-09T10:00:00Z",
        "checkpoint-etag"
      );
    });

    it("reports a failed save after execution", async () => {
      useNotificationStore.getState().clearNotifications();
      mockSaveWorkflow.mockRejectedValueOnce(new Error("conflict"));
      const consoleError = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleRun();
      });
      await act(async () => {
        jest.advanceTimersByTime(100);
      });

      expect(useNotificationStore.getState().notifications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "error",
            content: "Failed to save workflow: conflict"
          })
        ])
      );
      consoleError.mockRestore();
    });

    it("saves workflow after execution", async () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleRun();
      });

      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(mockGetWorkflow).toHaveBeenCalledWith("workflow-123");
      expect(mockSaveWorkflow).toHaveBeenCalled();
    });
  });

  describe("handleStop", () => {
    it("calls cancel", () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleStop();
      });

      expect(mockCancel).toHaveBeenCalled();
    });
  });

  describe("handleSave", () => {
    beforeEach(() => {
      useNotificationStore.getState().clearNotifications();
    });

    it("saves workflow", async () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleSave();
      });

      expect(mockGetWorkflow).toHaveBeenCalledWith("workflow-123");
      expect(mockSaveWorkflow).toHaveBeenCalled();
    });

    it("shows a success notification after saving", async () => {
      mockSaveWorkflow.mockResolvedValueOnce(undefined);
      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleSave();
      });

      const notifications = useNotificationStore.getState().notifications;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        type: "success",
        content: expect.stringMatching(/^Workflow ".+" saved$/)
      });
    });

    it("shows an error notification when saving fails", async () => {
      mockSaveWorkflow.mockRejectedValueOnce(new Error("boom"));
      const { result } = renderHook(() => useFloatingToolbarActions());

      await act(async () => {
        await result.current.handleSave();
      });

      const notifications = useNotificationStore.getState().notifications;
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        type: "error",
        content: expect.stringContaining("boom")
      });
    });

    it("does nothing when workflow is null", () => {
      // No `workflow` key: the subject guards on it being falsy.
      mockUseNodes.mockImplementation(
        selectFrom<NodeStoreState>({
          autoLayout: mockAutoLayout,
          workflowJSON: mockWorkflowJSON
        })
      );

      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleSave();
      });

      expect(mockSaveWorkflow).not.toHaveBeenCalled();
    });
  });

  describe("handleDownload", () => {
    beforeEach(() => {
      // Mock URL and link creation
      global.URL.createObjectURL = jest.fn(() => "blob:mock-url");
      global.URL.revokeObjectURL = jest.fn();
      HTMLAnchorElement.prototype.click = jest.fn();
    });

    it("downloads workflow as JSON", () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleDownload();
      });

      expect(mockWorkflowJSON).toHaveBeenCalled();
      expect(global.URL.createObjectURL).toHaveBeenCalled();
    });

    it("does nothing when workflow is null", () => {
      // No `workflow` key: the subject guards on it being falsy.
      mockUseNodes.mockImplementation(
        selectFrom<NodeStoreState>({
          autoLayout: mockAutoLayout,
          workflowJSON: mockWorkflowJSON
        })
      );

      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleDownload();
      });

      expect(mockWorkflowJSON).not.toHaveBeenCalled();
    });
  });

  describe("handleAutoLayout", () => {
    it("calls autoLayout", () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleAutoLayout();
      });

      expect(mockAutoLayout).toHaveBeenCalled();
    });
  });

  describe("handleToggleNodeMenu", () => {
    it("closes menu when already open", () => {
      mockUseNodeMenuStore.mockImplementation(
        selectFrom<NodeMenuStore>({
          openNodeMenu: mockOpenNodeMenu,
          closeNodeMenu: mockCloseNodeMenu,
          isMenuOpen: true
        })
      );

      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleToggleNodeMenu();
      });

      expect(mockCloseNodeMenu).toHaveBeenCalled();
      expect(mockOpenNodeMenu).not.toHaveBeenCalled();
    });

    it("opens menu when closed", () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleToggleNodeMenu();
      });

      // A node picked from the menu lands near the middle of the window,
      // not at the menu's top-left corner under the tab bar.
      expect(mockOpenNodeMenu).toHaveBeenCalledWith(
        expect.objectContaining({
          x: expect.any(Number),
          y: expect.any(Number),
          dropPosition: {
            x: Math.floor(window.innerWidth / 2 - 140),
            y: Math.floor(window.innerHeight / 2 - 70)
          }
        })
      );
      expect(mockCloseNodeMenu).not.toHaveBeenCalled();
    });
  });

  describe("handleToggleTrace", () => {
    it("toggles the Activity panel on the run's trace", () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleToggleTrace();
      });

      expect(mockToggleBottomPanel).toHaveBeenCalledWith("activity");
      expect(useTraceStore.getState().view).toBe("trace");
    });
  });

  describe("handleToggleMiniMap", () => {
    it("toggles mini map", () => {
      const { result } = renderHook(() => useFloatingToolbarActions());

      act(() => {
        result.current.handleToggleMiniMap();
      });

      expect(mockToggleMiniMap).toHaveBeenCalled();
    });
  });

  describe("state properties", () => {
    it("exposes workflow running state", () => {
      mockUseWebsocketRunner.mockImplementation(runnerInState("running"));

      const { result } = renderHook(() => useFloatingToolbarActions());

      expect(result.current.isWorkflowRunning).toBe(true);
    });

    it("drops Error · Retry once the graph is edited after a failed run", () => {
      mockUseWebsocketRunner.mockImplementation(runnerInState("error"));
      let editGeneration = 4;
      mockUseNodes.mockImplementation((selector) =>
        selectFrom<NodeStoreState>({
          workflow: mockWorkflow,
          autoLayout: mockAutoLayout,
          workflowJSON: mockWorkflowJSON,
          editGeneration
        })(selector)
      );

      const { result, rerender } = renderHook(() =>
        useFloatingToolbarActions()
      );
      expect(result.current.runControlLabel).toBe("Error · Retry");

      editGeneration = 5;
      rerender();

      expect(result.current.runControlLabel).toBe("Run entire workflow");
    });

    it("exposes idle state", () => {
      mockUseWebsocketRunner.mockImplementation(runnerInState("idle"));

      const { result } = renderHook(() => useFloatingToolbarActions());

      expect(result.current.isWorkflowRunning).toBe(false);
    });
  });
});
