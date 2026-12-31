import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { FABLE_EFFECT_KINDS } from "@nodetool-ai/timeline";

export interface FxDeviceViewProps {
  /** The track carrying the effect, or null for the master channel. */
  trackId: string | null;
  effectId: string;
}

type FxView = LazyExoticComponent<ComponentType<FxDeviceViewProps>>;

// Inline FX need only the effect panels. Keep instrument imports in deviceViews.
const fxViews = Object.freeze(Object.fromEntries(
  FABLE_EFFECT_KINDS.map((kind) => [
    `fable:${kind}`,
    lazy(async () => ({
      default: (await import("../fx/FableFxDeviceView.js")).FABLE_FX_VIEWS[kind]
    }))
  ] as const)
));

export function fxView(key: string): FxView | null {
  return Object.hasOwn(fxViews, key) ? fxViews[key] ?? null : null;
}
