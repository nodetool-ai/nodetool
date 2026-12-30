/** Audio controls for a host-resolved URL. */

import React from "react";
import { useTranslation } from "react-i18next";
import { Box } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import type { ResolvedMediaUrl } from "../mediaUrl.js";

export interface AudioPlaybackProps {
  /** A URL resolved by the host. */
  src?: ResolvedMediaUrl | "";
  /** Accessible name for the player. */
  label?: string;
  /** Start playback as soon as the media can play. */
  autoPlay?: boolean;
  /** Loop playback. */
  loop?: boolean;
  className?: string;
  sx?: SxProps<Theme>;
}

/** The rendering half: `src` is already resolved. */
export const AudioPlayback: React.FC<AudioPlaybackProps> = ({
  src,
  label,
  autoPlay = false,
  loop = false,
  className,
  sx
}) => {
  const { t } = useTranslation();
  const playerLabel = label ?? t("i18n-next94.audioPlayback.label");

  return (
    <Box
      component="audio"
      className={className}
      src={src || undefined}
      controls
      preload="metadata"
      autoPlay={autoPlay}
      loop={loop}
      aria-label={playerLabel}
      sx={{ width: "100%", ...sx }}
    />
  );
};

AudioPlayback.displayName = "AudioPlayback";

export default AudioPlayback;
