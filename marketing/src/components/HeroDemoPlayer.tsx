"use client";
/**
 * The hero's looping demo: one project from a sentence to a finished cut —
 * chat, storyboard, timeline — rendered by the demo harness from real product
 * casts (demo/src/hero/HeroProject.tsx).
 *
 * The poster is a plain <img> with a srcSet and high fetch priority, and it
 * stays the LCP element — a <video poster> cannot carry either. A playing
 * video's first frame is itself an LCP candidate, and Chrome replaces the
 * poster with any later candidate that measures larger. In the same box the
 * video measured a few pixels larger, which moved mobile LCP from the poster
 * (about 2 s) to the moment the video faded in (5 to 7 s on a throttled phone).
 * So the poster fills a 16:9 box and the video sits 1px inside it. The video
 * mounts only once the section is on screen, is revealed once it is actually
 * painting frames, and never autoplays for a reader who asked for reduced
 * motion. On a connection the browser measures as 3G or slower, or with
 * Save-Data on, the reel waits for the play button instead of downloading by
 * itself.
 *
 * iOS Safari drives two of the decisions here. It caps preloading at metadata
 * and fetches media data only once playback is requested, so `canplay` never
 * fires on its own — starting playback from that event deadlocks the player on
 * iPhone. And Low Power Mode refuses muted autoplay outright, so the control
 * has to appear on metadata rather than on readiness, or there is no way to
 * start the reel by hand.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { usePathname } from "next/navigation";
import { usePrefersReducedMotion } from "../lib/useGridParallax";
import { useDataSaver } from "../lib/useDataSaver";
import { track } from "../lib/analytics";
import { localeOfPath } from "../i18n/routes";
import { ZH_PLAYER } from "../i18n/zh/chrome";
import { JA_PLAYER } from "../i18n/ja/chrome";
import { KO_PLAYER } from "../i18n/ko/chrome";
import type { Locale } from "../i18n/routes";

// The static site returns the whole file for a Range request. The media host
// serves partial responses so Safari can resume after preloading metadata.
const HOSTED_REELS: Partial<Record<string, string>> = {
  "/hero-flow": "https://media.nodetool.ai/showcase/hero/90ca58dcecb9/hero-flow",
  "/hero-other-side": "https://media.nodetool.ai/showcase/hero/2d0c0eee08bb/hero-flow",
};

const ENGLISH_PLAYER = {
  soundOn: "Turn the sound on",
  soundOff: "Turn the sound off",
  pause: "Pause the demo",
  play: "Play the demo",
  fullscreenLabel: "Play the demo full screen",
  fullscreen: "Full screen",
};

const PLAYER_COPY: Record<Locale, typeof ENGLISH_PLAYER> = { zh: ZH_PLAYER, ja: JA_PLAYER, ko: KO_PLAYER };

interface HeroDemoPlayerProps {
  alt: string;
  mediaBase?: string;
  priority?: boolean;
  /** Printed under the frame. Without it the reel has to explain itself. */
  caption?: string;
  /** The reel has an audio track: autoplay stays muted, and a button unmutes. */
  hasSound?: boolean;
}

export default function HeroDemoPlayer({
  alt,
  caption,
  mediaBase = "/hero-project",
  priority = true,
  hasSound = false,
}: HeroDemoPlayerProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [mountVideo, setMountVideo] = useState(false);
  const [inView, setInView] = useState(false);
  const [hasMetadata, setHasMetadata] = useState(false);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useDataSaver();
  // On a slow or metered connection the reel loads only once asked for.
  const [requested, setRequested] = useState(false);
  const showVideo = mountVideo && (!saveData || requested || started);
  const hostedReel = HOSTED_REELS[mediaBase];
  const videoBase = hostedReel ?? mediaBase;
  // WebKit can advertise VP9 support and then stop decoding on manual play.
  // showVideo only becomes true after mount, when navigator is available.
  const preferMp4 = showVideo && hostedReel !== undefined && navigator.vendor === "Apple Computer, Inc.";
  const locale = localeOfPath(usePathname());
  const copy = locale ? PLAYER_COPY[locale] : ENGLISH_PLAYER;

  // Load the reel only when the hero is actually on screen — a multi-MB file
  // has no business competing with the first paint.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    if (typeof IntersectionObserver === "undefined") {
      setMountVideo(true);
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        setInView(visible);
        if (visible) {
          setMountVideo(true);
        }
      },
      { rootMargin: "200px" }
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  // play() is what starts the download on iOS, so it is called as soon as the
  // element exists rather than waiting for a readiness event that data would
  // have to arrive for.
  useEffect(() => {
    if (!showVideo) return;
    const video = videoRef.current;
    if (!video) return;
    if (!inView || (reducedMotion && !requested)) {
      video.pause();
      return;
    }
    void video.play().catch(() => {
      // Refused (Low Power Mode, power saving, background tab). The poster
      // holds and the button below offers it.
    });
  }, [inView, showVideo, reducedMotion, requested]);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().then(() => track("View Demo", { action: "play", placement: "demo" })).catch(() => {
        // The play control remains available when the browser refuses playback.
      });
    } else {
      video.pause();
    }
  }, []);

  const toggleSound = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
    if (!video.muted && video.paused) {
      void video.play().catch(() => {});
    }
  }, []);

  // The frame goes fullscreen rather than the video, so the poster still
  // covers the first frames. iOS Safari has no element fullscreen at all and
  // only takes a <video>, hence the fallback.
  const enterFullscreen = useCallback(() => {
    setRequested(true);
    const frame = frameRef.current;
    const video = videoRef.current as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (frame?.requestFullscreen) {
      void frame.requestFullscreen().then(() => track("View Demo", { action: "fullscreen", placement: "demo" })).catch(() => {
        // Fullscreen is optional. The inline demo remains available.
      });
      void video?.play().catch(() => {});
      return;
    }
    if (video?.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
      track("View Demo", { action: "fullscreen", placement: "demo" });
    }
  }, []);

  return (
    <figure className="m-0">
      <div ref={frameRef} className="hero-demo relative aspect-video">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`${mediaBase}-poster.webp`}
          srcSet={`${mediaBase}-poster-960.webp 960w, ${mediaBase}-poster.webp 1920w`}
          sizes="(max-width: 1023px) 100vw, 58vw"
          alt={caption ? "" : alt}
          width={1920}
          height={1080}
          decoding="async"
          className="absolute inset-0 h-full w-full rounded-xl object-cover"
          fetchPriority={priority ? "high" : "auto"}
          loading={priority ? "eager" : "lazy"}
        />

        {showVideo && (
          <video
            ref={videoRef}
            muted
            loop
            playsInline
            preload="metadata"
            onLoadedMetadata={() => setHasMetadata(true)}
            onPlaying={() => {
              setStarted(true);
              setPlaying(true);
            }}
            onPause={() => setPlaying(false)}
            aria-label={alt}
            className={`absolute inset-px h-[calc(100%-2px)] w-[calc(100%-2px)] rounded-xl object-cover transition-opacity duration-500 ${
              started ? "opacity-100" : "opacity-0"
            }`}
          >
            {preferMp4 && <source src={`${videoBase}.mp4`} type="video/mp4" />}
            <source src={`${videoBase}.webm`} type='video/webm; codecs="vp9"' />
            {!preferMp4 && <source src={`${videoBase}.mp4`} type="video/mp4" />}
          </video>
        )}

        <div className="absolute bottom-3 right-3 flex items-center gap-2">
          {hasSound && hasMetadata && (
            <button
              type="button"
              onClick={toggleSound}
              aria-label={muted ? copy.soundOn : copy.soundOff}
              className="rounded-full border border-slate-600/80 bg-slate-950/70 p-2 text-slate-200 backdrop-blur hover:text-white focus-ring"
            >
              {muted ? (
                <VolumeX className="h-4 w-4" aria-hidden />
              ) : (
                <Volume2 className="h-4 w-4" aria-hidden />
              )}
            </button>
          )}
          {!showVideo && saveData && (
            <button
              type="button"
              onClick={() => {
                setRequested(true);
                track("View Demo", { action: "play", placement: "demo" });
              }}
              aria-label={copy.play}
              className="rounded-full border border-slate-600/80 bg-slate-950/70 p-2 text-slate-200 backdrop-blur hover:text-white focus-ring"
            >
              <Play className="h-4 w-4" aria-hidden />
            </button>
          )}
          {hasMetadata && (
            <button
              type="button"
              onClick={toggle}
              aria-label={playing ? copy.pause : copy.play}
              className="rounded-full border border-slate-600/80 bg-slate-950/70 p-2 text-slate-200 backdrop-blur hover:text-white focus-ring"
            >
              {playing ? (
                <Pause className="h-4 w-4" aria-hidden />
              ) : (
                <Play className="h-4 w-4" aria-hidden />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={enterFullscreen}
            aria-label={copy.fullscreenLabel}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-xs font-semibold text-slate-200 backdrop-blur hover:text-white focus-ring"
          >
            <Maximize2 className="h-4 w-4" aria-hidden />
            {copy.fullscreen}
          </button>
        </div>
      </div>
      {caption && (
        <figcaption className="px-2 pb-1 pt-3 text-sm leading-relaxed text-slate-300">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}
