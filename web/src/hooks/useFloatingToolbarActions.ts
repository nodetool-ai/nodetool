import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWebsocketRunner } from "../stores/WorkflowRunner";
import { useRunningJobs } from "./useRunningJobs";
import { useNodes, useNodeStoreRef } from "../contexts/NodeContext";
import { useWorkflowManager } from "../contexts/WorkflowManagerContext";
import { useSettingsStore } from "../stores/SettingsStore";
import { triggerAutosaveForWorkflow } from "./useAutosave";
import useMetadataStore from "../stores/MetadataStore";
import { useRunWarningStore } from "../stores/RunWarningStore";
import { useModelCalloutStore } from "../stores/ModelCalloutStore";
import { useSearchProviderCalloutStore } from "../stores/SearchProviderCalloutStore";
import { usePropertyHighlightStore } from "../stores/PropertyHighlightStore";
import { findMissingModelNodes } from "../utils/findMissingModelNodes";
import { findSearchToolNodes } from "../utils/findSearchToolNodes";
import { isSearchProviderConfigured } from "../utils/searchProviders";
import useRemoteSettingsStore from "../stores/RemoteSettingStore";
import { countHeavyNodes } from "../utils/heavyNodes";
import useNodeMenuStore from "../stores/NodeMenuStore";
import { useBottomPanelStore } from "../stores/BottomPanelStore";
import useTraceStore from "../stores/TraceStore";
import { usePanelStore } from "../stores/PanelStore";
import { useMiniMapStore } from "../stores/MiniMapStore";
import { useNotificationStore } from "../stores/NotificationStore";
import { openProviderOnboarding } from "../stores/ProviderOnboardingStore";
import { useLanguageProviderReadiness } from "./useHasConfiguredProvider";

/** Half a typical node, so a node added from the toolbar menu is centred. */
const NEW_NODE_SCREEN_OFFSET = { x: 140, y: 70 };

interface FloatingToolbarActions {
  handleRun: () => Promise<void>;
  handleStop: () => void;
  handleSave: () => Promise<void>;
  handleDownload: () => void;
  handleAutoLayout: () => void;
  handleEditWorkflow: () => void;
  handleToggleNodeMenu: () => void;
  handleToggleTrace: () => void;
  handleToggleMiniMap: () => void;
  isWorkflowRunning: boolean;
  /** True while a run is starting, queued, running, or stopping. */
  isWorkflowActive: boolean;
  /** Visible state shown in the main workflow run control. */
  runControlLabel: string;
  /** Detail for the run control tooltip, including startup failures. */
  runControlDetail: string | null;
  isStopping: boolean;
  /** 1-based queue position while waiting for a run slot, else null. */
  queuePosition: number | null;
  /** Number of runs the user has queued behind the active run. */
  pendingRunCount: number;
}

export const useFloatingToolbarActions = (): FloatingToolbarActions => {
  const { t } = useTranslation();
  const languageReadiness = useLanguageProviderReadiness();
  const nodeStore = useNodeStoreRef();
  const workflow = useNodes((state) => state.workflow);
  const autoLayout = useNodes((state) => state.autoLayout);
  const workflowJSON = useNodes((state) => state.workflowJSON);

  const run = useWebsocketRunner((state) => state.run);
  const state = useWebsocketRunner((state) => state.state);
  const statusMessage = useWebsocketRunner((state) => state.statusMessage);
  const isWorkflowRunning = state === "running";
  const isWorkflowBusy =
    state === "connecting" || state === "connected" || state === "running";
  const queuePosition = useWebsocketRunner((state) => state.queuePosition);
  const { data: jobs } = useRunningJobs();
  const pendingRunCount = useMemo(
    () =>
      (jobs ?? []).filter(
        (job) =>
          job.workflow_id === workflow?.id &&
          (job.status === "queued" ||
            job.status === "scheduled" ||
            job.status === "starting")
      ).length,
    [jobs, workflow?.id]
  );
  const cancel = useWebsocketRunner((state) => state.cancel);
  const [isStopping, setIsStopping] = useState(false);
  const isWorkflowActive = isWorkflowBusy || isStopping;
  // The edit count when the run failed. An edit after that (such as a new
  // model on the failing node) returns the control to its normal Run state.
  const editGeneration = useNodes((state) => state.editGeneration);
  const [errorEditGeneration, setErrorEditGeneration] = useState<
    number | null
  >(null);
  if (state === "error" && errorEditGeneration === null) {
    setErrorEditGeneration(editGeneration);
  } else if (state !== "error" && errorEditGeneration !== null) {
    setErrorEditGeneration(null);
  }
  const editedSinceError =
    errorEditGeneration !== null && editGeneration !== errorEditGeneration;
  const runControlLabel = useMemo(() => {
    if (isStopping) {
      return "Stopping";
    }
    if (queuePosition != null) {
      return `Queued #${queuePosition}`;
    }
    if (state === "connecting" || state === "connected") {
      return "Starting";
    }
    if (state === "running") {
      return pendingRunCount > 0
        ? `Running · ${pendingRunCount} queued`
        : "Running";
    }
    if (state === "error" && !editedSinceError) {
      return "Error · Retry";
    }
    return "Run entire workflow";
  }, [editedSinceError, isStopping, pendingRunCount, queuePosition, state]);

  const getWorkflowById = useWorkflowManager((state) => state.getWorkflow);
  const saveWorkflow = useWorkflowManager((state) => state.saveWorkflow);
  const queueWorkflowSave = useWorkflowManager(
    (state) => state.queueWorkflowSave
  );
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const autosave = useSettingsStore((state) => state.settings.autosave);
  const confirmLargeRun = useSettingsStore(
    (state) => state.settings.confirmLargeRun
  );
  const largeRunThreshold = useSettingsStore(
    (state) => state.settings.largeRunThreshold
  );
  const requestRunConfirmation = useRunWarningStore(
    (state) => state.requestConfirmation
  );
  const showModelCallout = useModelCalloutStore((state) => state.show);
  const showSearchProviderDialog = useSearchProviderCalloutStore(
    (state) => state.show
  );

  const openNodeMenu = useNodeMenuStore((state) => state.openNodeMenu);
  const closeNodeMenu = useNodeMenuStore((state) => state.closeNodeMenu);
  const isMenuOpen = useNodeMenuStore((state) => state.isMenuOpen);

  const handlePanelViewChange = usePanelStore(
    (state) => state.handleViewChange
  );

  const toggleBottomPanel = useBottomPanelStore(
    (state) => state.handleViewChange
  );

  const toggleMiniMap = useMiniMapStore((state) => state.toggleVisible);

  const handleRun = useCallback(async () => {
    if (isStopping) {
      return;
    }

    const doRun = async () => {
      // Create a checkpoint version before execution if enabled
      if (autosave?.saveBeforeRun) {
        // Queued behind any save in flight, so the checkpoint sends the
        // token that save leaves and its own echo is not taken for a conflict.
        await queueWorkflowSave(workflow.id, async () => {
          const w = getWorkflowById(workflow.id);
          if (!w?.graph?.nodes || w.graph.nodes.length === 0) {
            return undefined;
          }
          const result = await triggerAutosaveForWorkflow(
            workflow.id,
            w.graph,
            "checkpoint",
            {
              description: "Before execution",
              force: true,
              maxVersions: autosave.maxVersionsPerWorkflow,
              expectedUpdatedAt: w.updated_at ?? undefined
            }
          );
          if (!result || result.skipped) {
            return undefined;
          }
          nodeStore
            .getState()
            .setWorkflowUpdatedAt(result.updatedAt, result.etag);
          return result.etag;
        });
      }

      // Access current state directly to avoid re-renders on every node drag
      const { nodes, edges } = nodeStore.getState();
      const manualTrigger = nodes.find(
        (node) =>
          !node.data?.bypassed &&
          node.type === "nodetool.triggers.ManualTrigger"
      );
      const triggerEvent = manualTrigger
        ? {
            node_id: manualTrigger.id,
            payload: {},
            input_id: `${manualTrigger.id}-${Date.now()}`
          }
        : undefined;
      run(
        {},
        workflow,
        nodes,
        edges,
        undefined,
        undefined,
        true,
        undefined,
        triggerEvent ? { triggerEvent } : undefined
      );
      setTimeout(() => {
        const w = getWorkflowById(workflow.id);
        if (w) {
          saveWorkflow(w).catch((error: unknown) => {
            console.error("Failed to save workflow after run:", error);
            addNotification({
              content: `Failed to save workflow: ${error instanceof Error ? error.message : "Server unreachable"}`,
              type: "error",
              alert: true
            });
          });
        }
      }, 100);
    };

    // Catch nodes with no model set before the run fails on the server. Select
    // and reveal the first offending node, flag every unset model field so the
    // inspector shows an inline call-out next to each, and pulse the first one.
    // Only blocks a fresh run — the concurrent path below already has a
    // job going.
    if (!isWorkflowBusy) {
      const { nodes, edges } = nodeStore.getState();
      const missing = findMissingModelNodes(
        nodes,
        edges,
        useMetadataStore.getState().getMetadata
      );
      if (missing.length > 0) {
        const first = missing[0];
        showModelCallout(missing);
        // With no language model to pick, the model menu only leads on to
        // the connect dialog, so open that straight away: a template's Run
        // took four extra steps through the menu (UX research study 23).
        // A connected provider fills the empty model with its default.
        const needsLanguageProvider =
          !languageReadiness.loading &&
          !languageReadiness.ready &&
          missing.every((node) => node.modelType === "language_model");
        if (needsLanguageProvider) {
          openProviderOnboarding({
            capability: "generate_message",
            reason: t("i18n-next36.nodeEditor.modelSetupCallout.onboardingReason")
          });
        } else {
          // The call-out sits in the inspector, which may be closed, so the
          // blocked run also says why on its own, as a toast: in the bell
          // alone it went unseen (UX research study 12).
          addNotification({
            type: "warning",
            alert: true,
            content: `Pick a model on ${first.nodeTitle} before running.`
          });
        }
        const target = nodeStore
          .getState()
          .nodes.find((n) => n.id === first.nodeId);
        if (target) {
          nodeStore.getState().setSelectedNodes([target]);
          nodeStore.getState().setShouldFitToScreen(true);
          usePropertyHighlightStore
            .getState()
            .highlight(first.nodeId, first.propertyName);
        }
        return;
      }

      // Catch agents that search the web with no search provider configured —
      // the run would otherwise fail server-side. Offer inline setup (Brave is
      // free) instead of sending the user to Settings.
      const searchNodes = findSearchToolNodes(
        nodes,
        useMetadataStore.getState().getMetadata
      );
      if (searchNodes.length > 0) {
        const settingsStore = useRemoteSettingsStore.getState();
        let settings = settingsStore.settings;
        if (settings.length === 0) {
          try {
            settings = await settingsStore.fetchSettings();
          } catch {
            settings = [];
          }
        }
        const getValue = (envVar: string): string | undefined => {
          const found = settings.find((s) => s.env_var === envVar);
          return found?.value != null ? String(found.value) : undefined;
        };
        // If settings never loaded we can't tell — don't block the run.
        if (settings.length > 0 && !isSearchProviderConfigured(getValue)) {
          const first = searchNodes[0];
          showSearchProviderDialog(searchNodes);
          const target = nodeStore
            .getState()
            .nodes.find((n) => n.id === first.nodeId);
          if (target) {
            nodeStore.getState().setSelectedNodes([target]);
            nodeStore.getState().setShouldFitToScreen(true);
          }
          return;
        }
      }
    }

    // Clicking Run while a run is in progress starts a second run alongside
    // it (for in-browser runs the server queue can't see the active run, so
    // "queued" starts immediately). That's rarely what a double-click meant —
    // always confirm first. Never suppressed.
    if (isWorkflowBusy) {
      requestRunConfirmation({
        kind: "concurrent",
        onConfirm: () => {
          void doRun();
        }
      });
      return;
    }

    // "Run Workflow" fires every executable node at once, so warn first when
    // a run would launch many provider/model nodes, unless the user disabled
    // the warning or dismissed it for this session.
    const { nodes } = nodeStore.getState();
    const heavyCount = countHeavyNodes(
      nodes,
      useMetadataStore.getState().getMetadata
    );
    const suppressed = useRunWarningStore.getState().suppressedThisSession;
    if (confirmLargeRun && !suppressed && heavyCount > largeRunThreshold) {
      requestRunConfirmation({
        heavyCount,
        threshold: largeRunThreshold,
        onConfirm: () => {
          void doRun();
        }
      });
    } else {
      await doRun();
    }
  }, [
    run,
    workflow,
    nodeStore,
    getWorkflowById,
    saveWorkflow,
    queueWorkflowSave,
    addNotification,
    autosave,
    confirmLargeRun,
    largeRunThreshold,
    requestRunConfirmation,
    showModelCallout,
    showSearchProviderDialog,
    isWorkflowBusy,
    isStopping,
    languageReadiness.loading,
    languageReadiness.ready,
    t
  ]);

  const handleStop = useCallback(() => {
    if (isStopping) {
      return;
    }
    setIsStopping(true);
    void (async () => {
      try {
        await cancel();
      } finally {
        setIsStopping(false);
      }
    })();
  }, [cancel, isStopping]);

  const handleSave = useCallback(async () => {
    if (!workflow) {
      return;
    }
    const w = getWorkflowById(workflow.id);
    if (!w) {
      return;
    }
    try {
      await saveWorkflow(w);
      addNotification({
        content: `Workflow "${w.name}" saved`,
        type: "success",
        alert: true
      });
    } catch (error) {
      console.error("Failed to save workflow:", error);
      addNotification({
        content: `Failed to save workflow: ${error instanceof Error ? error.message : "Server unreachable"}`,
        type: "error",
        alert: true
      });
    }
  }, [getWorkflowById, saveWorkflow, workflow, addNotification]);

  const handleDownload = useCallback(() => {
    if (!workflow) {
      return;
    }
    const blob = new Blob([workflowJSON()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = `${workflow.name}.json`;
    link.href = url;
    link.click();
    // Defer the revoke past the download; releasing it synchronously can cancel
    // the download, and never revoking leaks the blob URL for the page's life.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [workflow, workflowJSON]);

  const handleAutoLayout = useCallback(() => {
    autoLayout();
  }, [autoLayout]);

  const handleEditWorkflow = useCallback(() => {
    handlePanelViewChange("settings");
  }, [handlePanelViewChange]);

  const handleToggleNodeMenu = useCallback(() => {
    if (isMenuOpen) {
      closeNodeMenu();
    } else {
      const FALLBACK_MENU_WIDTH = 950;
      const FALLBACK_MENU_HEIGHT = 900;
      const CURSOR_ANCHOR_OFFSET_Y = 40;
      const x = Math.floor(window.innerWidth / 2 - FALLBACK_MENU_WIDTH / 2);
      const y = Math.floor(
        window.innerHeight / 2 -
          FALLBACK_MENU_HEIGHT / 2 +
          CURSOR_ANCHOR_OFFSET_Y
      );
      // A node picked from the menu lands in the middle of the window, not
      // at the menu's top-left corner under the tab bar.
      openNodeMenu({
        x,
        y,
        dropPosition: {
          x: Math.floor(window.innerWidth / 2 - NEW_NODE_SCREEN_OFFSET.x),
          y: Math.floor(window.innerHeight / 2 - NEW_NODE_SCREEN_OFFSET.y)
        }
      });
    }
  }, [isMenuOpen, openNodeMenu, closeNodeMenu]);

  const handleToggleTrace = useCallback(() => {
    // Trace lives in the Activity panel's run details.
    useTraceStore.getState().setView("trace");
    toggleBottomPanel("activity");
  }, [toggleBottomPanel]);

  const handleToggleMiniMap = useCallback(() => {
    toggleMiniMap();
  }, [toggleMiniMap]);

  return useMemo(
    () => ({
      handleRun,
      handleStop,
      handleSave,
      handleDownload,
      handleAutoLayout,
      handleEditWorkflow,
      handleToggleNodeMenu,
      handleToggleTrace,
      handleToggleMiniMap,
      isWorkflowRunning,
      isWorkflowActive,
      runControlLabel,
      runControlDetail: editedSinceError ? null : statusMessage,
      isStopping,
      queuePosition,
      pendingRunCount
    }),
    [
      handleRun,
      handleStop,
      handleSave,
      handleDownload,
      handleAutoLayout,
      handleEditWorkflow,
      handleToggleNodeMenu,
      handleToggleTrace,
      handleToggleMiniMap,
      isWorkflowRunning,
      isWorkflowActive,
      runControlLabel,
      editedSinceError,
      statusMessage,
      isStopping,
      queuePosition,
      pendingRunCount
    ]
  );
};
