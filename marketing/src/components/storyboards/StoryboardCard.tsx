"use client";
import { useEffect, useRef, type CSSProperties } from "react";
import { ArrowUpRight } from "lucide-react";
import { categoryLabel, isVertical, shotStarts } from "@/data/storyboards";
import { useNearViewport } from "@/lib/useNearViewport";
import { usePrefersReducedMotion } from "@/lib/useGridParallax";
import { useDataSaver } from "@/lib/useDataSaver";
import type { Storyboard } from "@/data/storyboards";

interface StoryboardCardProps {
  readonly board: Storyboard;
  /** Show the brief the storyboard started from instead of the one-line description. */
  readonly showBrief?: boolean;
  /**
   * Lay the film's shots out under the poster as a strip drawn to scale, which
   * deals in as the card scrolls into view and tracks the playing shot. On a
   * touch screen the film plays while the card crosses the middle of the
   * screen. Each still needs a `-320.webp` copy (scripts/generate-web-images.mjs).
   */
  readonly shotStrip?: boolean;
}

/** The small copy of a shot still that the strip shows. */
const thumb = (src: string) => src.replace(/\.jpg$/, "-320.webp");

/**
 * A storyboard card: the film's poster above its title. The film plays muted
 * while the pointer or keyboard focus is on the card, and rests on its poster
 * otherwise. Decorative: the card's own text names the film.
 */
export function StoryboardCard({
  board,
  showBrief = false,
  shotStrip = false
}: StoryboardCardProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const cardRef = useRef<HTMLAnchorElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const saveData = useDataSaver();
  // A <video poster> downloads with the page wherever the card sits, so the
  // homepage films fetched three posters before a phone reader scrolled.
  const posterNear = useNearViewport(videoRef);
  const poster = posterNear ? board.video.poster.src : undefined;
  const fit =
    board.aspectRatio === "16:9" ? "object-cover" : "object-contain";

  const play = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.muted = true;
    void video.play().catch(() => {});
  };
  const rest = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.pause();
    video.currentTime = 0;
  };

  // The strip's playhead follows the film. One style write per timeupdate
  // (about four a second), eased by a CSS transition.
  useEffect(() => {
    const video = videoRef.current;
    const card = cardRef.current;
    if (!shotStrip || !video || !card) {
      return;
    }
    const sync = () => {
      // -1 hides the playhead and the lit shot while the film rests.
      const t =
        video.paused || !(video.duration > 0)
          ? -1
          : video.currentTime / video.duration;
      card.style.setProperty("--t", t.toFixed(3));
    };
    const events = ["timeupdate", "seeked", "pause", "playing"];
    events.forEach((event) => video.addEventListener(event, sync));
    return () => {
      events.forEach((event) => video.removeEventListener(event, sync));
    };
  }, [shotStrip]);

  // A touch screen has no hover, so the film plays while its card crosses
  // the middle of the screen. Not with reduced motion or Save-Data.
  useEffect(() => {
    const card = cardRef.current;
    if (
      !shotStrip ||
      !card ||
      reducedMotion ||
      saveData ||
      typeof IntersectionObserver === "undefined" ||
      !window.matchMedia("(hover: none)").matches
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            play();
          } else {
            rest();
          }
        }
      },
      { rootMargin: "-45% 0px -45% 0px" }
    );
    observer.observe(card);
    return () => observer.disconnect();
  }, [shotStrip, reducedMotion, saveData]);

  const starts = shotStrip ? shotStarts(board) : [];

  return (
    <a
      ref={cardRef}
      href={board.route}
      onMouseEnter={play}
      onMouseLeave={rest}
      onFocus={play}
      onBlur={rest}
      className={`focus-ring group flex flex-col rounded-2xl${shotStrip ? " shot-strip-card" : ""}`}
    >
      <div className="relative z-10 aspect-video overflow-hidden rounded-2xl bg-slate-900 ring-1 ring-white/10 transition-shadow duration-300 group-hover:shadow-[0_24px_60px_-20px_rgba(251,191,36,0.35)] group-hover:ring-amber-300/50 motion-reduce:transition-none">
        {fit === "object-contain" && poster && (
          <div
            aria-hidden="true"
            className="absolute inset-0 scale-125 bg-cover bg-center opacity-60 blur-2xl"
            style={{ backgroundImage: `url(${poster})` }}
          />
        )}
        <video
          ref={videoRef}
          src={board.video.src}
          poster={poster}
          muted
          loop
          playsInline
          preload="none"
          aria-hidden="true"
          className={`relative block h-full w-full ${fit}`}
        />
        <span className="absolute left-3 top-3 rounded-full bg-black/55 px-2.5 py-1 font-jetbrains text-[11px] font-medium text-white backdrop-blur">
          {board.aspectRatio} · {board.shots.length} shots
          {showBrief && ` · ${Math.round(board.video.duration)} s`}
        </span>
      </div>
      {shotStrip && (
        <div
          aria-hidden="true"
          className="relative mt-2 flex gap-1"
          style={{ aspectRatio: "80 / 9" }}
        >
          {board.shots.map((shot, i) => {
            const start = starts[i] / board.video.duration;
            const end =
              (starts[i + 1] ?? board.video.duration) / board.video.duration;
            return (
              <span
                key={shot.number}
                className="shot-strip-shot relative h-full min-w-0 overflow-hidden rounded-md bg-slate-900 ring-1 ring-white/10"
                style={
                  {
                    flexGrow: shot.seconds,
                    flexBasis: 0,
                    "--i": i,
                    "--start": start,
                    "--end": end
                  } as CSSProperties
                }
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={thumb(shot.image.src)}
                  alt=""
                  width={320}
                  height={180}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
                {/* Lit while the film plays this shot. */}
                <span className="shot-strip-live absolute inset-0 rounded-md ring-2 ring-inset ring-amber-300" />
              </span>
            );
          })}
          <span className="shot-strip-playhead pointer-events-none absolute -bottom-1 -top-1 w-0.5 rounded-full bg-amber-300" />
        </div>
      )}
      <div className="flex flex-1 flex-col px-1 pt-5">
        <p className="text-xs font-medium text-amber-300">
          {categoryLabel(board.category)}
          {isVertical(board) && (
            <span className="ml-2 text-slate-400">Vertical</span>
          )}
        </p>
        <h3 className="mt-2 flex items-start justify-between gap-3 text-lg font-semibold leading-snug tracking-tight text-slate-100 transition-colors group-hover:text-white md:text-xl">
          {board.title}
          <ArrowUpRight
            className="mt-1 h-4 w-4 shrink-0 text-slate-500 transition-colors group-hover:text-amber-200"
            aria-hidden="true"
          />
        </h3>
        {showBrief ? (
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            <span className="font-medium text-slate-300">Brief: </span>
            {board.brief}
          </p>
        ) : (
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            {board.description}
          </p>
        )}
      </div>
    </a>
  );
}
