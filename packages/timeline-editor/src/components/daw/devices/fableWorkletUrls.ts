import { EFFECT_WORKLET_URLS } from "./effectWorkletUrls.js";
import wt1 from "../fablesynth/engine/wt1.worklet.js?url";
import bl1 from "../fablesynth/bass/engine/bl1.worklet.js?url";
import dr1 from "../fablesynth/drum/engine/dr1.worklet.js?url";

export const FABLE_WORKLET_URLS = { ...EFFECT_WORKLET_URLS, wt1, bl1, dr1 } as const;

export type FableWorkletName = keyof typeof FABLE_WORKLET_URLS;
