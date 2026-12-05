import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { Box, RailButton, ToolbarIconButton, Tooltip } from "../ui_primitives";
import type { TooltipProps } from "../ui_primitives";
import {
  PROJECT_LIST_REF,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { usePanelStore } from "../../stores/PanelStore";
import { PROJECT_COLOR } from "./projectIdentity";

const ProjectsIcon = ({ active }: { active: boolean }) => (
  <Box
    component="svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    sx={{
      width: "1em",
      height: "1em",
      color: active ? PROJECT_COLOR : undefined
    }}
  >
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M3 9h18" />
    <path d="M9 21V9" />
  </Box>
);

/**
 * The rail's Projects entry. Unlike the views below it this opens a tab
 * rather than a drawer — the projects list is a surface, not a sidebar.
 */
const ProjectsRailButton = ({
  onSelect,
  tooltipPlacement = "right-start",
  labelled = false
}: {
  onSelect?: () => void;
  tooltipPlacement?: TooltipProps["placement"];
  /** Icon over a visible label, as in the desktop rail. */
  labelled?: boolean;
}) => {
  const { t } = useTranslation();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const onProjectSurface = useWorkspaceTabsStore((state) => {
    const active = state.tabs.find((tab) => tab.id === state.activeTabId);
    return active?.type === "project" || active?.type === "project-list";
  });
  // An open drawer's view is the selected rail item, so Projects does not
  // look selected beside it (study 26, D11).
  const panelVisible = usePanelStore((state) => state.panel.isVisible);
  const selected = onProjectSurface && !panelVisible;

  const handleClick = useCallback(() => {
    openTab({
      type: "project-list",
      ref: PROJECT_LIST_REF,
      mode: "view",
      title: t("pass3_34.projects.rail.projects")
    });
    onSelect?.();
  }, [openTab, onSelect, t]);

  if (labelled) {
    return (
      <RailButton
        tabIndex={-1}
        label={t("pass3_34.projects.rail.projects")}
        active={selected}
        onClick={handleClick}
        icon={<ProjectsIcon active={selected} />}
      />
    );
  }

  return (
    <Tooltip title={t("pass3_34.projects.rail.projects")} placement={tooltipPlacement}>
      <ToolbarIconButton
        tabIndex={-1}
        ariaLabel={t("pass3_34.projects.rail.projects")}
        className={onProjectSurface ? "active" : ""}
        onClick={handleClick}
        icon={<ProjectsIcon active={onProjectSurface} />}
      />
    </Tooltip>
  );
};

export default ProjectsRailButton;
