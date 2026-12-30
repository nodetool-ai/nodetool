/**
 * The guided-flow starters behind the `+ New` menu's first section.
 *
 * One starter per entry card creates a document in the selected project with
 * its stage already at `idea`, then opens the flow in a tab.
 */

import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { DEFAULT_NATIVE_GAME_TEMPLATE } from "@nodetool-ai/protocol";
import {
  writeGameSetup,
  writeWorkflowSetup
} from "@nodetool-ai/protocol/api-schemas/workflows.js";

import { useCreateStoryboard } from "../../editor_host/storyboard/useStoryboards";
import { useCreateScript } from "../../editor_host/script/useScripts";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { useEntityLibraryStore } from "../../stores/EntityLibraryStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { ENTRY_CARDS, type EntryFlowId } from "../setup/entryCards";
import { GUIDED_FLOW_ICONS } from "./menuIcons";
import { newStoryboardSetupDocument } from "../setup/storyboard/useStoryboardSetupFlow";
import { newScriptSetupDocument } from "../setup/script/useScriptSetupFlow";
import { openPageTab } from "./openPageTab";
import { openCreateSession } from "../create/openCreateSession";

export interface GuidedFlowStarter {
  id: EntryFlowId;
  title: string;
  description: string;
  icon: ReactNode;
  /**
   * Start in the selected project, or the supplied project id. Resolves to
   * whether the flow opened; a failure has already been shown as a toast.
   */
  start: (projectId?: string) => Promise<boolean>;
}

/**
 * What the menu names one of the cards. "Image", "Video" and "Read aloud"
 * keep their entry-card titles across the Home card and the `+ New` menu, and
 * each opens a new Create tab in that mode;
 * "New sketch" and "New timeline" in the blank-document column open those
 * editors directly.
 */
const MENU_TITLES: Partial<Record<EntryFlowId, string>> = {};

export interface GuidedFlowStarters {
  starters: readonly GuidedFlowStarter[];
  /** The flow being created right now, if any — callers disable while set. */
  starting: EntryFlowId | null;
}

/**
 * The nine guided starters, each reporting failure as a toast rather than a
 * dead click. `onStarted` lets the caller close its own menu when one lands.
 *
 * Clicking a starter creates its document in the selected project.
 */
export const useGuidedFlowStarters = (
  onStarted?: () => void
): GuidedFlowStarters => {
  const [starting, setStarting] = useState<EntryFlowId | null>(null);

  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const openTab = useWorkspaceTabsStore((state) => state.openForegroundTab);
  const createStoryboard = useCreateStoryboard();
  const createScript = useCreateScript();
  const createWorkflow = useWorkflowManager((state) => state.create);

  const runStart = useCallback(
    async (id: EntryFlowId, start: () => Promise<void>): Promise<boolean> => {
      setStarting(id);
      try {
        await start();
        onStarted?.();
        return true;
      } catch (error) {
        addNotification({
          type: "error",
          alert: true,
          content: `Could not start the guided flow: ${
            error instanceof Error ? error.message : "unknown error"
          }`
        });
        return false;
      } finally {
        setStarting(null);
      }
    },
    [addNotification, onStarted]
  );

  const startStoryboard = useCallback(
    (projectIdOverride?: string) =>
      runStart("storyboard", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        const created = await createStoryboard.mutateAsync({
          name: "Untitled storyboard",
          projectId,
          document: newStoryboardSetupDocument("")
        });
        openTab({
          type: "storyboard",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runStart, createStoryboard, openTab]
  );

  const startVideo = useCallback(
    (projectIdOverride?: string) =>
      runStart("video", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        await openCreateSession(projectId, { mode: "video" });
      }),
    [runStart]
  );

  const startScript = useCallback(
    (projectIdOverride?: string) =>
      runStart("script", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        const created = await createScript.mutateAsync({
          name: "Untitled script",
          projectId,
          document: newScriptSetupDocument("")
        });
        openTab({
          type: "script",
          ref: created.id,
          mode: "edit",
          title: created.name,
          projectId: created.projectId
        });
      }),
    [runStart, createScript, openTab]
  );

  const startSpeech = useCallback(
    (projectIdOverride?: string) =>
      runStart("speech", async () => {
        await openCreateSession(projectIdOverride ?? creationProjectId(), { mode: "audio" });
      }),
    [runStart]
  );

  const startImage = useCallback(
    (projectIdOverride?: string) =>
      runStart("image", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        await openCreateSession(projectId, { mode: "image" });
      }),
    [runStart]
  );

  const startWorkflow = useCallback(
    (projectIdOverride?: string) =>
      runStart("workflow", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        const created = await createWorkflow({
          name: "Untitled workflow",
          description: "",
          tags: [],
          access: "private",
          project_id: projectId,
          settings: writeWorkflowSetup({}, { stage: "idea", brief: "" })
        });
        openTab({
          type: "workflow",
          ref: created.id,
          mode: "edit",
          title: created.name || "Untitled workflow",
          projectId
        });
      }),
    [runStart, createWorkflow, openTab]
  );

  // The Game flow's document is a workflow row carrying `settings.game`; the
  // workflow tab hosts the flow until the build opens the game.
  const startGame = useCallback(
    (projectIdOverride?: string) =>
      runStart("game", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        const created = await createWorkflow({
          name: "Untitled game",
          description: "",
          tags: [],
          access: "private",
          project_id: projectId,
          settings: writeGameSetup(
            {},
            { stage: "idea", brief: "", template: DEFAULT_NATIVE_GAME_TEMPLATE }
          )
        });
        openTab({
          type: "workflow",
          ref: created.id,
          mode: "edit",
          title: created.name || "Untitled game",
          projectId
        });
      }),
    [runStart, createWorkflow, openTab]
  );

  // The App flow creates nothing until its build is green, so the menu opens
  // the flow itself in a guided tab rather than a document.
  const startApp = useCallback(
    (projectIdOverride?: string) =>
      runStart("app", async () => {
        const projectId = projectIdOverride ?? creationProjectId();
        openTab({
          type: "guided-flow",
          ref: crypto.randomUUID(),
          mode: "edit",
          title: "New app",
          projectId,
          setupTarget: {
            kind: "app",
            id: crypto.randomUUID(),
            projectId,
            name: "New app",
            ownsProject: false
          }
        });
      }),
    [runStart, openTab]
  );

  // Entities have no document tab — the library is their surface — so the
  // starter opens it already in the guided `Add entity` steps.
  const startEntity = useCallback(
    () =>
      runStart("entity", async () => {
        useEntityLibraryStore.getState().requestCreate();
        openPageTab("entities");
      }),
    [runStart]
  );

  const starters = useMemo<readonly GuidedFlowStarter[]>(() => {
    const startById: Record<
      EntryFlowId,
      (projectId?: string) => Promise<boolean>
    > = {
      entity: startEntity,
      storyboard: startStoryboard,
      video: startVideo,
      script: startScript,
      speech: startSpeech,
      image: startImage,
      workflow: startWorkflow,
      game: startGame,
      app: startApp
    };
    return ENTRY_CARDS.map((card) => {
      const title = MENU_TITLES[card.id] ?? card.title;
      return {
        id: card.id,
        title,
        description: card.description ?? "",
        icon: GUIDED_FLOW_ICONS[card.id],
        start: (projectId?: string) => startById[card.id](projectId)
      };
    });
  }, [
    onStarted,
    startApp,
    startEntity,
    startGame,
    startImage,
    startScript,
    startSpeech,
    startStoryboard,
    startVideo,
    startWorkflow
  ]);

  return {
    starters,
    starting
  };
};
