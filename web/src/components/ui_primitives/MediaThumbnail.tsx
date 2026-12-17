/**
 * MediaThumbnail
 *
 * One tile for any stored media: an image, a video, an audio clip or a file.
 * It picks the renderer by content type, keeps the aspect ratio, falls back to
 * a type icon, and offers a `label` slot and a hover `actions` slot.
 *
 * Media goes through the resolution boundary: an `asset` record contributes
 * its server-resolved `thumb_url`/`get_url`, and a `locator` (`asset://<id>`,
 * a `*Ref`, any URL) is resolved by `ResponsiveImage`, `VideoPlayer`, and
 * `useResolvedMedia`. A raw `asset://` string is never used as `src`.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, IconButton, type BoxProps } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import AudiotrackOutlinedIcon from "@mui/icons-material/AudiotrackOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import { useResolvedMedia, type MediaLocator } from "../../hooks/useResolvedMediaUri";
import { useImageThumbnail } from "../../hooks/useImageThumbnail";
import {
  markThumbnailProbeFailed,
  useAudioThumbnail,
  useVideoThumbnail
} from "../../hooks/useVideoThumbnail";
import { isCoarsePointer } from "../../utils/isCoarsePointer";
import { assetIdFromLocator } from "../../utils/mediaRef";
import { asResolvedMediaUrl, type ResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { HoverVideoPreview } from "./HoverVideoPreview";
import { ResponsiveImage } from "./ResponsiveImage";
import { VideoPlayer } from "./VideoPlayer";
import { focusRing } from "./selectionStyles";
import {
  BORDER_RADIUS,
  CONTROL,
  ICON_SIZE,
  MOTION,
  SHADOW,
  Z_INDEX,
  reducedMotion
} from "./tokens";
import { SPACING, getSpacingPx } from "./spacing";

export type MediaThumbnailKind = "image" | "video" | "audio" | "other";

/** The renderer family for a MIME type. `image/*`, `video/*` and `audio/*` are matched by prefix. */
export const mediaKindFromContentType = (
  contentType: string | null | undefined
): MediaThumbnailKind => {
  if (contentType?.startsWith("image/")) {
    return "image";
  }
  if (contentType?.startsWith("video/")) {
    return "video";
  }
  if (contentType?.startsWith("audio/")) {
    return "audio";
  }
  return "other";
};

/** The fields of an `Asset` record a thumbnail reads. */
export interface MediaThumbnailAsset {
  /** Asset id, used to request background thumbnail repair on a missing still. */
  id?: string;
  content_type?: string | null;
  /** Server-resolved thumbnail URL. */
  thumb_url?: string | null;
  /** Server-resolved media URL. */
  get_url?: string | null;
  /** Preview proxy readiness for hover playback (`"ready"` prefers `proxy_url`). */
  proxy_status?: string | null;
  /** Server-resolved preview proxy URL when ready. */
  proxy_url?: string | null;
  /** True when the underlying file is offline (skips background repair and hover video). */
  offline?: boolean;
}

export interface MediaThumbnailProps
  extends Omit<BoxProps, "children" | "onError"> {
  /** An asset record. Mutually exclusive with `locator`. */
  asset?: MediaThumbnailAsset;
  /** A stored media locator (`asset://<id>`, a `*Ref`, or a URL). Mutually exclusive with `asset`. */
  locator?: MediaLocator;
  /** Overrides the type read from `asset` or resolved from `locator`. */
  contentType?: string | null;
  /** Fixes the renderer family when the caller already knows it. Wins over `contentType`. */
  kind?: MediaThumbnailKind;
  /** Alt text, also the accessible name of a player or icon tile. */
  alt: string;
  /** CSS aspect ratio of the tile. Default `"1/1"`. */
  aspectRatio?: string;
  /** How a still fills the tile. Default `"cover"`. */
  fit?: "cover" | "contain";
  /** Corner radius. Default `BORDER_RADIUS.md`. */
  borderRadius?: number | string;
  /**
   * Play media in place: video renders a `VideoPlayer`, audio renders an
   * interactive waveform tile (hover play/pause + progress scrub on the wave).
   * Default `false`.
   */
  interactive?: boolean;
  /**
   * Lazily mount a muted looping video preview over the poster while hovered
   * on a fine pointer. Ignored when `interactive` is true or on coarse pointers.
   */
  playVideoOnHover?: boolean;
  /** Icon for the fallback tile. Default depends on the media kind. */
  icon?: React.ReactNode;
  /** Content pinned to the bottom edge on a scrim, such as a `MediaLabel`. */
  label?: React.ReactNode;
  /** Controls revealed on hover or keyboard focus, pinned to the top right. */
  actions?: React.ReactNode;
  /** Native lazy loading for stills. Default `"lazy"`. */
  loading?: "eager" | "lazy";
}

const KIND_ICON: Record<MediaThumbnailKind, React.ReactElement> = {
  image: <ImageOutlinedIcon />,
  video: <MovieOutlinedIcon />,
  audio: <AudiotrackOutlinedIcon />,
  other: <InsertDriveFileOutlinedIcon />
};

const frameSx = {
  width: "100%",
  height: "100%"
} as const;

/** Keep at most one inline waveform tile playing at a time. */
let activeAudioElement: HTMLAudioElement | null = null;

function safePositiveDuration(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

interface RenderProps {
  kind: MediaThumbnailKind;
  alt: string;
  fit: "cover" | "contain";
  loading: "eager" | "lazy";
  interactive: boolean;
  hoverVideoActive: boolean;
  icon?: React.ReactNode;
}

const IconTile: React.FC<{ kind: MediaThumbnailKind; alt: string; icon?: React.ReactNode }> = ({
  kind,
  alt,
  icon
}) => (
  <Box
    role="img"
    aria-label={alt}
    sx={(theme) => ({
      ...frameSx,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      backgroundColor:
        kind === "video"
          ? (theme.vars.palette.Paper?.overlay ?? theme.vars.palette.background.paper)
          : theme.vars.palette.action.hover,
      backgroundImage:
        kind === "video"
          ? `linear-gradient(155deg, ${theme.vars.palette.action.hover} 0%, ${theme.vars.palette.action.selected} 100%)`
          : undefined,
      border:
        kind === "video"
          ? `1px solid ${theme.vars.palette.c_overlay_strong ?? theme.vars.palette.divider}`
          : undefined,
      boxSizing: "border-box",
      color: theme.vars.palette.text.secondary
    })}
  >
    {kind === "video" ? (
      <Box
        aria-hidden="true"
        sx={(theme) => ({
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: CONTROL.height.xl,
          height: CONTROL.height.xl,
          borderRadius: BORDER_RADIUS.circle,
          backgroundColor: theme.vars.palette.action.selected,
          border: `1px solid ${theme.vars.palette.divider}`,
          color: theme.vars.palette.text.secondary
        })}
      >
        {icon ?? KIND_ICON[kind]}
      </Box>
    ) : (
      icon ?? KIND_ICON[kind]
    )}
  </Box>
);

const FALLBACK_WAVEFORM_BARS = 44;

function hashWaveformSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic waveform bar silhouette shown whenever an audio clip has no
 * server-rendered waveform thumbnail yet (or its thumbnail failed), so audio
 * tiles never collapse into blank empty boxes.
 */
function buildFallbackWaveformBars(seed: string): number[] {
  let state = hashWaveformSeed(seed || "audio");
  const phaseA = ((state & 0xff) / 255) * Math.PI * 2;
  const phaseB = (((state >>> 8) & 0xff) / 255) * Math.PI * 2;
  const bars: number[] = [];
  for (let i = 0; i < FALLBACK_WAVEFORM_BARS; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const noise = (state >>> 16) / 65535;
    const t = (i + 0.5) / FALLBACK_WAVEFORM_BARS;
    const edge = Math.pow(Math.sin(t * Math.PI), 0.45);
    const swell =
      0.58 +
      0.24 * Math.sin(t * Math.PI * 3 + phaseA) +
      0.18 * Math.sin(t * Math.PI * 7 + phaseB);
    const amplitude = Math.max(0.18, Math.min(0.82, edge * swell * (0.58 + 0.42 * noise)));
    bars.push(Number(amplitude.toFixed(3)));
  }
  return bars;
}

const AudioWaveformTile: React.FC<{
  thumb: ReturnType<typeof asResolvedMediaUrl>;
  seed: string;
  alt: string;
  loading: "eager" | "lazy";
  icon?: React.ReactNode;
}> = ({ thumb, seed, alt, loading, icon }) => {
  const fallbackBars = useMemo(
    () => (thumb || icon ? null : buildFallbackWaveformBars(seed)),
    [thumb, icon, seed]
  );

  if (!thumb && icon) {
    return <IconTile kind="audio" alt={alt} icon={icon} />;
  }
  return (
    <Box
      sx={(theme) => ({
        ...frameSx,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: theme.vars.palette.common.black
      })}
    >
      {thumb ? (
        <ResponsiveImage
          src={thumb}
          alt={alt}
          fit="contain"
          loading={loading}
          showErrorFallback={false}
          onError={() => markThumbnailProbeFailed(thumb)}
          sx={frameSx}
        />
      ) : (
        <Box
          component="svg"
          role="img"
          aria-label={alt}
          data-testid="audio-waveform-fallback"
          viewBox={`0 0 ${FALLBACK_WAVEFORM_BARS * 4} 100`}
          preserveAspectRatio="none"
          sx={(theme) => ({
            width: "100%",
            height: "100%",
            display: "block",
            color: theme.vars.palette.primary.light
          })}
        >
          {(fallbackBars ?? []).map((amplitude, idx) => {
            const barHeight = Math.round(amplitude * 84);
            const y = Math.round((100 - barHeight) / 2);
            return (
              <rect
                key={idx}
                x={idx * 4 + 0.8}
                y={y}
                width={2.4}
                height={barHeight}
                rx={1.2}
                fill="currentColor"
                opacity={0.92}
              />
            );
          })}
        </Box>
      )}
    </Box>
  );
};

/**
 * Clean waveform audio tile: shows only the waveform (or icon fallback) at
 * rest, reveals a high-contrast Play/Pause button on hover/focus/playing (and
 * coarse touch pointers), and renders playback progress + click-to-seek
 * directly across the waveform using a hidden managed `<audio>` element.
 */
const InteractiveAudioTile: React.FC<{
  src: ResolvedMediaUrl | undefined;
  thumb: ReturnType<typeof asResolvedMediaUrl>;
  seed: string;
  alt: string;
  loading: "eager" | "lazy";
  icon?: React.ReactNode;
}> = ({ src, thumb, seed, alt, loading, icon }) => {
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const validDuration = safePositiveDuration(duration);
  const progress =
    validDuration > 0
      ? Math.min(1, Math.max(0, currentTime / validDuration))
      : 0;
  const showProgress = playing || progress > 0;

  // Pause and clear playback state on source change or unmount.
  useEffect(() => {
    const el = audioRef.current;
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    return () => {
      if (el) {
        try {
          el.pause?.();
        } catch {
          // Detached audio element during teardown.
        }
        if (activeAudioElement === el) {
          activeAudioElement = null;
        }
      }
    };
  }, [src]);

  // Smooth playhead movement while playing (60fps instead of coarse timeupdate).
  useEffect(() => {
    if (!playing || typeof requestAnimationFrame !== "function") return;
    let rafId = 0;
    const tick = (): void => {
      const el = audioRef.current;
      if (el) {
        const nextDur = safePositiveDuration(el.duration);
        if (nextDur > 0) setDuration(nextDur);
        if (Number.isFinite(el.currentTime)) {
          setCurrentTime(el.currentTime);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing]);

  const handleTogglePlay = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      const el = audioRef.current;
      if (!el || !src) return;
      if (playing || !el.paused) {
        try {
          el.pause?.();
        } catch {
          // Ignore pause errors in jsdom.
        }
        if (activeAudioElement === el) activeAudioElement = null;
        setPlaying(false);
        return;
      }
      if (activeAudioElement && activeAudioElement !== el) {
        try {
          activeAudioElement.pause?.();
        } catch {
          // Ignore errors pausing previous tile.
        }
      }
      activeAudioElement = el;
      const dur = safePositiveDuration(el.duration) || validDuration;
      if (el.ended || (dur > 0 && el.currentTime >= dur)) {
        el.currentTime = 0;
        setCurrentTime(0);
      }
      setPlaying(true);
      try {
        void Promise.resolve(el.play?.()).catch(() => {
          if (activeAudioElement === el) activeAudioElement = null;
          setPlaying(false);
        });
      } catch {
        if (activeAudioElement === el) activeAudioElement = null;
        setPlaying(false);
      }
    },
    [playing, src, validDuration]
  );

  const handleSeek = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.stopPropagation();
      const el = audioRef.current;
      if (!el || !src) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (!(rect.width > 0)) return;
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const dur = safePositiveDuration(el.duration) || validDuration;
      if (!(dur > 0)) return;
      const nextTime = ratio * dur;
      el.currentTime = nextTime;
      setDuration(dur);
      setCurrentTime(nextTime);
    },
    [src, validDuration]
  );

  const handleLoadedMetadata = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    setDuration(safePositiveDuration(el.duration));
  }, []);

  const handleTimeUpdate = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    const dur = safePositiveDuration(el.duration);
    if (dur > 0) setDuration(dur);
    if (Number.isFinite(el.currentTime)) {
      setCurrentTime(el.currentTime);
    }
  }, []);

  const handlePlay = useCallback(() => {
    setPlaying(true);
  }, []);

  const handlePause = useCallback(() => {
    if (activeAudioElement === audioRef.current) {
      activeAudioElement = null;
    }
    setPlaying(false);
  }, []);

  const handleEnded = useCallback(() => {
    if (activeAudioElement === audioRef.current) {
      activeAudioElement = null;
    }
    setPlaying(false);
    setCurrentTime(0);
  }, []);

  const handleError = useCallback(() => {
    if (activeAudioElement === audioRef.current) {
      activeAudioElement = null;
    }
    setPlaying(false);
  }, []);

  const playLabel = playing
    ? `${t("i18n-next86.videoPlayer.pause")} ${alt}`
    : `${t("i18n-next86.videoPlayer.play")} ${alt}`;

  return (
    <Box
      data-testid="audio-waveform-player"
      data-playing={playing ? "true" : "false"}
      onClick={handleSeek}
      sx={(theme) => ({
        ...frameSx,
        position: "relative",
        overflow: "hidden",
        cursor: src ? "pointer" : "default",
        boxShadow: `inset 0 0 0 1px ${theme.vars.palette.divider}`,
        "& .audio-waveform-play-btn": {
          opacity: playing ? 1 : 0,
          transition: `${MOTION.opacity}, ${MOTION.transform}, ${MOTION.background}`,
          ...reducedMotion({ transition: MOTION.none })
        },
        "&:hover .audio-waveform-play-btn, &:focus-within .audio-waveform-play-btn": {
          opacity: 1
        },
        "@media (pointer: coarse)": {
          "& .audio-waveform-play-btn": {
            opacity: 1
          }
        }
      })}
    >
      <AudioWaveformTile thumb={thumb} seed={seed} alt={alt} loading={loading} icon={icon} />
      {(thumb || !icon) && (
        <Box
          data-testid="audio-waveform-baseline"
          aria-hidden="true"
          sx={(theme) => ({
            position: "absolute",
            top: "50%",
            left: getSpacingPx(SPACING.md),
            right: getSpacingPx(SPACING.md),
            height: "1px",
            transform: "translateY(-50%)",
            backgroundColor: `rgb(${theme.vars.palette.primary.mainChannel} / 0.55)`,
            pointerEvents: "none"
          })}
        />
      )}
      <Box
        data-testid="audio-waveform-badge"
        aria-hidden="true"
        sx={(theme) => ({
          position: "absolute",
          top: getSpacingPx(SPACING.xs),
          left: getSpacingPx(SPACING.xs),
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          p: SPACING.xs,
          borderRadius: BORDER_RADIUS.sm,
          backgroundColor: theme.vars.palette.c_scrim ?? theme.vars.palette.common.black,
          border: `1px solid ${theme.vars.palette.c_scrim_soft ?? theme.vars.palette.divider}`,
          color: theme.vars.palette.common.white,
          pointerEvents: "none"
        })}
      >
        <AudiotrackOutlinedIcon sx={{ fontSize: ICON_SIZE.xs }} />
      </Box>
      <audio
        ref={audioRef}
        src={src || undefined}
        preload="none"
        aria-label={alt}
        hidden
        onPlay={handlePlay}
        onPause={handlePause}
        onEnded={handleEnded}
        onError={handleError}
        onLoadedMetadata={handleLoadedMetadata}
        onDurationChange={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
      />
      {showProgress && (
        <>
          <Box
            data-testid="audio-waveform-progress"
            aria-hidden="true"
            sx={(theme) => ({
              position: "absolute",
              top: 0,
              left: 0,
              bottom: 0,
              width: `${progress * 100}%`,
              backgroundColor: `rgb(${theme.vars.palette.primary.mainChannel} / 0.24)`,
              pointerEvents: "none"
            })}
          />
          <Box
            data-testid="audio-waveform-playhead"
            aria-hidden="true"
            sx={(theme) => ({
              position: "absolute",
              top: 0,
              bottom: 0,
              left: `${progress * 100}%`,
              width: "2px",
              transform: "translateX(-50%)",
              backgroundColor: theme.vars.palette.primary.light,
              boxShadow: SHADOW(theme).sm,
              pointerEvents: "none"
            })}
          />
        </>
      )}
      {src && (
        <IconButton
          type="button"
          className="audio-waveform-play-btn"
          aria-label={playLabel}
          aria-pressed={playing}
          onClick={handleTogglePlay}
          sx={(theme) => ({
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: Z_INDEX.raised,
            width: CONTROL.height.xl,
            height: CONTROL.height.xl,
            borderRadius: BORDER_RADIUS.circle,
            backgroundColor: theme.vars.palette.c_scrim ?? theme.vars.palette.common.black,
            color: theme.vars.palette.common.white,
            border: `1px solid ${theme.vars.palette.c_scrim_soft ?? theme.vars.palette.divider}`,
            boxShadow: SHADOW(theme).md,
            backdropFilter: "blur(6px)",
            "&:hover": {
              backgroundColor: theme.vars.palette.c_scrim_strong ?? theme.vars.palette.common.black,
              transform: "translate(-50%, -50%) scale(1.06)",
              ...reducedMotion({ transform: "translate(-50%, -50%)" })
            },
            "&:focus-visible": {
              opacity: 1,
              ...focusRing(theme, 2)
            }
          })}
        >
          {playing ? <PauseIcon /> : <PlayArrowIcon />}
        </IconButton>
      )}
    </Box>
  );
};

const VideoPosterWithHover: React.FC<{
  poster: ReturnType<typeof asResolvedMediaUrl>;
  hoverSrc: ResolvedMediaUrl | null;
  alt: string;
  fit: "cover" | "contain";
  loading: "eager" | "lazy";
  icon?: React.ReactNode;
}> = ({ poster, hoverSrc, alt, fit, loading, icon }) => (
  <Box sx={{ ...frameSx, position: "relative" }}>
    {poster ? (
      <ResponsiveImage
        src={poster}
        alt={alt}
        fit={fit}
        loading={loading}
        showErrorFallback={false}
        onError={() => markThumbnailProbeFailed(poster)}
        sx={frameSx}
      />
    ) : (
      <IconTile kind="video" alt={alt} icon={icon} />
    )}
    {hoverSrc && (
      <HoverVideoPreview
        src={hoverSrc}
        poster={poster ?? ""}
        fit={fit}
        label={alt}
      />
    )}
  </Box>
);

const AssetMedia: React.FC<RenderProps & { asset: MediaThumbnailAsset }> = ({
  asset,
  kind,
  alt,
  fit,
  loading,
  interactive,
  hoverVideoActive,
  icon
}) => {
  const thumb = asResolvedMediaUrl(asset.thumb_url);
  const full = asResolvedMediaUrl(asset.get_url);
  const readyProxy =
    asset.proxy_status === "ready" ? asResolvedMediaUrl(asset.proxy_url) : null;
  const repairAssetId = asset.offline ? null : (asset.id ?? null);
  // A fresh upload can be listed before its thumbnail is written; paint the
  // full image until the thumbnail loads.
  const imageStill = asResolvedMediaUrl(
    useImageThumbnail(kind === "image" ? thumb : null, kind === "image" ? full : null)
  );
  const videoThumb = asResolvedMediaUrl(
    useVideoThumbnail(
      kind === "video" ? thumb : null,
      kind === "video" ? full : null,
      kind === "video" ? repairAssetId : null
    )
  );
  const audioThumb = asResolvedMediaUrl(
    useAudioThumbnail(
      kind === "audio" ? thumb : null,
      kind === "audio" ? repairAssetId : null
    )
  );
  if (kind === "video" && interactive && full) {
    return <VideoPlayer src={full} poster={videoThumb ?? ""} label={alt} />;
  }
  if (kind === "audio" && interactive && full) {
    return (
      <InteractiveAudioTile
        src={full}
        thumb={audioThumb}
        seed={asset.id ?? alt}
        alt={alt}
        loading={loading}
        icon={icon}
      />
    );
  }
  if (kind === "audio") {
    return (
      <AudioWaveformTile
        thumb={audioThumb}
        seed={asset.id ?? alt}
        alt={alt}
        loading={loading}
        icon={icon}
      />
    );
  }
  if (kind === "video") {
    const hoverSrc =
      hoverVideoActive && !asset.offline ? (readyProxy ?? full) : null;
    return (
      <VideoPosterWithHover
        poster={videoThumb}
        hoverSrc={hoverSrc}
        alt={alt}
        fit={fit}
        loading={loading}
        icon={icon}
      />
    );
  }
  if (kind === "image" && imageStill) {
    return (
      <ResponsiveImage src={imageStill} alt={alt} fit={fit} loading={loading} sx={frameSx} />
    );
  }
  return <IconTile kind={kind} alt={alt} icon={icon} />;
};

const assetIdOfLocator = (locator: MediaLocator): string | null => {
  if (typeof locator === "string") {
    return assetIdFromLocator(locator) ?? null;
  }
  if (!locator) return null;
  const declared = locator.asset_id?.trim();
  if (declared) return declared;
  return assetIdFromLocator(locator.uri ?? undefined) ?? null;
};

const LocatorMedia: React.FC<
  Omit<RenderProps, "kind"> & {
    locator: MediaLocator;
    contentType?: string | null;
    kind?: MediaThumbnailKind;
  }
> = ({
  locator,
  contentType,
  kind: fixedKind,
  alt,
  fit,
  loading,
  interactive,
  hoverVideoActive,
  icon
}) => {
  const resolved = useResolvedMedia(locator);
  const kind =
    fixedKind ?? mediaKindFromContentType(contentType ?? resolved.contentType);
  const repairAssetId = assetIdOfLocator(locator);
  const videoThumb = asResolvedMediaUrl(
    useVideoThumbnail(
      kind === "video" ? resolved.thumbUrl : null,
      kind === "video" ? resolved.url : null,
      kind === "video" ? repairAssetId : null
    )
  );
  const audioThumb = asResolvedMediaUrl(
    useAudioThumbnail(
      kind === "audio" ? resolved.thumbUrl : null,
      kind === "audio" ? repairAssetId : null
    )
  );
  if (kind === "video" && interactive) {
    return (
      <VideoPlayer locator={locator} poster={videoThumb ?? ""} label={alt} />
    );
  }
  if (kind === "audio" && interactive) {
    return (
      <InteractiveAudioTile
        src={resolved.url}
        thumb={audioThumb}
        seed={repairAssetId ?? alt}
        alt={alt}
        loading={loading}
        icon={icon}
      />
    );
  }
  if (kind === "audio") {
    return (
      <AudioWaveformTile
        thumb={audioThumb}
        seed={repairAssetId ?? alt}
        alt={alt}
        loading={loading}
        icon={icon}
      />
    );
  }
  if (kind === "image") {
    return (
      <ResponsiveImage
        locator={locator}
        preferThumbnail
        alt={alt}
        fit={fit}
        loading={loading}
        sx={frameSx}
      />
    );
  }
  if (kind === "video") {
    const hoverSrc = hoverVideoActive ? (resolved.url ?? null) : null;
    return (
      <VideoPosterWithHover
        poster={videoThumb}
        hoverSrc={hoverSrc}
        alt={alt}
        fit={fit}
        loading={loading}
        icon={icon}
      />
    );
  }
  return <IconTile kind={kind} alt={alt} icon={icon} />;
};

const overlaySx = (theme: Theme) => ({
  position: "absolute" as const,
  zIndex: Z_INDEX.raised,
  color: theme.vars.palette.common.white
});

export const MediaThumbnail: React.FC<MediaThumbnailProps> = memo(
  function MediaThumbnail({
    asset,
    locator,
    contentType,
    kind,
    alt,
    aspectRatio = "1/1",
    fit = "cover",
    borderRadius = BORDER_RADIUS.md,
    interactive = false,
    playVideoOnHover = false,
    icon,
    label,
    actions,
    loading = "lazy",
    onMouseEnter,
    onMouseLeave,
    sx,
    ...rest
  }) {
    const [hovered, setHovered] = useState(false);

    const handleMouseEnter = useCallback(
      (event: React.MouseEvent<HTMLDivElement>) => {
        if (playVideoOnHover && !interactive && !isCoarsePointer()) {
          setHovered(true);
        }
        onMouseEnter?.(event);
      },
      [playVideoOnHover, interactive, onMouseEnter]
    );

    const handleMouseLeave = useCallback(
      (event: React.MouseEvent<HTMLDivElement>) => {
        setHovered(false);
        onMouseLeave?.(event);
      },
      [onMouseLeave]
    );

    const hoverVideoActive = playVideoOnHover && !interactive && hovered;
    const shared = { alt, fit, loading, interactive, hoverVideoActive, icon };

    return (
      <Box
        {...rest}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        sx={[
          {
            position: "relative",
            overflow: "hidden",
            width: "100%",
            aspectRatio,
            borderRadius,
            "& .media-thumbnail-actions": {
              opacity: 0,
              transition: MOTION.opacity,
              ...reducedMotion({ transition: MOTION.none })
            },
            "&:hover .media-thumbnail-actions, &:focus-within .media-thumbnail-actions":
              { opacity: 1 },
            // A touch screen has no hover, so the actions stay in view. A
            // caller's own touch rule loses to the rule above, because this
            // style is inserted after the caller's.
            "@media (hover: none)": {
              "& .media-thumbnail-actions": { opacity: 1 }
            }
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
      >
        {asset ? (
          <AssetMedia
            {...shared}
            asset={asset}
            kind={kind ?? mediaKindFromContentType(contentType ?? asset.content_type)}
          />
        ) : (
          <LocatorMedia
            {...shared}
            locator={locator}
            contentType={contentType}
            kind={kind}
          />
        )}
        {label ? (
          <Box
            className="media-thumbnail-label"
            sx={(theme) => ({
              ...overlaySx(theme),
              left: 0,
              right: 0,
              bottom: 0,
              padding: getSpacingPx(SPACING.xs),
              background: `linear-gradient(to top, ${theme.vars.palette.c_scrim ?? theme.vars.palette.common.black}, transparent)`,
              pointerEvents: "none"
            })}
          >
            {label}
          </Box>
        ) : null}
        {actions ? (
          <Box
            className="media-thumbnail-actions"
            sx={(theme) => ({
              ...overlaySx(theme),
              top: getSpacingPx(SPACING.xs),
              right: getSpacingPx(SPACING.xs),
              display: "flex",
              gap: getSpacingPx(SPACING.xs)
            })}
          >
            {actions}
          </Box>
        ) : null}
      </Box>
    );
  }
);

MediaThumbnail.displayName = "MediaThumbnail";
