/**
 * SceneClipStage — the picture of a scene clip playing from its bracket. The
 * surface places it over the card whose window is playing, so one player moves
 * along the run without reloading.
 */

import React from "react";
import { useTranslation } from "react-i18next";
import type { VideoRef } from "@nodetool-ai/protocol";

import { Box, VideoPlayer } from "../ui_primitives";

export interface SceneClipStageProps {
  locator: VideoRef;
  onTimeUpdate: (seconds: number) => void;
  onOpen: () => void;
}

export const SceneClipStage: React.FC<SceneClipStageProps> = ({
  locator,
  onTimeUpdate,
  onOpen
}) => {
  const { t } = useTranslation();
  return (
    <Box
      data-testid="scene-clip-stage"
      sx={{ position: "relative", width: "100%", height: "100%" }}
    >
      <VideoPlayer
        locator={locator}
        bare
        autoplay
        onTimeUpdate={onTimeUpdate}
        label={t("sceneClipBracket.play")}
      />
      <Box
        component="button"
        type="button"
        aria-label={t("sceneClipBracket.menu")}
        onClick={(event: React.MouseEvent) => {
          event.stopPropagation();
          onOpen();
        }}
        sx={{
          position: "absolute",
          inset: 0,
          p: 0,
          bgcolor: "transparent",
          border: "2px solid",
          borderColor: "primary.main",
          cursor: "pointer"
        }}
      />
    </Box>
  );
};

export default SceneClipStage;
