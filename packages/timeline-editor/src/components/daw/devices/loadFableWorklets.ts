/**
 * Adds FableSynth processors to a context once. The instrument processors
 * build their FX from classes `ott` and `lab` define on the worklet global
 * scope, and their timeline automation from the class `pauto` defines, so
 * callers list those first and the modules are added in order.
 */

import { addWorkletModules } from "./loadEffectWorklets.js";
import type { FableWorkletName } from "./fableWorkletUrls.js";

export async function loadFableWorklets(
  ctx: BaseAudioContext,
  names: readonly FableWorkletName[]
): Promise<void> {
  const { FABLE_WORKLET_URLS } = await import("./fableWorkletUrls.js");
  return addWorkletModules(ctx, names.map((name) => FABLE_WORKLET_URLS[name]));
}
