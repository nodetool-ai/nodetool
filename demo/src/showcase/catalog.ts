/**
 * Catalog and timing definitions for the New Design & Layout Showcase film.
 *
 * Framed as a Day-1 new-user walkthrough ("First Five Minutes") across 4
 * task-oriented workflows interleaved with full-screen bold "Up Next"
 * kinetic typography interstitials (~85-95s, calm natural pacing).
 *
 * `recordedMetrics.json` is rewritten by `demo/scripts/record-new-design-showcase.mjs`
 * with exact clip durations, action timestamps, and DOM bounding boxes so overlays
 * and focus highlights lock pixel-accurately to the real captured UI.
 */
import metrics from "./recordedMetrics.json";
import { C } from "../heroflow/theme";

export const SHOWCASE_FPS = 30;
export const SHOWCASE_WIDTH = 1920;
export const SHOWCASE_HEIGHT = 1080;

export const CAPTURE_WIDTH = 1440;
export const CAPTURE_HEIGHT = 900;

/** Framed live-app viewport geometry inside 1920x1080 (exact 16:10 scale). */
export const STAGE_FRAME = {
  x: 264,
  y: 68,
  width: 1392,
  height: 870
} as const;

export const TITLE_SECONDS = 3.5;
export const INTERSTITIAL_SECONDS = 3.3;
export const CLOSE_SECONDS = 3.5;
/** Smooth crossfade/slide overlap (~0.47s at 30fps) between adjacent cards & flows. */
export const TRANSITION_FRAMES = 14;
/** Calm near-1:1 playback speed keeping the full story inside ~85-95s. */
export const PLAYBACK_RATE = 1.03;

export interface HighlightRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface HighlightWindow {
  readonly startMarkKey: string;
  readonly fallbackStartSec: number;
  /** Optional mark key where this highlight turns off; defaults to next window or end of beat. */
  readonly endMarkKey?: string;
  readonly highlightKey: string;
}

export interface SubBeatCopy {
  /** Key inside `recordedMetrics.json` -> `beats[id].marks`, or numeric fallback (sec). */
  readonly markKey: string;
  readonly fallbackStartSec: number;
  readonly tag: string;
  readonly headline: string;
  readonly detail: string;
}

export interface InterstitialCopy {
  readonly kicker: string;
  readonly headline: string;
  readonly subtitle: string;
}

export type ShowcaseBeatId =
  | "beat-01-setup"
  | "beat-02-create"
  | "beat-03-reference"
  | "beat-04-organize";

export interface ShowcaseBeatDef {
  readonly id: ShowcaseBeatId;
  readonly index: string;
  readonly total: string;
  readonly agendaLabel: string;
  readonly chapter: string;
  readonly chapterTitle: string;
  readonly accent: string;
  readonly file: string;
  readonly interstitial: InterstitialCopy;
  readonly subBeats: readonly SubBeatCopy[];
  readonly highlightWindows: readonly HighlightWindow[];
}

export const SHOWCASE_BEATS: readonly ShowcaseBeatDef[] = [
  {
    id: "beat-01-setup",
    index: "01",
    total: "04",
    agendaLabel: "Set up",
    chapter: "SET UP",
    chapterTitle: "Connect your models & tools",
    accent: C.success,
    file: "beat-01-setup.mp4",
    interstitial: {
      kicker: "UP NEXT · STEP 01",
      headline: "Connect your models & tools",
      subtitle:
        "Set up cloud providers, ChatGPT sign-in, or coding agents in one calm Settings view."
    },
    subBeats: [
      {
        markKey: "providers",
        fallbackStartSec: 0,
        tag: "1. Models & keys",
        headline: "Manage cloud keys and ChatGPT sign-in in one place",
        detail:
          "Settings opens straight to Models & providers with search in the rail, one Manage button per provider, and Advanced folded."
      },
      {
        markKey: "mcpAgents",
        fallbackStartSec: 5.5,
        tag: "2. Coding agents",
        headline: "Connect Claude Code, Codex, or Antigravity in one click",
        detail:
          "Detected coding agents appear in a single unified card so you can connect them over MCP or chat with them inside NodeTool."
      },
      {
        markKey: "connections",
        fallbackStartSec: 11.2,
        tag: "3. Search & Chrome",
        headline: "Calm status for library search and your browser extension",
        detail:
          "Technical model overrides and reinstall steps stay neatly collapsed so you only see what matters."
      }
    ],
    highlightWindows: [
      {
        startMarkKey: "settingsOpen",
        fallbackStartSec: 2.2,
        highlightKey: "settingsRail"
      }
    ]
  },
  {
    id: "beat-02-create",
    index: "02",
    total: "04",
    agendaLabel: "Create on Home",
    chapter: "CREATE",
    chapterTitle: "Create right from Home",
    accent: C.audio,
    file: "beat-02-create.mp4",
    interstitial: {
      kicker: "UP NEXT · STEP 02",
      headline: "Create right from Home",
      subtitle:
        "Write a prompt in the floating bar, switch mediums cleanly, and review results inline."
    },
    subBeats: [
      {
        markKey: "promptFlow",
        fallbackStartSec: 0,
        tag: "1. Write a prompt",
        headline: "Click the compact bar to expand and write a prompt",
        detail:
          "Home stays uncluttered at rest — click the floating pill when you are ready to generate inside your active project."
      },
      {
        markKey: "switchMedium",
        fallbackStartSec: 7.4,
        tag: "2. Switch medium",
        headline: "Switch Image, Video, and Audio without shifting the grid",
        detail:
          "Keep your prompt and gallery steady while moving smoothly between stills, video takes, and sound."
      },
      {
        markKey: "reviewMedia",
        fallbackStartSec: 13.6,
        tag: "3. Review inline",
        headline: "Play waveforms and hover video takes right on the gallery",
        detail:
          "Audition generated soundtracks and clips beside your stills without leaving Home."
      }
    ],
    highlightWindows: [
      {
        startMarkKey: "composerFocus",
        fallbackStartSec: 2.8,
        endMarkKey: "reviewMedia",
        highlightKey: "composer"
      },
      {
        startMarkKey: "reviewAudio",
        fallbackStartSec: 13.6,
        endMarkKey: "reviewVideo",
        highlightKey: "audioTile"
      },
      {
        startMarkKey: "reviewVideo",
        fallbackStartSec: 16.8,
        highlightKey: "videoTile"
      }
    ]
  },
  {
    id: "beat-03-reference",
    index: "03",
    total: "04",
    agendaLabel: "Direct a character",
    chapter: "DIRECT",
    chapterTitle: "Direct a consistent character",
    accent: C.fuchsia,
    file: "beat-03-reference.mp4",
    interstitial: {
      kicker: "UP NEXT · STEP 03",
      headline: "Direct a consistent character",
      subtitle:
        "Give a character its own tab and refine its look side-by-side with an AI assistant."
    },
    subBeats: [
      {
        markKey: "openMarta",
        fallbackStartSec: 0,
        tag: "1. Open character tab",
        headline: "Keep visuals, prompt description, voice, and tags together",
        detail:
          "Open Marta in a clean studio tab with an inline title, large hero preview, voice picker, and collapsible optional fields."
      },
      {
        markKey: "assistant",
        fallbackStartSec: 7.2,
        tag: "2. Refine with AI",
        headline: "Work alongside the docked Reference assistant",
        detail:
          "Pick a starter or write your own brief right beside Marta — every suggestion stays grounded in her reference."
      }
    ],
    highlightWindows: [
      {
        startMarkKey: "martaOpen",
        fallbackStartSec: 4.5,
        endMarkKey: "assistant",
        highlightKey: "martaHero"
      },
      {
        startMarkKey: "assistant",
        fallbackStartSec: 7.2,
        highlightKey: "assistantPanel"
      }
    ]
  },
  {
    id: "beat-04-organize",
    index: "04",
    total: "04",
    agendaLabel: "Organize & launch",
    chapter: "ORGANIZE & LAUNCH",
    chapterTitle: "Find work & start what's next",
    accent: C.video,
    file: "beat-04-organize.mp4",
    interstitial: {
      kicker: "UP NEXT · STEP 04",
      headline: "Find work & start what's next",
      subtitle:
        "Scan project files in grid or list view, pull assets from Library, and launch a new scene."
    },
    subBeats: [
      {
        markKey: "documents",
        fallbackStartSec: 0,
        tag: "1. Scan Documents",
        headline: "Browse every project file in compact Grid or List view",
        detail:
          "Filter by Storyboards, Timelines, Workflows, or Scripts and sort inline from one tidy toolbar."
      },
      {
        markKey: "library",
        fallbackStartSec: 10.6,
        tag: "2. Pull from Library",
        headline: "Slide open Library and widen to all projects",
        detail:
          "Switch between This project and All projects in the compact 2-row drawer while Documents stays highlighted."
      },
      {
        markKey: "newMenu",
        fallbackStartSec: 15.8,
        tag: "3. Start new work",
        headline: "Launch any new deliverable from the + New menu",
        detail:
          "Clear descriptions guide newcomers straight into a Storyboard, Timeline, Workflow, App, Game, or Chat."
      }
    ],
    highlightWindows: [
      {
        startMarkKey: "docToolbar",
        fallbackStartSec: 3.4,
        endMarkKey: "library",
        highlightKey: "docToolbar"
      },
      {
        startMarkKey: "libraryScope",
        fallbackStartSec: 12.6,
        endMarkKey: "newMenu",
        highlightKey: "libraryScope"
      },
      {
        startMarkKey: "newMenuOpen",
        fallbackStartSec: 16.8,
        highlightKey: "newMenu"
      }
    ]
  }
];

type MetricsBeatsMap = Record<
  string,
  {
    durationSeconds?: number;
    marks?: Record<string, number>;
    highlights?: Record<string, HighlightRect | null | undefined>;
  }
>;

const beatsMetrics = (metrics.beats ?? {}) as MetricsBeatsMap;

export function beatDurationFrames(beatId: ShowcaseBeatId): number {
  const sec = (beatsMetrics[beatId]?.durationSeconds ?? 18) / PLAYBACK_RATE;
  return Math.max(120, Math.round(sec * SHOWCASE_FPS));
}

export function beatMarkSec(
  beatId: ShowcaseBeatId,
  markKey: string,
  fallbackSec: number
): number {
  const value = beatsMetrics[beatId]?.marks?.[markKey];
  const raw =
    typeof value === "number" && Number.isFinite(value) ? value : fallbackSec;
  return raw / PLAYBACK_RATE;
}

export function beatHighlightRect(
  beatId: ShowcaseBeatId,
  highlightKey?: string
): HighlightRect | null {
  if (!highlightKey) return null;
  return beatsMetrics[beatId]?.highlights?.[highlightKey] ?? null;
}

export interface TimelineEntry {
  readonly kind: "opening" | "interstitial" | "beat" | "closing";
  readonly id: string;
  readonly from: number;
  readonly durationInFrames: number;
  readonly beatIndex?: number;
}

export function buildShowcaseTimeline(): readonly TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const titleFrames = Math.round(TITLE_SECONDS * SHOWCASE_FPS);
  const interstitialFrames = Math.round(INTERSTITIAL_SECONDS * SHOWCASE_FPS);
  const closeFrames = Math.round(CLOSE_SECONDS * SHOWCASE_FPS);

  let cursor = 0;

  entries.push({
    kind: "opening",
    id: "opening",
    from: cursor,
    durationInFrames: titleFrames
  });
  cursor += titleFrames - TRANSITION_FRAMES;

  SHOWCASE_BEATS.forEach((beat, beatIndex) => {
    entries.push({
      kind: "interstitial",
      id: `interstitial-${beat.index}`,
      from: cursor,
      durationInFrames: interstitialFrames,
      beatIndex
    });
    cursor += interstitialFrames - TRANSITION_FRAMES;

    const liveFrames = beatDurationFrames(beat.id);
    entries.push({
      kind: "beat",
      id: beat.id,
      from: cursor,
      durationInFrames: liveFrames,
      beatIndex
    });
    cursor += liveFrames - TRANSITION_FRAMES;
  });

  entries.push({
    kind: "closing",
    id: "closing",
    from: cursor,
    durationInFrames: closeFrames
  });

  return entries;
}

export function totalShowcaseFrames(): number {
  const entries = buildShowcaseTimeline();
  const last = entries[entries.length - 1];
  return last ? last.from + last.durationInFrames : 0;
}
