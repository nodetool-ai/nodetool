import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { HEIGHT, WIDTH } from "./theme";

export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
export const easeOut = (x: number): number => 1 - (1 - clamp01(x)) ** 3;
export const easeIn = (x: number): number => clamp01(x) ** 3;
export const easeInOut = (x: number): number => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};
/** Gentle arrival: fades in and settles up from `rise` pixels below. */
export function arrive(t: number, rise = 24): { opacity: number; y: number } {
  const e = easeOut(t);
  return { opacity: e, y: (1 - e) * rise };
}

/** Film grain and vignette. The grain changes every fourth frame, not every frame. */
export function Grain(): React.JSX.Element {
  const frame = Math.floor(useCurrentFrame() / 4);
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <svg width={WIDTH} height={HEIGHT} style={{ position: "absolute", opacity: 0.05, mixBlendMode: "overlay" }}>
        <filter id="vgrain">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed={frame % 30} />
        </filter>
        <rect width="100%" height="100%" filter="url(#vgrain)" />
      </svg>
      <AbsoluteFill
        style={{
          background: "radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,0.55) 100%)",
        }}
      />
    </AbsoluteFill>
  );
}

/** Soft additive-looking glow from an alpha gradient, safe inside transformed parents. */
export function Glow({ size, color = "255,150,60", strength = 0.6, style }: { size: number; color?: string; strength?: number; style?: React.CSSProperties }): React.JSX.Element {
  return (
    <div
      style={{
        position: "absolute",
        width: size,
        height: size,
        borderRadius: "50%",
        background: `radial-gradient(circle, rgba(${color},${strength}) 0%, rgba(${color},${strength * 0.35}) 30%, rgba(${color},0) 68%)`,
        pointerEvents: "none",
        ...style,
      }}
    />
  );
}
