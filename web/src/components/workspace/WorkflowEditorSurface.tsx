/** @jsxImportSource @emotion/react */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReactFlowProvider } from "@xyflow/react";

import NodeEditor from "../node_editor/NodeEditor";
import { NodeContext } from "../../contexts/NodeContext";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import {
  useWorkflowSetupDocument,
  useWorkflowSetupStage
} from "../../hooks/workflow/useWorkflowSetup";
import {
  readWorkflowBuild,
  isWorkflowBuildLive,
  workflowBuildResult,
  type BuildFromPlanResult
} from "../../hooks/workflow/useBuildFromPlan";
import type { Message, Workflow } from "../../stores/ApiTypes";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  creationProjectId,
  tabId,
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";
import { useCreateApplication } from "../../hooks/useApplications";
import { useOpenApplication } from "../../hooks/useOpenApplication";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import WorkflowSetupHost from "../setup/workflow/WorkflowSetupHost";
import GameSetupHost from "../setup/game/GameSetupHost";
import type { GameStartAlternative } from "../setup/game/IdeaStep";
import { useGameSetupStage } from "../../hooks/game/useGameSetup";
import type { BuildGameResult } from "../../hooks/game/useBuildGame";
import { createNative3DGame, createTopDownRoomGame } from "@nodetool-ai/game-runtime";
import { newDocumentId } from "../../lib/newDocumentId";
import { trpcClient } from "../../trpc/client";
import ReportBugButton from "../support/ReportBugButton";
import {
  examplePackageName,
  exampleSeedRef
} from "../../utils/exampleWorkflow";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import { ConnectableNodesProvider } from "../../providers/ConnectableNodesProvider";
import KeyboardProvider from "../KeyboardProvider";
import FloatingToolBar from "../panels/FloatingToolBar";
import QueueOverlay from "../panels/QueueOverlay";
import StatusMessage from "../panels/StatusMessage";
import NodeCreateBridge from "../editor/NodeCreateBridge";
import WorkflowChainSurface from "./WorkflowChainSurface";
import SubgraphTabStrip from "./SubgraphTabStrip";
import SubgraphTabContent from "./SubgraphTabContent";
import {
  findActiveChildTab,
  useSubgraphTabsStore
} from "../../stores/SubgraphTabsStore";
import { useSettingsStore } from "../../stores/SettingsStore";
import {
  BORDER_RADIUS,
  CloseButton,
  ConflictBanner,
  Box,
  FlexColumn,
  LoadingSpinner,
  EmptyState,
  SPACING
} from "../ui_primitives";
import { useDocumentConflicts } from "../../hooks/useDocumentConflicts";
import { useBrowserPreviewsOnLoad } from "../../hooks/nodes/useBrowserPreviewsOnLoad";
import WorkflowGraphPreview from "../version/WorkflowGraphPreview";
import { WorkflowLandingChecklist } from "../setup/workflow/WorkflowLandingChecklist";
import WorkflowDocumentBar from "./WorkflowDocumentBar";
import { COMFY_RUN_MODE } from "@nodetool-ai/protocol";
import { useComfyCatalogForCanvas } from "../../serverState/useComfyNodeMetadata";
import { WithDocumentBar } from "./documentBarParts";

// Floating editor status message: sits above the canvas and node overlays but
// below the node-info panel (15000) and find dialog (20000). Beyond the shared
// Z_INDEX scale, so it stays a documented local constant.
const STATUS_MESSAGE_Z_INDEX = 10000;

interface WorkflowEditorSurfaceProps {
  workflowId: string;
  mode?: WorkspaceTabMode;
  active: boolean;
  /** The workspace tab. Without one there is no document bar. */
  tab?: WorkspaceTab;
}

/**
 * The Edit surface for a workflow tab: the ReactFlow node editor with its
 * provider stack and editor overlays, scoped to a single workflow. Extracted
 * from TabsNodeEditor so the workspace shell can host one workflow per tab.
 * The per-workflow NodeStore stays owned by the WorkflowManager; this surface
 * just looks it up (and triggers a fetch when a restored tab has none yet).
 *
 * A workflow whose `settings.game` is not at stage `done` is still in the
 * Game flow, and this tab is where it is reopened after a refresh or a close,
 * or where the `+ New` menu's Game entry opens it. The game setup host takes
 * the tab until the build makes the game, which then opens in its own tab
 * while this one closes. A workflow saved before the flow existed has no
 * `game` key and reads `done`, so it opens as it always did.
 */
const WorkflowEditorSurface = ({
  workflowId,
  mode = "edit",
  active,
  tab
}: WorkflowEditorSurfaceProps) => {
  const { t } = useTranslation();
  const nodeStore = useWorkflowManager((state) =>
    state.getNodeStore(workflowId)
  );
  const workflow = useWorkflowManager((state) => state.getWorkflow(workflowId));
  // A Comfy workflow edits ComfyUI node classes; load Comfy Cloud's catalog.
  useComfyCatalogForCanvas(workflow?.run_mode === COMFY_RUN_MODE);
  useBrowserPreviewsOnLoad(nodeStore, active && mode !== "view");
  const fetchWorkflow = useWorkflowManager((state) => state.fetchWorkflow);
  const createWorkflow = useWorkflowManager((state) => state.create);
  const deleteWorkflow = useWorkflowManager((state) => state.delete);
  const closeTab = useWorkspaceTabsStore((state) => state.closeTab);
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const workflowProjectId = useWorkspaceTabsStore(
    (state) =>
      state.tabs.find(
        (tab) => tab.type === "workflow" && tab.ref === workflowId
      )?.projectId
  );
  const createApplication = useCreateApplication();
  const openApplication = useOpenApplication();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const editorViewMode = useSettingsStore(
    (state) => state.settings.editorViewMode
  );
  const [missing, setMissing] = useState(false);
  // Why the last load failed, or null while it has not.
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // The canvas host the queue overlay stays inside.
  const [canvasHost, setCanvasHost] = useState<HTMLDivElement | null>(null);
  // A workflow flow still in setup (`settings.setup` not at `done`) is where
  // this tab lands after a refresh or a close — same rule as the game flow
  // above. A workflow saved before the flow existed has no `setup` key and
  // reads `done`, so it opens as the canvas it always did.
  const setupStage = useWorkflowSetupStage(workflowId);
  const gameStage = useGameSetupStage(workflowId);
  const [gameFinished, setGameFinished] = useState(false);
  const setup = useWorkflowSetupDocument(workflowId);
  const persistedBuild = readWorkflowBuild(setup);
  // The document reaches stage `done` in the same click that places the nodes,
  // but this keeps the swap independent of when that save lands.
  // The document reaches stage `done` in the same click that places the
  // nodes, but this keeps the swap independent of when that save lands.
  const [setupFinished, setSetupFinished] = useState(false);
  const [landingResult, setLandingResult] =
    useState<BuildFromPlanResult | null>(null);
  const [landingDismissed, setLandingDismissed] = useState(false);
  const openWorkflowThread = useGlobalChatStore(
    (state) => state.openWorkflowThread
  );
  const sendMessage = useGlobalChatStore((state) => state.sendMessage);
  const finishSetupFlow = useCallback(
    (result: BuildFromPlanResult | null) => {
      // The flow's own surface is gone the moment the canvas takes the tab,
      // so a placement gap, a validation error or a refused test run has to
      // be said here or it is never said at all.
      const failures: string[] = [];
      if (result) {
        if (result.issues.length > 0) {
          failures.push(
            t("pass3_32.projects.home.buildFailures.connections", {
              count: result.issues.length
            })
          );
        }
        if (result.validationErrors.length > 0) {
          failures.push(
            t("pass3_32.projects.home.buildFailures.validation", {
              errors: result.validationErrors.join("; ")
            })
          );
        }
        if (result.testRun.error) {
          failures.push(
            t("pass3_32.projects.home.buildFailures.runRefused", {
              error: result.testRun.error
            })
          );
        }
      }
      if (failures.length > 0) {
        addNotification({
          type: "warning",
          alert: true,
          content: t("pass3_32.projects.home.openedWithBuildFailures", {
            kind: t("pass3_32.projects.home.flowNames.workflow"),
            failures: failures.join(" ")
          })
        });
      }
      setLandingResult(result);
      setLandingDismissed(false);
      setSetupFinished(true);
    },
    [addNotification, t]
  );

  const visibleLanding =
    !landingDismissed &&
    (landingResult ??
      (setupStage === "done" && persistedBuild
        ? workflowBuildResult(persistedBuild, {
            live: isWorkflowBuildLive(workflowId)
          })
        : null));
  const landingRunMode =
    setup?.run_mode === "app" || setup?.run_mode === "trigger"
      ? setup.run_mode
      : "manual";

  const handleAskAgent = useCallback(
    async (message: string) => {
      try {
        const threadId = await openWorkflowThread(workflowId);
        openTab({
          type: "chat",
          ref: threadId,
          mode: "view",
          title: t("flowShell.notices.repairChatTitle"),
          projectId: useGlobalChatStore.getState().threads[threadId]?.project_id
        });
        await sendMessage(
          {
            type: "message",
            name: "",
            role: "user",
            content: message
          } as Message,
          threadId
        );
        setLandingDismissed(true);
      } catch (cause) {
        addNotification({
          type: "error",
          alert: true,
          content: t("flowShell.notices.repairChatFailed", {
            detail: cause instanceof Error ? cause.message : String(cause)
          })
        });
      }
    },
    [addNotification, openTab, openWorkflowThread, sendMessage, t, workflowId]
  );

  const handleLandingNext = useCallback(async () => {
    if (landingRunMode === "app") {
      try {
        const created = await createApplication.mutateAsync({
          name: workflow?.name || t("appSetup.defaults.untitledName"),
          description: workflow?.description ?? "",
          projectId: workflowProjectId ?? creationProjectId(),
          fromWorkflowId: workflowId
        });
        setLandingDismissed(true);
        openApplication(created.id, created.name, created.projectId);
      } catch (cause) {
        addNotification({
          type: "error",
          alert: true,
          content: t("flowShell.notices.createAppFailed", {
            detail: cause instanceof Error ? cause.message : String(cause)
          })
        });
      }
      return;
    }
    setLandingDismissed(true);
    if (landingRunMode === "trigger") {
      useNodeMenuStore.getState().openNodeMenu({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
        centerOnScreen: true,
        searchTerm: "trigger"
      });
      return;
    }
    addNotification({
      type: "info",
      alert: true,
      content: t("flowShell.notices.canvasReady")
    });
  }, [
    addNotification,
    t,
    createApplication,
    landingRunMode,
    openApplication,
    workflow,
    workflowId,
    workflowProjectId
  ]);
  /**
   * The Game flow made its game: the game opens in its own tab, and this
   * tab, which only hosted the flow, closes with the workflow row that
   * carried it. A refused delete leaves a harmless row, so it is reported.
   */
  const finishGameFlow = useCallback(
    async (result: BuildGameResult) => {
      setGameFinished(true);
      openTab({
        type: "game",
        ref: result.gameId,
        mode: "edit",
        title: result.name,
        projectId: workflowProjectId ?? result.projectId
      });
      if (result.failures.length > 0) {
        addNotification({
          type: "warning",
          alert: true,
          // The same words the New tab's host uses, slot names included.
          content: t("pass3_32.projects.home.openedWithBuildFailures", {
            kind: t("pass3_32.projects.home.flowNames.game"),
            failures: t("pass3_32.projects.home.buildFailures.gameArt", {
              count: result.failures.length,
              slots: result.failures.map((failure) => failure.slot).join(", "),
              reason: result.failures[0]?.reason ?? ""
            })
          })
        });
      }
      closeTab(tabId("workflow", workflowId));
      if (workflow) {
        try {
          await deleteWorkflow(workflow);
        } catch (cause) {
          addNotification({
            type: "warning",
            alert: true,
            content: t("flowShell.notices.gameCleanupFailed", {
              detail: cause instanceof Error ? cause.message : String(cause)
            })
          });
        }
      }
    },
    [
      addNotification,
      closeTab,
      deleteWorkflow,
      openTab,
      t,
      workflow,
      workflowId,
      workflowProjectId
    ]
  );

  /** "Start with a blank room" or a blank 3D game, from the flow's step 1. */
  const startBlankGame = useCallback(
    async (kind: GameStartAlternative) => {
      const projectId = workflowProjectId ?? workflow?.project_id ?? "";
      const name = workflow?.name || "Untitled game";
      const created = await trpcClient.games.create.mutate({
        projectId,
        name,
        dimension: kind === "blank-3d" ? "3d" : "2d",
        document:
          kind === "blank-3d"
            ? createNative3DGame(newDocumentId())
            : createTopDownRoomGame(newDocumentId())
      });
      await finishGameFlow({
        gameId: created.game.id,
        name: created.game.name || name,
        projectId,
        failures: [],
        skipped: []
      });
    },
    [finishGameFlow, workflow, workflowProjectId]
  );

  /**
   * "Start from an example" in step 1's inline browser: the copy lands in a
   * new row (materialized server-side from the example's package), which
   * opens as its own tab while this placeholder closes. The tab's project
   * carries over, so the copy stays in the group it was started from. The
   * placeholder was made by `+ New` for this flow and holds nothing yet, so it
   * is deleted rather than left behind as an "Untitled workflow".
   */
  const startFromExample = useCallback(
    async (example: Workflow): Promise<string | null> => {
      const placeholder = workflow;
      const projectId =
        useWorkspaceTabsStore
          .getState()
          .tabs.find(
            (tab) => tab.type === "workflow" && tab.ref === workflowId
          )?.projectId ?? placeholder?.project_id;
      const tags = example.tags ?? [];
      const copy = await createWorkflow(
        {
          name: example.name,
          description: example.description,
          package_name: example.package_name,
          tags: tags.includes("example") ? tags : [...tags, "example"],
          access: "private",
          project_id: projectId
        },
        examplePackageName(example),
        exampleSeedRef(example)
      );
      openTab({
        type: "workflow",
        ref: copy.id,
        mode: "edit",
        title: copy.name || example.name,
        projectId
      });
      closeTab(tabId("workflow", workflowId));
      // A workflow sent back to step 1 after it was built (the agent's
      // `ui_workflow_set_setup` can do that) holds the creator's graph, so
      // only an empty canvas is a placeholder.
      const canvasNodes =
        nodeStore?.getState().nodes.length ??
        placeholder?.graph?.nodes?.length ??
        0;
      if (placeholder && canvasNodes === 0) {
        // The copy is open whatever happens here, so a refused delete is
        // reported rather than turned into a failed pick.
        try {
          await deleteWorkflow(placeholder);
        } catch (cause) {
          addNotification({
            type: "warning",
            alert: true,
            content: t("flowShell.notices.exampleCleanupFailed", {
              name: placeholder.name,
              detail: cause instanceof Error ? cause.message : String(cause)
            })
          });
        }
      }
      return copy.id;
    },
    [
      addNotification,
      closeTab,
      createWorkflow,
      deleteWorkflow,
      nodeStore,
      openTab,
      t,
      workflow,
      workflowId
    ]
  );
  // Only this workflow's subgraph tabs may take over its canvas — another
  // workflow tab's open subgraph must not hijack this one. A nested subgraph
  // is reached through the top-level subgraph that contains it.
  const activeSubgraph = useSubgraphTabsStore((state) =>
    findActiveChildTab(state.tabs, state.activeKey, workflowId)
  );

  useEffect(() => {
    if (nodeStore) {
      setMissing(false);
      return;
    }

    let cancelled = false;
    setLoadFailed(null);
    void fetchWorkflow(workflowId, { throwOnError: true })
      .then((loadedWorkflow) => {
        if (cancelled || loadedWorkflow) {
          return;
        }
        setMissing(true);
        closeTab(tabId("workflow", workflowId));
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setLoadFailed(cause instanceof Error ? cause.message : String(cause));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [nodeStore, fetchWorkflow, workflowId, closeTab, loadAttempt]);

  if (!nodeStore) {
    if (loadFailed !== null) {
      return (
        <WithDocumentBar tab={tab}>
          <EmptyState
            variant="error"
            title={t("i18n-next51.workflow.loadErrorTitle")}
            description={
              <FlexColumn align="center" gap={SPACING.sm}>
                {t("i18n-next51.workflow.checkConnection")}
                <ReportBugButton
                  context={{
                    source: "operation-failure",
                    summary: "Workflow tab failed to load",
                    errorText: loadFailed,
                    workflowId
                  }}
                />
              </FlexColumn>
            }
            actionText={t("i18n-next51.common.retry")}
            onAction={() => setLoadAttempt((attempt) => attempt + 1)}
          />
        </WithDocumentBar>
      );
    }
    if (missing) {
      return null;
    }
    return (
      <WithDocumentBar tab={tab}>
        <FlexColumn
          fullWidth
          fullHeight
          sx={{ alignItems: "center", justifyContent: "center" }}
        >
          <LoadingSpinner />
        </FlexColumn>
      </WithDocumentBar>
    );
  }

  if (mode === "view") {
    return (
      <WithDocumentBar tab={tab}>
        <WorkflowGraphPreview
          graph={workflow?.graph}
          workflowId={workflowId}
          width="100%"
          height="100%"
        />
      </WithDocumentBar>
    );
  }

  if (gameStage !== "done" && !gameFinished) {
    return (
      <WithDocumentBar tab={tab}>
        <GameSetupHost
          workflowId={workflowId}
          {...(workflowProjectId && { projectId: workflowProjectId })}
          onStartAlternative={startBlankGame}
          onFinish={(result) => void finishGameFlow(result)}
        />
      </WithDocumentBar>
    );
  }

  if (setupStage !== "done" && !setupFinished) {
    return (
      <WithDocumentBar tab={tab}>
        <WorkflowSetupHost
          workflowId={workflowId}
          onStartFromExample={startFromExample}
          onFinish={finishSetupFlow}
        />
      </WithDocumentBar>
    );
  }

  const showChain = active && editorViewMode === "chain";

  return (
    <NodeContext.Provider value={nodeStore}>
      <ReactFlowProvider>
        <ContextMenuProvider>
          <ConnectableNodesProvider>
            <KeyboardProvider>
              {tab && <WorkflowDocumentBar tab={tab} />}
              {visibleLanding && (
                <Box
                  data-testid="workflow-landing"
                  sx={{
                    // In flow, above the canvas: the canvas shrinks to make
                    // room, so the panel never covers a node.
                    position: "relative",
                    flexShrink: 0,
                    alignSelf: "center",
                    boxSizing: "border-box",
                    width: `calc(100% - ${SPACING.md * 2}px)`,
                    maxWidth: 720,
                    marginTop: SPACING.md,
                    marginBottom: SPACING.md,
                    padding: SPACING.lg,
                    backgroundColor: "background.paper",
                    border: 1,
                    borderColor: "divider",
                    borderRadius: BORDER_RADIUS.md
                  }}
                >
                  <Box
                    sx={{
                      position: "absolute",
                      top: SPACING.sm,
                      right: SPACING.sm
                    }}
                  >
                    <CloseButton
                      tooltip={t("i18n-next119.workspace.dismiss")}
                      onClick={() => setLandingDismissed(true)}
                    />
                  </Box>
                  <WorkflowLandingChecklist
                    result={visibleLanding}
                    runMode={landingRunMode}
                    onNextStep={handleLandingNext}
                    nextStepPending={createApplication.isPending}
                    onAskAgent={(message) => void handleAskAgent(message)}
                  />
                </Box>
              )}
              <SubgraphTabStrip
                hostId={workflowId}
                hostActiveKey={null}
                hostLabel="Workflow"
              />
              <div
                ref={setCanvasHost}
                style={{
                  flex: 1,
                  minHeight: 0,
                  position: "relative",
                  width: "100%",
                  height: "100%"
                }}
              >
                {active && (
                  <div
                    style={{
                      position: "absolute",
                      top: 8,
                      right: 16,
                      zIndex: STATUS_MESSAGE_Z_INDEX
                    }}
                  >
                    <StatusMessage />
                  </div>
                )}
                <WorkflowConflictBanner workflowId={workflowId} />
                {/* The chain view replaces the canvas for the active tab. The
                    node editor stays mounted underneath so toggling back keeps
                    its viewport and transient editor state. */}
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    display: showChain || activeSubgraph ? "none" : undefined
                  }}
                >
                  <NodeEditor workflowId={workflowId} active={active} />
                </div>
                {/* A subgraph takes over the canvas the same way the chain view
                    does, and for the same reason: the parent editor stays
                    mounted underneath so returning to it keeps its viewport. */}
                {activeSubgraph && !showChain && (
                  <div style={{ position: "absolute", inset: 0 }}>
                    <SubgraphTabContent
                      key={activeSubgraph.key}
                      tab={activeSubgraph}
                      active={active}
                    />
                  </div>
                )}
                {showChain && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      flexDirection: "column"
                    }}
                  >
                    <WorkflowChainSurface
                      workflowId={workflowId}
                      nodeStore={nodeStore}
                    />
                  </div>
                )}
              </div>
              {active && <FloatingToolBar />}
              {active && <QueueOverlay canvas={canvasHost} />}
              {active && !(activeSubgraph && !showChain) && (
                <NodeCreateBridge />
              )}
            </KeyboardProvider>
          </ConnectableNodesProvider>
        </ContextMenuProvider>
      </ReactFlowProvider>
    </NodeContext.Provider>
  );
};

export default WorkflowEditorSurface;

/**
 * The document-level conflict banner for this workflow: lists the external
 * graph changes a merge refused and offers accept/discard per unit.
 */
const WorkflowConflictBanner: React.FC<{ workflowId: string }> = ({
  workflowId
}) => {
  const conflicts = useDocumentConflicts("workflow", workflowId);
  if (conflicts.items.length === 0) return null;
  return (
    <ConflictBanner
      conflicts={conflicts.items}
      onAccept={conflicts.accept}
      onDiscard={conflicts.discard}
      sx={{
        position: "absolute",
        top: SPACING.md,
        left: SPACING.md,
        right: SPACING.md,
        zIndex: STATUS_MESSAGE_Z_INDEX + 1,
        maxWidth: 640,
        margin: "0 auto"
      }}
    />
  );
};
