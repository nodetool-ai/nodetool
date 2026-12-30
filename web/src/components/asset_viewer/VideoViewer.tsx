import React, { memo } from "react";
import { useTranslation } from "react-i18next";

import { Asset } from "../../stores/ApiTypes";
import { FlexColumn, VideoPlayer } from "../ui_primitives";
import "./VideoViewer.css";

interface VideoViewerProps {
  asset?: Asset;
  url?: string;
}

/**
 * Full-size player for a video asset or a workspace video file. The document
 * bar above it carries the name.
 */
const VideoViewer: React.FC<VideoViewerProps> = memo(function VideoViewer({ asset, url }) {
  const { t } = useTranslation();
  return (
    <FlexColumn
      className="video-viewer nt-web-video-viewer-3e52cf-sx-1"
      align="center"
      justify="center"
      fullWidth
     
    >
      <VideoPlayer
        className="video-viewer-player"
        locator={asset?.get_url || url || ""}
        label={asset?.name || t("screen_assets.viewer.video")}
      />
    </FlexColumn>
  );
});

export default VideoViewer;
