/**
 * Single source of truth for when workbench chrome (tabs, bottom panel, logs,
 * and workflow/node tools) appears.
 *
 * By default (`workbenchLayout === false`), nodes, tabs, the bottom panel, and
 * logs show up only when the active tab is inside Edit. Existing users or power
 * users who enable "Workbench layout" keep the full layout visible everywhere.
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

/** True when tabs, the bottom panel, and logs should be visible in the shell. */
export const showWorkbenchChrome = (
  workbenchLayout: boolean,
  activeTab: Pick<WorkspaceTab, "type" | "mode"> | null | undefined
): boolean => workbenchLayout || isInEditMode(activeTab);
