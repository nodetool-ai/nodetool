/** Audio controls for a host-resolved URL. */

import React, { type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { ResolvedMediaUrl } from "../mediaUrl.js";
import { joinClassNames } from "./Box.js";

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
  style?: CSSProperties;
}

/** The rendering half: `src` is already resolved. */
export const AudioPlayback: React.FC<AudioPlaybackProps> = ({
  src,
  label,
  autoPlay = false,
  loop = false,
  className,
  style
}) => {
  const { t } = useTranslation();
  const playerLabel = label ?? t("i18n-next94.audioPlayback.label");

  return (
    <audio
      className={joinClassNames("nt-audio-playback", className)}
      style={style}
      src={src || undefined}
      controls
      preload="metadata"
      autoPlay={autoPlay}
      loop={loop}
      aria-label={playerLabel}
    />
  );
};

AudioPlayback.displayName = "AudioPlayback";

export default AudioPlayback;
