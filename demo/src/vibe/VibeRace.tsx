import React, { useEffect, useState } from "react";
import { AbsoluteFill, Audio, Sequence, continueRender, delayRender, interpolate, staticFile, useCurrentFrame } from "remotion";
import { useInterFont } from "../promo/fonts";
import { Grain, clamp01 } from "./fx";
import { Hud } from "./Hud";
import {
  BackdropsScene,
  CaptureScene,
  EndCard,
  LevelScene,
  LightsScene,
  MusicScene,
  PropsScene,
  SfxScene,
  SpritesScene,
} from "./scenes";
import { MUSIC_AT, SFX, SFX_AT } from "./timeline";
import { BAR, COLOR, FPS, MUSIC_OFFSET_S, SECTION, bars, real, useDesignFrame } from "./theme";

/** Registers the Kindle HUD face (Bebas Neue) as "VibeBebas". */
function useBebas(): void {
  const [handle] = useState(() => delayRender("vibe: load Bebas"));
  useEffect(() => {
    const face = new FontFace("VibeBebas", `url(${staticFile("vibe/bebas.ttf")})`);
    face
      .load()
      .then((f) => document.fonts.add(f))
      .catch(() => undefined)
      .then(() => continueRender(handle));
  }, [handle]);
}

const SCENES: Array<{ from: number; to: number; C: () => React.JSX.Element }> = [
  { from: SECTION.lights, to: SECTION.sprites, C: LightsScene },
  { from: SECTION.sprites, to: SECTION.props, C: SpritesScene },
  { from: SECTION.props, to: SECTION.backgrounds, C: PropsScene },
  { from: SECTION.backgrounds, to: SECTION.music, C: BackdropsScene },
  { from: SECTION.music, to: SECTION.sfx, C: MusicScene },
  { from: SECTION.sfx, to: SECTION.build, C: SfxScene },
  { from: SECTION.build, to: SECTION.capture, C: LevelScene },
  { from: SECTION.capture, to: SECTION.endCard, C: CaptureScene },
  { from: SECTION.endCard, to: SECTION.end, C: EndCard },
];

/** Design frames each scene fades in over the one before it. */
const CROSSFADE = 16;

function FadeIn({ children, skip }: { children: React.ReactNode; skip: boolean }): React.JSX.Element {
  const frame = useDesignFrame();
  return <AbsoluteFill style={{ opacity: skip ? 1 : clamp01(frame / CROSSFADE) }}>{children}</AbsoluteFill>;
}

function MusicBed({ len }: { len: number }): React.JSX.Element {
  const frame = useCurrentFrame();
  return (
    <Audio
      src={staticFile("vibe/kindle-music.mp3")}
      trimBefore={MUSIC_OFFSET_S * FPS}
      volume={() => interpolate(frame, [0, 30, len - 60, len], [0, 0.9, 0.9, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })}
    />
  );
}

export function VibeRace(): React.JSX.Element {
  useInterFont();
  useBebas();
  return (
    <AbsoluteFill style={{ background: COLOR.ink }}>
      {SCENES.map(({ from, to, C }, i) => {
        const last = i === SCENES.length - 1;
        return (
          <Sequence key={from} from={real(bars(from))} durationInFrames={real(bars(to) - bars(from) + (last ? 0 : CROSSFADE))}>
            <FadeIn skip={i === 0}>
              <C />
            </FadeIn>
          </Sequence>
        );
      })}

      <Hud />
      <Grain />

      <Audio src={staticFile("vibe/track.wav")} />
      <Sequence from={real(MUSIC_AT)} durationInFrames={real(bars(SECTION.sfx) - MUSIC_AT)}>
        <MusicBed len={real(bars(SECTION.sfx) - MUSIC_AT)} />
      </Sequence>
      {SFX.map((name, i) => (
        <Sequence key={name} from={real(SFX_AT[i])} durationInFrames={real(BAR)}>
          <Audio src={staticFile(`vibe/${name}.wav`)} volume={0.8} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
