import React from "react";
import { AbsoluteFill } from "remotion";
import { clamp01 } from "./fx";
import { ASSET_EVENTS, assetsAt } from "./timeline";
import { COLOR, FONT, SECTION, bars, useDesignFrame } from "./theme";

const STAGES = [
  { at: SECTION.sprites, label: "SPRITES" },
  { at: SECTION.backgrounds, label: "BACKDROPS" },
  { at: SECTION.music, label: "MUSIC" },
  { at: SECTION.sfx, label: "SFX" },
  { at: SECTION.build, label: "BUILD" },
  { at: SECTION.capture, label: "PLAY" },
];

const hudText: React.CSSProperties = {
  fontFamily: FONT.hud,
  color: COLOR.text,
  letterSpacing: 2,
  lineHeight: 1,
};

/** A quiet overlay: the asset count and where the session is. */
export function Hud(): React.JSX.Element | null {
  const frame = useDesignFrame();
  const from = bars(SECTION.sprites);
  const to = bars(SECTION.endCard);
  if (frame < from || frame >= to) return null;
  const opacity = clamp01((frame - from) / 30) * (1 - clamp01((frame - (to - 24)) / 24));
  const assets = assetsAt(frame);
  const lastAsset = [...ASSET_EVENTS].reverse().find((f) => f <= frame) ?? -99;
  const fresh = clamp01(1 - (frame - lastAsset) / 30);
  const overCapture = frame >= bars(SECTION.capture);
  const progress = clamp01((frame - from) / (to - from));

  return (
    <AbsoluteFill style={{ pointerEvents: "none", opacity }}>
      {/* Top right: asset counter. Hidden over the real capture, which has its own HUD. */}
      <div style={{ position: "absolute", right: 56, top: 44, textAlign: "right", opacity: overCapture ? 0 : 1 }}>
        <div style={{ ...hudText, fontSize: 26, color: COLOR.dim }}>ASSETS GENERATED</div>
        <div style={{ ...hudText, fontSize: 60, marginTop: 6, color: fresh > 0.5 ? COLOR.flame : COLOR.text }}>
          {String(assets).padStart(2, "0")}
        </div>
      </div>

      {/* Bottom center: session stages */}
      <div style={{ position: "absolute", left: 520, right: 520, bottom: 62 }}>
        <div style={{ position: "relative", height: 3, background: "rgba(255,255,255,0.12)" }}>
          <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${progress * 100}%`, background: COLOR.ember, opacity: 0.8 }} />
          {STAGES.map((s) => {
            const x = (bars(s.at) - from) / (to - from);
            const passed = frame >= bars(s.at);
            return (
              <div key={s.label} style={{ position: "absolute", left: `${x * 100}%`, top: 12 }}>
                <div
                  style={{
                    ...hudText,
                    fontSize: 18,
                    color: passed ? COLOR.text : COLOR.dim,
                    transform: "translateX(-50%)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {s.label}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
}
