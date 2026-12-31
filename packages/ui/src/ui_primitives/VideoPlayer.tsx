/**
 * VideoPlayer
 *
 * Embeddable video player with custom controls — play/pause, seek,
 * timestamp readout, and playback-speed selector (a mute toggle when compact). Used by ContentCardBody
 * (video variant) and anywhere else a compact in-node video preview is needed.
 *
 * Controls auto-hide after a short delay of mouse inactivity over the surface
 * and re-appear on hover/movement.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import {
  FullscreenExitIcon,
  FullscreenIcon,
  PauseIcon,
  PlayArrowIcon,
  VolumeOffIcon,
  VolumeUpIcon
} from "../icons.js";
import { joinClassNames } from "./Box.js";
import type { ResolvedMediaUrl } from "../mediaUrl.js";

interface FullscreenVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
}

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;
const CONTROLS_HIDE_DELAY_MS = 1800;

const formatTime = (seconds: number): string => {
  if (!isFinite(seconds) || seconds < 0) { return "0:00"; }
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
};

export interface VideoPlayerProps {
  /** A URL resolved by the host. */
  src?: ResolvedMediaUrl | "";
  /** Optional poster image, already resolved. */
  poster?: ResolvedMediaUrl | "";
  /** Autoplay (typically requires muted=true to satisfy browser policies) */
  autoplay?: boolean;
  /** Loop playback */
  loop?: boolean;
  /** Start muted */
  muted?: boolean;
  /** Called on every timeupdate with currentTime in seconds */
  onTimeUpdate?: (time: number) => void;
  /** Called once media metadata provides the duration, in seconds. */
  onDurationChange?: (duration: number) => void;
  /** Accessible name for the player. */
  label?: string;
  /** Keep a large play action visible over an idle preview. */
  prominentPlay?: boolean;
  /**
   * Hide every control, the large play action included, until the pointer
   * enters the player or focus moves into it. For players laid out in a grid,
   * where a play button on every tile is noise.
   */
  hoverControls?: boolean;
  /**
   * Render the video with no controls and no click-to-toggle, for a looping
   * preview inside a tile that owns the pointer and keyboard. Pair with
   * `autoplay`, `loop` and `muted`.
   */
  bare?: boolean;
  /**
   * Park the player at this time, in seconds: once the media has loaded and
   * again whenever the value changes. A timeline's match frame uses it.
   */
  seekToSeconds?: number;
  /**
   * Lay the controls out for a narrow panel: a mute toggle replaces the
   * playback-speed selector.
   */
  compact?: boolean;
  /**
   * Receives the media element, for a surface that drives playback itself,
   * such as a loop around a range. Use it with `bare`.
   */
  elementRef?: (element: HTMLVideoElement | null) => void;
  className?: string;
}

const ResolvedVideoPlayer: React.FC<VideoPlayerProps> = ({
  src,
  poster,
  autoplay = false,
  loop = false,
  muted = false,
  onTimeUpdate,
  onDurationChange,
  label,
  prominentPlay = false,
  hoverControls = false,
  bare = false,
  seekToSeconds,
  compact = false,
  elementRef,
  className
}) => {
  const { t } = useTranslation();
  const videoRef = useRef<FullscreenVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const setVideoElement = useCallback(
    (element: HTMLVideoElement | null) => {
      videoRef.current = element;
      elementRef?.(element);
    },
    [elementRef]
  );
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isPlaying, setIsPlaying] = useState(autoplay);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(!hoverControls);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMuted, setIsMuted] = useState(muted);

  useEffect(() => {
    setIsMuted(muted);
  }, [muted]);

  const handleToggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) { return; }
    v.muted = !v.muted;
    setIsMuted(v.muted);
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); }
    hideTimerRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, CONTROLS_HIDE_DELAY_MS);
  }, []);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  useEffect(
    () => () => {
      if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); }
    },
    []
  );

  const handleTogglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) { return; }
    if (v.paused) {
      void v.play();
    } else {
      v.pause();
    }
  }, []);

  const handlePlay = useCallback(() => setIsPlaying(true), []);
  const handlePause = useCallback(() => setIsPlaying(false), []);

  const parkAt = useCallback((seconds: number | undefined) => {
    const v = videoRef.current;
    if (!v || seconds === undefined || !Number.isFinite(seconds)) { return; }
    v.currentTime = Math.max(0, seconds);
    setCurrentTime(v.currentTime);
  }, []);

  useEffect(() => {
    parkAt(seekToSeconds);
  }, [parkAt, seekToSeconds]);

  const handleLoadedMetadata = useCallback(() => {
    if (videoRef.current) {
      const nextDuration = videoRef.current.duration;
      setDuration(nextDuration);
      onDurationChange?.(nextDuration);
      parkAt(seekToSeconds);
    }
  }, [onDurationChange, parkAt, seekToSeconds]);

  const handleVideoTimeUpdate = useCallback(() => {
    const v = videoRef.current;
    if (!v) { return; }
    setCurrentTime(v.currentTime);
    onTimeUpdate?.(v.currentTime);
  }, [onTimeUpdate]);

  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const v = videoRef.current;
    if (!v) { return; }
    const newTime = Number(e.target.value);
    v.currentTime = newTime;
    setCurrentTime(newTime);
  }, []);

  const fullscreenAvailable =
    "requestFullscreen" in HTMLElement.prototype ||
    "webkitEnterFullscreen" in HTMLVideoElement.prototype;

  const handleToggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    const video = videoRef.current;
    if (!el || !video) {
      return;
    }
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else if (isFullscreen) {
        video.webkitExitFullscreen?.();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else {
        video.webkitEnterFullscreen?.();
      }
    } catch (error) {
      console.warn("Could not change video fullscreen", error);
    }
  }, [isFullscreen]);

  useEffect(() => {
    const video = videoRef.current;
    const onChange = () =>
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    const onVideoEnter = () => setIsFullscreen(true);
    const onVideoExit = () => setIsFullscreen(false);
    document.addEventListener("fullscreenchange", onChange);
    video?.addEventListener("webkitbeginfullscreen", onVideoEnter);
    video?.addEventListener("webkitendfullscreen", onVideoExit);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      video?.removeEventListener("webkitbeginfullscreen", onVideoEnter);
      video?.removeEventListener("webkitendfullscreen", onVideoExit);
    };
  }, []);

  const handleSpeedChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const newSpeed = Number(e.target.value);
      setSpeed(newSpeed);
      if (videoRef.current) { videoRef.current.playbackRate = newSpeed; }
    },
    []
  );

  const playerLabel = label ?? t("i18n-next86.videoPlayer.label");

  return (
    <div
      ref={containerRef}
      className={joinClassNames(
        "nt-video-player",
        controlsVisible && "nt-video-player--controls-visible",
        hoverControls && "nt-video-player--hover-controls",
        "video-player",
        className
      )}
      onMouseMove={showControls}
      onMouseEnter={showControls}
      onMouseLeave={() => setControlsVisible(false)}
      onFocus={showControls}
      // Touch has no hover, so without this the controls never come back once
      // they auto-hide.
      onTouchStart={showControls}
    >
      <video
        ref={setVideoElement}
        src={src || undefined}
        poster={poster || undefined}
        autoPlay={autoplay}
        loop={loop}
        muted={isMuted}
        playsInline
        preload="metadata"
        aria-label={playerLabel}
        onPlay={handlePlay}
        onPause={handlePause}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleVideoTimeUpdate}
        onClick={bare ? undefined : handleTogglePlay}
      />
      {prominentPlay && !bare && !isPlaying && (
        <button
          type="button"
          className={joinClassNames(
            "nt-video-player__prominent-play",
            hoverControls && "nt-video-player__prominent-play--hover"
          )}
          aria-label={t("i18n-next86.videoPlayer.playClip")}
          onClick={handleTogglePlay}
        >
          <PlayArrowIcon />
        </button>
      )}
      {!bare && (
        <div className="controls">
          <button
            type="button"
            className="nt-video-player__btn play-button"
            onClick={handleTogglePlay}
            aria-label={
              isPlaying
                ? t("i18n-next86.videoPlayer.pause")
                : t("i18n-next86.videoPlayer.play")
            }
          >
            {isPlaying ? <PauseIcon /> : <PlayArrowIcon />}
          </button>
          <input
            type="range"
            className="seek"
            min={0}
            max={duration || 0}
            step={0.05}
            value={currentTime}
            onChange={handleSeek}
            aria-label={t("i18n-next86.videoPlayer.seek")}
          />
          <span className="timestamp">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
          {compact ? (
            <button
              type="button"
              className="nt-video-player__btn mute-button"
              onClick={handleToggleMute}
              aria-label={
                isMuted
                  ? t("i18n-next86.videoPlayer.unmute")
                  : t("i18n-next86.videoPlayer.mute")
              }
            >
              {isMuted ? <VolumeOffIcon /> : <VolumeUpIcon />}
            </button>
          ) : (
            <select
              className="speed-select"
              value={speed}
              onChange={handleSpeedChange}
              aria-label={t("i18n-next86.videoPlayer.playbackSpeed")}
            >
              {SPEED_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          )}
          {fullscreenAvailable && (
            <button
              type="button"
              className="nt-video-player__btn fullscreen-button"
              onClick={handleToggleFullscreen}
              aria-label={
                isFullscreen
                  ? t("i18n-next86.videoPlayer.exitFullscreen")
                  : t("i18n-next86.videoPlayer.enterFullscreen")
              }
            >
              {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const VideoPlayer = memo(ResolvedVideoPlayer);
VideoPlayer.displayName = "VideoPlayer";
export default VideoPlayer;
