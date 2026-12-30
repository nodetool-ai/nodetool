import React from "react";
import { ResponsiveImage as ResolvedImage, type ResponsiveImageProps as ResolvedProps } from "@nodetool-ai/ui-mui-compat";
import { useResolvedMediaUri, useResolvedThumbnailUri, type MediaLocator } from "../../hooks/useResolvedMediaUri";

export interface ResponsiveImageProps extends ResolvedProps {
  locator?: MediaLocator;
  preferThumbnail?: boolean;
}

/**
 * The locator branch. Split into its own component so `ResponsiveImage`'s
 * plain-URL callers never mount the asset query — the hook needs a
 * `QueryClientProvider`, and a `src`-only caller has nothing to look up.
 */
const LocatorImage: React.FC<
  Omit<ResponsiveImageProps, "src"> & { locator: MediaLocator }
> = ({ locator, ...rest }) => (
  <ResolvedImage {...rest} src={useResolvedMediaUri(locator) ?? ""} />
);

LocatorImage.displayName = "LocatorImage";

/** The same branch, resolving to the asset's thumbnail. */
const ThumbnailImage: React.FC<
  Omit<ResponsiveImageProps, "src"> & { locator: MediaLocator }
> = ({ locator, ...rest }) => (
  <ResolvedImage {...rest} src={useResolvedThumbnailUri(locator) ?? ""} />
);

ThumbnailImage.displayName = "ThumbnailImage";

/**
 * ResponsiveImage - An image with loading and error states
 *
 * @example
 * // Basic usage
 * <ResponsiveImage locator="/photo.jpg" alt="A photo" />
 *
 * @example
 * // Fixed aspect ratio with cover
 * <ResponsiveImage locator={imageRef} alt="Thumbnail" aspectRatio="16/9" fit="cover" />
 *
 * @example
 * // With loading skeleton
 * <ResponsiveImage locator="asset://abc123" alt="Preview" showSkeleton borderRadius={8} />
 *
 * @example
 * // A URL media resolution already produced
 * <ResponsiveImage src={resolvedUrl} alt="User" aspectRatio="1/1" fit="cover" />
 */
export const ResponsiveImage: React.FC<ResponsiveImageProps> = ({
  locator,
  preferThumbnail,
  ...rest
}) => {
  if (locator === undefined) {
    return <ResolvedImage {...rest} />;
  }
  return preferThumbnail ? (
    <ThumbnailImage {...rest} locator={locator} />
  ) : (
    <LocatorImage {...rest} locator={locator} />
  );
};

ResponsiveImage.displayName = "ResponsiveImage";
