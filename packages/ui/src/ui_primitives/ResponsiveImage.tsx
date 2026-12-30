/**
 * ResponsiveImage Component
 *
 * An image component with loading states, error handling, and aspect ratio support.
 * Replaces 20+ instances of raw <img> tags with inconsistent styling patterns.
 */

import React, { useState } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { BrokenImageIcon } from "../icons.js";
import {
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";
import { sxEntries } from "./tokens.js";
import type { ResolvedMediaUrl } from "../mediaUrl.js";

export interface ResponsiveImageProps extends Omit<BoxProps, "onError"> {
  /** A URL resolved by the host. */
  src?: ResolvedMediaUrl | "";
  /** Alt text for accessibility */
  alt: string;
  /** Native lazy loading; `"lazy"` skips images scrolled out of view. */
  loading?: "eager" | "lazy";
  /** Aspect ratio (e.g., "16/9", "1/1", "4/3") */
  aspectRatio?: string;
  /** How the image fits within its container */
  fit?: "cover" | "contain" | "fill" | "none";
  /** Border radius */
  borderRadius?: number | string;
  /** Show loading skeleton while image loads */
  showSkeleton?: boolean;
  /** Show fallback icon on error */
  showErrorFallback?: boolean;
  /** Error callback */
  onError?: (event: React.SyntheticEvent<HTMLImageElement>) => void;
  /** Load callback */
  onLoad?: () => void;
}

const ResponsiveImageErrorFallback: React.FC<
  Omit<ResponsiveImageProps, "alt" | "onError" | "onLoad">
> = ({ aspectRatio, borderRadius = 0, sx, ...props }) => {
  const theme = useTheme();
  return (
    <MuiBox
      sx={[
        {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          aspectRatio,
          borderRadius,
          backgroundColor: theme.vars.palette.grey[900],
          color: theme.vars.palette.grey[600],
          width: "100%"
        },
        ...sxEntries(sx)
      ]}
      {...props}
    >
      <BrokenImageIcon size="lg" />
    </MuiBox>
  );
};

/** The rendering half: `src` is already resolved. */
export const ResponsiveImage: React.FC<ResponsiveImageProps> = ({
  src,
  alt,
  aspectRatio,
  fit = "cover",
  borderRadius = 0,
  showSkeleton = false,
  showErrorFallback = true,
  loading: loadingAttr,
  onError,
  onLoad,
  sx,
  className,
  style,
  component,
  ...props
}) => {
  // Load state belongs to one URL. A thumbnail that 404s while the server is
  // still writing it is replaced by the original; that URL gets its own load.
  const [settled, setSettled] = useState<{
    src: string | undefined;
    failed: boolean;
  } | null>(null);
  const current = settled?.src === (src || undefined) ? settled : null;
  const loading = current === null;
  const error = current?.failed ?? false;

  const handleLoad = () => {
    setSettled({ src: src || undefined, failed: false });
    onLoad?.();
  };

  const handleError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    setSettled({ src: src || undefined, failed: true });
    onError?.(e);
  };

  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(props as Record<string, unknown>);

  const containerStyle: React.CSSProperties | undefined =
    aspectRatio !== undefined || borderRadius !== 0 || style !== undefined
      ? {
          ...(aspectRatio !== undefined ? { aspectRatio } : undefined),
          ...(borderRadius !== 0 ? { borderRadius } : undefined),
          ...style
        }
      : undefined;

  if (error && showErrorFallback) {
    if (needsMuiFallback) {
      return (
        <ResponsiveImageErrorFallback
          aspectRatio={aspectRatio}
          borderRadius={borderRadius}
          sx={sx}
          className={className}
          style={style}
          {...(component ? { component } : {})}
          {...props}
        />
      );
    }

    return React.createElement(
      component ?? "div",
      {
        className: joinClassNames(
          "nt-responsive-image",
          "nt-responsive-image--error",
          className
        ),
        style: containerStyle,
        ...props
      },
      <BrokenImageIcon size="lg" />
    );
  }

  const inner = (
    <>
      {showSkeleton && loading && (
        <div className="nt-responsive-image__skeleton" aria-hidden="true" />
      )}
      <img
        src={src || undefined}
        alt={alt}
        loading={loadingAttr}
        decoding="async"
        onLoad={handleLoad}
        onError={handleError}
        className={joinClassNames(
          "nt-responsive-image__img",
          fit !== "cover" && `nt-responsive-image__img--fit-${fit}`,
          showSkeleton && loading && "nt-responsive-image__img--loading"
        )}
      />
    </>
  );

  if (needsMuiFallback) {
    return (
      <MuiBox
        className={className}
        style={style}
        {...(component ? { component } : {})}
        sx={[
          {
            position: "relative",
            overflow: "hidden",
            borderRadius,
            aspectRatio,
            width: "100%"
          },
          ...sxEntries(sx)
        ]}
        {...props}
      >
        {inner}
      </MuiBox>
    );
  }

  return React.createElement(
    component ?? "div",
    {
      className: joinClassNames("nt-responsive-image", className),
      style: containerStyle,
      ...props
    },
    inner
  );
};

ResponsiveImage.displayName = "ResponsiveImage";
