/**
 * Single source of truth for chrome that appears only inside Edit.
 *
 * The bottom panel (activity, logs, trace) shows only when the active tab is
 * an editable document, scene or workflow in Edit mode. Tabs are always shown.
 */
import type {
  WorkspaceTab,
  WorkspaceTabType
} from "../../stores/WorkspaceTabsStore";

const NON_EDIT_CHROME_TAB_TYPES: ReadonlySet<WorkspaceTabType> = new Set([
  "page",
  "project-new",
  "project",
  "project-list",
  "create",
  "chat",
  "example-app",
  "guided-flow"
]);

/** True when the active tab is an editable document/scene/workflow in Edit mode. */
export const isInEditMode = (
  activeTab: Pick<WorkspaceTab, "type" | "mode"> | null | undefined
): boolean =>
  Boolean(
    activeTab &&
      activeTab.mode === "edit" &&
      !NON_EDIT_CHROME_TAB_TYPES.has(activeTab.type)
  );
