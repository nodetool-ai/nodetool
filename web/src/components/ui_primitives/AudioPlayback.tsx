import React from "react";
import { AudioPlayback as ResolvedAudio, type AudioPlaybackProps as ResolvedProps } from "@nodetool-ai/ui-mui-compat";
import { useResolvedMediaUri, type MediaLocator } from "../../hooks/useResolvedMediaUri";

export interface AudioPlaybackProps extends ResolvedProps {
  locator?: MediaLocator;
}

/**
 * The locator branch. Split into its own component so plain-URL callers never
 * mount the asset query — the hook needs a `QueryClientProvider`, and a
 * `src`-only caller has nothing to look up.
 */
const LocatorAudio: React.FC<
  Omit<AudioPlaybackProps, "src"> & { locator: MediaLocator }
> = ({ locator, ...rest }) => (
  <ResolvedAudio {...rest} src={useResolvedMediaUri(locator) ?? ""} />
);

LocatorAudio.displayName = "LocatorAudio";

/**
 * @example
 * <AudioPlayback locator={message.audio} label="Generated audio" />
 *
 * @example
 * <AudioPlayback src={resolvedUrl} label="Preview" />
 */
export const AudioPlayback: React.FC<AudioPlaybackProps> = ({
  locator,
  ...rest
}) =>
  locator === undefined ? (
    <ResolvedAudio {...rest} />
  ) : (
    <LocatorAudio {...rest} locator={locator} />
  );

AudioPlayback.displayName = "AudioPlayback";

export default AudioPlayback;
