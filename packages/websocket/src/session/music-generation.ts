/**
 * The music mode path of `generate_media` on the full server's Drizzle store
 * port. The code lives in `@nodetool-ai/generation-services`.
 */
import {
  runMusicGeneration as runPortMusicGeneration,
  type MusicGenerationRequestContext as PortMusicGenerationRequestContext,
  type MusicGenerationResult
} from "@nodetool-ai/generation-services";

import { serverModelInterfaces } from "./model-interfaces.js";

export {
  decodeMusicPcm,
  type MusicGenerationResult,
  type MusicJobStatus
} from "@nodetool-ai/generation-services";

/** A music request. The store defaults to the server's. */
export type MusicGenerationRequestContext = Omit<
  PortMusicGenerationRequestContext,
  "store"
> &
  Partial<Pick<PortMusicGenerationRequestContext, "store">>;

/** Run one music mode request end to end. */
export function runMusicGeneration(
  context: MusicGenerationRequestContext
): Promise<MusicGenerationResult> {
  return runPortMusicGeneration({
    ...context,
    store: context.store ?? serverModelInterfaces()
  });
}
