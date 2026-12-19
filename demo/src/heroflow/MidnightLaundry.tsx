import React from "react";
import {
  AbsoluteFill,
  Img,
  Loop,
  OffthreadVideo,
  Sequence,
  useCurrentFrame
} from "remotion";

import { useInterFont } from "../promo/fonts";
import { FPS, clamp01, expoOut, inOut, span } from "./clock";
import { KIND_COLOR, type EntityKind } from "./data";
import { Pointer } from "./editors/common";
import { ACCENT_GRADIENT, C, FONT, MONO, R, heroAsset } from "./theme";
import {
  AgentChip,
  BeatText,
  Develop,
  DotChip,
  Icon,
  KindChip,
  MagicFill,
  Mention,
  MetaChip,
  Panel,
  ProgressBar,
  Stage,
  StatusPill,
  type AgentStatus,
  type IconName,
  type ShotState
} from "./ui";

// Source frames at 30 fps. The returning wave is an insert within the second beat.
type LaundryShot = {
  id: string;
  label: string;
  title: string;
  originalTitle?: string;
  line: string;
  start: number;
  end: number;
  entities: EntityId[];
};

type EntityId = "woman" | "laundromat" | "washer" | "style";

type LaundryEntity = {
  id: EntityId;
  name: string;
  kind: EntityKind;
  src: string;
  detail: string;
  crop?: React.CSSProperties;
};

const ENTITIES: Record<EntityId, LaundryEntity> = {
  woman: {
    id: "woman",
    name: "Woman",
    kind: "character",
    src: "laundry/02-dry.jpg",
    detail: "Black bob · silver jacket · red boots",
    crop: {
      objectPosition: "75% 42%",
      transform: "scale(1.55)",
      transformOrigin: "74% 44%"
    }
  },
  laundromat: {
    id: "laundromat",
    name: "2 a.m. Laundromat",
    kind: "location",
    src: "laundry/02-dry.jpg",
    detail: "Mint fluorescent · checkered tile",
    crop: {
      objectPosition: "15% 50%"
    }
  },
  washer: {
    id: "washer",
    name: "Chrome Washer",
    kind: "prop",
    src: "laundry/01-wave.jpg",
    detail: "Ocean swell inside the drum"
  },
  style: {
    id: "style",
    name: "35mm Mint Flash",
    kind: "style",
    src: "laundry/04-spill.jpg",
    detail: "Deadpan Tokyo editorial · grain",
    crop: {
      objectPosition: "22% 72%"
    }
  }
};

const ENTITY_ORDER: EntityId[] = ["woman", "laundromat", "washer", "style"];

const SHOTS: LaundryShot[] = [
  {
    id: "01-wave",
    label: "Hook",
    title: "Ocean in the drum",
    line: "An ocean wave curls inside the {washer} drum.",
    start: 0,
    end: 50,
    entities: ["washer", "style"]
  },
  {
    id: "02-dry",
    label: "Setup",
    title: "She leans in",
    line: "{woman} leans forward on the bench in {laundromat}.",
    start: 50,
    end: 154,
    entities: ["woman", "laundromat", "washer"]
  },
  {
    id: "03-door",
    label: "Break",
    title: "The door opens",
    originalTitle: "She opens the door",
    line: "{woman} pulls the {washer} latch and cracks the door.",
    start: 154,
    end: 249,
    entities: ["woman", "washer", "laundromat"]
  },
  {
    id: "04-spill",
    label: "Spill",
    title: "Water spills out",
    line: "Seawater bursts across the tile around her red boots.",
    start: 249,
    end: 279,
    entities: ["woman", "laundromat", "style"]
  },
  {
    id: "05-flood",
    label: "Flood",
    title: "The basket floats",
    line: "{woman} stays seated in {laundromat} as a basket floats past.",
    start: 279,
    end: 375,
    entities: ["woman", "laundromat", "style"]
  },
  {
    id: "06-whirlpool",
    label: "Loop",
    title: "The whirlpool",
    line: "Overhead whirlpool drains into the tile in {style}.",
    start: 375,
    end: 450,
    entities: ["laundromat", "style"]
  }
];

const BRIEF =
  "Make a 15-second surreal fashion film: at 2 a.m. in a Tokyo laundromat, an ocean wave builds inside a washer, floods the floor, and drains in a whirlpool.";

const REVISION_NOTE = "Keep her seated. Let the door open on its own.";

const FILM_FRAMES = 450;
const HOOK_FRAMES = 54;
const COMPOSER_FRAMES = 84;
const BEATS_FRAMES = 126;
const BOARD_FRAMES = 195;
const REVISION_FRAMES = 225;
const WORKFLOW_FRAMES = 141;

const AT = {
  hook: 0,
  composer: HOOK_FRAMES,
  beats: HOOK_FRAMES + COMPOSER_FRAMES,
  board: HOOK_FRAMES + COMPOSER_FRAMES + BEATS_FRAMES,
  revision: HOOK_FRAMES + COMPOSER_FRAMES + BEATS_FRAMES + BOARD_FRAMES,
  workflow:
    HOOK_FRAMES +
    COMPOSER_FRAMES +
    BEATS_FRAMES +
    BOARD_FRAMES +
    REVISION_FRAMES,
  timeline:
    HOOK_FRAMES +
    COMPOSER_FRAMES +
    BEATS_FRAMES +
    BOARD_FRAMES +
    REVISION_FRAMES +
    WORKFLOW_FRAMES
} as const;

export const LAUNDRY_FRAMES = AT.timeline + FILM_FRAMES;

const film = heroAsset("laundry/film.mp4");
const take1Video = heroAsset("laundry/03-hand.mp4");
const still = (id: string): string => heroAsset(`laundry/${id}.jpg`);

const fill: React.CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "cover",
  display: "block"
};

const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;

const formatTime = (frames: number): string => {
  const sec = Math.floor(frames / FPS);
  return `0:${String(sec).padStart(2, "0")}`;
};

// ─── Shared NodeTool Studio Shell ───────────────────────────────────────────

type SurfaceTab = "chat" | "beats" | "storyboard" | "workflow" | "timeline";

const WORKSPACE_TABS: ReadonlyArray<{
  id: SurfaceTab;
  label: string;
  icon: IconName;
  color: string;
}> = [
  { id: "chat", label: "Chat", icon: "sparkle", color: C.fuchsia },
  { id: "beats", label: "Beat Sheet", icon: "doc", color: C.textual },
  { id: "storyboard", label: "Storyboard", icon: "grid", color: C.image },
  { id: "workflow", label: "Workflow", icon: "layers", color: C.primary },
  { id: "timeline", label: "Timeline", icon: "cut", color: C.video }
];

const PANEL_W = 1840;
const PANEL_H = 1000;
const BAR_H = 62;

const StudioShell: React.FC<{
  tab: SurfaceTab;
  crumb?: string;
  agent?: AgentStatus | null;
  meta?: React.ReactNode;
  opacity?: number;
  scale?: number;
  children: React.ReactNode;
}> = ({ tab, crumb, agent = null, meta, opacity = 1, scale = 1, children }) => (
  <AbsoluteFill
    style={{
      alignItems: "center",
      justifyContent: "center",
      opacity,
      transform: scale === 1 ? undefined : `scale(${scale})`
    }}
  >
    <Panel
      style={{
        width: PANEL_W,
        height: PANEL_H,
        display: "flex",
        flexDirection: "column",
        border: `1px solid ${C.lineStrong}`
      }}
    >
      <div
        style={{
          height: BAR_H,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 14,
          paddingInline: 22,
          borderBottom: `1px solid ${C.line}`,
          background: C.bg
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            paddingRight: 10,
            borderRight: `1px solid ${C.line}`
          }}
        >
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              backgroundImage: ACCENT_GRADIENT,
              display: "grid",
              placeItems: "center"
            }}
          >
            <Icon name="film" size={16} color="#08090A" stroke={2.2} />
          </div>
          <span
            style={{
              fontSize: 19,
              fontWeight: 700,
              letterSpacing: -0.3,
              whiteSpace: "nowrap"
            }}
          >
            Midnight Laundry
          </span>
          {crumb ? (
            <>
              <Icon name="chevron" size={16} color={C.dim} />
              <span
                style={{
                  fontSize: 17,
                  fontWeight: 600,
                  color: C.dim,
                  whiteSpace: "nowrap"
                }}
              >
                {crumb}
              </span>
            </>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {WORKSPACE_TABS.map((t) => {
            const active = t.id === tab;
            return (
              <div
                key={t.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 7,
                  padding: "6px 13px",
                  borderRadius: R.pill,
                  fontSize: 15,
                  fontWeight: active ? 600 : 500,
                  color: active ? C.text : C.dim,
                  background: active ? C.overlay : "transparent",
                  border: `1px solid ${active ? C.lineStrong : "transparent"}`,
                  whiteSpace: "nowrap"
                }}
              >
                <Icon
                  name={t.icon}
                  size={15}
                  color={active ? t.color : C.dim}
                  fill={t.icon === "sparkle" && active}
                />
                {t.label}
              </div>
            );
          })}
        </div>
        {agent ? (
          <div style={{ marginLeft: 8 }}>
            <AgentChip {...agent} />
          </div>
        ) : null}
        <div style={{ flex: 1 }} />
        {meta}
      </div>
      <div style={{ position: "relative", flex: 1, overflow: "hidden" }}>
        {children}
      </div>
    </Panel>
  </AbsoluteFill>
);

// ─── Scene 0 · Hook ─────────────────────────────────────────────────────────

const HookScene: React.FC = () => {
  const f = useCurrentFrame();
  const pull = inOut(span(f, HOOK_FRAMES - 14, HOOK_FRAMES));
  const scale = lerp(1, 0.94, pull);
  const opacity = 1 - span(f, HOOK_FRAMES - 10, HOOK_FRAMES);
  return (
    <AbsoluteFill style={{ opacity }}>
      <div
        style={{
          position: "absolute",
          inset: 0,
          overflow: "hidden",
          borderRadius: lerp(0, R.xl, pull),
          transform: `scale(${scale})`,
          boxShadow: pull > 0 ? "0 40px 120px rgba(0,0,0,0.7)" : undefined
        }}
      >
        <OffthreadVideo muted src={film} style={fill} />
      </div>
    </AbsoluteFill>
  );
};

// ─── Scene 1 · Agent Composer ───────────────────────────────────────────────

const ComposerScene: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 14));
  const out = 1 - span(f, COMPOSER_FRAMES - 10, COMPOSER_FRAMES);
  const typed = Math.round(span(f, 6, 58) * BRIEF.length);
  const press = span(f, 64, 74);
  const sent = f >= 72;
  const caret = !sent && (f < 60 || Math.floor((f / FPS) * 2.4) % 2 === 0);

  return (
    <StudioShell
      tab="chat"
      opacity={enter * out}
      scale={lerp(0.985, 1.005, span(f, 0, COMPOSER_FRAMES))}
      agent={sent ? { text: "Planning 6 shots & cast" } : null}
      meta={<MetaChip label="16:9 · 15s" />}
    >
      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center",
          paddingInline: 120
        }}
      >
        <div
          style={{
            width: 1400,
            display: "flex",
            flexDirection: "column",
            gap: 28,
            transform: `translateY(${(1 - enter) * 20}px)`
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              fontSize: 28,
              fontWeight: 500,
              color: C.dim,
              letterSpacing: -0.4,
              paddingLeft: 6
            }}
          >
            <Icon name="sparkle" size={26} color={C.fuchsia} fill />
            What are we making?
          </div>
          <div
            style={{
              borderRadius: 24,
              background: C.bg,
              border: `1px solid ${sent ? `${C.fuchsia}66` : C.lineStrong}`,
              boxShadow: sent
                ? `0 24px 80px rgba(0,0,0,0.6), 0 0 60px ${C.fuchsia}22`
                : "0 24px 80px rgba(0,0,0,0.5)"
            }}
          >
            <div
              style={{
                padding: "36px 42px 28px",
                fontSize: 40,
                fontWeight: 500,
                lineHeight: 1.35,
                letterSpacing: -0.7,
                minHeight: 224
              }}
            >
              {BRIEF.slice(0, typed)}
              {caret ? (
                <span
                  style={{
                    display: "inline-block",
                    width: 3,
                    height: 44,
                    marginLeft: 4,
                    verticalAlign: "-7px",
                    background: C.fuchsia
                  }}
                />
              ) : null}
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "0 28px 26px 34px"
              }}
            >
              <Icon name="clip" size={24} color={C.dim} />
              <div style={{ width: 6 }} />
              <MetaChip
                icon="sparkle"
                label="Agent"
                color={C.fuchsia}
                size={17}
              />
              <MetaChip label="Claude Sonnet 5" size={17} />
              <MetaChip icon="image" label="Nano Banana 3" color={C.image} size={17} />
              <MetaChip icon="film" label="Seedance 2.6" color={C.video} size={17} />
              <div style={{ flex: 1 }} />
              <div
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: 30,
                  display: "grid",
                  placeItems: "center",
                  backgroundImage: ACCENT_GRADIENT,
                  boxShadow: `0 10px ${36 + press * 46}px rgba(232,121,249,${0.32 + press * 0.45})`,
                  transform: `scale(${1 - Math.sin(press * Math.PI) * 0.12})`
                }}
              >
                <Icon
                  name={sent ? "check" : "send"}
                  size={26}
                  color="#0B1220"
                  fill={!sent}
                  stroke={2.6}
                />
              </div>
            </div>
          </div>
        </div>
      </AbsoluteFill>
      <Pointer
        boxes={{}}
        t={f / FPS}
        visible={[1.4, 2.7]}
        path={[
          { t: 1.4, at: [1220, 720] },
          { t: 2.15, at: [1562, 605] },
          { t: 2.25, at: [1562, 605], click: true }
        ]}
      />
    </StudioShell>
  );
};

// ─── Scene 2 · Beat Sheet & Cast References ─────────────────────────────────

const BeatSheetScene: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 12));
  const out = 1 - span(f, BEATS_FRAMES - 10, BEATS_FRAMES);
  const rows = span(f, 6, 64) * SHOTS.length;

  const refStart = (i: number): number => 24 + i * 16;
  const refRender = 24;
  const refsReady = ENTITY_ORDER.filter(
    (_, i) => f >= refStart(i) + refRender
  ).length;

  const agent: AgentStatus =
    refsReady >= ENTITY_ORDER.length && rows >= SHOTS.length
      ? { text: "6 beats · 4 references locked", done: true }
      : rows < SHOTS.length
        ? { text: `Writing beat ${Math.min(SHOTS.length, Math.floor(rows) + 1)} of ${SHOTS.length}` }
        : { text: `Locking references · ${refsReady}/${ENTITY_ORDER.length}` };

  return (
    <StudioShell
      tab="beats"
      opacity={enter * out}
      scale={lerp(1, 1.012, span(f, 0, BEATS_FRAMES))}
      agent={agent}
      meta={
        <div style={{ display: "flex", gap: 10 }}>
          <MetaChip icon="person" label="4 entities" color={C.primary} />
          <MetaChip label="16:9 · 15s" />
        </div>
      }
    >
      <div
        style={{
          display: "flex",
          height: "100%",
          padding: 28,
          gap: 28
        }}
      >
        {/* Left: Beat sheet */}
        <div
          style={{
            flex: 1.42,
            borderRadius: R.lg,
            background: C.bg,
            border: `1px solid ${C.line}`,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden"
          }}
        >
          <div
            style={{
              padding: "26px 32px 18px",
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              borderBottom: `1px solid ${C.line}`
            }}
          >
            <div style={{ fontSize: 38, fontWeight: 800, letterSpacing: -1.1 }}>
              Beat Sheet
            </div>
            <div style={{ fontSize: 17, color: C.dim, fontWeight: 500 }}>
              6 shots · visual continuity locked
            </div>
          </div>
          <div style={{ padding: "8px 20px 18px", flex: 1 }}>
            {SHOTS.map((shot, i) => {
              const p = clamp01(rows - i);
              const head = clamp01(p / 0.25);
              return (
                <div
                  key={shot.id}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "74px 104px 1fr",
                    alignItems: "center",
                    gap: 14,
                    padding: "22px 14px",
                    borderTop: i === 0 ? "none" : `1px solid ${C.line}`
                  }}
                >
                  <div
                    style={{
                      fontFamily: MONO,
                      fontSize: 18,
                      color: C.dim,
                      opacity: head
                    }}
                  >
                    {formatTime(shot.start)}
                  </div>
                  <div
                    style={{
                      fontSize: 14,
                      fontWeight: 700,
                      letterSpacing: 1.5,
                      textTransform: "uppercase",
                      color: C.textual,
                      opacity: head
                    }}
                  >
                    {shot.label}
                  </div>
                  <div
                    style={{
                      fontSize: 23,
                      lineHeight: 1.4,
                      color: C.text,
                      clipPath:
                        p < 1
                          ? `inset(-12px ${(1 - p) * 100}% -12px 0)`
                          : undefined
                    }}
                  >
                    <BeatText
                      line={shot.line}
                      render={(id, at) => {
                        const e = ENTITIES[id as EntityId];
                        if (!e) {
                          return id;
                        }
                        return (
                          <Mention
                            kind={e.kind}
                            pop={clamp01((p - at) / 0.18)}
                          >
                            {e.name}
                          </Mention>
                        );
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Cast & world references */}
        <div
          style={{
            width: 700,
            borderRadius: R.lg,
            background: C.bg,
            border: `1px solid ${C.line}`,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden"
          }}
        >
          <div
            style={{
              padding: "24px 26px 18px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              borderBottom: `1px solid ${C.line}`
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 24,
                fontWeight: 700,
                letterSpacing: -0.4
              }}
            >
              <Icon name="person" size={22} color={C.primary} />
              Project References
            </div>
            <MetaChip label={`${refsReady}/4 locked`} color={refsReady === 4 ? C.success : C.dim} />
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 18,
              padding: 22,
              flex: 1
            }}
          >
            {ENTITY_ORDER.map((id, i) => {
              const e = ENTITIES[id];
              const s0 = refStart(i);
              const s1 = s0 + refRender;
              const rendering = f >= s0 && f < s1;
              const done = f >= s1;
              const progress = span(f, s0, s1);
              const reveal = expoOut(span(f, s1, s1 + 12));
              const color = KIND_COLOR[e.kind];
              return (
                <div
                  key={id}
                  style={{
                    position: "relative",
                    borderRadius: R.md,
                    overflow: "hidden",
                    background: C.overlay,
                    border: `1px solid ${done ? `${color}55` : C.line}`
                  }}
                >
                  {!done || reveal < 1 ? (
                    <MagicFill
                      phase={rendering ? progress : undefined}
                      color={color}
                    />
                  ) : null}
                  {done ? (
                    <Img
                      src={heroAsset(e.src)}
                      style={{
                        ...fill,
                        ...e.crop,
                        opacity: Math.min(1, reveal * 1.6),
                        filter:
                          reveal >= 1
                            ? undefined
                            : `blur(${(1 - reveal) * 14}px) brightness(${1 + (1 - reveal) * 0.5})`
                      }}
                    />
                  ) : null}
                  <AbsoluteFill
                    style={{
                      background:
                        "linear-gradient(to top, rgba(8,9,10,0.92) 0%, rgba(8,9,10,0.35) 38%, transparent 65%)"
                    }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      top: 12,
                      right: 12
                    }}
                  >
                    <KindChip kind={e.kind} size={13} />
                  </div>
                  <div
                    style={{
                      position: "absolute",
                      left: 16,
                      right: 16,
                      bottom: 14
                    }}
                  >
                    <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: -0.3 }}>
                      {e.name}
                    </div>
                    <div style={{ fontSize: 14, color: C.dim, marginTop: 3 }}>
                      {e.detail}
                    </div>
                  </div>
                  {rendering ? (
                    <div
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: 0
                      }}
                    >
                      <ProgressBar value={progress} color={color} height={5} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </StudioShell>
  );
};

// ─── Scene 3 · Storyboard ───────────────────────────────────────────────────

const StoryboardScene: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 12));
  const out = 1 - span(f, BOARD_FRAMES - 10, BOARD_FRAMES);

  const shotState = (
    i: number
  ): { state: ShotState; progress: number; reveal: number; clipAt: number } => {
    const s0 = 4 + i * 7;
    const s1 = s0 + 20;
    const c0 = 62 + i * 8;
    const c1 = c0 + 28;
    const reveal = expoOut(span(f, s1, s1 + 10));
    if (f < s0) {
      return { state: "queued", progress: 0, reveal: 0, clipAt: c1 };
    }
    if (f < s1) {
      return {
        state: "still-rendering",
        progress: span(f, s0, s1),
        reveal: 0,
        clipAt: c1
      };
    }
    if (f < c0) {
      return { state: "still", progress: 0, reveal, clipAt: c1 };
    }
    if (f < c1) {
      return {
        state: "clip-rendering",
        progress: span(f, c0, c1),
        reveal: 1,
        clipAt: c1
      };
    }
    return { state: "clip", progress: 1, reveal: 1, clipAt: c1 };
  };

  const states = SHOTS.map((_, i) => shotState(i));
  const stillsDone = states.filter(
    (s) => s.state !== "queued" && s.state !== "still-rendering"
  ).length;
  const clipsDone = states.filter((s) => s.state === "clip").length;

  const selected = f >= 170;
  const agent: AgentStatus =
    selected
      ? { text: "Opening shot 03 for revision" }
      : clipsDone >= SHOTS.length
        ? { text: "6 clips ready · click any shot to revise", done: true }
        : stillsDone < SHOTS.length
          ? { text: `Rendering stills · ${stillsDone} of 6` }
          : { text: `Animating clips · ${clipsDone} of 6` };

  const approveAt: Record<number, number> = {
    0: 136,
    1: 141,
    3: 146,
    4: 151,
    5: 156
  };

  return (
    <StudioShell
      tab="storyboard"
      opacity={enter * out}
      scale={lerp(1, 1.012, span(f, 0, BOARD_FRAMES))}
      agent={agent}
      meta={
        <div style={{ display: "flex", gap: 10 }}>
          <MetaChip
            icon="image"
            label={`Nano Banana 3 · ${stillsDone}/6`}
            color={C.image}
          />
          <MetaChip
            icon="film"
            label={`Seedance 2.6 · ${clipsDone}/6`}
            color={C.video}
          />
          <MetaChip label="16:9 · 15s" />
        </div>
      }
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: 24,
          padding: "28px 30px"
        }}
      >
        {SHOTS.map((shot, i) => {
          const st = states[i];
          const hasStill =
            st.state === "still" ||
            st.state === "clip-rendering" ||
            st.state === "clip";
          const isClip = st.state === "clip";
          const busy =
            st.state === "still-rendering" || st.state === "clip-rendering";
          const isShot3 = i === 2;
          const approved = approveAt[i] !== undefined && f >= approveAt[i];
          const cardSelected = isShot3 && selected;
          const stillFile = isShot3 ? "laundry/03-hand.jpg" : `laundry/${shot.id}.jpg`;
          // Shot 02 contains a brief returning-wave insert near its tail; keep its
          // storyboard preview loop on her leaning in so it stays distinct from Shot 01.
          const shotLen =
            i === 1 ? 58 : Math.max(15, shot.end - shot.start - 1);

          return (
            <div
              key={shot.id}
              style={{
                borderRadius: R.md,
                overflow: "hidden",
                background: C.overlay,
                border: cardSelected
                  ? `3px solid ${C.fuchsia}`
                  : `1px solid ${isClip ? `${C.video}66` : C.line}`,
                boxShadow: cardSelected
                  ? `0 0 42px ${C.fuchsia}55, 0 20px 50px rgba(0,0,0,0.5)`
                  : "0 18px 42px rgba(0,0,0,0.4)",
                transform: cardSelected ? "scale(1.018)" : undefined
              }}
            >
              <div
                style={{
                  position: "relative",
                  width: "100%",
                  height: 324,
                  background: C.bg,
                  overflow: "hidden"
                }}
              >
                {!hasStill || st.reveal < 1 ? (
                  <MagicFill
                    phase={
                      st.state === "still-rendering" ? st.progress : undefined
                    }
                    color={C.image}
                  />
                ) : null}
                {hasStill ? (
                  isClip ? (
                    <Sequence from={st.clipAt}>
                      {isShot3 ? (
                        <Loop durationInFrames={120}>
                          <OffthreadVideo muted src={take1Video} style={fill} />
                        </Loop>
                      ) : (
                        <Loop durationInFrames={shotLen}>
                          <OffthreadVideo
                            muted
                            src={film}
                            trimBefore={shot.start}
                            style={fill}
                          />
                        </Loop>
                      )}
                    </Sequence>
                  ) : (
                    <Develop src={stillFile} reveal={st.reveal} />
                  )
                ) : null}
                <AbsoluteFill
                  style={{
                    background:
                      "linear-gradient(to top, rgba(8,9,10,0.88) 0%, transparent 48%)"
                  }}
                />
                <div style={{ position: "absolute", top: 12, left: 12 }}>
                  <StatusPill state={st.state} />
                </div>
                <div
                  style={{
                    position: "absolute",
                    top: 12,
                    right: 12,
                    fontFamily: MONO,
                    fontSize: 15,
                    color: C.text,
                    padding: "4px 10px",
                    borderRadius: R.pill,
                    background: "rgba(8,9,10,0.74)"
                  }}
                >
                  {formatTime(shot.start)}
                </div>
                <div
                  style={{
                    position: "absolute",
                    left: 16,
                    bottom: 16,
                    right: 70
                  }}
                >
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      letterSpacing: 1.4,
                      textTransform: "uppercase",
                      color: isShot3 && cardSelected ? C.fuchsia : C.textual
                    }}
                  >
                    Shot 0{i + 1} · {shot.label}
                  </div>
                  <div
                    style={{
                      fontSize: 23,
                      fontWeight: 600,
                      letterSpacing: -0.3,
                      marginTop: 2
                    }}
                  >
                    {isShot3 ? shot.originalTitle : shot.title}
                  </div>
                </div>
                {approved ? (
                  <div
                    style={{
                      position: "absolute",
                      right: 14,
                      bottom: 16,
                      width: 38,
                      height: 38,
                      borderRadius: 19,
                      display: "grid",
                      placeItems: "center",
                      background: C.success,
                      boxShadow: `0 0 18px ${C.success}66`
                    }}
                  >
                    <Icon name="check" size={20} color="#08130B" stroke={2.8} />
                  </div>
                ) : cardSelected ? (
                  <div
                    style={{
                      position: "absolute",
                      right: 14,
                      bottom: 16,
                      padding: "6px 12px",
                      borderRadius: R.pill,
                      background: C.fuchsia,
                      color: "#08090A",
                      fontSize: 14,
                      fontWeight: 700
                    }}
                  >
                    Revise
                  </div>
                ) : null}
                {busy ? (
                  <div
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: 0
                    }}
                  >
                    <ProgressBar
                      value={st.progress}
                      color={st.state === "clip-rendering" ? C.video : C.image}
                      height={5}
                    />
                  </div>
                ) : null}
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "11px 14px",
                  height: 48
                }}
              >
                {shot.entities.map((eid) => {
                  const e = ENTITIES[eid];
                  return (
                    <DotChip key={eid} kind={e.kind} label={e.name} size={13} />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <Pointer
        boxes={{}}
        t={f / FPS}
        visible={[4.8, 6.4]}
        path={[
          { t: 4.8, at: [1080, 760] },
          { t: 5.6, at: [1520, 340] },
          { t: 5.7, at: [1520, 340], click: true }
        ]}
      />
    </StudioShell>
  );
};

// ─── Scene 4 · Shot Revision (Shot Inspector + Agent Dock) ──────────────────

const ToolPill: React.FC<{
  name: string;
  detail: string;
  done: boolean;
  progress?: number;
}> = ({ name, detail, done, progress }) => (
  <div
    style={{
      borderRadius: R.md,
      background: C.overlay,
      border: `1px solid ${done ? `${C.success}44` : `${C.fuchsia}55`}`,
      overflow: "hidden"
    }}
  >
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "10px 14px"
      }}
    >
      <div
        style={{
          width: 24,
          height: 24,
          borderRadius: 12,
          display: "grid",
          placeItems: "center",
          background: done ? `${C.success}22` : `${C.fuchsia}22`,
          flexShrink: 0
        }}
      >
        <Icon
          name={done ? "check" : "sparkle"}
          size={14}
          color={done ? C.success : C.fuchsia}
          fill={!done}
          stroke={2.6}
        />
      </div>
      <span
        style={{
          fontFamily: MONO,
          fontSize: 15,
          fontWeight: 600,
          color: done ? C.text : C.fuchsia
        }}
      >
        {name}
      </span>
      <span
        style={{
          fontSize: 15,
          color: C.dim,
          marginLeft: "auto",
          whiteSpace: "nowrap"
        }}
      >
        {detail}
      </span>
    </div>
    {!done && progress !== undefined ? (
      <ProgressBar value={progress} color={C.fuchsia} height={4} />
    ) : null}
  </div>
);

const RevisionScene: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 12));
  const out = 1 - span(f, REVISION_FRAMES - 10, REVISION_FRAMES);

  const typed = Math.round(span(f, 12, 74) * REVISION_NOTE.length);
  const press = span(f, 82, 92);
  const sent = f >= 90;
  const rendering = f >= 98 && f < 156;
  const renderP = span(f, 98, 156);
  const revised = f >= 156;
  const reveal = expoOut(span(f, 156, 168));
  const caret = !sent && (f < 78 || Math.floor((f / FPS) * 2.4) % 2 === 0);

  const agent: AgentStatus = revised
    ? { text: "Shot 03 updated · 5 shots untouched", done: true }
    : sent
      ? { text: "Regenerating shot 03 · Seedance 2.6" }
      : { text: "Reviewing shot 03 · Take 1" };

  return (
    <StudioShell
      tab="storyboard"
      crumb="Shot 03 · Break"
      opacity={enter * out}
      agent={agent}
      meta={
        <div style={{ display: "flex", gap: 10 }}>
          <MetaChip icon="film" label="Seedance 2.6 · 1080p" color={C.video} />
          <MetaChip label={revised ? "Take 2 active" : "Take 1 active"} color={revised ? C.success : C.warning} />
        </div>
      }
    >
      <div
        style={{
          display: "flex",
          height: "100%",
          padding: 26,
          gap: 26
        }}
      >
        {/* Left: Preview + Takes + Locked continuity frames */}
        <div
          style={{
            width: 1110,
            display: "flex",
            flexDirection: "column",
            gap: 20
          }}
        >
          <div
            style={{
              position: "relative",
              width: 1110,
              height: 624,
              borderRadius: R.lg,
              overflow: "hidden",
              background: "#000",
              border: `1px solid ${revised ? `${C.fuchsia}88` : C.lineStrong}`,
              boxShadow: revised
                ? `0 0 40px ${C.fuchsia}28`
                : "0 20px 50px rgba(0,0,0,0.45)"
            }}
          >
            {!revised ? (
              <Loop durationInFrames={140}>
                <OffthreadVideo
                  muted
                  src={take1Video}
                  style={{
                    ...fill,
                    opacity: rendering ? 0.3 : 1,
                    filter: rendering ? "blur(6px)" : undefined
                  }}
                />
              </Loop>
            ) : null}
            {rendering ? (
              <>
                <MagicFill phase={renderP} color={C.video} />
                <AbsoluteFill
                  style={{
                    alignItems: "center",
                    justifyContent: "center"
                  }}
                >
                  <div
                    style={{
                      width: 520,
                      padding: "24px 28px",
                      borderRadius: R.lg,
                      background: "rgba(8,9,10,0.88)",
                      border: `1px solid ${C.fuchsia}55`,
                      display: "flex",
                      flexDirection: "column",
                      gap: 14
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 20,
                        fontWeight: 600
                      }}
                    >
                      <span
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10
                        }}
                      >
                        <Icon name="sparkle" size={20} color={C.fuchsia} fill />
                        Rendering Take 2
                      </span>
                      <span style={{ fontFamily: MONO, color: C.fuchsia }}>
                        {Math.round(renderP * 100)}%
                      </span>
                    </div>
                    <ProgressBar value={renderP} color={C.fuchsia} height={7} />
                    <div style={{ fontSize: 15, color: C.dim }}>
                      Seedance 2.6 · Start: Shot 02 · End: Shot 04
                    </div>
                  </div>
                </AbsoluteFill>
              </>
            ) : null}
            <Sequence from={156}>
              <OffthreadVideo
                muted
                src={film}
                trimBefore={SHOTS[2].start}
                style={{
                  ...fill,
                  filter:
                    reveal >= 1
                      ? undefined
                      : `blur(${(1 - reveal) * 14}px) brightness(${1 + (1 - reveal) * 0.45})`
                }}
              />
            </Sequence>
            <div
              style={{
                position: "absolute",
                top: 18,
                left: 18,
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 16px",
                borderRadius: R.pill,
                background: "rgba(8,9,10,0.8)",
                border: `1px solid ${revised ? `${C.success}66` : rendering ? `${C.fuchsia}66` : `${C.warning}55`}`,
                fontSize: 16,
                fontWeight: 600
              }}
            >
              <div
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 5,
                  background: revised
                    ? C.success
                    : rendering
                      ? C.fuchsia
                      : C.warning
                }}
              />
              {revised
                ? "Take 2 · Door opens on its own"
                : rendering
                  ? "Rendering Take 2 · Seedance 2.6"
                  : "Take 1 · She opens the door"}
            </div>
          </div>

          {/* Bottom bar: Takes history + Anchored continuity frames */}
          <div style={{ display: "flex", gap: 20, flex: 1 }}>
            <div
              style={{
                flex: 1.15,
                borderRadius: R.lg,
                background: C.bg,
                border: `1px solid ${C.line}`,
                padding: "16px 20px",
                display: "flex",
                flexDirection: "column",
                gap: 12
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: 15,
                  fontWeight: 600,
                  color: C.dim,
                  textTransform: "uppercase",
                  letterSpacing: 1.1
                }}
              >
                <span>Takes History</span>
                <span style={{ color: C.text, textTransform: "none", letterSpacing: 0 }}>
                  {revised ? "2 takes kept" : "1 take"}
                </span>
              </div>
              <div style={{ display: "flex", gap: 14, flex: 1 }}>
                {[
                  { id: "03-hand", title: "Take 1", sub: "Hand on latch" },
                  { id: "03-door", title: "Take 2", sub: "Door opens alone" }
                ].map((tk, idx) => {
                  const visible = idx === 0 || revised;
                  const active = revised ? idx === 1 : idx === 0;
                  return (
                    <div
                      key={tk.id}
                      style={{
                        flex: 1,
                        display: "flex",
                        alignItems: "center",
                        gap: 14,
                        padding: 10,
                        borderRadius: R.md,
                        background: C.overlay,
                        border: active
                          ? `2px solid ${C.fuchsia}`
                          : `1px solid ${C.line}`,
                        opacity: visible ? 1 : 0.16
                      }}
                    >
                      <Img
                        src={still(tk.id)}
                        style={{
                          width: 142,
                          height: 82,
                          borderRadius: R.sm,
                          objectFit: "cover",
                          opacity: visible ? 1 : 0
                        }}
                      />
                      <div>
                        <div style={{ fontSize: 18, fontWeight: 700 }}>
                          {tk.title}
                        </div>
                        <div style={{ fontSize: 14, color: C.dim, marginTop: 3 }}>
                          {visible ? tk.sub : "Pending"}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div
              style={{
                flex: 0.85,
                borderRadius: R.lg,
                background: C.bg,
                border: `1px solid ${C.line}`,
                padding: "16px 20px",
                display: "flex",
                flexDirection: "column",
                gap: 12
              }}
            >
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  color: C.dim,
                  textTransform: "uppercase",
                  letterSpacing: 1.1
                }}
              >
                Locked Continuity Frames
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flex: 1 }}>
                {[
                  { id: "02-dry", label: "Start · Shot 02" },
                  { id: "04-spill", label: "End · Shot 04" }
                ].map((ref, idx) => (
                  <React.Fragment key={ref.id}>
                    {idx === 1 ? (
                      <Icon name="chevron" size={20} color={C.dim} />
                    ) : null}
                    <div style={{ flex: 1 }}>
                      <Img
                        src={still(ref.id)}
                        style={{
                          width: "100%",
                          height: 82,
                          borderRadius: R.sm,
                          objectFit: "cover",
                          border: `1px solid ${C.lineStrong}`
                        }}
                      />
                      <div
                        style={{
                          fontSize: 13,
                          color: C.dim,
                          marginTop: 6,
                          fontWeight: 500
                        }}
                      >
                        {ref.label}
                      </div>
                    </div>
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Live NodeTool Agent Dock */}
        <div
          style={{
            flex: 1,
            borderRadius: R.lg,
            background: C.bg,
            border: `1px solid ${C.line}`,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden"
          }}
        >
          <div
            style={{
              padding: "18px 22px",
              borderBottom: `1px solid ${C.line}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between"
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 20,
                fontWeight: 700
              }}
            >
              <Icon name="sparkle" size={20} color={C.fuchsia} fill />
              Agent
            </div>
            <MetaChip label="Claude Sonnet 5" size={14} />
          </div>

          <div
            style={{
              flex: 1,
              padding: 22,
              display: "flex",
              flexDirection: "column",
              gap: 16
            }}
          >
            {/* Context message */}
            <div
              style={{
                padding: "14px 18px",
                borderRadius: R.md,
                background: C.overlay,
                border: `1px solid ${C.line}`,
                fontSize: 17,
                lineHeight: 1.45,
                color: C.dim
              }}
            >
              6 shots rendered. Select a shot or describe a change.
            </div>

            {/* User revision message */}
            {sent ? (
              <div
                style={{
                  alignSelf: "flex-end",
                  maxWidth: "92%",
                  padding: "16px 20px",
                  borderRadius: `${R.lg}px ${R.lg}px 4px ${R.lg}px`,
                  background: `${C.fuchsia}20`,
                  border: `1px solid ${C.fuchsia}55`,
                  fontSize: 22,
                  fontWeight: 600,
                  lineHeight: 1.35,
                  color: C.text
                }}
              >
                {REVISION_NOTE}
              </div>
            ) : null}

            {/* Structured Agent tool calls */}
            {f >= 96 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <ToolPill
                  name="update_shot"
                  detail="shot_03 · lock frames"
                  done={f >= 106}
                />
                {f >= 102 ? (
                  <ToolPill
                    name="run_workflow"
                    detail="Seedance 2.6 · 4s"
                    done={revised}
                    progress={renderP}
                  />
                ) : null}
                {f >= 160 ? (
                  <ToolPill
                    name="sync_timeline"
                    detail="V1 · Shot 03"
                    done={f >= 168}
                  />
                ) : null}
              </div>
            ) : null}

            {/* Agent confirmation */}
            {f >= 170 ? (
              <div
                style={{
                  padding: "16px 18px",
                  borderRadius: R.md,
                  background: C.overlay,
                  border: `1px solid ${C.success}44`,
                  fontSize: 18,
                  lineHeight: 1.45,
                  color: C.text,
                  opacity: expoOut(span(f, 170, 182))
                }}
              >
                Updated <strong style={{ color: C.fuchsia }}>Shot 03</strong>{" "}
                with Take 2. Shots 01, 02, and 04–06 stay untouched.
              </div>
            ) : null}
          </div>

          {/* Agent composer at bottom */}
          <div style={{ padding: 18, borderTop: `1px solid ${C.line}` }}>
            <div
              style={{
                borderRadius: R.lg,
                background: C.overlay,
                border: `1px solid ${!sent ? C.lineStrong : C.line}`,
                padding: "16px 18px",
                display: "flex",
                flexDirection: "column",
                gap: 14
              }}
            >
              <div
                style={{
                  fontSize: 23,
                  fontWeight: 500,
                  lineHeight: 1.35,
                  minHeight: 66,
                  color: sent ? C.dim : C.text
                }}
              >
                {sent ? "Ask the agent to revise another shot..." : REVISION_NOTE.slice(0, typed)}
                {caret ? (
                  <span
                    style={{
                      display: "inline-block",
                      width: 2.5,
                      height: 26,
                      marginLeft: 3,
                      verticalAlign: "-4px",
                      background: C.fuchsia
                    }}
                  />
                ) : null}
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between"
                }}
              >
                <span style={{ fontSize: 14, color: C.dim }}>
                  Shot 03 · Start/End locked
                </span>
                <div
                  style={{
                    width: 46,
                    height: 46,
                    borderRadius: 23,
                    display: "grid",
                    placeItems: "center",
                    backgroundImage: ACCENT_GRADIENT,
                    transform: `scale(${1 - Math.sin(press * Math.PI) * 0.14})`,
                    boxShadow: `0 6px ${22 + press * 28}px rgba(232,121,249,${0.3 + press * 0.45})`
                  }}
                >
                  <Icon
                    name={sent ? "check" : "send"}
                    size={20}
                    color="#0B1220"
                    fill={!sent}
                    stroke={2.6}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <Pointer
        boxes={{}}
        t={f / FPS}
        visible={[2.2, 3.6]}
        path={[
          { t: 2.2, at: [1460, 880] },
          { t: 2.85, at: [1755, 855] },
          { t: 2.95, at: [1755, 855], click: true }
        ]}
      />
    </StudioShell>
  );
};

// ─── Scene 5 · Node Workflow Graph (Under the Hood) ─────────────────────────

type Port = { name: string; color: string };
type GraphNodeSpec = {
  id: string;
  x: number;
  y: number;
  w: number;
  title: string;
  kind: string;
  inputs: Port[];
  outputs: Port[];
  bodyH: number;
};

const NODE_HEADER = 46;
const NODE_ROW = 38;
const GRAPH_W = 1800;
const GRAPH_H = 890;

const GRAPH_NODES: Record<string, GraphNodeSpec> = {
  start: {
    id: "start",
    x: 34,
    y: 42,
    w: 300,
    title: "Start Frame",
    kind: "Shot 02",
    inputs: [],
    outputs: [{ name: "image", color: C.image }],
    bodyH: 152
  },
  end: {
    id: "end",
    x: 34,
    y: 320,
    w: 300,
    title: "End Frame",
    kind: "Shot 04",
    inputs: [],
    outputs: [{ name: "image", color: C.image }],
    bodyH: 152
  },
  prompt: {
    id: "prompt",
    x: 34,
    y: 598,
    w: 372,
    title: "Direction",
    kind: "Edited",
    inputs: [],
    outputs: [{ name: "prompt", color: C.textual }],
    bodyH: 136
  },
  i2v: {
    id: "i2v",
    x: 516,
    y: 162,
    w: 492,
    title: "Image to Video",
    kind: "Seedance 2.6",
    inputs: [
      { name: "start_image", color: C.image },
      { name: "end_image", color: C.image },
      { name: "prompt", color: C.textual }
    ],
    outputs: [{ name: "video", color: C.video }],
    bodyH: 274
  },
  grade: {
    id: "grade",
    x: 1106,
    y: 230,
    w: 276,
    title: "Color Match",
    kind: "35mm Mint",
    inputs: [{ name: "video", color: C.video }],
    outputs: [{ name: "video", color: C.video }],
    bodyH: 132
  },
  output: {
    id: "output",
    x: 1476,
    y: 244,
    w: 290,
    title: "Timeline Clip",
    kind: "V1 · Shot 03",
    inputs: [{ name: "video", color: C.video }],
    outputs: [],
    bodyH: 120
  }
};

const nodeRows = (n: GraphNodeSpec): number =>
  Math.max(n.inputs.length, n.outputs.length);
const portY = (n: GraphNodeSpec, i: number): number =>
  n.y + NODE_HEADER + i * NODE_ROW + NODE_ROW / 2;
const outPort = (id: string, i = 0): [number, number] => [
  GRAPH_NODES[id].x + GRAPH_NODES[id].w,
  portY(GRAPH_NODES[id], i)
];
const inPort = (id: string, i = 0): [number, number] => [
  GRAPH_NODES[id].x,
  portY(GRAPH_NODES[id], i)
];

const bezier = ([x1, y1]: number[], [x2, y2]: number[]): string => {
  const dx = Math.max(60, (x2 - x1) * 0.5);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
};

const WorkflowNode: React.FC<{
  n: GraphNodeSpec;
  state: "idle" | "running" | "done" | "edited";
  progress?: number;
  children?: React.ReactNode;
}> = ({ n, state, progress = 0, children }) => {
  const border =
    state === "running"
      ? C.fuchsia
      : state === "edited"
        ? C.textual
        : state === "done"
          ? `${C.success}88`
          : C.lineStrong;
  return (
    <div
      style={{
        position: "absolute",
        left: n.x,
        top: n.y,
        width: n.w,
        borderRadius: R.md,
        background: C.paper,
        border: `${state === "running" || state === "edited" ? 2 : 1}px solid ${border}`,
        boxShadow:
          state === "running"
            ? `0 0 42px ${C.fuchsia}44, 0 20px 50px rgba(0,0,0,0.5)`
            : "0 18px 46px rgba(0,0,0,0.5)"
      }}
    >
      <div
        style={{
          height: NODE_HEADER,
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "0 14px",
          borderBottom: `1px solid ${C.line}`,
          background: C.bg,
          borderRadius: `${R.md}px ${R.md}px 0 0`
        }}
      >
        <span style={{ fontSize: 19, fontWeight: 700 }}>{n.title}</span>
        <span
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: state === "edited" ? C.textual : C.dim
          }}
        >
          {n.kind}
        </span>
        <div style={{ flex: 1 }} />
        {state === "done" ? (
          <Icon name="check" size={18} color={C.success} stroke={2.6} />
        ) : null}
        {state === "running" ? (
          <Icon name="sparkle" size={17} color={C.fuchsia} fill />
        ) : null}
      </div>
      {Array.from({ length: nodeRows(n) }, (_, i) => (
        <div
          key={i}
          style={{
            height: NODE_ROW,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 16px",
            fontSize: 15,
            color: C.dim
          }}
        >
          <span>{n.inputs[i]?.name ?? ""}</span>
          <span>{n.outputs[i]?.name ?? ""}</span>
        </div>
      ))}
      <div
        style={{
          position: "relative",
          height: n.bodyH,
          margin: "4px 12px 12px",
          borderRadius: R.sm,
          overflow: "hidden",
          background: C.bg
        }}
      >
        {children}
        {state === "running" ? (
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
            <ProgressBar value={progress} color={C.fuchsia} height={5} />
          </div>
        ) : null}
      </div>
      {[
        ...n.inputs.map((p, i) => ({ p, i, left: true })),
        ...n.outputs.map((p, i) => ({ p, i, left: false }))
      ].map(({ p, i, left }) => (
        <div
          key={`${left}-${p.name}`}
          style={{
            position: "absolute",
            [left ? "left" : "right"]: -8,
            top: NODE_HEADER + i * NODE_ROW + NODE_ROW / 2 - 8,
            width: 16,
            height: 16,
            borderRadius: 8,
            background: p.color,
            border: `3px solid ${C.paper}`
          }}
        />
      ))}
    </div>
  );
};

const WorkflowScene: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 12));
  const out = 1 - span(f, WORKFLOW_FRAMES - 10, WORKFLOW_FRAMES);
  const t = f / FPS;

  const i2vState = f < 16 ? "idle" : f < 74 ? "running" : "done";
  const gradeState = f < 74 ? "idle" : f < 98 ? "running" : "done";
  const synced = f >= 100;

  const flow = (a: number, b: number): number => (f >= a && f < b ? t : 0);

  const edges = [
    {
      from: outPort("start"),
      to: inPort("i2v", 0),
      color: C.image,
      flow: flow(8, 74)
    },
    {
      from: outPort("end"),
      to: inPort("i2v", 1),
      color: C.image,
      flow: flow(8, 74)
    },
    {
      from: outPort("prompt"),
      to: inPort("i2v", 2),
      color: C.textual,
      flow: flow(8, 74)
    },
    {
      from: outPort("i2v"),
      to: inPort("grade", 0),
      color: C.video,
      flow: flow(72, 98)
    },
    {
      from: outPort("grade"),
      to: inPort("output", 0),
      color: C.video,
      flow: flow(96, 126)
    }
  ];

  const agent: AgentStatus = synced
    ? { text: "Clip synced · only shot 03 re-ran", done: true }
    : { text: "Running shot 03 graph · Seedance 2.6" };

  return (
    <StudioShell
      tab="workflow"
      crumb="Shot 03 Graph"
      opacity={enter * out}
      scale={lerp(1, 1.012, span(f, 0, WORKFLOW_FRAMES))}
      agent={agent}
      meta={
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <MetaChip
            label={synced ? "Synced · V1 Shot 03" : "Running graph"}
            color={synced ? C.success : C.fuchsia}
          />
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 16px",
              borderRadius: R.pill,
              fontSize: 15,
              fontWeight: 700,
              color: "#0B1220",
              backgroundImage: ACCENT_GRADIENT
            }}
          >
            <Icon name="play" size={14} color="#0B1220" fill />
            Run
          </div>
        </div>
      }
    >
      <div
        style={{
          position: "relative",
          width: GRAPH_W,
          height: GRAPH_H,
          margin: "20px auto",
          backgroundImage:
            "radial-gradient(rgba(255,255,255,0.09) 1.3px, transparent 1.3px)",
          backgroundSize: "26px 26px"
        }}
      >
        <svg
          width={GRAPH_W}
          height={GRAPH_H}
          style={{ position: "absolute", inset: 0, overflow: "visible" }}
        >
          {edges.map((e, i) => (
            <g key={i}>
              <path
                d={bezier(e.from, e.to)}
                fill="none"
                stroke={e.color}
                strokeOpacity={0.55}
                strokeWidth={3.2}
              />
              {e.flow ? (
                <path
                  d={bezier(e.from, e.to)}
                  fill="none"
                  stroke={e.color}
                  strokeWidth={4.5}
                  strokeDasharray="11 22"
                  strokeDashoffset={-e.flow * 105}
                  style={{ filter: `drop-shadow(0 0 8px ${e.color})` }}
                />
              ) : null}
            </g>
          ))}
        </svg>

        <WorkflowNode n={GRAPH_NODES.start} state="done">
          <Img src={still("02-dry")} style={fill} />
        </WorkflowNode>

        <WorkflowNode n={GRAPH_NODES.end} state="done">
          <Img src={still("04-spill")} style={fill} />
        </WorkflowNode>

        <WorkflowNode n={GRAPH_NODES.prompt} state="edited">
          <div
            style={{
              padding: "14px 16px",
              fontSize: 19,
              lineHeight: 1.4,
              color: C.text
            }}
          >
            Keep her seated. The washer door opens on its own under water
            pressure.
          </div>
        </WorkflowNode>

        <WorkflowNode
          n={GRAPH_NODES.i2v}
          state={i2vState}
          progress={span(f, 16, 74)}
        >
          {i2vState !== "done" ? (
            <MagicFill
              phase={i2vState === "running" ? span(f, 16, 74) : undefined}
              color={C.video}
            />
          ) : (
            <Sequence from={74}>
              <OffthreadVideo
                muted
                src={film}
                trimBefore={SHOTS[2].start}
                style={fill}
              />
            </Sequence>
          )}
        </WorkflowNode>

        <WorkflowNode
          n={GRAPH_NODES.grade}
          state={gradeState}
          progress={span(f, 74, 98)}
        >
          <div
            style={{
              height: "100%",
              padding: "16px 16px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 10
            }}
          >
            <div style={{ display: "flex", gap: 6 }}>
              {["#0d2638", "#1d5b6e", "#95c6b0", "#c81924"].map((sw) => (
                <div
                  key={sw}
                  style={{
                    flex: 1,
                    height: 28,
                    borderRadius: 5,
                    background: sw,
                    border: `1px solid ${C.lineStrong}`
                  }}
                />
              ))}
            </div>
            <div style={{ fontSize: 14, color: C.dim }}>
              35mm grain · mint fluorescent LUT
            </div>
          </div>
        </WorkflowNode>

        <WorkflowNode n={GRAPH_NODES.output} state={synced ? "done" : "idle"}>
          <div
            style={{
              height: "100%",
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 8
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 18,
                fontWeight: 700,
                color: synced ? C.success : C.warning
              }}
            >
              <Icon
                name={synced ? "check" : "refresh"}
                size={18}
                color={synced ? C.success : C.warning}
                stroke={2.5}
              />
              {synced ? "Synced to V1" : "Stale · Updating"}
            </div>
            <div style={{ fontFamily: MONO, fontSize: 15, color: C.text }}>
              0:05.1 → 0:08.3
            </div>
            <div style={{ fontSize: 14, color: C.dim }}>
              5 other clips unchanged
            </div>
          </div>
        </WorkflowNode>
      </div>
    </StudioShell>
  );
};

// ─── Scene 6 · Multi-Track Timeline → Full-Screen Finale ────────────────────

const waveBars = (n: number, seed: number): number[] =>
  Array.from({ length: n }, (_, i) => {
    const pulse = (i + seed) % 14 < 2 ? 0.88 : 0;
    const body =
      0.32 + 0.24 * Math.sin((i + seed) * 0.41) * Math.sin((i + seed) * 0.13 + 1);
    return Math.min(
      1,
      Math.max(0.14, Math.max(pulse, body + 0.16 * Math.sin(i * 1.9 + seed)))
    );
  });

const TimelineFinaleScene: React.FC = () => {
  const f = useCurrentFrame();
  const enter = expoOut(span(f, 0, 12));
  // Play the first 5.3s inside the full multi-track timeline (sweeping right into Shot 03),
  // then expand seamlessly to full screen as the washer door swings open.
  const expand = inOut(span(f, 158, 182));
  const chromeOpacity = enter * (1 - expand);

  const monitorX = lerp(480, 0, expand);
  const monitorY = lerp(120, 0, expand);
  const monitorW = lerp(960, 1920, expand);
  const monitorH = lerp(540, 1080, expand);

  const headerW = 104;
  const laneW = PANEL_W - headerW - 44;
  const pps = laneW / (FILM_FRAMES / FPS);
  const playSec = Math.min(FILM_FRAMES / FPS, f / FPS);

  const ambienceBars = waveBars(Math.round(laneW / 7), 3);
  const scoreBars = waveBars(Math.round(laneW / 9), 11);

  return (
    <AbsoluteFill>
      {expand < 1 ? (
        <StudioShell
          tab="timeline"
          crumb="Final Cut"
          opacity={chromeOpacity}
          scale={1 - 0.025 * expand}
          agent={{ text: "Shot 03 synced to V1 · 15.0s", done: true }}
          meta={
            <div style={{ display: "flex", gap: 10 }}>
              <MetaChip label="1920 × 1080" />
              <MetaChip label="30 fps" />
              <MetaChip icon="check" label="Export ready" color={C.success} />
            </div>
          }
        >
          {/* Spacer matching the floating Program Monitor above */}
          <div
            style={{
              height: 576,
              background: C.bg,
              borderBottom: `1px solid ${C.line}`
            }}
          />

          {/* Multi-track timeline */}
          <div style={{ padding: "12px 22px 20px", position: "relative" }}>
            {/* Time ruler */}
            <div style={{ display: "flex", height: 42, alignItems: "flex-end" }}>
              <div style={{ width: headerW }} />
              <div style={{ position: "relative", width: laneW, height: 42 }}>
                {SHOTS.map((shot) => (
                  <div
                    key={shot.id}
                    style={{
                      position: "absolute",
                      left: (shot.start / FPS) * pps,
                      bottom: 0,
                      height: 40,
                      borderLeft: `1px solid ${C.lineStrong}`,
                      paddingLeft: 8,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between"
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        letterSpacing: 1.3,
                        textTransform: "uppercase",
                        color: shot.id === "03-door" ? C.fuchsia : C.textual
                      }}
                    >
                      {shot.label}
                    </span>
                    <span
                      style={{ fontFamily: MONO, fontSize: 13, color: C.dim }}
                    >
                      {formatTime(shot.start)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Track V1: Video clips */}
            <div
              style={{
                display: "flex",
                height: 102,
                borderTop: `1px solid ${C.line}`
              }}
            >
              <div
                style={{
                  width: headerW,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  paddingLeft: 10,
                  color: C.dim,
                  fontSize: 16,
                  fontWeight: 600
                }}
              >
                <Icon name="film" size={18} color={C.video} />
                V1
              </div>
              <div style={{ position: "relative", flex: 1 }}>
                {SHOTS.map((shot) => {
                  const startSec = shot.start / FPS;
                  const lenSec = (shot.end - shot.start) / FPS;
                  const isRevised = shot.id === "03-door";
                  return (
                    <div
                      key={shot.id}
                      style={{
                        position: "absolute",
                        left: startSec * pps + 1,
                        width: lenSec * pps - 3,
                        top: 7,
                        bottom: 7,
                        borderRadius: R.sm,
                        overflow: "hidden",
                        border: isRevised
                          ? `2px solid ${C.fuchsia}`
                          : `1px solid ${C.video}88`,
                        boxShadow: isRevised
                          ? `0 0 22px ${C.fuchsia}44`
                          : undefined,
                        background: C.paper
                      }}
                    >
                      <div style={{ display: "flex", height: "100%" }}>
                        {[0, 1, 2].map((k) => (
                          <Img
                            key={k}
                            src={still(shot.id)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              height: "100%",
                              objectFit: "cover",
                              opacity: 0.85,
                              borderRight: "1px solid rgba(0,0,0,0.45)"
                            }}
                          />
                        ))}
                      </div>
                      <div
                        style={{
                          position: "absolute",
                          left: 6,
                          top: 6,
                          padding: "3px 9px",
                          fontSize: 13,
                          fontWeight: 600,
                          borderRadius: R.pill,
                          background: "rgba(8,9,10,0.84)",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          maxWidth: "calc(100% - 12px)",
                          overflow: "hidden",
                          whiteSpace: "nowrap"
                        }}
                      >
                        <div
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            background: isRevised ? C.fuchsia : C.video,
                            flexShrink: 0
                          }}
                        />
                        {isRevised
                          ? "The door opens · Take 2"
                          : lenSec < 1.5
                            ? shot.label
                            : shot.title}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Track A1: Ambience & Foley */}
            <div
              style={{
                display: "flex",
                height: 64,
                borderTop: `1px solid ${C.line}`
              }}
            >
              <div
                style={{
                  width: headerW,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  paddingLeft: 10,
                  color: C.dim,
                  fontSize: 16,
                  fontWeight: 600
                }}
              >
                <Icon name="music" size={18} color={C.audio} />
                A1
              </div>
              <div style={{ position: "relative", flex: 1 }}>
                <div
                  style={{
                    position: "absolute",
                    inset: "6px 1px",
                    borderRadius: R.sm,
                    background: `${C.audio}14`,
                    border: `1px solid ${C.audio}55`,
                    display: "flex",
                    alignItems: "center",
                    gap: 3,
                    padding: "0 5px",
                    overflow: "hidden"
                  }}
                >
                  {ambienceBars.map((v, i) => (
                    <div
                      key={i}
                      style={{
                        width: 4,
                        height: `${v * 78}%`,
                        borderRadius: 2,
                        background: C.audio,
                        opacity: 0.72,
                        flexShrink: 0
                      }}
                    />
                  ))}
                  <div
                    style={{
                      position: "absolute",
                      left: 8,
                      top: 7,
                      padding: "2px 10px",
                      borderRadius: R.pill,
                      background: "rgba(8,9,10,0.86)",
                      fontSize: 13,
                      fontWeight: 600,
                      color: C.text
                    }}
                  >
                    Laundromat hum · ocean surge
                  </div>
                </div>
              </div>
            </div>

            {/* Track A2: Score */}
            <div
              style={{
                display: "flex",
                height: 54,
                borderTop: `1px solid ${C.line}`
              }}
            >
              <div
                style={{
                  width: headerW,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  paddingLeft: 10,
                  color: C.dim,
                  fontSize: 16,
                  fontWeight: 600
                }}
              >
                <Icon name="sparkle" size={17} color={C.primary} />
                A2
              </div>
              <div style={{ position: "relative", flex: 1 }}>
                <div
                  style={{
                    position: "absolute",
                    inset: "6px 1px",
                    borderRadius: R.sm,
                    background: `${C.primary}18`,
                    border: `1px solid ${C.primary}55`,
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "0 6px",
                    overflow: "hidden"
                  }}
                >
                  {scoreBars.map((v, i) => (
                    <div
                      key={i}
                      style={{
                        width: 4,
                        height: `${v * 64}%`,
                        borderRadius: 2,
                        background: C.primary,
                        opacity: 0.65,
                        flexShrink: 0
                      }}
                    />
                  ))}
                  <div
                    style={{
                      position: "absolute",
                      left: 8,
                      top: 6,
                      padding: "2px 10px",
                      borderRadius: R.pill,
                      background: "rgba(8,9,10,0.86)",
                      fontSize: 13,
                      fontWeight: 600,
                      color: C.text
                    }}
                  >
                    2 a.m. synth drone
                  </div>
                </div>
              </div>
            </div>

            {/* Playhead */}
            <div
              style={{
                position: "absolute",
                top: 12,
                bottom: 20,
                left: 22 + headerW + playSec * pps,
                width: 2.5,
                background: C.text,
                boxShadow: "0 0 12px rgba(255,255,255,0.7)"
              }}
            >
              <div
                style={{
                  position: "absolute",
                  top: -2,
                  left: -7,
                  width: 16,
                  height: 12,
                  borderRadius: 3,
                  background: C.text
                }}
              />
            </div>
          </div>
        </StudioShell>
      ) : null}

      {/* Program monitor expanding cleanly from (480, 120, 960x540) to full 1920x1080 */}
      <div
        style={{
          position: "absolute",
          left: monitorX,
          top: monitorY,
          width: monitorW,
          height: monitorH,
          borderRadius: lerp(R.sm, 0, expand),
          overflow: "hidden",
          background: "#000",
          opacity: enter,
          boxShadow:
            expand < 1
              ? `0 20px 60px rgba(0,0,0,${0.6 * (1 - expand)})`
              : undefined
        }}
      >
        <OffthreadVideo muted src={film} style={fill} />
        {expand < 0.4 ? (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              padding: "36px 24px 14px",
              background:
                "linear-gradient(to top, rgba(0,0,0,0.72), transparent)",
              display: "flex",
              alignItems: "center",
              gap: 12,
              fontFamily: MONO,
              fontSize: 17,
              opacity: 1 - span(expand, 0, 0.35)
            }}
          >
            <Icon name="pause" size={20} color={C.text} fill />
            <span>{`0:${playSec.toFixed(1).padStart(4, "0")}`}</span>
            <span style={{ color: C.dim }}>/ 0:15.0</span>
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

// ─── Composition Root ───────────────────────────────────────────────────────

export function MidnightLaundry(): React.JSX.Element {
  useInterFont();
  return (
    <Stage>
      <AbsoluteFill style={{ fontFamily: FONT, color: C.text }}>
        <Sequence from={AT.hook} durationInFrames={HOOK_FRAMES}>
          <HookScene />
        </Sequence>
        <Sequence from={AT.composer} durationInFrames={COMPOSER_FRAMES}>
          <ComposerScene />
        </Sequence>
        <Sequence from={AT.beats} durationInFrames={BEATS_FRAMES}>
          <BeatSheetScene />
        </Sequence>
        <Sequence from={AT.board} durationInFrames={BOARD_FRAMES}>
          <StoryboardScene />
        </Sequence>
        <Sequence from={AT.revision} durationInFrames={REVISION_FRAMES}>
          <RevisionScene />
        </Sequence>
        <Sequence from={AT.workflow} durationInFrames={WORKFLOW_FRAMES}>
          <WorkflowScene />
        </Sequence>
        <Sequence from={AT.timeline} durationInFrames={FILM_FRAMES}>
          <TimelineFinaleScene />
        </Sequence>
      </AbsoluteFill>
    </Stage>
  );
}
