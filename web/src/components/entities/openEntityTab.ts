import type { Entity } from "@nodetool-ai/protocol";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";

type OpenableEntity = Pick<Entity, "id" | "name"> & {
  readonly project_id?: string | null;
};

/** Open (or focus) a reference's editor tab in the workspace. */
export function openEntityTab(
  entity: OpenableEntity,
  projectId?: string
): string {
  const state = useWorkspaceTabsStore.getState();
  const scopedProjectId =
    (projectId && projectId !== LOOSE_PROJECT_ID ? projectId : undefined) ??
    (entity.project_id && entity.project_id !== LOOSE_PROJECT_ID
      ? entity.project_id
      : undefined) ??
    state.activeProjectId ??
    state.personalProjectId ??
    undefined;

  return state.openTab({
    type: "entity",
    ref: entity.id,
    mode: "edit",
    title: entity.name.trim() || "Untitled",
    projectId: scopedProjectId
  });
}
