/**
 * Open a project from its card. The project's saved tabs come back, or its
 * most recently edited document when it has none. A project with assets
 * also opens its Assets tab, last, so it takes focus.
 */

import { useCallback, useEffect, useRef } from "react";

import { useWorkspaceTabsStore } from "../stores/WorkspaceTabsStore";
import { useOpenProject } from "./useProjects";
import { PAGE_TAB_TITLES } from "../components/workspace/pageTabs";
import { trpcClient } from "../trpc/client";
import type {
  ProjectDetail,
  ProjectDocument
} from "../components/projects/projectStatus";

/** True when the project holds at least one asset. A failed check is false. */
const projectHasAssets = async (projectId: string): Promise<boolean> => {
  try {
    const result = await trpcClient.assets.list.query({
      project_id: projectId,
      page_size: 1
    });
    return result.assets.length > 0;
  } catch {
    return false;
  }
};

/** The document a project card resumes: the one edited last. */
export const latestProjectDocument = (
  documents: readonly ProjectDocument[]
): ProjectDocument | undefined =>
  documents.reduce<ProjectDocument | undefined>(
    (newest, doc) => (!newest || doc.updatedAt > newest.updatedAt ? doc : newest),
    undefined
  );

export const useResumeProject = (): ((detail: ProjectDetail) => void) => {
  const openProject = useOpenProject();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return useCallback(
    ({ project, documents }: ProjectDetail) => {
      if (!mountedRef.current) {
        return;
      }
      void Promise.all([
        openProject(project),
        projectHasAssets(project.id)
      ]).then(([opened, hasAssets]) => {
        if (!mountedRef.current || !opened) {
          return;
        }
        const latest = latestProjectDocument(documents);
        if (useWorkspaceTabsStore.getState().activeTabId === null && latest) {
          openTab({
            type: latest.type,
            ref: latest.ref,
            title: latest.name,
            projectId: project.id
          });
        }
        if (!hasAssets) {
          return;
        }
        // The Assets tab opens last, so it is the focused tab.
        openTab({
          type: "page",
          ref: "assets",
          mode: "view",
          title: PAGE_TAB_TITLES.assets,
          projectId: project.id
        });
      });
    },
    [openProject, openTab]
  );
};
