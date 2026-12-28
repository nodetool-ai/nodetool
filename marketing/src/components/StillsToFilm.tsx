"use client";
/**
 * The homepage cost argument, told by scrolling. One real board (Fox
 * in Snow) renders shot by shot as stills, each still is approved and
 * becomes a clip, and the board turns into the finished film. A running bill
 * under the board counts what each stage costs at catalog prices, so the
 * reader sees the cheap stage happen first.
 *
 * Scroll position drives one custom property, `--p` (0 to 1), on the section.
 * Every visual state is a `calc()` of `--p`, so a frame costs one style write
 * and no React render. Only the bill text and the film's play state are set
 * from script. The section is tall and its stage is sticky only under
 * `motion-safe`. With reduced motion, or before hydration, the stage holds the
 * approved board (`STATIC_PROGRESS`) and the film stays a link.
 */
import React, { useEffect, useRef, type CSSProperties } from "react";
import { ArrowRight, Check, Film, ImageIcon } from "lucide-react";
import { getStoryboard } from "../data/storyboards";
import { STAGE_COSTS, usd } from "../data/stageCosts";
import { usePrefersReducedMotion } from "../lib/useGridParallax";
import { useNearViewport } from "../lib/useNearViewport";

/** A board whose clips were rendered from its stills, as the copy says. */
const SLUG = "fox-in-snow";

/** Progress windows, as fractions of the scroll through the section. */
const RENDER_START = 0.02;
const RENDER_STEP = 0.07;
const RENDER_LENGTH = 0.09;
const CLIP_START = 0.42;
const CLIP_STEP = 0.06;
const CLIP_LENGTH = 0.08;
const FILM_START = 0.78;
const FILM_LENGTH = 0.12;
/** Every shot approved and priced as a clip, the film not yet shown. */
const STATIC_PROGRESS = 0.76;

/** `clamp(0, (p - start) / length, 1)` as a CSS expression. */
const phase = (start: number, length: number) =>
  `clamp(0, (var(--p) - ${start}) / ${length}, 1)`;

const done = (p: number, start: number, length: number) =>
  p >= start + length;

export default function StillsToFilm() {
  const board = getStoryboard(SLUG);
  const sectionRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stillsRef = useRef<HTMLSpanElement>(null);
  const clipsRef = useRef<HTMLSpanElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const filmNear = useNearViewport(sectionRef, "400px");

  const shots = board?.shots ?? [];
  const clipPrices = shots.map(
    (shot) => shot.seconds * STAGE_COSTS.clipPricePerSecond
  );

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || !board) {
      return;
    }
    const writeBill = (p: number) => {
      const stills = shots.filter((_, i) =>
        done(p, RENDER_START + i * RENDER_STEP, RENDER_LENGTH)
      ).length;
      const clipTotal = clipPrices
        .filter((_, i) => done(p, CLIP_START + i * CLIP_STEP, CLIP_LENGTH))
        .reduce((sum, price) => sum + price, 0);
      if (stillsRef.current) {
        stillsRef.current.textContent = usd(stills * STAGE_COSTS.stillUnitPrice);
      }
      if (clipsRef.current) {
        clipsRef.current.textContent = usd(clipTotal);
      }
    };

    if (reducedMotion) {
      section.style.setProperty("--p", String(STATIC_PROGRESS));
      writeBill(STATIC_PROGRESS);
      videoRef.current?.pause();
      return;
    }

    let frame = 0;
    let playing = false;
    const update = () => {
      frame = 0;
      const rect = section.getBoundingClientRect();
      const travel = rect.height - window.innerHeight;
      const p =
        travel > 0 ? Math.min(1, Math.max(0, -rect.top / travel)) : 1;
      section.style.setProperty("--p", p.toFixed(4));
      writeBill(p);
      const video = videoRef.current;
      const shouldPlay = p > FILM_START + FILM_LENGTH / 2 && rect.bottom > 0;
      if (video && shouldPlay !== playing) {
        playing = shouldPlay;
        if (shouldPlay) {
          video.muted = true;
          void video.play().catch(() => {
            playing = false;
          });
        } else {
          video.pause();
        }
      }
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(update);
      }
    };
    // Listen only while the section is on screen.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        window.addEventListener("scroll", schedule, { passive: true });
        window.addEventListener("resize", schedule);
        schedule();
      } else {
        window.removeEventListener("scroll", schedule);
        window.removeEventListener("resize", schedule);
      }
    });
    observer.observe(section);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
    // shots and clipPrices derive from the static board.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, reducedMotion]);

  if (!board) {
    return null;
  }

  const stillTotal = usd(shots.length * STAGE_COSTS.stillUnitPrice);
  const clipTotal = usd(clipPrices.reduce((sum, price) => sum + price, 0));
  const film = phase(FILM_START, FILM_LENGTH);

  return (
    <section
      ref={sectionRef}
      id="stills-first"
      aria-labelledby="stills-first-title"
      className="relative motion-safe:h-[300vh]"
      style={{ "--p": STATIC_PROGRESS } as CSSProperties}
    >
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-center px-6 py-16 motion-safe:sticky motion-safe:top-0 motion-safe:h-[100svh] motion-safe:pb-6 motion-safe:pt-28 lg:px-8">
        <div className="max-w-5xl text-center">
          <h2
            id="stills-first-title"
            className="text-3xl font-semibold tracking-tight text-slate-100 md:text-4xl"
          >
            Approve the still before you pay for the clip.
          </h2>
          <p className="mt-4 text-pretty text-base leading-relaxed text-slate-300 md:text-lg">
            Every shot of{" "}
            <a
              href={board.route}
              className="rounded text-slate-100 underline decoration-slate-600 underline-offset-4 hover:text-white focus-ring"
            >
              {board.title}
            </a>{" "}
            started as a still. Only the approved stills became clips.
          </p>
        </div>

        {/* The board, then the film in the same frame. */}
        <div
          className="relative mt-6 aspect-video w-full md:mt-8"
          style={{ maxWidth: "min(56rem, calc((100svh - 28rem) * 16 / 9))" }}
        >
          <ol
            aria-label={`${board.title} storyboard`}
            className="absolute inset-0 flex flex-wrap content-center justify-center gap-2 sm:gap-3"
            style={{
              opacity: `calc(1 - ${film})`,
              transform: `scale(calc(1 + 0.08 * ${film}))`,
            }}
          >
            {shots.map((shot, i) => (
              <ShotCard
                key={shot.number}
                number={shot.number}
                title={shot.title}
                src={shot.image.src}
                seconds={shot.seconds}
                clipPrice={usd(clipPrices[i])}
                render={phase(RENDER_START + i * RENDER_STEP, RENDER_LENGTH)}
                clip={phase(CLIP_START + i * CLIP_STEP, CLIP_LENGTH)}
              />
            ))}
          </ol>

          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl border border-white/10 bg-slate-950 shadow-2xl shadow-black/70"
            style={{
              opacity: film,
              transform: `scale(calc(0.94 + 0.06 * ${film}))`,
            }}
          >
            {reducedMotion ? null : (
              <video
                ref={videoRef}
                className="h-full w-full object-cover"
                src={filmNear ? board.video.src : undefined}
                poster={filmNear ? board.video.poster.src : undefined}
                muted
                loop
                playsInline
                preload="none"
              />
            )}
          </div>
        </div>

        {/* The bill. Script fills in the running totals. */}
        <dl className="mt-5 grid w-full max-w-xl grid-cols-2 gap-3 text-left text-sm md:mt-6">
          <div className="rounded-xl border border-white/10 bg-slate-950/60 px-4 py-3">
            <dt className="flex items-center gap-2 text-slate-400">
              <ImageIcon className="h-4 w-4" aria-hidden="true" />
              {shots.length} stills
            </dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-100">
              <span ref={stillsRef}>{stillTotal}</span>
            </dd>
          </div>
          <div className="rounded-xl border border-white/10 bg-slate-950/60 px-4 py-3">
            <dt className="flex items-center gap-2 text-slate-400">
              <Film className="h-4 w-4" aria-hidden="true" />
              {shots.length} clips, {board.plannedSeconds} s
            </dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-100">
              <span ref={clipsRef}>{clipTotal}</span>
            </dd>
          </div>
        </dl>
        <p className="mt-3 max-w-xl text-center text-xs leading-relaxed text-slate-500">
          A rejected idea costs {STAGE_COSTS.stillPrice} as a{" "}
          {STAGE_COSTS.stillModel} still, or {usd(clipPrices[0] ?? 0)} as a{" "}
          {shots[0]?.seconds}-second {STAGE_COSTS.clipModel} clip. Example
          prices, not this film&apos;s recorded cost. {STAGE_COSTS.attribution}
        </p>
        <a
          href={board.route}
          className="mt-3 inline-flex items-center gap-2 rounded text-sm font-medium text-blue-300 hover:text-blue-200 focus-ring"
        >
          Watch the film and its shots
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}

interface ShotCardProps {
  number: number;
  title: string;
  src: string;
  seconds: number;
  clipPrice: string;
  /** CSS expression, 0 to 1: the still rendering in. */
  render: string;
  /** CSS expression, 0 to 1: the approved still rendering as a clip. */
  clip: string;
}

function ShotCard({
  number,
  title,
  src,
  seconds,
  clipPrice,
  render,
  clip,
}: ShotCardProps) {
  return (
    <li
      className="relative aspect-video overflow-hidden rounded-lg border border-dashed border-white/15 bg-slate-900/70"
      style={{ width: "calc((100% - 1.5rem) / 3)" }}
    >
      <span className="absolute left-2 top-1.5 text-[10px] font-medium text-slate-500 sm:text-xs">
        Shot {number}
      </span>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={title}
        width={1280}
        height={720}
        loading="lazy"
        decoding="async"
        className="absolute inset-0 h-full w-full object-cover"
        style={{ clipPath: `inset(0 0 calc((1 - ${render}) * 100%) 0)` }}
      />
      {/* The render line sweeping down while the still draws. */}
      <span
        aria-hidden="true"
        className="absolute inset-x-0 h-px bg-sky-300 shadow-[0_0_12px_2px_rgba(125,211,252,0.6)]"
        style={{
          top: `calc(${render} * 100%)`,
          opacity: `min(1, min(${render}, 1 - ${render}) * 12)`,
        }}
      />
      {/* Approved: the frame and check light up, the clip bar fills. */}
      <span
        aria-hidden="true"
        className="absolute inset-0 rounded-lg ring-2 ring-inset ring-emerald-400/80"
        style={{ opacity: `min(1, ${clip} * 8)` }}
      />
      <span
        aria-hidden="true"
        className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-400 text-slate-950 sm:h-5 sm:w-5"
        style={{
          opacity: `min(1, ${clip} * 8)`,
          transform: `scale(calc(0.6 + 0.4 * min(1, ${clip} * 8)))`,
        }}
      >
        <Check className="h-3 w-3" strokeWidth={3} />
      </span>
      <span
        aria-hidden="true"
        className="absolute bottom-0 left-0 h-0.5 bg-emerald-300 sm:h-1"
        style={{ width: `calc(${clip} * 100%)` }}
      />
      <span
        aria-hidden="true"
        className="absolute bottom-1.5 left-1.5 hidden rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-slate-100 sm:grid sm:text-xs"
        style={{ opacity: `min(1, ${render} * 4)` }}
      >
        <span
          className="[grid-area:1/1]"
          style={{ opacity: `clamp(0, (1 - ${clip}) * 50, 1)` }}
        >
          Still {STAGE_COSTS.stillPrice}
        </span>
        <span
          className="whitespace-nowrap [grid-area:1/1]"
          style={{ opacity: `clamp(0, (${clip} - 0.98) * 50, 1)` }}
        >
          Clip {seconds} s {clipPrice}
        </span>
      </span>
    </li>
  );
}
