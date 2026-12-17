/**
 * tRPC hooks for projects, plus session restoration across the persisted tab
 * store and server-side resource ownership checks.
 */

import { useCallback, useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ApiErrorCode,
  isTRPCErrorWithCode
} from "@nodetool-ai/protocol/api-schemas";

import { trpc, trpcClient } from "../trpc/client";
import {
  LOOSE_PROJECT_ID,
  PROJECT_NEW_REF,
  useWorkspaceTabsStore,
  type ProjectTabDocument,
  type WorkspaceTab,
  type WorkspaceTabType
} from "../stores/WorkspaceTabsStore";
import { useNotificationStore } from "../stores/NotificationStore";
import { exportProjectFile, importProjectFile } from "../utils/projectArchive";

/**
 * Open the surface a project is started from. One tab, so every entry point —
 * the project selector, the list's ghost card, its header button — lands on
 * the same one rather than stacking copies.
 */
export const useOpenNewProjectTab = () => {
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  return useCallback(
    () =>
      openTab({
        type: "project-new",
        ref: PROJECT_NEW_REF,
        mode: "view",
        title: "Home"
      }),
    [openTab]
  );
};

/** How often the project list is read again while a folder reports a move. */
const MOVING_FILES_POLL_MS = 2_000;

/** Whether the folder of a project reports files being moved into it. */
const isMovingFiles = (project: {
  folder?: { moving?: unknown } | null;
}): boolean => Boolean(project.folder?.moving);

export const useProjects = () =>
  trpc.projects.list.useQuery(
    {},
    {
      staleTime: 30_000,
      // The move runs on the server with no event of its own, so its
      // progress is read again until no folder reports one.
      refetchInterval: (query) =>
        query.state.data?.some(isMovingFiles) ? MOVING_FILES_POLL_MS : false
    }
  );

/** Archived projects are deliberately separate from the normal selector list. */
export const useArchivedProjects = () =>
  trpc.projects.archived.useQuery({}, { staleTime: 30_000 });

/** Every project with the status and spend its card shows. */
export const useProjectSummaries = () =>
  trpc.projects.summaries.useQuery(
    {},
    {
      staleTime: 15_000,
      refetchInterval: (query) =>
        query.state.data?.some((detail) => isMovingFiles(detail.project))
          ? MOVING_FILES_POLL_MS
          : false
    }
  );

/** Documents in no project — the list's "Not in a project" strip. */
export const useUnassignedDocuments = () =>
  trpc.projects.unassigned.useQuery({}, { staleTime: 15_000 });

export const useInvalidateProjects = () => {
  const utils = trpc.useUtils();
  return useCallback(() => {
    void utils.projects.list.invalidate();
    void utils.projects.archived.invalidate();
    void utils.projects.summaries.invalidate();
    void utils.projects.unassigned.invalidate();
    // Every id — an open overview tab has no refetch trigger of its own, so a
    // targeted invalidate (rather than this blanket one) would leave it stale.
    void utils.projects.get.invalidate();
    void utils.projects.documentPage.invalidate();
  }, [utils]);
};

export const useCreateProject = () => {
  const invalidate = useInvalidateProjects();
  return trpc.projects.create.useMutation({ onSuccess: invalidate });
};

/** Open an existing local folder as a project. Local installs only. */
export const useOpenProjectFolder = () => {
  const invalidate = useInvalidateProjects();
  return trpc.projects.openFolder.useMutation({ onSuccess: invalidate });
};

/** Point a project whose folder moved at its new place. */
export const useRelocateProject = () => {
  const invalidate = useInvalidateProjects();
  return trpc.projects.relocate.useMutation({ onSuccess: invalidate });
};

export const useAssignDocument = () => {
  const invalidate = useInvalidateProjects();
  return trpc.projects.assignDocument.useMutation({ onSuccess: invalidate });
};

export const useArchiveProject = () => {
  const invalidate = useInvalidateProjects();
  return trpc.projects.archive.useMutation({ onSuccess: invalidate });
};

export const useRestoreProject = () => {
  const invalidate = useInvalidateProjects();
  return trpc.projects.restore.useMutation({ onSuccess: invalidate });
};

/**
 * Download a project as a `.nodetool-project` file. `collectLinked` copies
 * linked files into the project folder first. Without it, a project with
 * linked files fails with `ProjectLinkedFilesError`.
 */
export const useExportProject = () =>
  useMutation({
    mutationFn: (project: { id: string; name: string; collectLinked?: boolean }) =>
      exportProjectFile(project.id, project.name, {
        collectLinked: project.collectLinked ?? false
      })
  });

/** Copy every file a project links from outside its folder into the folder. */
export const useCollectProjectFiles = () => {
  const queryClient = useQueryClient();
  return trpc.assets.collect.useMutation({
    // Collected assets now name a file in the folder instead of a link.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    }
  });
};

/** Create a new project from a `.nodetool-project` file. */
export const useImportProject = () => {
  const invalidate = useInvalidateProjects();
  return useMutation({ mutationFn: importProjectFile, onSuccess: invalidate });
};

export const useDeleteProject = () => {
  const invalidate = useInvalidateProjects();
  const closeProject = useWorkspaceTabsStore((state) => state.closeProject);
  return trpc.projects.delete.useMutation({
    onSuccess: (_result, variables) => {
      closeProject(variables.id);
      invalidate();
    }
  });
};

/**
 * Most recently *requested* project id, shared across every `useOpenProject`
 * instance. Two components (the list surface, the scope chip) each mount
 * their own instance of the hook, so the guard has to live at module scope
 * rather than per-instance — otherwise a click through one component can't
 * see a later click through the other, and both resolutions would fire.
 */
let latestRequestedId: string | null = null;

type RestorableTabType = Exclude<
  WorkspaceTabType,
  | "skill"
  | "page"
  | "project-list"
  | "project"
  | "project-new"
  | "create"
  | "guided-flow"
  | "example-app"
  | "entity"
>;

const isRestorableType = (
  type: WorkspaceTabType
): type is RestorableTabType => {
  switch (type) {
    case "workflow":
    case "image":
    case "svg":
    case "sketch":
    case "timeline":
    case "storyboard":
    case "script":
    case "jsscript":
    case "audio":
    case "text":
    case "document":
    case "model3d":
    case "application":
    case "chat":
    case "workspace-file":
      return true;
    default:
      return false;
  }
};

/**
 * Open a project from its persisted session. The server's document inventory
 * is not a navigation session: using it here reopened deliberately closed
 * documents and discarded tab types the inventory does not contain.
 *
 * The fetch is async, so two calls can be in flight together (a fast double
 * click, or A then B before A resolves) — including across two separately
 * mounted callers. `latestRequestedId` tracks the most recently *requested*
 * project; a resolution for any other id is stale and no-ops instead of
 * stealing focus back to it. A failed fetch is caught and reported instead of
 * leaving the project silently unopened.
 *
 * Resolves `true` only when the tab group actually opened. A caller that has
 * already committed something to the project — the new-project surface stages
 * its opening turn — needs to tell "opened" from "reported an error" and from
 * "a newer project was requested since"; the callers that merely navigate
 * ignore the value.
 */
export const useOpenProject = () => {
  const openProject = useWorkspaceTabsStore((state) => state.openProject);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  return useCallback(
    async (project: { id: string; name: string }): Promise<boolean> => {
      latestRequestedId = project.id;
      const state = useWorkspaceTabsStore.getState();
      const session = state.projectSessions[project.id];
      const savedTabs = session
        ? session.tabIds
            .map((id) => state.tabs.find((tab) => tab.id === id))
            .filter(
              (tab): tab is WorkspaceTab & { type: RestorableTabType } =>
                tab !== undefined && isRestorableType(tab.type)
            )
            .map((tab) => ({
              type: tab.type,
              ref: tab.ref,
              title: tab.title
            }))
        : [];
      try {
        const documents: ProjectTabDocument[] | undefined = session
          ? await trpcClient.projects.restoreTabs.query({
              id: project.id,
              tabs: savedTabs
            })
          : undefined;
        if (latestRequestedId !== project.id) return false;
        openProject({ ...project, documents });
        return true;
      } catch (error) {
        if (latestRequestedId !== project.id) return false;
        addNotification({
          type: "error",
          alert: true,
          content: `Could not open ${project.name}: ${
            error instanceof Error ? error.message : String(error)
          }`
        });
        return false;
      }
    },
    [addNotification, openProject]
  );
};

/** In-flight project existence checks keyed by project id, shared across selectors. */
const inFlightProjectChecks = new Map<string, Promise<boolean>>();

const checkProjectExists = (projectId: string): Promise<boolean> => {
  const existing = inFlightProjectChecks.get(projectId);
  if (existing) {
    return existing;
  }
  const pending = trpcClient.projects.restoreTabs
    .query({ id: projectId, tabs: [] })
    .then(() => true)
    .catch((error: unknown) => {
      if (isTRPCErrorWithCode(error, ApiErrorCode.NOT_FOUND)) {
        return false;
      }
      // A transient or offline failure does not prove the project is gone.
      return true;
    })
    .finally(() => {
      inFlightProjectChecks.delete(projectId);
    });
  inFlightProjectChecks.set(projectId, pending);
  return pending;
};

/**
 * Reconcile a persisted `activeProjectId` when it is absent from the loaded
 * project list. Only a confirmed `NOT_FOUND` closes the stale project and
 * switches to `fallbackProjectId`; newly created, archived, or unpaged projects
 * and transient errors leave the selection intact.
 */
export const useReconcileActiveProject = (
  projects: readonly { id: string }[] | undefined,
  fallbackProjectId: string | null
): void => {
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const closeProject = useWorkspaceTabsStore((state) => state.closeProject);
  const setActiveProjectId = useWorkspaceTabsStore(
    (state) => state.setActiveProjectId
  );

  useEffect(() => {
    if (
      !projects ||
      !activeProjectId ||
      activeProjectId === LOOSE_PROJECT_ID ||
      activeProjectId === fallbackProjectId ||
      projects.some((project) => project.id === activeProjectId)
    ) {
      return;
    }
    let cancelled = false;
    const candidateId = activeProjectId;
    void checkProjectExists(candidateId).then((exists) => {
      if (cancelled || exists) {
        return;
      }
      if (useWorkspaceTabsStore.getState().activeProjectId !== candidateId) {
        return;
      }
      closeProject(candidateId);
      if (fallbackProjectId) {
        setActiveProjectId(fallbackProjectId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeProjectId,
    closeProject,
    fallbackProjectId,
    projects,
    setActiveProjectId
  ]);
};
