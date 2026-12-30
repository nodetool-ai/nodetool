/**
 * SceneHeader — one scene's row in the shot grid.
 *
 * The number is derived, never stored: it is the scene's position in
 * `sceneOrder`, which is the position of its first shot's `index`
 * (PRD § 7.7.3). A legacy board has no `Scene` record at all — its shots sit
 * under one implicit header with no slugline — so the slugline is optional
 * rather than a reason to materialize a scene.
 *
 * The header spans its scene's shot grid, above that scene's cards. Its
 * `actions` sit at the end of the row: a scene clip belongs to its scene, so
 * the control that renders one does too.
 */

import React, { memo, useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DashboardOutlinedIcon } from "@nodetool-ai/ui/icons";

import {
  Box,
  Caption,
  FlexRow,
  MOTION,
  SPACING,
  Text,
  ToolbarIconButton,
  TYPOGRAPHY,
  reducedMotion
} from "../../components/ui_primitives";
import { openStoryboardOnCanvas } from "../../components/creative_canvas/openStoryboardCanvas";
import { sceneOrder } from "@nodetool-ai/storyboard-editor/sceneOrder";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useStoryboardStore } from "./StoryboardStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { getErrorMessage } from "../../utils/errorHandling";
import "./SceneHeader.css";

export interface SceneHeaderProps {
  /** 1-based derived scene position. */
  number: number;
  /** The scene's slugline. Absent on the implicit legacy header. */
  slugline?: string;
  /** Optional storyboard id; falls back to the active storyboard tab. */
  storyboardId?: string;
  /** Optional scene id; derived from the storyboard's scene order when omitted. */
  sceneId?: string;
  /** Optional canvas title override. */
  title?: string;
  /** Optional project id; falls back to the active workspace tab. */
  projectId?: string;
  /** Controls at the end of the row: the scene's clips. */
  actions?: ReactNode;
}

const headerSx = {
  gridColumn: "1 / -1",
  pt: SPACING.md,
  pb: SPACING.xs,
  borderBottom: "1px solid",
  borderColor: "divider",
  "& .scene-header-hover-action": {
    opacity: 0,
    transition: MOTION.opacity,
    ...reducedMotion({ transition: MOTION.none })
  },
  "&:hover .scene-header-hover-action, &:focus-within .scene-header-hover-action":
    {
      opacity: 1
    },
  "@media (pointer: coarse)": {
    "& .scene-header-hover-action": {
      opacity: 1
    }
  }
} as const;

const numberSx = {
  ...TYPOGRAPHY.mono.caption,
  color: "text.secondary",
  whiteSpace: "nowrap"
} as const;

const SceneHeaderInner: React.FC<SceneHeaderProps> = ({
  number,
  slugline,
  storyboardId,
  sceneId,
  title,
  projectId,
  actions
}) => {
  const { t, i18n } = useTranslation();
  const activeTab = useWorkspaceTabsStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId) ?? null
  );
  const resolvedStoryboardId =
    storyboardId ??
    (activeTab?.type === "storyboard" ? activeTab.ref : undefined);
  const resolvedProjectId = projectId ?? activeTab?.projectId;

  const handleExploreScene = useCallback(() => {
    if (!resolvedStoryboardId) {
      return;
    }
    const board = useStoryboardStore.getState().getBoard(resolvedStoryboardId);
    const derivedSceneId =
      sceneId ??
      (board ? (sceneOrder(board.shots)[number - 1]?.sceneId ?? undefined) : undefined);
    const resolvedTitle =
      title ??
      (slugline
        ? `${slugline} Canvas`
        : board?.title?.trim()
          ? `${board.title.trim()} · Scene ${number}`
          : `Scene ${number} Canvas`);
    void openStoryboardOnCanvas({
      storyboardId: resolvedStoryboardId,
      sceneId: derivedSceneId,
      title: resolvedTitle,
      projectId: resolvedProjectId
    }).catch((error: unknown) => {
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: getErrorMessage(error, "Could not open scene on canvas")
      });
    });
  }, [
    resolvedStoryboardId,
    sceneId,
    number,
    title,
    slugline,
    resolvedProjectId
  ]);

  return (
    <Box className="scene-header" sx={headerSx}>
      <FlexRow align="baseline" gap={SPACING.md} wrap>
        <Text component="h3" size="small" sx={numberSx}>
          {t("screens4_14.storyboard.sceneHeader.title", {
            number: new Intl.NumberFormat(i18n.language).format(number)
          })}
        </Text>
        {slugline ? (
          <Caption color="secondary">{slugline}</Caption>
        ) : null}
        {actions || resolvedStoryboardId ? (
          <FlexRow
            align="center"
            gap={SPACING.xs}
            wrap
            className="nt-web-scene-header-0d9fc4-sx-1"
          >
            {actions}
            {resolvedStoryboardId ? (
              <ToolbarIconButton
                className="scene-header-hover-action"
                icon={<DashboardOutlinedIcon fontSize="small" />}
                tooltip={t(
                  "screens4_14.storyboard.sceneHeader.exploreOnCanvas",
                  { defaultValue: "Explore scene on canvas" }
                )}
                ariaLabel={t(
                  "screens4_14.storyboard.sceneHeader.exploreOnCanvas",
                  { defaultValue: "Explore scene on canvas" }
                )}
                onClick={handleExploreScene}
              />
            ) : null}
          </FlexRow>
        ) : null}
      </FlexRow>
    </Box>
  );
};

export const SceneHeader = memo(SceneHeaderInner);
SceneHeader.displayName = "SceneHeader";

export default SceneHeader;
