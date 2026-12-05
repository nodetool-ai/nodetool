import React from "react";
import { AbsoluteFill, Img, random, staticFile } from "remotion";
import musicBands from "../../public/vibe/music-bands.json";
import { Glow, arrive, clamp01, easeInOut, easeOut } from "./fx";
import { GameHud, GameScene, GROUND_Y, HERO_SCREEN_X, SheetFrame, Sprite, type Prop } from "./GameScene";
import { Chip, GenImage, Terminal } from "./Terminal";
import { MUSIC_AT, PROPS, PROP_AT, SFX, SFX_AT, SPRITE_CELLS_AT, LAYER_AT } from "./timeline";
import { BAR, COLOR, FONT, HEIGHT, SECTION, SLOW, WIDTH, bars, useDesignFrame } from "./theme";

const bands = musicBands as number[][];

// ---------------------------------------------------------------- lights

export function LightsScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const prompt = "make me a 2d platformer.";
  const chars = Math.floor(clamp01((frame - 12) / 48) * prompt.length);
  const intro = arrive((frame - 2) / 30);
  const caption = easeOut((frame - 40) / 30);
  return (
    <AbsoluteFill style={{ background: COLOR.ink, alignItems: "center", justifyContent: "center" }}>
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 45%, rgba(255,138,42,0.10), transparent 60%)" }} />
      <div
        style={{
          maxWidth: 1500,
          fontFamily: FONT.mono,
          fontSize: 54,
          lineHeight: 1.35,
          color: COLOR.text,
          textAlign: "left",
          opacity: intro.opacity,
          transform: `translateY(${intro.y}px)`,
        }}
      >
        <span style={{ color: COLOR.ember }}>&gt; </span>
        {prompt.slice(0, chars)}
        <span style={{ background: COLOR.ember, opacity: Math.floor(frame / 16) % 2 ? 1 : 0 }}>&nbsp;</span>
      </div>
      <div style={{ position: "absolute", bottom: 110, fontFamily: FONT.hud, fontSize: 32, letterSpacing: 8, color: COLOR.dim, opacity: caption }}>
        ~/KINDLE · AGENT SESSION · NODETOOL MCP CONNECTED
      </div>
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- sprites

const SHEET_W = 840;
const SHEET_H = 560;
const CELL_W = 210;
const CELL_H = 280;
const GRID_X = 980;
const GRID_Y = 250;

export function SpritesScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const from = bars(SECTION.sprites);
  const merge = easeInOut((frame - 100) / 30);
  const heroIn = frame >= 118;
  const jumpPhase = [180, 220].map((t) => frame - t).find((p) => p >= 0 && p < 30);
  const lift = jumpPhase === undefined ? 0 : 4 * 260 * (jumpPhase / 30) * (1 - jumpPhase / 30);
  const heroFrame = lift > 4 ? ((jumpPhase ?? 0) < 15 ? 6 : 7) : 2 + (Math.floor(frame / 4) % 4);
  const heroIn2 = arrive((frame - 118) / 24, 40);
  const groundShift = (frame * 10) % 120;

  return (
    <AbsoluteFill style={{ background: `radial-gradient(ellipse at 70% 45%, #1b1420, ${COLOR.ink} 70%)` }}>
      <Terminal
        x={70}
        y={230}
        width={850}
        prompt="flame spirit sprite sheet"
        typeFrom={1}
        typeFrames={14}
        exit={104}
        lines={[
          { at: 16, text: "generate image", kind: "tool", progress: SPRITE_CELLS_AT[7] - from - 16 },
        ]}
      />
      {frame < 132
        ? SPRITE_CELLS_AT.map((at, i) => {
            const t = frame - (at - from);
            if (t < 0) return null;
            const col = i % 4;
            const row = Math.floor(i / 4);
            const x0 = GRID_X + col * (CELL_W + 12);
            const y0 = GRID_Y + row * (CELL_H + 12);
            const land = easeOut(t / 14);
            const s = (1.06 - 0.06 * land) * (1 - merge * 0.8);
            const x = x0 + (WIDTH / 2 - CELL_W / 2 - x0) * merge;
            const y = y0 + (HEIGHT / 2 - CELL_H / 2 - y0) * merge;
            const flash = clamp01(1 - t / 24);
            return (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: x,
                  top: y,
                  width: CELL_W,
                  height: CELL_H,
                  transform: `scale(${s})`,
                  opacity: land * (1 - merge),
                  border: `3px solid ${flash > 0 ? COLOR.flame : COLOR.line}`,
                  background: `rgba(255,138,42,${0.06 + flash * 0.12})`,
                  boxSizing: "border-box",
                  overflow: "hidden",
                }}
              >
                <SheetFrame src="vibe/gen-hero-sheet.webp" sheetW={SHEET_W} sheetH={SHEET_H} x={col * CELL_W} y={row * CELL_H} w={CELL_W} h={CELL_H} style={{ left: -3, top: -3 }} />
              </div>
            );
          })
        : null}
      {heroIn ? (
        <>
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 800,
              height: 8,
              backgroundImage: `repeating-linear-gradient(90deg, ${COLOR.ember} 0 60px, transparent 60px 120px)`,
              backgroundPositionX: -groundShift,
              opacity: 0.5 * heroIn2.opacity,
            }}
          />
          <div style={{ position: "absolute", left: WIDTH / 2 - 260, top: 800 - 500 - lift + heroIn2.y, opacity: heroIn2.opacity }}>
            <Glow size={1020} strength={0.3} style={{ left: -250, top: -250 }} />
            <div style={{ position: "relative", width: 520, height: 520 }}>
              <Sprite src="vibe/g-hero.webp" frame={heroFrame} frames={8} size={520} />
            </div>
          </div>
          <div style={{ position: "absolute", top: 200, width: "100%", textAlign: "center", opacity: easeOut((frame - 130) / 20) }}>
            <Chip text="HERO.PNG ✓  RUN · JUMP · FALL" color={COLOR.flame} style={{ fontSize: 28 }} />
          </div>
        </>
      ) : null}
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- props

const PROP_CELL = { w: 500, h: 330 };
const PROP_GAP = 40;

export function PropsScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const from = bars(SECTION.props);
  const x0 = (WIDTH - (PROP_CELL.w * 3 + PROP_GAP * 2)) / 2;
  const count = PROP_AT.filter((at) => frame >= at - from).length;
  return (
    <AbsoluteFill style={{ background: `radial-gradient(circle at 50% 55%, #1a1622, ${COLOR.ink} 70%)`, overflow: "hidden" }}>
      <div style={{ position: "absolute", left: x0, top: 170, fontFamily: FONT.hud, fontSize: 44, color: COLOR.flame, letterSpacing: 4 }}>
        PROPS {count} / {PROPS.length}
      </div>
      {PROPS.map((name, i) => {
        const t = frame - (PROP_AT[i] - from);
        if (t < 0) return null;
        const a = arrive(t / 20, 30);
        const col = i % 3;
        const row = Math.floor(i / 3);
        return (
          <div
            key={name}
            style={{
              position: "absolute",
              left: x0 + col * (PROP_CELL.w + PROP_GAP),
              top: 250 + row * (PROP_CELL.h + PROP_GAP) + a.y,
              width: PROP_CELL.w,
              height: PROP_CELL.h,
              opacity: a.opacity,
              borderRadius: 18,
              border: `1px solid ${COLOR.line}`,
              background: "rgba(11,17,25,0.7)",
            }}
          >
            <Img
              src={staticFile(`vibe/gen-${name}.webp`)}
              style={{ position: "absolute", left: 30, top: 20, width: PROP_CELL.w - 60, height: PROP_CELL.h - 80, objectFit: "contain" }}
            />
            <div style={{ position: "absolute", left: 20, bottom: 16, fontFamily: FONT.mono, fontSize: 20, color: COLOR.dim }}>
              {name}.png <span style={{ color: COLOR.green }}>✓</span>
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- backdrops

export function BackdropsScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const from = bars(SECTION.backgrounds);
  const [skyAt, farAt, midAt, vinesAt] = LAYER_AT.map((f) => f - from);
  const push = 1 + easeInOut((frame - 90) / 80) * 0.05;
  const layer = (at: number, dir: 1 | -1): { y: number; o: number } => {
    const t = easeOut((frame - at) / 24);
    return { y: (1 - t) * 90 * dir, o: t };
  };
  const far = layer(farAt, 1);
  const mid = layer(midAt, 1);
  const vines = layer(vinesAt, -1);
  const chips: Array<[number, string]> = [
    [skyAt + 22, "SKY.JPG ✓"],
    [farAt, "FAR.PNG ✓"],
    [midAt, "MID.PNG ✓"],
    [vinesAt, "VINES.PNG ✓"],
  ];
  return (
    <AbsoluteFill style={{ background: COLOR.ink, overflow: "hidden" }}>
      <AbsoluteFill style={{ transform: `scale(${push})` }}>
        <GenImage src="vibe/gen-sky.jpg" width={WIDTH} height={HEIGHT} at={skyAt} steps={5} stepFrames={6} />
        {frame >= farAt ? (
          <Img src={staticFile("vibe/gen-far.webp")} style={{ position: "absolute", left: -40, top: HEIGHT - 600 + far.y, width: WIDTH + 80, height: 816 * ((WIDTH + 80) / 1920), opacity: far.o }} />
        ) : null}
        {frame >= midAt ? (
          <Img src={staticFile("vibe/gen-mid.webp")} style={{ position: "absolute", left: -80, top: HEIGHT - 560 + mid.y, width: WIDTH + 160, height: 816 * ((WIDTH + 160) / 1920), opacity: mid.o }} />
        ) : null}
        {frame >= vinesAt ? (
          <Img src={staticFile("vibe/gen-vines.webp")} style={{ position: "absolute", left: -60, top: -120 + vines.y, width: WIDTH + 120, height: 816 * ((WIDTH + 120) / 1920), opacity: vines.o }} />
        ) : null}
      </AbsoluteFill>
      <Terminal
        x={360}
        y={200}
        width={1200}
        prompt="backdrop: vast underground cavern temple, ember haze, teal darkness, split into parallax layers"
        typeFrom={1}
        typeFrames={14}
        exit={skyAt - 4}
        lines={[
          { at: 16, text: "nodetool.media.generateImage ×4", kind: "tool", progress: 18 },
          { at: 19, text: "nano banana pro · 2k · 16:9  +  gpt-image-2.5 flare · alpha", kind: "dim" },
        ]}
      />
      <div style={{ position: "absolute", left: 56, top: 200, display: "flex", flexDirection: "column", gap: 12 }}>
        {chips.map(([at, text]) =>
          frame >= at ? (
            <div key={text} style={{ opacity: easeOut((frame - at) / 14) }}>
              <Chip text={text} color={COLOR.teal} />
            </div>
          ) : null,
        )}
      </div>
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- music

export function MusicScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const from = bars(SECTION.music);
  const start = MUSIC_AT - from;
  const t = frame - start;
  // The spectrum was sampled at the real frame rate, so index it in real frames.
  const row = t >= 0 ? bands[Math.min(bands.length - 1, Math.floor(t * SLOW))] : undefined;
  const ringIn = easeOut(t / 30);
  const spin = frame * 0.12;
  const level = row ? row.reduce((a, b) => a + b, 0) / row.length : 0;
  return (
    <AbsoluteFill style={{ background: COLOR.ink, overflow: "hidden" }}>
      <AbsoluteFill style={{ opacity: 0.35, filter: "blur(18px)", transform: `scale(${1.1 + frame * 0.0002})` }}>
        <Img src={staticFile("vibe/g-sky.jpg")} style={{ width: WIDTH, height: HEIGHT, objectFit: "cover" }} />
      </AbsoluteFill>
      <AbsoluteFill style={{ background: `radial-gradient(circle at 50% 52%, rgba(167,139,250,${0.12 + level * 0.25}), transparent 55%)` }} />
      <Terminal
        x={360}
        y={200}
        width={1200}
        prompt="looping soundtrack, drowned temple"
        typeFrom={1}
        typeFrames={18}
        exit={start + 8}
        lines={[
          { at: 20, text: "generate music", kind: "tool", progress: start - 22 },
        ]}
      />
      {row ? (
        <AbsoluteFill style={{ opacity: ringIn, transform: `scale(${0.92 + 0.08 * ringIn})` }}>
          <svg width={WIDTH} height={HEIGHT}>
            <g transform={`translate(${WIDTH / 2} ${HEIGHT / 2 + 20}) rotate(${spin})`}>
              {Array.from({ length: row.length * 2 }, (_, i) => {
                const v = row[i < row.length ? i : row.length * 2 - 1 - i];
                const a = (i / (row.length * 2)) * Math.PI * 2;
                const r0 = 230;
                const r1 = r0 + 20 + v * 180;
                const color = i % 2 ? COLOR.violet : COLOR.flame;
                return (
                  <line
                    key={i}
                    x1={Math.cos(a) * r0}
                    y1={Math.sin(a) * r0}
                    x2={Math.cos(a) * r1}
                    y2={Math.sin(a) * r1}
                    stroke={color}
                    strokeWidth={9}
                    strokeLinecap="round"
                    opacity={0.55 + v * 0.45}
                  />
                );
              })}
            </g>
          </svg>
          <div
            style={{
              position: "absolute",
              left: WIDTH / 2 - 190,
              top: HEIGHT / 2 + 20 - 190,
              width: 380,
              height: 380,
              borderRadius: 190,
              background: "radial-gradient(circle at 45% 40%, #2a1f3f, #0b0712 70%)",
              border: `3px solid rgba(167,139,250,0.5)`,
              boxShadow: `0 0 ${60 + level * 50}px rgba(167,139,250,0.45)`,
              overflow: "hidden",
            }}
          >
            <Sprite
              src="vibe/g-hero.webp"
              frame={Math.floor(frame / 22) % 2}
              frames={8}
              size={260}
              style={{ left: 60, top: 40 + Math.sin(frame / 24) * 8 }}
            />
          </div>
        </AbsoluteFill>
      ) : null}
      {row ? (
        <>
          <div style={{ position: "absolute", top: 200, width: "100%", textAlign: "center", opacity: easeOut(t / 20) }}>
            <Chip text="♪  KINDLE-THEME.MP3 · 30 S LOOP · NOW PLAYING" color={COLOR.violet} style={{ fontSize: 28 }} />
          </div>
          <div style={{ position: "absolute", left: 420, right: 420, bottom: 150, height: 70, display: "flex", alignItems: "flex-end", gap: 4 }}>
            {row.map((v, i) => (
              <div key={i} style={{ flex: 1, height: `${10 + v * 90}%`, background: i % 2 ? COLOR.violet : COLOR.flame, opacity: 0.8 }} />
            ))}
          </div>
        </>
      ) : null}
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- sfx

export function SfxScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const from = bars(SECTION.sfx);
  const tileW = 400;
  const tileH = 240;
  const gap = 34;
  const x0 = (WIDTH - (tileW * 4 + gap * 3)) / 2;
  return (
    <AbsoluteFill style={{ background: COLOR.ink, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          left: -WIDTH,
          top: HEIGHT * 0.45,
          width: WIDTH * 3,
          height: HEIGHT * 1.6,
          transform: "perspective(900px) rotateX(72deg)",
          transformOrigin: "50% 0",
          backgroundImage: `linear-gradient(${COLOR.teal}55 2px, transparent 2px), linear-gradient(90deg, ${COLOR.teal}55 2px, transparent 2px)`,
          backgroundSize: "120px 120px",
          backgroundPositionY: frame * 2,
          opacity: 0.35,
        }}
      />
      <div style={{ position: "absolute", top: 190, width: "100%", textAlign: "center" }}>
        <Chip text="SFX ×8 · ONE PROMPT" color={COLOR.teal} style={{ fontSize: 28 }} />
      </div>
      {SFX.map((name, i) => {
        const at = SFX_AT[i] - from;
        const t = frame - at;
        const col = i % 4;
        const row = Math.floor(i / 4);
        const on = t >= 0;
        const hot = clamp01(1 - t / 30);
        const show = on ? easeOut(t / 12) : 0;
        return (
          <div
            key={name}
            style={{
              position: "absolute",
              left: x0 + col * (tileW + gap),
              top: 320 + row * (tileH + gap),
              width: tileW,
              height: tileH,
              borderRadius: 16,
              background: `rgba(255,138,42,${0.04 + hot * 0.14})`,
              border: `2px solid ${on ? (hot > 0.1 ? COLOR.flame : COLOR.teal) : COLOR.line}`,
              opacity: 0.35 + 0.65 * show,
              padding: 22,
              boxSizing: "border-box",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", gap: 5, alignItems: "center", height: 90 }}>
              {Array.from({ length: 30 }, (_, k) => {
                const env = Math.exp(-k / (6 + (i % 3) * 5));
                const h = on ? (0.15 + random(`${name}${k}`) * 0.85) * env * (0.6 + hot * 0.4) * show : 0.05;
                return <div key={k} style={{ flex: 1, height: `${Math.max(6, h * 100)}%`, background: COLOR.teal, borderRadius: 3 }} />;
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <div style={{ fontFamily: FONT.hud, fontSize: 64, color: COLOR.text, letterSpacing: 3 }}>{name.toUpperCase()}</div>
              <div style={{ fontFamily: FONT.mono, fontSize: 22, color: COLOR.green }}>{on ? "✓ .wav" : ""}</div>
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- level: build + run

const RUN_FROM = 120;
const TOP_SPEED = 11;
const RAMP = 90;

function camAt(l: number): number {
  if (l <= RUN_FROM) return 0;
  if (l <= RUN_FROM + RAMP) return (TOP_SPEED * (l - RUN_FROM) ** 2) / (2 * RAMP);
  return (TOP_SPEED * RAMP) / 2 + TOP_SPEED * (l - RUN_FROM - RAMP);
}

/** Jumps take off on the snare (beats 2 and 4) once the hero is at speed. */
const JUMP_LEN = 30;
const JUMP_H = 250;
const JUMPS = Array.from({ length: 20 }, (_, i) => 20 + i * 40).filter((l) => l >= 180 && l < 400);

function jumpAt(l: number): { lift: number; rising: boolean } {
  for (const t of JUMPS) {
    const p = l - t;
    if (p >= 0 && p < JUMP_LEN) {
      const x = p / JUMP_LEN;
      return { lift: 4 * JUMP_H * x * (1 - x), rising: x < 0.5 };
    }
  }
  return { lift: 0, rising: false };
}

const EMBERS = JUMPS.map((t) => ({
  x: camAt(t + JUMP_LEN / 2) + HERO_SCREEN_X,
  y: GROUND_Y - 85 - JUMP_H,
  takenAt: t + JUMP_LEN / 2,
}));

/** Obstacles sit under each jump apex, so every jump clears something. */
const LEVEL_PROPS: Prop[] = [
  { kind: "brazier", x: 1250 },
  { kind: "lift", x: 1900, y: GROUND_Y - 330 },
  { kind: "mushroom", x: 2500 },
  ...JUMPS.map((t, i): Prop => {
    const kinds: Array<Prop["kind"]> = ["crawler", "thorns", "crawler", "brazier", "thorns"];
    const kind = kinds[i % kinds.length];
    const x = camAt(t + JUMP_LEN / 2) + HERO_SCREEN_X - (kind === "crawler" ? 115 : kind === "thorns" ? 130 : 75);
    return { kind, x };
  }),
  { kind: "lift", x: 4800, y: GROUND_Y - 360 },
  { kind: "beacon", x: camAt(400) + HERO_SCREEN_X + 380 },
];

export function LevelScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const camX = camAt(frame);
  const { lift, rising } = jumpAt(frame);
  const embersTaken = EMBERS.filter((e) => frame >= e.takenAt).length;
  const beaconX = LEVEL_PROPS[LEVEL_PROPS.length - 1].x;
  const beacon = clamp01((camX + HERO_SCREEN_X + 600 - beaconX) / 400);
  return (
    <AbsoluteFill>
      <GameScene
        camX={camX}
        build={frame}
        heroLift={lift}
        heroRising={rising}
        heroRunning={frame >= RUN_FROM}
        embers={EMBERS}
        litBefore={camX + HERO_SCREEN_X}
        props={LEVEL_PROPS}
        beacon={beacon}
      />
      {frame >= 150 ? <GameHud embers={embersTaken} style={{ opacity: easeOut((frame - 150) / 24) }} /> : null}
      <Terminal
        x={60}
        y={200}
        width={860}
        fontSize={24}
        prompt="make it playable."
        typeFrom={1}
        typeFrames={10}
        exit={108}
        lines={[
          { at: 12, text: "build game", kind: "tool", progress: 70 },
          { at: 86, text: "playable", kind: "ok" },
        ]}
      />
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- real capture

export function CaptureScene(): React.JSX.Element {
  const frame = useDesignFrame();
  const zoom = 1.02 + (frame / (2 * BAR)) * 0.05;
  const title = arrive((frame - 20) / 30);
  const chip = easeOut((frame - 40) / 30);
  return (
    <AbsoluteFill style={{ background: COLOR.ink }}>
      <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
        <Img src={staticFile("vibe/capture.jpg")} style={{ width: WIDTH, height: HEIGHT, objectFit: "cover" }} />
      </AbsoluteFill>
      <AbsoluteFill style={{ background: "linear-gradient(180deg, transparent 55%, rgba(5,7,12,0.75))" }} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 140, textAlign: "center" }}>
        <div
          style={{
            fontFamily: FONT.display,
            fontWeight: 600,
            fontSize: 84,
            letterSpacing: -1,
            color: COLOR.text,
            opacity: title.opacity,
            transform: `translateY(${title.y}px)`,
          }}
        >
          The real build
        </div>
        <Chip text="KINDLE · NODETOOL GAME ENGINE · PLAYS IN THE BROWSER" color={COLOR.flame} style={{ marginTop: 16, opacity: chip }} />
      </div>
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- end card

export function EndCard(): React.JSX.Element {
  const frame = useDesignFrame();
  const l1 = arrive((frame - 6) / 30);
  const l2 = arrive((frame - 30) / 30);
  const cmd = easeOut((frame - 64) / 24);
  const mark = easeOut((frame - 96) / 24);
  const out = clamp01((frame - (3 * BAR - 24)) / 24);
  return (
    <AbsoluteFill style={{ background: COLOR.ink, overflow: "hidden" }}>
      <AbsoluteFill style={{ opacity: 0.28, filter: "blur(6px)", transform: `scale(${1.15 - frame * 0.0006})` }}>
        <Img src={staticFile("vibe/g-sky.jpg")} style={{ width: WIDTH, height: HEIGHT, objectFit: "cover" }} />
      </AbsoluteFill>
      {Array.from({ length: 40 }, (_, i) => {
        const x = random(`ex${i}`) * WIDTH;
        const speed = 0.5 + random(`ev${i}`) * 1;
        const y = HEIGHT + 40 - ((frame * speed + random(`ey${i}`) * HEIGHT) % (HEIGHT + 80));
        const sz = 4 + random(`es${i}`) * 8;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: x + Math.sin((frame + i * 20) / 40) * 20,
              top: y,
              width: sz,
              height: sz,
              borderRadius: sz,
              background: COLOR.flame,
              boxShadow: `0 0 ${sz * 3}px ${COLOR.ember}`,
              opacity: 0.5,
            }}
          />
        );
      })}
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", flexDirection: "column" }}>
        <div style={{ fontFamily: FONT.display, fontWeight: 800, fontSize: 96, letterSpacing: -2, color: COLOR.text, transform: `translateY(${l1.y}px)`, opacity: l1.opacity }}>
          Your agent writes the game.
        </div>
        <div style={{ fontFamily: FONT.display, fontWeight: 800, fontSize: 96, letterSpacing: -2, color: COLOR.flame, transform: `translateY(${l2.y}px)`, opacity: l2.opacity, marginTop: 6 }}>
          NodeTool makes the assets.
        </div>
        <div
          style={{
            marginTop: 70,
            fontFamily: FONT.mono,
            fontSize: 34,
            color: COLOR.text,
            background: "rgba(8,12,18,0.9)",
            border: `1px solid ${COLOR.line}`,
            borderRadius: 16,
            padding: "22px 34px",
            opacity: cmd,
            transform: `translateY(${(1 - cmd) * 40}px)`,
          }}
        >
          <span style={{ color: COLOR.dim }}>$ </span>npx -y --package=@nodetool-ai/cli nodetool mcp install
        </div>
        <div style={{ marginTop: 60, display: "flex", alignItems: "baseline", gap: 26, opacity: mark, transform: `translateY(${(1 - mark) * 30}px)` }}>
          <div style={{ fontFamily: FONT.display, fontWeight: 800, fontSize: 64, letterSpacing: 1, color: COLOR.text }}>nodetool</div>
          <div style={{ fontFamily: FONT.mono, fontSize: 28, color: COLOR.dim }}>nodetool.ai/developers</div>
        </div>
      </AbsoluteFill>
      <AbsoluteFill style={{ background: "#000", opacity: out }} />
    </AbsoluteFill>
  );
}
