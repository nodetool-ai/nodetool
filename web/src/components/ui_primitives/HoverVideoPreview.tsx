/**
 * HoverVideoPreview
 *
 * Lazily mounted muted looping `<video>` preview shown over a tile's poster
 * while hovered on a fine pointer. Stays transparent until the first video
 * frame is ready so the poster underneath never flashes black, catches
 * `play()` rejections safely, and pauses immediately on unmount.
 *
 * Accepts only a branded `ResolvedMediaUrl` so raw `asset://` locators cannot
 * cross the rendering boundary.
 */

import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from "react";
import { Box } from "@mui/material";
import type { ResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { MOTION, reducedMotion } from "./tokens";

export interface HoverVideoPreviewProps {
  /** Resolved video URL (preferring ready `proxy_url` over `get_url`). */
  src: ResolvedMediaUrl;
  /** Optional resolved poster URL passed to the underlying `<video>`. */
  poster?: ResolvedMediaUrl | "";
  /** Object-fit matching the underlying thumbnail (`"cover"` by default). */
  fit?: "cover" | "contain";
  /** Accessible label for the preview video. */
  label?: string;
  className?: string;
}

const HoverVideoPreviewBase = forwardRef<
  HTMLVideoElement,
  HoverVideoPreviewProps
>(({ src, poster, fit = "cover", label, className }, ref) => {
  const internalRef = useRef<HTMLVideoElement | null>(null);
  useImperativeHandle(ref, () => internalRef.current as HTMLVideoElement, []);

  const [readyForSrc, setReadyForSrc] = useState<string | null>(null);
  const ready = readyForSrc === src;

  const markReady = useCallback(() => {
    setReadyForSrc(src);
  }, [src]);

  useEffect(() => {
    const video = internalRef.current;
    if (!video) return;
    // Set DOM muted property explicitly alongside JSX `muted` so Chromium
    // always allows silent autoplay.
    video.muted = true;
    try {
      void Promise.resolve(video.play?.()).catch(() => undefined);
    } catch {
      // Ignore synchronous playback errors in headless / jsdom environments.
    }
    return () => {
      try {
        video.pause?.();
      } catch {
        // Detached media element during teardown.
      }
    };
  }, [src]);

  return (
    <Box
      sx={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        opacity: ready ? 1 : 0,
        transition: MOTION.opacity,
        ...reducedMotion({ transition: MOTION.none })
      }}
    >
      <video
        ref={internalRef}
        src={src}
        poster={poster || undefined}
        muted
        loop
        playsInline
        autoPlay
        preload="metadata"
        aria-label={label}
        className={
          className
            ? `hover-video-preview ${className}`
            : "hover-video-preview"
        }
        data-testid="hover-video-preview"
        onLoadedData={markReady}
        onCanPlay={markReady}
        onPlaying={markReady}
        style={{
          width: "100%",
          height: "100%",
          objectFit: fit,
          display: "block"
        }}
      />
    </Box>
  );
});

export const HoverVideoPreview = memo(HoverVideoPreviewBase);
HoverVideoPreview.displayName = "HoverVideoPreview";

export default HoverVideoPreview;
