/**
 * ResponsiveImage Component
 *
 * An image component with loading states, error handling, and aspect ratio support.
 * Replaces 20+ instances of raw <img> tags with inconsistent styling patterns.
 */

import React, { useState } from "react";
import { Box, BoxProps, Skeleton } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import BrokenImageIcon from "@mui/icons-material/BrokenImage";
import { MOTION } from "./tokens.js";
import type { ResolvedMediaUrl } from "../mediaUrl.js";

export interface ResponsiveImageProps extends Omit<BoxProps, 'onError'> {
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
  ...props
}) => {
  const theme = useTheme();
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

  if (error && showErrorFallback) {
    return (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          aspectRatio,
          borderRadius,
          backgroundColor: theme.vars.palette.grey[900],
          color: theme.vars.palette.grey[600],
          width: "100%",
          ...sx,
        }}
        {...props}
      >
        <BrokenImageIcon />
      </Box>
    );
  }

  return (
    <Box
      sx={{
        position: "relative",
        overflow: "hidden",
        borderRadius,
        aspectRatio,
        width: "100%",
        ...sx,
      }}
      {...props}
    >
      {showSkeleton && loading && (
        <Skeleton
          variant="rectangular"
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: "100%",
          }}
        />
      )}
      <Box
        component="img"
        src={src || undefined}
        alt={alt}
        loading={loadingAttr}
        decoding="async"
        onLoad={handleLoad}
        onError={handleError}
        sx={{
          width: "100%",
          height: "100%",
          objectFit: fit,
          display: "block",
          opacity: showSkeleton && loading ? 0 : 1,
          transition: MOTION.opacity,
        }}
      />
    </Box>
  );
};

ResponsiveImage.displayName = "ResponsiveImage";

