import React, { memo } from "react";
import { VideoPlayer as ResolvedVideoPlayer, type VideoPlayerProps as ResolvedProps } from "@nodetool-ai/ui-mui-compat";
import { useResolvedMediaUri, type MediaLocator } from "../../hooks/useResolvedMediaUri";

export interface VideoPlayerProps extends ResolvedProps {
  locator?: MediaLocator;
}

/**
 * The locator branch. Split into its own component so plain-URL callers never
 * mount the asset query — the hook needs a `QueryClientProvider`, and a
 * `src`-only caller has nothing to look up.
 */
const LocatorVideoPlayer: React.FC<
  Omit<VideoPlayerProps, "src"> & { locator: MediaLocator }
> = ({ locator, ...rest }) => (
  <ResolvedVideoPlayer {...rest} src={useResolvedMediaUri(locator) ?? ""} />
);

/**
 * Media resolution is the rendering boundary: pass `locator` and the player
 * resolves it, pass `src` and it must already be a `ResolvedMediaUrl`.
 */
const VideoPlayerInner: React.FC<VideoPlayerProps> = ({ locator, ...rest }) =>
  locator === undefined ? (
    <ResolvedVideoPlayer {...rest} />
  ) : (
    <LocatorVideoPlayer {...rest} locator={locator} />
  );

export const VideoPlayer = memo(VideoPlayerInner);
VideoPlayer.displayName = "VideoPlayer";

export default VideoPlayer;
