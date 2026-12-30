/**
 * Workspace Home and guided-flow host surface.
 *
 * Home renders the Create feed (`<CreateSurface home />`): all media in one
 * grid with media-type filters, written starters when empty, and a floating
 * prompt bar at the foot.
 *
 * When mounted for a `guided-flow` tab (`flowRef` + `initialSetupTarget`),
 * this surface hosts the active setup flow and handles finishing, retry on
 * project-open failure, and discarding drafts on "Change flow".
 */

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { CreativeContext } from "@nodetool-ai/protocol";
import { createNative3DGame, createTopDownRoomGame } from "@nodetool-ai/game-runtime";

import {
  AlertBanner,
  Box,
  EditorButton,
  FlexColumn,
  SPACING
} from "../ui_primitives";
import type { Workflow } from "../../stores/ApiTypes";
import {
  examplePackageName,
  exampleSeedRef
} from "../../utils/exampleWorkflow";
import type { BuildFromPlanResult } from "../../hooks/workflow/useBuildFromPlan";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  LOOSE_PROJECT_ID,
  PROJECT_NEW_REF,
  tabId,
  useWorkspaceTabsStore,
  type GuidedFlowTarget
} from "../../stores/WorkspaceTabsStore";
import { useOpenProject, useProjectSummaries } from "../../hooks/useProjects";
import useOnboardingStore, {
  isOnboardingFinished
} from "../../stores/OnboardingStore";
import { noteFirstRunViewed } from "../../lib/analytics";
import HomeSetupMenu from "../onboarding/HomeSetupMenu";
import ReportBugButton from "../support/ReportBugButton";
import { openPageTab } from "../workspace/openPageTab";
import StoryboardSetupHost from "../setup/storyboard/StoryboardSetupHost";
import VideoSetupHost from "../setup/video/VideoSetupHost";
import ScriptSetupHost from "../setup/script/ScriptSetupHost";
import WorkflowSetupHost from "../setup/workflow/WorkflowSetupHost";
import GameSetupHost from "../setup/game/GameSetupHost";
import AppSetupHost, { type BuiltApp } from "../setup/app/AppSetupHost";
import type { GameStartAlternative } from "../setup/game/IdeaStep";
import type { BuildGameResult } from "../../hooks/game/useBuildGame";
import EntitySetupHost from "../setup/entity/EntitySetupHost";
import { newScriptSetupDocument } from "../setup/script/useScriptSetupFlow";
import { useCreateScript } from "../../editor_host/script/useScripts";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { trpcClient } from "../../trpc/client";
import { newDocumentId } from "../../lib/newDocumentId";
import { projectNameFromPrompt } from "./projectStarters";
import "./NewProjectSurface.css";

const COLUMN_WIDTH = 1200;
const CreateSurface = lazy(() => import("../create/CreateSurface"));

type SetupTarget = GuidedFlowTarget;

const SETUP_TARGET_STORAGE_KEY = "nodetool-guided-setup-target";
const SETUP_TARGET_KINDS: ReadonlySet<string> = new Set([
  "entity",
  "storyboard",
  "video",
  "script",
  "workflow",
  "game",
  "app"
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Restore a guided target carried over from the former single-tab storage. */
const readSetupTarget = (): SetupTarget | null => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(SETUP_TARGET_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || stored["version"] !== 1) {
      return null;
    }
    const value = stored["target"];
    if (
      !isRecord(value) ||
      typeof value["kind"] !== "string" ||
      !SETUP_TARGET_KINDS.has(value["kind"]) ||
      typeof value["id"] !== "string" ||
      typeof value["projectId"] !== "string" ||
      typeof value["name"] !== "string" ||
      typeof value["ownsProject"] !== "boolean" ||
      (value["initialAssetId"] !== undefined &&
        typeof value["initialAssetId"] !== "string") ||
      (value["initialDescriptor"] !== undefined &&
        typeof value["initialDescriptor"] !== "string")
    ) {
      return null;
    }
    return {
      kind: value["kind"] as SetupTarget["kind"],
      id: value["id"],
      projectId: value["projectId"],
      name: value["name"],
      ownsProject: value["ownsProject"],
      ...(typeof value["initialAssetId"] === "string" && {
        initialAssetId: value["initialAssetId"]
      }),
      ...(typeof value["initialDescriptor"] === "string" && {
        initialDescriptor: value["initialDescriptor"]
      })
    };
  } catch {
    return null;
  }
};

const writeSetupTarget = (target: SetupTarget | null): void => {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (target) {
      window.sessionStorage.setItem(
        SETUP_TARGET_STORAGE_KEY,
        JSON.stringify({ version: 1, target })
      );
    } else {
      window.sessionStorage.removeItem(SETUP_TARGET_STORAGE_KEY);
    }
  } catch {
    // Storage may be unavailable.
  }
};

/** Which tab a finished flow opens. */
const SETUP_TAB_TYPE = {
  storyboard: "storyboard",
  video: "timeline",
  script: "script",
  workflow: "workflow",
  game: "game",
  app: "application"
} as const;

/** What a flow makes, in the creator's words. */
const setupKindTranslationKey: Record<SetupTarget["kind"], string> = {
  entity: "entity",
  storyboard: "storyboard",
  video: "video",
  script: "script",
  workflow: "workflow",
  game: "game",
  app: "app"
};

/** Drop the draft document a guided flow made. */
const deleteSetupDocument = async (target: SetupTarget): Promise<void> => {
  if (target.kind === "entity" || target.kind === "app") {
    return;
  }
  if (target.kind === "storyboard") {
    await trpcClient.storyboards.delete.mutate({ id: target.id });
    return;
  }
  if (target.kind === "script") {
    await trpcClient.scripts.delete.mutate({ id: target.id });
    return;
  }
  if (target.kind === "video") {
    await trpcClient.timeline.delete.mutate({ id: target.id });
    return;
  }
  await trpcClient.workflows.delete.mutate({ id: target.id });
};

/** What a graph build got wrong, one line each. Empty on a clean build. */
const buildFailures = (result: BuildFromPlanResult, t: TFunction): string[] => {
  const lines: string[] = [];
  if (result.issues.length > 0) {
    lines.push(
      t("pass3_32.projects.home.buildFailures.connections", {
        count: result.issues.length
      })
    );
  }
  if (result.validationErrors.length > 0) {
    lines.push(
      t("pass3_32.projects.home.buildFailures.validation", {
        errors: result.validationErrors.join("; ")
      })
    );
  }
  const run = result.testRun;
  if (run.error) {
    lines.push(
      t("pass3_32.projects.home.buildFailures.runRefused", { error: run.error })
    );
  }
  return lines;
};

/** What a game build could not draw, one line. Empty when every slot drew. */
const gameBuildFailures = (game: BuildGameResult, t: TFunction): string[] =>
  game.failures.length === 0
    ? []
    : [
        t("pass3_32.projects.home.buildFailures.gameArt", {
          count: game.failures.length,
          slots: game.failures.map((failure) => failure.slot).join(", "),
          reason: game.failures[0]?.reason ?? ""
        })
      ];

/** Remove the workflow row that carried a finished Game flow. */
const discardGameSetupWorkflow = async (workflowId: string): Promise<void> => {
  try {
    await trpcClient.workflows.delete.mutate({ id: workflowId });
  } catch {
    // The game opened; an orphaned setup row is harmless.
  }
};

const HomeCreateFeed = () => {
  const { t } = useTranslation();
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const scopedProjectId =
    activeProjectId && activeProjectId !== LOOSE_PROJECT_ID
      ? activeProjectId
      : personalProjectId;
  const summaries = useProjectSummaries();
  const projectName =
    summaries.data?.find((detail) => detail.project.id === scopedProjectId)
      ?.project.name ??
    t("pass3_34.projects.selector.personal", "Personal");
  const showFirstRun = useOnboardingStore(
    (state) =>
      !state.firstResult &&
      !isOnboardingFinished({
        completedSteps: state.completedSteps,
        dismissed: state.dismissed
      })
  );

  useEffect(() => {
    if (showFirstRun) {
      noteFirstRunViewed();
    }
  }, [showFirstRun]);

  return (
    <Box className="proto-home nt-web-new-project-surface-3e2aa9-sx-1">
      <Suspense fallback={null}>
        <CreateSurface
          home
          projectName={projectName}
          headerAction={<HomeSetupMenu />}
        />
      </Suspense>
    </Box>
  );
};

interface NewProjectSurfaceProps {
  flowRef?: string;
  initialSetupTarget?: SetupTarget | null;
  /** False while this workspace tab is hidden behind another one. */
  active?: boolean;
}

const GuidedFlowSurface = ({
  flowRef,
  initialSetupTarget,
  active = true
}: NewProjectSurfaceProps) => {
  const { t } = useTranslation();
  const setupKindName = useCallback(
    (kind: SetupTarget["kind"]) =>
      t(`pass3_32.projects.home.flowNames.${setupKindTranslationKey[kind]}`),
    [t]
  );
  const [starting, setStarting] = useState(false);
  const [setupTarget, setSetupTarget] = useState<SetupTarget | null>(
    initialSetupTarget ?? null
  );
  const setupTargetRef = useRef<SetupTarget | null>(setupTarget);

  const guidedTabActive = useWorkspaceTabsStore(
    (state) =>
      !flowRef ||
      state.activeTabId === tabId("guided-flow", flowRef) ||
      (setupTarget !== null &&
        setupTarget.kind in SETUP_TAB_TYPE &&
        state.activeTabId ===
          tabId(
            SETUP_TAB_TYPE[setupTarget.kind as keyof typeof SETUP_TAB_TYPE],
            setupTarget.id
          ))
  );
  const guidedTabActiveRef = useRef(guidedTabActive);
  guidedTabActiveRef.current = guidedTabActive;

  const [heldFinish, setHeldFinish] = useState<{
    result?: BuildFromPlanResult | null;
    game?: BuildGameResult;
    app?: BuiltApp;
  } | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);

  const summaries = useProjectSummaries();
  const createScript = useCreateScript();
  const createWorkflow = useWorkflowManager((state) => state.create);
  const openProject = useOpenProject();
  const closeTab = useWorkspaceTabsStore((state) => state.closeTab);
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const hasHomeTab = useWorkspaceTabsStore((state) =>
    state.tabs.some((tab) => tab.id === tabId("project-new", PROJECT_NEW_REF))
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const setActiveTab = useWorkspaceTabsStore((state) => state.setActiveTab);
  const setActiveProjectId = useWorkspaceTabsStore(
    (state) => state.setActiveProjectId
  );
  const setGuidedFlowTarget = useWorkspaceTabsStore(
    (state) => state.setGuidedFlowTarget
  );
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const showDocumentProject = useCallback(
    async (projectId: string, fallbackName: string): Promise<boolean> => {
      if (projectId === LOOSE_PROJECT_ID || projectId === activeProjectId) {
        return true;
      }
      const match = (summaries.data ?? []).find(
        (summary) => summary.project.id === projectId
      );
      return openProject({
        id: projectId,
        name: match?.project.name ?? fallbackName
      });
    },
    [activeProjectId, openProject, summaries.data]
  );

  const applySetupTarget = useCallback(
    (next: SetupTarget | null) => {
      const target: SetupTarget | null =
        next && !next.carried
          ? {
              ...next,
              carried: setupTargetRef.current?.carried ?? {
                references: [],
                entityIds: []
              }
            }
          : next;
      if (flowRef) {
        setupTargetRef.current = target;
        setSetupTarget(target);
        setGuidedFlowTarget(flowRef, target);
      } else if (target) {
        if (!hasHomeTab) {
          openTab({
            type: "project-new",
            ref: PROJECT_NEW_REF,
            mode: "view",
            title: t("pass3_32.projects.home.homeTab")
          });
        }
        const ref = crypto.randomUUID();
        const id = openTab({
          type: "guided-flow",
          ref,
          mode: "edit",
          title: target.name,
          projectId: target.projectId,
          setupTarget: target
        });
        setActiveTab(id);
      }
    },
    [flowRef, hasHomeTab, openTab, setActiveTab, setGuidedFlowTarget, t]
  );

  const reportEntryFailure = useCallback(
    (flow: string, error: unknown) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("pass3_32.projects.home.startFlowError", {
          flow: t(`pass3_32.projects.home.flowNames.${flow}`, {
            defaultValue: flow
          }),
          error: error instanceof Error ? error.message : String(error)
        })
      });
    },
    [addNotification, t]
  );

  const handleSetupFinished = useCallback(
    async (
      result?: BuildFromPlanResult | null,
      game?: BuildGameResult,
      app?: BuiltApp
    ) => {
      const target = setupTargetRef.current;
      if (!target || target.kind === "entity") {
        return;
      }
      if (target.kind === "app" && !app) {
        return;
      }
      if (target.kind === "game" && !game) {
        return;
      }
      if (!guidedTabActiveRef.current) {
        setHeldFinish({ result, game, app });
        return;
      }
      if (!(await showDocumentProject(target.projectId, target.name))) {
        setHeldFinish({ result, game, app });
        setFinishError(
          t("pass3_32.projects.home.finishProjectOpenError", {
            kind: setupKindName(target.kind)
          })
        );
        return;
      }
      setFinishError(null);
      const failures = game
        ? gameBuildFailures(game, t)
        : result
          ? buildFailures(result, t)
          : [];
      if (failures.length > 0) {
        addNotification({
          type: "warning",
          alert: true,
          content: t("pass3_32.projects.home.openedWithBuildFailures", {
            kind: setupKindName(target.kind),
            failures: failures.join(" ")
          })
        });
      }
      openTab({
        type: SETUP_TAB_TYPE[target.kind],
        ref: game ? game.gameId : app ? app.appId : target.id,
        mode: app ? "view" : "edit",
        title: game ? game.name : app ? app.name : target.name,
        projectId: target.projectId
      });
      if (game) {
        await discardGameSetupWorkflow(target.id);
      }
      if (failures.length === 0) {
        useOnboardingStore.getState().markStep("start-guided-flow");
      }
      applySetupTarget(null);
      if (flowRef) closeTab(tabId("guided-flow", flowRef));
    },
    [
      addNotification,
      applySetupTarget,
      closeTab,
      flowRef,
      openTab,
      showDocumentProject,
      setupKindName,
      t
    ]
  );

  useEffect(() => {
    if (heldFinish && guidedTabActive && finishError === null) {
      setHeldFinish(null);
      void handleSetupFinished(
        heldFinish.result,
        heldFinish.game,
        heldFinish.app
      );
    }
  }, [finishError, guidedTabActive, handleSetupFinished, heldFinish]);

  const retryFinish = useCallback(() => {
    const held = heldFinish;
    setHeldFinish(null);
    setFinishError(null);
    void handleSetupFinished(held?.result, held?.game, held?.app);
  }, [handleSetupFinished, heldFinish]);

  const handleAppFinished = useCallback(
    (app: BuiltApp) => {
      void handleSetupFinished(null, undefined, app);
    },
    [handleSetupFinished]
  );

  const handleGameFinished = useCallback(
    (game: BuildGameResult) => {
      void handleSetupFinished(null, game);
    },
    [handleSetupFinished]
  );

  const startBlankGame = useCallback(
    async (kind: GameStartAlternative) => {
      const target = setupTargetRef.current;
      if (!target || target.kind !== "game") {
        return;
      }
      const dimension = kind === "blank-3d" ? "3d" : "2d";
      const created = await trpcClient.games.create.mutate({
        projectId: target.projectId,
        name: target.name,
        dimension,
        document:
          dimension === "3d"
            ? createNative3DGame(newDocumentId())
            : createTopDownRoomGame(newDocumentId())
      });
      await handleSetupFinished(null, {
        gameId: created.game.id,
        name: created.game.name || target.name,
        projectId: target.projectId,
        failures: [],
        skipped: []
      });
    },
    [handleSetupFinished]
  );

  const handleEntityFinished = useCallback(() => {
    useOnboardingStore.getState().markStep("start-guided-flow");
    applySetupTarget(null);
    openPageTab("entities");
    if (flowRef) closeTab(tabId("guided-flow", flowRef));
  }, [applySetupTarget, closeTab, flowRef]);

  const handleChangeFlow = useCallback(async () => {
    const target = setupTargetRef.current;
    if (!target) {
      return;
    }
    await deleteSetupDocument(target);
    if (target.ownsProject) {
      await trpcClient.projects.delete.mutate({ id: target.projectId });
      if (flowRef) {
        openTab({
          type: "guided-flow",
          ref: flowRef,
          projectId: personalProjectId ?? LOOSE_PROJECT_ID
        });
        setActiveProjectId(personalProjectId);
      }
    }
    applySetupTarget(null);
    if (flowRef) {
      closeTab(tabId("guided-flow", flowRef));
    }
  }, [
    applySetupTarget,
    closeTab,
    flowRef,
    openTab,
    personalProjectId,
    setActiveProjectId
  ]);

  const startWorkflowFromExample = useCallback(
    async (example: Workflow): Promise<string | null> => {
      const placeholder = setupTargetRef.current;
      if (!placeholder || placeholder.kind !== "workflow") {
        return null;
      }
      const tags = example.tags ?? [];
      const copy = await createWorkflow(
        {
          name: example.name,
          description: example.description,
          package_name: example.package_name,
          tags: tags.includes("example") ? tags : [...tags, "example"],
          access: "private",
          project_id: placeholder.projectId
        },
        examplePackageName(example),
        exampleSeedRef(example)
      );
      applySetupTarget({
        kind: "workflow",
        id: copy.id,
        projectId: placeholder.projectId,
        name: copy.name || example.name,
        ownsProject: placeholder.ownsProject
      });
      try {
        await deleteSetupDocument(placeholder);
      } catch (error) {
        addNotification({
          type: "warning",
          alert: true,
          content: t("flowShell.notices.exampleCleanupFailed", {
            name: placeholder.name,
            detail: error instanceof Error ? error.message : String(error)
          })
        });
      }
      return copy.id;
    },
    [addNotification, applySetupTarget, createWorkflow, t]
  );

  const startScriptFromVideo = useCallback(
    async (brief: string, creativeContext?: CreativeContext) => {
      const target = setupTargetRef.current;
      if (!target || starting) {
        return;
      }
      const text = brief.trim();
      const name =
        text.length > 0 ? projectNameFromPrompt(text, null) : target.name;
      setStarting(true);
      try {
        const script = await createScript.mutateAsync({
          name,
          projectId: target.projectId,
          document: newScriptSetupDocument(text, {
            attachments: (target.carried?.references ?? []).map(
              ({ uri, name: fileName, type }) => ({
                uri,
                name: fileName,
                contentType: type
              })
            ),
            entityIds: target.carried?.entityIds ?? [],
            creativeContext
          })
        });
        applySetupTarget({
          kind: "script",
          id: script.id,
          projectId: target.projectId,
          name,
          ownsProject: target.ownsProject
        });
        await deleteSetupDocument(target).catch(() => undefined);
      } catch (error) {
        reportEntryFailure("script", error);
      } finally {
        setStarting(false);
      }
    },
    [applySetupTarget, createScript, reportEntryFailure, starting]
  );

  const retryFinishRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (finishError === null) {
      return;
    }
    const focused = document.activeElement;
    if (focused === null || focused === document.body) {
      retryFinishRef.current?.focus();
    }
  }, [finishError]);

  if (setupTarget && finishError) {
    return (
      <FlexColumn gap={SPACING.md} style={{ maxWidth: COLUMN_WIDTH }} className="nt-web-new-project-surface-3e2aa9-sx-2">
        <AlertBanner
          severity="error"
          title={t("pass3_32.projects.home.openFailureTitle")}
          action={
            <ReportBugButton
              label={t("pass3_32.projects.home.reportFailure")}
              variant="outlined"
              size="small"
              context={{
                source: "manual",
                summary: t("pass3_32.projects.home.guidedFlowOpenFailure", {
                  kind: setupKindName(setupTarget.kind)
                }),
                errorText: finishError
              }}
            />
          }
        >
          {finishError}
        </AlertBanner>
        <EditorButton
          ref={retryFinishRef}
          variant="contained"
          onClick={retryFinish}
          className="nt-web-new-project-surface-3e2aa9-sx-3"
        >
          {t("pass3_32.projects.home.openDocument", {
            kind: setupKindName(setupTarget.kind)
          })}
        </EditorButton>
      </FlexColumn>
    );
  }

  if (setupTarget) {
    if (setupTarget.kind === "entity") {
      return (
        <EntitySetupHost
          projectId={setupTarget.projectId}
          draftKey={flowRef}
          initialDescriptor={setupTarget.initialDescriptor ?? ""}
          initialAssetId={setupTarget.initialAssetId}
          onFinish={handleEntityFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "video") {
      return (
        <VideoSetupHost
          sequenceId={setupTarget.id}
          active={active}
          onFinish={handleSetupFinished}
          onStartFromScript={(brief, creativeContext) =>
            void startScriptFromVideo(brief, creativeContext)
          }
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "script") {
      return (
        <ScriptSetupHost
          scriptId={setupTarget.id}
          onFinish={handleSetupFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "game") {
      return (
        <GameSetupHost
          workflowId={setupTarget.id}
          projectId={setupTarget.projectId}
          onStartAlternative={startBlankGame}
          onFinish={handleGameFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "app") {
      return (
        <AppSetupHost
          projectId={setupTarget.projectId}
          draftKey={flowRef}
          initialBrief={setupTarget.initialDescriptor ?? ""}
          onFinish={handleAppFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    if (setupTarget.kind === "workflow") {
      return (
        <WorkflowSetupHost
          workflowId={setupTarget.id}
          onStartFromExample={startWorkflowFromExample}
          onFinish={handleSetupFinished}
          onChangeFlow={handleChangeFlow}
        />
      );
    }
    return (
      <StoryboardSetupHost
        boardId={setupTarget.id}
        onFinish={handleSetupFinished}
        onChangeFlow={handleChangeFlow}
      />
    );
  }

  return <HomeCreateFeed />;
};

const NewProjectSurface = (props: NewProjectSurfaceProps) => {
  const { t } = useTranslation();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const setActiveTab = useWorkspaceTabsStore((state) => state.setActiveTab);
  const hasHomeTab = useWorkspaceTabsStore((state) =>
    state.tabs.some((tab) => tab.id === tabId("project-new", PROJECT_NEW_REF))
  );

  // Carry an in-progress flow from the former single-tab session storage into
  // a normal guided tab once.
  useEffect(() => {
    if (props.flowRef || props.initialSetupTarget) {
      return;
    }
    const legacyTarget = readSetupTarget();
    if (!legacyTarget) {
      return;
    }
    writeSetupTarget(null);
    if (!hasHomeTab) {
      openTab({
        type: "project-new",
        ref: PROJECT_NEW_REF,
        mode: "view",
        title: t("pass3_32.projects.home.homeTab")
      });
    }
    const ref = crypto.randomUUID();
    const id = openTab({
      type: "guided-flow",
      ref,
      mode: "edit",
      title: legacyTarget.name,
      projectId: legacyTarget.projectId,
      setupTarget: legacyTarget
    });
    setActiveTab(id);
  }, [hasHomeTab, openTab, props.flowRef, props.initialSetupTarget, setActiveTab, t]);

  if (props.flowRef || props.initialSetupTarget) {
    return <GuidedFlowSurface {...props} />;
  }

  return <HomeCreateFeed />;
};

export default NewProjectSurface;
