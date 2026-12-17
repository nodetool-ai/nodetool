/**
 * NodeTool — New Design & Layout Showcase Composition (1920x1080, 30fps).
 *
 * Interleaves full-screen bold "Up Next" kinetic typography cards with 4 calm,
 * linear task-oriented UI workflows captured live at 1440x900 and framed inside
 * a dark non-overlapping stage.
 */
import React from "react";
import {
  AbsoluteFill,
  Easing,
  Img,
  OffthreadVideo,
  Sequence,
  getStaticFiles,
  interpolate,
  staticFile,
  useCurrentFrame
} from "remotion";

import { useInterFont } from "../promo/fonts";
import { ACCENT_GRADIENT, C, FONT, MONO, R } from "../heroflow/theme";
import {
  CAPTURE_HEIGHT,
  CAPTURE_WIDTH,
  INTERSTITIAL_SECONDS,
  PLAYBACK_RATE,
  SHOWCASE_BEATS,
  SHOWCASE_FPS,
  STAGE_FRAME,
  TITLE_SECONDS,
  TRANSITION_FRAMES,
  beatDurationFrames,
  beatHighlightRect,
  beatMarkSec,
  buildShowcaseTimeline,
  type HighlightRect,
  type ShowcaseBeatDef,
  type SubBeatCopy
} from "./catalog";

const CARD_BG = "#09090b";

const CLAMP = {
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp"
} as const;
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

const castFile = (file: string): string =>
  staticFile(`casts/new-design-showcase/${file}`);

const hasCastFile = (file: string): boolean =>
  getStaticFiles().some(
    (entry) => entry.name === `casts/new-design-showcase/${file}`
  );

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(91, 134, 196, ${alpha})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ─── Opening Card (~3.5s) ───────────────────────────────────────────────────

const OpeningCard: React.FC = () => {
  const frame = useCurrentFrame();
  const duration = Math.round(TITLE_SECONDS * SHOWCASE_FPS);
  const enter = interpolate(frame, [0, 22], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const exit = interpolate(
    frame,
    [duration - TRANSITION_FRAMES, duration - 1],
    [1, 0],
    { ...CLAMP, easing: EASE_OUT }
  );
  const exitShift = (1 - exit) * -18;

  return (
    <AbsoluteFill
      style={{
        background: CARD_BG,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        opacity: exit
      }}
    >
      <div
        style={{
          position: "absolute",
          width: 1180,
          height: 620,
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at center, rgba(148, 96, 255, 0.17) 0%, rgba(8, 184, 255, 0.09) 46%, transparent 72%)",
          filter: "blur(38px)",
          opacity: enter
        }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 24,
          maxWidth: 1420,
          padding: "0 64px",
          opacity: enter,
          transform: `translateY(${(1 - enter) * 28 + exitShift}px)`
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            padding: "8px 20px",
            borderRadius: R.pill,
            background: "rgba(255,255,255,0.05)",
            border: `1px solid ${C.lineStrong}`
          }}
        >
          <Img
            src={staticFile("casts/promo/logo.png")}
            style={{ height: 28, width: "auto" }}
          />
          <span
            style={{
              fontFamily: MONO,
              fontSize: 15,
              fontWeight: 600,
              letterSpacing: "0.12em",
              color: C.dim,
              textTransform: "uppercase"
            }}
          >
            First Five Minutes
          </span>
        </div>

        <div
          style={{
            fontSize: 88,
            fontWeight: 800,
            letterSpacing: "-0.035em",
            lineHeight: 1.02,
            color: C.text,
            whiteSpace: "nowrap"
          }}
        >
          NodeTool
        </div>

        <div
          style={{
            fontSize: 34,
            fontWeight: 500,
            letterSpacing: "-0.015em",
            lineHeight: 1.32,
            color: "#C4CAD6",
            maxWidth: 1020
          }}
        >
          From first launch to finished creative workflow.
        </div>

        <div
          style={{
            width: 168,
            height: 3,
            borderRadius: R.pill,
            backgroundImage: ACCENT_GRADIENT,
            transform: `scaleX(${enter})`
          }}
        />

        {/* Subtle 4-step workflow agenda strip */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            marginTop: 14,
            flexWrap: "nowrap",
            justifyContent: "center"
          }}
        >
          {SHOWCASE_BEATS.map((beat, i) => {
            const pillIn = interpolate(
              frame,
              [14 + i * 5, 28 + i * 5],
              [0, 1],
              { ...CLAMP, easing: EASE_OUT }
            );
            return (
              <div
                key={beat.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "11px 20px",
                  borderRadius: R.md,
                  background: "rgba(255,255,255,0.035)",
                  border: `1px solid ${hexToRgba(beat.accent, 0.34)}`,
                  opacity: pillIn,
                  transform: `translateY(${(1 - pillIn) * 14}px)`
                }}
              >
                <span
                  style={{
                    fontFamily: MONO,
                    fontSize: 14.5,
                    fontWeight: 700,
                    color: beat.accent
                  }}
                >
                  {beat.index}
                </span>
                <span
                  style={{
                    fontSize: 18,
                    fontWeight: 500,
                    color: C.text,
                    whiteSpace: "nowrap"
                  }}
                >
                  {beat.agendaLabel}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ─── Bold "What's Coming Next" Typography Interstitial (~3.0s net) ──────────

const InterstitialCard: React.FC<{
  beat: ShowcaseBeatDef;
  beatIndex: number;
}> = ({ beat, beatIndex }) => {
  const frame = useCurrentFrame();
  const duration = Math.round(INTERSTITIAL_SECONDS * SHOWCASE_FPS);

  const fadeIn = interpolate(frame, [0, TRANSITION_FRAMES], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const fadeOut = interpolate(
    frame,
    [duration - TRANSITION_FRAMES, duration - 1],
    [1, 0],
    { ...CLAMP, easing: EASE_OUT }
  );

  const pillIn = interpolate(frame, [4, 18], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const headlineIn = interpolate(frame, [8, 24], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const ruleIn = interpolate(frame, [14, 30], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const subtitleIn = interpolate(frame, [16, 32], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const cardProgress = interpolate(
    frame,
    [TRANSITION_FRAMES, duration - TRANSITION_FRAMES],
    [0, 1],
    CLAMP
  );
  const exitShift = (1 - fadeOut) * -22;

  return (
    <AbsoluteFill
      style={{
        background: CARD_BG,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        opacity: fadeIn * fadeOut
      }}
    >
      {/* Subtle chapter-tinted ambient glow */}
      <div
        style={{
          position: "absolute",
          width: 1240,
          height: 640,
          borderRadius: "50%",
          background: `radial-gradient(ellipse at center, ${hexToRgba(beat.accent, 0.2)} 0%, ${hexToRgba(beat.accent, 0.05)} 48%, transparent 72%)`,
          filter: "blur(44px)",
          transform: `scale(${0.94 + cardProgress * 0.1})`
        }}
      />

      {/* Oversized architectural numeral watermark */}
      <div
        style={{
          position: "absolute",
          right: 110,
          top: "50%",
          transform: `translateY(${-52 + (1 - headlineIn) * 6}%)`,
          fontFamily: FONT,
          fontSize: 380,
          fontWeight: 800,
          letterSpacing: "-0.05em",
          lineHeight: 0.9,
          color: hexToRgba(beat.accent, 0.06),
          userSelect: "none",
          pointerEvents: "none"
        }}
      >
        {beat.index}
      </div>

      {/* Main kinetic typography block */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 24,
          maxWidth: 1520,
          padding: "0 80px",
          marginBottom: 40,
          transform: `translateY(${exitShift}px)`
        }}
      >
        {/* High-contrast UP NEXT kicker pill */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "9px 22px",
            borderRadius: R.pill,
            background: hexToRgba(beat.accent, 0.14),
            border: `1px solid ${hexToRgba(beat.accent, 0.55)}`,
            opacity: pillIn,
            transform: `translateY(${(1 - pillIn) * 18}px)`
          }}
        >
          <div
            style={{
              width: 8,
              height: 8,
              borderRadius: R.pill,
              background: beat.accent,
              boxShadow: `0 0 12px ${beat.accent}`
            }}
          />
          <span
            style={{
              fontFamily: MONO,
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "0.14em",
              color: C.text,
              textTransform: "uppercase"
            }}
          >
            {beat.interstitial.kicker}
          </span>
        </div>

        {/* Oversized bold Inter display headline */}
        <div
          style={{
            fontSize: 84,
            fontWeight: 800,
            letterSpacing: "-0.035em",
            lineHeight: 1.05,
            color: C.text,
            whiteSpace: "nowrap",
            opacity: headlineIn,
            transform: `translateY(${(1 - headlineIn) * 28}px)`
          }}
        >
          {beat.interstitial.headline}
        </div>

        {/* Animated chapter accent bar */}
        <div
          style={{
            width: 148,
            height: 3.5,
            borderRadius: R.pill,
            background: `linear-gradient(90deg, transparent, ${beat.accent}, transparent)`,
            transform: `scaleX(${ruleIn})`,
            opacity: ruleIn
          }}
        />

        {/* Crisp 1-line subtitle */}
        <div
          style={{
            fontSize: 27,
            fontWeight: 400,
            lineHeight: 1.42,
            color: "#B6BCC8",
            maxWidth: 1180,
            opacity: subtitleIn,
            transform: `translateY(${(1 - subtitleIn) * 16}px)`
          }}
        >
          {beat.interstitial.subtitle}
        </div>
      </div>

      {/* Bottom 4-workflow animated progress strip */}
      <div
        style={{
          position: "absolute",
          bottom: 72,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "center",
          gap: 18,
          opacity: subtitleIn
        }}
      >
        {SHOWCASE_BEATS.map((item, idx) => {
          const isCurrent = idx === beatIndex;
          const isDone = idx < beatIndex;
          const fill = isDone ? 1 : isCurrent ? cardProgress : 0;
          return (
            <div
              key={item.id}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                width: 220
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 14.5,
                  fontWeight: isCurrent ? 600 : 500,
                  color: isCurrent
                    ? C.text
                    : isDone
                      ? "#9EA5B2"
                      : "rgba(255,255,255,0.34)"
                }}
              >
                <span
                  style={{
                    fontFamily: MONO,
                    fontSize: 13,
                    fontWeight: 700,
                    color: isCurrent
                      ? item.accent
                      : isDone
                        ? hexToRgba(item.accent, 0.72)
                        : "rgba(255,255,255,0.28)"
                  }}
                >
                  {item.index}
                </span>
                <span style={{ whiteSpace: "nowrap" }}>{item.agendaLabel}</span>
              </div>
              <div
                style={{
                  width: "100%",
                  height: 3,
                  borderRadius: R.pill,
                  background: "rgba(255,255,255,0.1)",
                  overflow: "hidden"
                }}
              >
                <div
                  style={{
                    width: `${fill * 100}%`,
                    height: "100%",
                    background: item.accent
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

// ─── Closing Card (~3.5s) ───────────────────────────────────────────────────

const ClosingCard: React.FC = () => {
  const frame = useCurrentFrame();
  const enter = interpolate(frame, [0, 22], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });

  return (
    <AbsoluteFill
      style={{
        background: CARD_BG,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        opacity: enter
      }}
    >
      <div
        style={{
          position: "absolute",
          width: 1120,
          height: 560,
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at center, rgba(80, 250, 123, 0.13) 0%, rgba(148, 96, 255, 0.13) 48%, transparent 72%)",
          filter: "blur(40px)"
        }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 24,
          transform: `translateY(${(1 - enter) * 24}px)`
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14
          }}
        >
          <Img
            src={staticFile("casts/promo/logo.png")}
            style={{ height: 54, width: "auto" }}
          />
          <span
            style={{
              fontSize: 38,
              fontWeight: 700,
              letterSpacing: "-0.025em",
              color: C.text
            }}
          >
            NodeTool
          </span>
        </div>

        <div
          style={{
            fontSize: 78,
            fontWeight: 800,
            letterSpacing: "-0.035em",
            lineHeight: 1.06,
            color: C.text,
            whiteSpace: "nowrap"
          }}
        >
          Set up. Create. Direct. Ship.
        </div>

        <div
          style={{
            width: 160,
            height: 3,
            borderRadius: R.pill,
            backgroundImage: ACCENT_GRADIENT
          }}
        />

        <div
          style={{
            display: "flex",
            gap: 12,
            flexWrap: "nowrap",
            justifyContent: "center",
            marginTop: 6
          }}
        >
          {SHOWCASE_BEATS.map((beat) => (
            <div
              key={beat.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "9px 18px",
                borderRadius: R.md,
                background: C.paper,
                border: `1px solid ${hexToRgba(beat.accent, 0.34)}`,
                fontSize: 17,
                fontWeight: 500,
                color: C.text,
                whiteSpace: "nowrap"
              }}
            >
              <span
                style={{
                  fontFamily: MONO,
                  fontSize: 13.5,
                  fontWeight: 700,
                  color: beat.accent
                }}
              >
                {beat.index}
              </span>
              {beat.agendaLabel}
            </div>
          ))}
        </div>

        <div
          style={{
            marginTop: 10,
            fontFamily: MONO,
            fontSize: 24,
            fontWeight: 500,
            color: "#A4ACB8",
            letterSpacing: "0.03em"
          }}
        >
          nodetool.ai
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ─── Beat Stage Overlays ────────────────────────────────────────────────────

const FocusHighlight: React.FC<{
  rect: HighlightRect;
  accent: string;
  localFrame: number;
  durationFrames: number;
}> = ({ rect, accent, localFrame, durationFrames }) => {
  const scaleX = STAGE_FRAME.width / CAPTURE_WIDTH;
  const scaleY = STAGE_FRAME.height / CAPTURE_HEIGHT;
  const pad = 6;
  const x = Math.max(0, rect.x * scaleX - pad);
  const y = Math.max(0, rect.y * scaleY - pad);
  const w = Math.min(STAGE_FRAME.width - x, rect.width * scaleX + pad * 2);
  const h = Math.min(STAGE_FRAME.height - y, rect.height * scaleY + pad * 2);

  const fadeIn = interpolate(localFrame, [0, 14], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const fadeOut = interpolate(
    localFrame,
    [Math.max(16, durationFrames - 12), Math.max(17, durationFrames - 1)],
    [1, 0],
    CLAMP
  );
  const pulse = 0.88 + 0.12 * Math.sin(localFrame * 0.16);
  const opacity = fadeIn * fadeOut * pulse;

  if (opacity <= 0.01) return null;

  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: w,
        height: h,
        borderRadius: 10,
        border: `2px solid ${hexToRgba(accent, 0.88)}`,
        boxShadow: `0 0 0 1px rgba(8, 9, 10, 0.6), 0 0 24px ${hexToRgba(accent, 0.32)}`,
        pointerEvents: "none",
        opacity
      }}
    />
  );
};

const LowerThirdBanner: React.FC<{
  subBeats: readonly SubBeatCopy[];
  activeIndex: number;
  localFrame: number;
  accent: string;
}> = ({ subBeats, activeIndex, localFrame, accent }) => {
  const current = subBeats[activeIndex] ?? subBeats[0];
  const enter = interpolate(localFrame, [0, 12], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });

  return (
    <div
      style={{
        position: "absolute",
        left: STAGE_FRAME.x,
        top: STAGE_FRAME.y + STAGE_FRAME.height + 14,
        width: STAGE_FRAME.width,
        height: 106,
        borderRadius: 12,
        background: "rgba(16, 17, 19, 0.96)",
        border: `1px solid ${C.lineStrong}`,
        boxShadow: "0 14px 38px rgba(0, 0, 0, 0.52)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 28px 0 24px",
        gap: 24,
        overflow: "hidden"
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: 4,
          background: accent
        }}
      />
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 5,
          minWidth: 0,
          flex: 1,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 10}px)`
        }}
      >
        <div
          style={{
            fontSize: 23,
            fontWeight: 600,
            color: C.text,
            letterSpacing: "-0.015em",
            lineHeight: 1.2
          }}
        >
          {current.headline}
        </div>
        <div
          style={{
            fontSize: 16.5,
            fontWeight: 400,
            color: "#A6ACB8",
            lineHeight: 1.35
          }}
        >
          {current.detail}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexShrink: 0
        }}
      >
        {subBeats.map((sb, idx) => {
          const isCurrent = idx === activeIndex;
          return (
            <div
              key={sb.tag}
              style={{
                padding: "7px 14px",
                borderRadius: R.pill,
                fontSize: 13.5,
                fontWeight: isCurrent ? 600 : 500,
                background: isCurrent
                  ? hexToRgba(accent, 0.18)
                  : "rgba(255,255,255,0.04)",
                border: `1px solid ${
                  isCurrent ? hexToRgba(accent, 0.65) : C.line
                }`,
                color: isCurrent ? C.text : C.dim,
                whiteSpace: "nowrap"
              }}
            >
              {sb.tag}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const ShowcaseBeat: React.FC<{
  beat: ShowcaseBeatDef;
  beatIndex: number;
}> = ({ beat, beatIndex }) => {
  const frame = useCurrentFrame();
  const duration = beatDurationFrames(beat.id);
  const t = frame / SHOWCASE_FPS;

  const enter = interpolate(frame, [0, TRANSITION_FRAMES], [0, 1], {
    ...CLAMP,
    easing: EASE_OUT
  });
  const exit = interpolate(
    frame,
    [duration - TRANSITION_FRAMES, duration - 1],
    [1, 0],
    { ...CLAMP, easing: EASE_OUT }
  );

  // Compute sub-beat windows from recorded action timestamps.
  const starts = beat.subBeats.map((sb, idx) =>
    idx === 0 ? 0 : beatMarkSec(beat.id, sb.markKey, sb.fallbackStartSec)
  );
  let activeSubIndex = 0;
  for (let i = 0; i < starts.length; i += 1) {
    if (t >= starts[i]) activeSubIndex = i;
  }
  const subStartFrame = Math.round(starts[activeSubIndex] * SHOWCASE_FPS);
  const subLocalFrame = Math.max(0, frame - subStartFrame);

  // Resolve active pixel-locked highlight window (only visible once its element opens).
  let activeHighlight: {
    rect: HighlightRect;
    localFrame: number;
    durationFrames: number;
  } | null = null;
  for (let i = 0; i < beat.highlightWindows.length; i += 1) {
    const win = beat.highlightWindows[i];
    const startSec = beatMarkSec(
      beat.id,
      win.startMarkKey,
      win.fallbackStartSec
    );
    const endSec = win.endMarkKey
      ? beatMarkSec(beat.id, win.endMarkKey, duration / SHOWCASE_FPS)
      : i + 1 < beat.highlightWindows.length
        ? beatMarkSec(
            beat.id,
            beat.highlightWindows[i + 1].startMarkKey,
            beat.highlightWindows[i + 1].fallbackStartSec
          )
        : duration / SHOWCASE_FPS;
    if (t >= startSec && t < endSec) {
      const rect = beatHighlightRect(beat.id, win.highlightKey);
      if (rect) {
        const sFrame = Math.round(startSec * SHOWCASE_FPS);
        const eFrame = Math.round(endSec * SHOWCASE_FPS);
        activeHighlight = {
          rect,
          localFrame: Math.max(0, frame - sFrame),
          durationFrames: Math.max(24, eFrame - sFrame)
        };
      }
      break;
    }
  }

  const recorded = hasCastFile(beat.file);
  const beatProgress = interpolate(frame, [0, duration], [0, 1], CLAMP);

  return (
    <AbsoluteFill
      style={{
        background: C.bg,
        overflow: "hidden",
        opacity: enter * exit
      }}
    >
      {/* Subtle chapter-colored atmospheric glow behind the window */}
      <div
        style={{
          position: "absolute",
          left: STAGE_FRAME.x + 120,
          top: -80,
          width: STAGE_FRAME.width - 240,
          height: 360,
          borderRadius: "50%",
          background: `radial-gradient(ellipse at center, ${hexToRgba(beat.accent, 0.14)} 0%, transparent 72%)`,
          filter: "blur(32px)"
        }}
      />

      {/* Dedicated Top Header Bar (zero overlap with the app window) */}
      <div
        style={{
          position: "absolute",
          left: STAGE_FRAME.x,
          top: 16,
          width: STAGE_FRAME.width,
          height: 40,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "5px 13px",
              borderRadius: R.pill,
              background: hexToRgba(beat.accent, 0.14),
              border: `1px solid ${hexToRgba(beat.accent, 0.5)}`
            }}
          >
            <span
              style={{
                fontFamily: MONO,
                fontSize: 13,
                fontWeight: 700,
                color: beat.accent
              }}
            >
              {beat.index} / {beat.total}
            </span>
            <span
              style={{
                fontFamily: MONO,
                fontSize: 12.5,
                fontWeight: 600,
                letterSpacing: "0.06em",
                color: C.text
              }}
            >
              {beat.chapter}
            </span>
          </div>
          <span
            style={{
              fontSize: 18,
              fontWeight: 600,
              color: C.text,
              letterSpacing: "-0.01em"
            }}
          >
            {beat.chapterTitle}
          </span>
        </div>

        {/* 4-flow progress bar */}
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {SHOWCASE_BEATS.map((b, idx) => {
              const fill =
                idx < beatIndex ? 1 : idx === beatIndex ? beatProgress : 0;
              return (
                <div
                  key={b.id}
                  style={{
                    width: idx === beatIndex ? 52 : 28,
                    height: 5,
                    borderRadius: R.pill,
                    background: "rgba(255,255,255,0.12)",
                    overflow: "hidden"
                  }}
                >
                  <div
                    style={{
                      width: `${fill * 100}%`,
                      height: "100%",
                      background: b.accent
                    }}
                  />
                </div>
              );
            })}
          </div>
          <span
            style={{
              fontFamily: MONO,
              fontSize: 13,
              fontWeight: 600,
              color: C.dim,
              letterSpacing: "0.05em"
            }}
          >
            NODETOOL
          </span>
        </div>
      </div>

      {/* Framed Live Product Capture (1440x900 -> 1392x870, zero cropping) */}
      <div
        style={{
          position: "absolute",
          left: STAGE_FRAME.x,
          top: STAGE_FRAME.y,
          width: STAGE_FRAME.width,
          height: STAGE_FRAME.height,
          borderRadius: 12,
          overflow: "hidden",
          border: `1px solid ${C.lineStrong}`,
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.62)",
          background: C.bg,
          transform: `translateY(${(1 - enter) * 18}px)`
        }}
      >
        {recorded ? (
          <OffthreadVideo
            src={castFile(beat.file)}
            playbackRate={PLAYBACK_RATE}
            muted
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover"
            }}
          />
        ) : (
          <AbsoluteFill
            style={{
              alignItems: "center",
              justifyContent: "center",
              color: C.dim,
              fontSize: 22
            }}
          >
            Awaiting live capture: {beat.file}
          </AbsoluteFill>
        )}

        {/* Top hairline accent */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: 2,
            background: `linear-gradient(90deg, ${beat.accent}, transparent 75%)`,
            opacity: 0.7,
            pointerEvents: "none"
          }}
        />

        {/* Pixel-locked animated focus ring */}
        {activeHighlight ? (
          <FocusHighlight
            rect={activeHighlight.rect}
            accent={beat.accent}
            localFrame={activeHighlight.localFrame}
            durationFrames={activeHighlight.durationFrames}
          />
        ) : null}
      </div>

      {/* Dedicated Lower-Third Explanation Dock */}
      <LowerThirdBanner
        subBeats={beat.subBeats}
        activeIndex={activeSubIndex}
        localFrame={subLocalFrame}
        accent={beat.accent}
      />
    </AbsoluteFill>
  );
};

// ─── Main Composition ───────────────────────────────────────────────────────

export const NewDesignShowcase: React.FC = () => {
  useInterFont();
  const timeline = buildShowcaseTimeline();

  return (
    <AbsoluteFill
      style={{ background: CARD_BG, fontFamily: FONT, color: C.text }}
    >
      {timeline.map((entry) => {
        if (entry.kind === "opening") {
          return (
            <Sequence
              key={entry.id}
              from={entry.from}
              durationInFrames={entry.durationInFrames}
            >
              <OpeningCard />
            </Sequence>
          );
        }
        if (entry.kind === "interstitial" && entry.beatIndex !== undefined) {
          const beat = SHOWCASE_BEATS[entry.beatIndex];
          return (
            <Sequence
              key={entry.id}
              from={entry.from}
              durationInFrames={entry.durationInFrames}
            >
              <InterstitialCard beat={beat} beatIndex={entry.beatIndex} />
            </Sequence>
          );
        }
        if (entry.kind === "beat" && entry.beatIndex !== undefined) {
          const beat = SHOWCASE_BEATS[entry.beatIndex];
          return (
            <Sequence
              key={entry.id}
              from={entry.from}
              durationInFrames={entry.durationInFrames}
            >
              <ShowcaseBeat beat={beat} beatIndex={entry.beatIndex} />
            </Sequence>
          );
        }
        if (entry.kind === "closing") {
          return (
            <Sequence
              key={entry.id}
              from={entry.from}
              durationInFrames={entry.durationInFrames}
            >
              <ClosingCard />
            </Sequence>
          );
        }
        return null;
      })}
    </AbsoluteFill>
  );
};
