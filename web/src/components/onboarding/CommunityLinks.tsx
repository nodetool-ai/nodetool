/**
 * A quiet line at the foot of the start page: NodeTool is open source, with
 * a link to star the repository and one to join the Discord. It is always
 * there and asks for nothing, unlike the one-time star toast
 * (useGitHubStarPrompt), so a person who wants to follow the project finds
 * the way without being prompted.
 */

import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import GitHubIcon from "@mui/icons-material/GitHub";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";

import { Caption, EditorButton, FlexRow, GAP } from "../ui_primitives";
import { DISCORD_INVITE_URL, GITHUB_REPO_URL } from "../../config/constants";

const openExternal = (url: string): void => {
  window.open(url, "_blank", "noopener,noreferrer");
};

const CommunityLinks = () => {
  const { t } = useTranslation();
  const openGitHub = useCallback(() => openExternal(GITHUB_REPO_URL), []);
  const openDiscord = useCallback(() => openExternal(DISCORD_INVITE_URL), []);

  return (
    <FlexRow
      role="group"
      aria-label={t("pass3_32.projects.home.community.label")}
      align="center"
      justify="center"
      gap={GAP.compact}
      wrap
    >
      <Caption color="muted">
        {t("pass3_32.projects.home.community.lead")}
      </Caption>
      <EditorButton
        variant="text"
        density="compact"
        startIcon={<GitHubIcon />}
        onClick={openGitHub}
      >
        {t("pass3_32.projects.home.community.star")}
      </EditorButton>
      <EditorButton
        variant="text"
        density="compact"
        startIcon={<ForumOutlinedIcon />}
        onClick={openDiscord}
      >
        {t("pass3_32.projects.home.community.discord")}
      </EditorButton>
    </FlexRow>
  );
};

export default memo(CommunityLinks);
