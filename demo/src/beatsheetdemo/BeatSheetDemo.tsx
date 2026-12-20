/**
 * NodeTool Storyboard Beat Sheet Explainer Video (1920x1080, 30fps).
 *
 * Composed entirely from live 1440x900 captures of the real NodeTool UI
 * (recorded by `demo/scripts/record-beat-sheet-demo.mjs`), framed inside a
 * calm dark stage with synchronized lower-third callouts and intro/outro cards.
 */
import React from "react";
import {
  AbsoluteFill,
  OffthreadVideo,
  Sequence,
  staticFile,
  useCurrentFrame
} from "remotion";

import { useInterFont } from "../promo/fonts";
import { FPS, expoOut, inOut, span } from "../heroflow/clock";
import { ACCENT_GRADIENT, C, FONT, MONO, R } from "../heroflow/theme";
import { Stage } from "../heroflow/ui";

export const BEAT_SHEET_DEMO_FPS = FPS;

const ACCENT_HI = "#93C5FD";
const ACCENT_SOFT = "rgba(91, 134, 196, 0.16)";

interface CaptionCue {
  /** Local start time in seconds within the scene. */
  at: number;
  step: string;
  text: string;
  /** Optional override for the top pipeline breadcrumb stage (0..5). */
  stageIndex?: number;
}

interface RealClipSceneConfig {
  id: string;
  file: string;
  durationFrames: number;
  playbackRate?: number;
  stageIndex: number; // 0..5 highlight in top mini-pipeline
  captions: CaptionCue[];
}

const INTRO_FRAMES = 96; // 3.2s
const OUTRO_FRAMES = 96; // 3.2s

const CLIPS: RealClipSceneConfig[] = [
  {
    id: "idea",
    file: "clip-01a-idea.mp4",
    durationFrames: 156, // 5.2s (5.73s @ 1.1x)
    playbackRate: 1.1,
    stageIndex: 0,
    captions: [
      {
        at: 0,
        step: "Step 1 · Idea",
        text: "Start with a brief — outline a beat sheet before generating shots"
      }
    ]
  },
  {
    id: "setup-beats",
    file: "clip-01b-setup-beats.mp4",
    durationFrames: 510, // 17.0s (18.70s @ 1.1x)
    playbackRate: 1.1,
    stageIndex: 1,
    captions: [
      {
        at: 0,
        step: "Step 2 · Beat Sheet",
        text: "Review and refine your beat sheet before creating references",
        stageIndex: 1
      },
      {
        at: 5.5,
        step: "Step 3 · References",
        text: "Find recurring characters, locations, and props directly from the beats",
        stageIndex: 2
      },
      {
        at: 9.2,
        step: "Step 3 · References",
        text: "Create and lock each reference right inside Guided Setup",
        stageIndex: 2
      }
    ]
  },
  {
    id: "beatsheet",
    file: "clip-02-beatsheet.mp4",
    durationFrames: 375, // 12.5s (14.40s @ 1.15x)
    playbackRate: 1.15,
    stageIndex: 1,
    captions: [
      {
        at: 0,
        step: "Beat Sheet",
        text: "Hover any beat or reference to cross-highlight continuity live"
      },
      {
        at: 3.0,
        step: "Pin to Filter",
        text: "Click a reference card to focus its beats across the story"
      },
      {
        at: 5.8,
        step: "Inline Editing",
        text: "Edit beats inline with duration steppers and entity mention chips"
      }
    ]
  },
  {
    id: "livesync",
    file: "clip-03-livesync.mp4",
    durationFrames: 351, // 11.7s (13.43s @ 1.15x)
    playbackRate: 1.15,
    stageIndex: 3,
    captions: [
      {
        at: 0,
        step: "Live Sync",
        text: "Beat edits sync straight into the linked storyboard shots"
      },
      {
        at: 4.0,
        step: "Board -> Beat Sheet",
        text: "Edit a shot on the Board — duration and description sync back"
      },
      {
        at: 9.6,
        step: "Always Linked",
        text: "Shot 3 updated to 5s — Beat Sheet total updates live to 18s"
      }
    ]
  },
  {
    id: "cut",
    file: "clip-04-cut.mp4",
    durationFrames: 294, // 9.8s (9.87s @ 1.0x)
    playbackRate: 1.0,
    stageIndex: 5,
    captions: [
      {
        at: 0,
        step: "Embedded Cut",
        text: "Switch to Cut to create a linked timeline on the fly"
      },
      {
        at: 3.4,
        step: "Embedded Cut",
        text: "Play and edit right inside the storyboard — sync shots anytime"
      }
    ]
  }
];

export const BEAT_SHEET_DEMO_FRAMES =
  INTRO_FRAMES +
  CLIPS.reduce((sum, clip) => sum + clip.durationFrames, 0) +
  OUTRO_FRAMES;

const PIPELINE_STAGES = [
  "Idea",
  "Beat Sheet",
  "References",
  "Storyboard",
  "Stills & Clips",
  "Cut"
] as const;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const CalloutPill: React.FC<{
  step: string;
  text: string;
  opacity: number;
}> = ({ step, text, opacity }) => (
  <div
    style={{
      position: "absolute",
      left: "50%",
      bottom: 26,
      transform: `translate(-50%, ${(1 - opacity) * 12}px)`,
      opacity,
      display: "inline-flex",
      alignItems: "center",
      gap: 12,
      padding: "10px 20px",
      borderRadius: 999,
      background: "rgba(16, 18, 23, 0.96)",
      border: `1px solid ${C.lineStrong}`,
      boxShadow: "0 16px 40px rgba(0, 0, 0, 0.58)",
      zIndex: 40,
      whiteSpace: "nowrap"
    }}
  >
    <span
      style={{
        fontSize: 12,
        fontWeight: 600,
        letterSpacing: "0.06em",
        textTransform: "uppercase",
        padding: "3px 10px",
        borderRadius: 999,
        background: ACCENT_SOFT,
        color: ACCENT_HI,
        border: `1px solid ${C.primary}55`
      }}
    >
      {step}
    </span>
    <span
      style={{
        fontSize: 16,
        fontWeight: 500,
        color: C.text,
        letterSpacing: "-0.01em"
      }}
    >
      {text}
    </span>
  </div>
);

const IntroCard: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 22));
  const exit = 1 - inOut(span(f, INTRO_FRAMES - 16, INTRO_FRAMES));
  const activeCount = Math.floor(
    lerp(0, PIPELINE_STAGES.length + 0.9, span(f, 14, 68))
  );

  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        justifyContent: "center",
        opacity: enter * exit,
        transform: `translateY(${(1 - enter) * 18}px)`
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 24,
          maxWidth: 1180,
          textAlign: "center"
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 14px",
            borderRadius: 999,
            background: ACCENT_SOFT,
            border: `1px solid ${C.primary}55`,
            fontSize: 13,
            fontWeight: 600,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: ACCENT_HI
          }}
        >
          New in NodeTool Storyboards
        </div>

        <div
          style={{
            fontSize: 74,
            fontWeight: 600,
            letterSpacing: "-0.035em",
            lineHeight: 1.06,
            color: C.text
          }}
        >
          Beat Sheet to Cut.
          <br />
          <span style={{ color: ACCENT_HI }}>Everything stays in sync.</span>
        </div>

        <div
          style={{
            fontSize: 22,
            color: C.dim,
            maxWidth: 840,
            lineHeight: 1.45
          }}
        >
          Outline pacing before generating shots, lock visual references, and
          jump straight into an embedded timeline that updates live.
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            marginTop: 12,
            padding: "14px 20px",
            borderRadius: R.xl,
            background: C.paper,
            border: `1px solid ${C.lineStrong}`
          }}
        >
          {PIPELINE_STAGES.map((label, idx) => {
            const lit = idx < activeCount;
            const highlight = label === "Beat Sheet" || label === "Cut";
            return (
              <React.Fragment key={label}>
                <div
                  style={{
                    padding: "8px 16px",
                    borderRadius: R.md,
                    fontSize: 15,
                    fontWeight: 600,
                    background: lit
                      ? highlight
                        ? ACCENT_SOFT
                        : C.raised
                      : C.bg,
                    color: lit
                      ? highlight
                        ? ACCENT_HI
                        : C.text
                      : C.faint,
                    border: `1px solid ${
                      lit
                        ? highlight
                          ? `${C.primary}88`
                          : C.lineStrong
                        : C.line
                    }`
                  }}
                >
                  {label}
                </div>
                {idx < PIPELINE_STAGES.length - 1 && (
                  <span
                    style={{
                      color: lit ? ACCENT_HI : C.faint,
                      fontSize: 16,
                      fontWeight: 600
                    }}
                  >
                    →
                  </span>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};

const RealUiClipScene: React.FC<{
  config: RealClipSceneConfig;
  index: number;
  total: number;
}> = ({ config, index, total }) => {
  const f = useCurrentFrame();
  const sec = f / FPS;
  const enter = expoOut(span(f, 0, 14));
  const exit = 1 - inOut(span(f, config.durationFrames - 12, config.durationFrames));

  let activeCue = config.captions[0];
  for (const cue of config.captions) {
    if (sec >= cue.at) {
      activeCue = cue;
    }
  }
  const cueFade = expoOut(span(sec - activeCue.at, 0, 0.35));
  const activeStageIndex = activeCue.stageIndex ?? config.stageIndex;

  // Frame 1440x900 (16:10) cleanly at 1488x930 inside 1920x1080
  // Leaves crisp margin above (40px) and below (110px) for the callout pill without overlapping any UI chrome
  return (
    <AbsoluteFill
      style={{
        opacity: enter * exit,
        transform: `scale(${lerp(0.992, 1, enter)})`
      }}
    >
      {/* Top subtle progress breadcrumb */}
      <div
        style={{
          position: "absolute",
          top: 12,
          left: "50%",
          transform: "translateX(-50%)",
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          fontSize: 12,
          fontFamily: MONO,
          color: C.dim
        }}
      >
        {PIPELINE_STAGES.map((stage, sIdx) => {
          const isCurrent = sIdx === activeStageIndex;
          const isPast = sIdx < activeStageIndex;
          return (
            <React.Fragment key={stage}>
              <span
                style={{
                  color: isCurrent ? ACCENT_HI : isPast ? C.text : C.faint,
                  fontWeight: isCurrent ? 600 : 400
                }}
              >
                {stage}
              </span>
              {sIdx < PIPELINE_STAGES.length - 1 && (
                <span style={{ color: C.faint }}>·</span>
              )}
            </React.Fragment>
          );
        })}
        <span style={{ color: C.faint, marginLeft: 10 }}>
          {index + 1}/{total}
        </span>
      </div>

      {/* Real NodeTool UI window frame */}
      <div
        style={{
          position: "absolute",
          left: (1920 - 1488) / 2,
          top: 40,
          width: 1488,
          height: 930,
          borderRadius: R.xl,
          overflow: "hidden",
          background: "#0B0C0F",
          border: `1px solid ${C.lineStrong}`,
          boxShadow:
            "0 36px 96px rgba(0, 0, 0, 0.68), 0 0 0 1px rgba(255, 255, 255, 0.04)"
        }}
      >
        <OffthreadVideo
          src={staticFile(`casts/beat-sheet-demo/${config.file}`)}
          playbackRate={config.playbackRate ?? 1}
          muted
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover"
          }}
        />
      </div>

      <CalloutPill
        step={activeCue.step}
        text={activeCue.text}
        opacity={cueFade * exit}
      />
    </AbsoluteFill>
  );
};

const OutroCard: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 22));

  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        justifyContent: "center",
        opacity: enter
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 20,
          transform: `translateY(${(1 - enter) * 16}px)`,
          textAlign: "center"
        }}
      >
        <div
          style={{
            fontSize: 56,
            fontWeight: 600,
            letterSpacing: "-0.03em",
            color: C.text
          }}
        >
          Idea → Beat Sheet → References → Storyboard → Cut
        </div>
        <div style={{ fontSize: 22, color: C.dim }}>
          One live-synced workflow across the editor and the agent.
        </div>
        <div
          style={{
            marginTop: 10,
            padding: "11px 24px",
            borderRadius: 999,
            background: ACCENT_GRADIENT,
            color: "#fff",
            fontSize: 16,
            fontWeight: 600,
            boxShadow: "0 10px 30px rgba(91, 134, 196, 0.35)"
          }}
        >
          nodetool.ai
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const BeatSheetDemo: React.FC = () => {
  useInterFont();

  let offset = INTRO_FRAMES;
  const clipPlacements = CLIPS.map((clip) => {
    const from = offset;
    offset += clip.durationFrames;
    return { clip, from };
  });

  return (
    <Stage>
      <div style={{ fontFamily: FONT, width: "100%", height: "100%" }}>
        <Sequence from={0} durationInFrames={INTRO_FRAMES}>
          <IntroCard />
        </Sequence>

        {clipPlacements.map(({ clip, from }, idx) => (
          <Sequence
            key={clip.id}
            from={from}
            durationInFrames={clip.durationFrames}
          >
            <RealUiClipScene config={clip} index={idx} total={CLIPS.length} />
          </Sequence>
        ))}

        <Sequence from={offset} durationInFrames={OUTRO_FRAMES}>
          <OutroCard />
        </Sequence>
      </div>
    </Stage>
  );
};

export default BeatSheetDemo;
