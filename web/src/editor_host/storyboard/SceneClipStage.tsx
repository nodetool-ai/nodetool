/**
 * SceneClipStage — the picture of a scene clip playing from its bracket. The
 * surface places it over the card whose window is playing, so one player moves
 * along the run without reloading. The bracket holds the controls.
 */

import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { VideoRef } from "@nodetool-ai/protocol";

import { Box, VideoPlayer } from "../../components/ui_primitives";
import "./SceneClipStage.css";

export interface SceneClipStageProps {
  locator: VideoRef;
  paused: boolean;
  /** Where to put the playhead. A new object is a new jump. */
  cue: { seconds: number };
  onTimeUpdate: (seconds: number) => void;
  onToggle: () => void;
}

export const SceneClipStage: React.FC<SceneClipStageProps> = ({
  locator,
  paused,
  cue,
  onTimeUpdate,
  onToggle
}) => {
  const { t } = useTranslation();
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!video) {
      return;
    }
    const park = (): void => {
      video.currentTime = cue.seconds;
    };
    if (video.readyState >= 1) {
      park();
      return;
    }
    // A clip that is still loading has no time to jump to yet.
    video.addEventListener("loadedmetadata", park, { once: true });
    return () => video.removeEventListener("loadedmetadata", park);
  }, [video, cue]);

  useEffect(() => {
    if (!video) {
      return;
    }
    if (paused) {
      video.pause();
    } else {
      void video.play()?.catch(() => undefined);
    }
  }, [video, paused]);

  return (
    <Box
      data-testid="scene-clip-stage"
      className="nt-web-scene-clip-stage-45637e-sx-1"
    >
      <VideoPlayer
        locator={locator}
        bare
        elementRef={setVideo}
        onTimeUpdate={onTimeUpdate}
        label={t("sceneClipBracket.play")}
      />
      <Box
        component="button"
        type="button"
        // The bracket's own button does the same for the keyboard.
        tabIndex={-1}
        aria-label={t(
          paused ? "sceneClipBracket.play" : "sceneClipBracket.pause"
        )}
        onClick={(event: React.MouseEvent) => {
          event.stopPropagation();
          onToggle();
        }}
        className="nt-web-scene-clip-stage-45637e-sx-2"
      />
    </Box>
  );
};

export default SceneClipStage;
