/**
 * The full server's binding of the generation run in
 * `@nodetool-ai/generation-services`: the Drizzle store port, the fal
 * webhook on `NODETOOL_PUBLIC_URL`, and the callback token encrypted with
 * the master key. The chat turn and the `generate_media` command open their
 * runs here.
 */
import {
  createGenerationRun as createPortGenerationRun,
  type GenerationRun,
  type GenerationRunOptions as PortGenerationRunOptions
} from "@nodetool-ai/generation-services";
import { encryptFernet, getMasterKey } from "@nodetool-ai/security";

import { serverModelInterfaces } from "./model-interfaces.js";

export {
  compileMediaPresets,
  generateMusicBytes,
  generateSpeechBytes,
  generationTitle,
  mediaPresetSettings,
  pcmToWav,
  type GeneratedAudioBytes,
  type GenerationRun,
  type SpeechRequest
} from "@nodetool-ai/generation-services";

/** A run's options. The store, the webhook and the durable flag default to the server's. */
export type GenerationRunOptions = Omit<
  PortGenerationRunOptions,
  "store" | "callbacks" | "durable"
> &
  Partial<Pick<PortGenerationRunOptions, "store" | "callbacks" | "durable">>;

/**
 * The fal webhook options of the full server. A server with no public HTTPS
 * address in `NODETOOL_PUBLIC_URL` builds no webhook, and recovery uses the
 * lease and the poll.
 */
export function serverGenerationCallbacks(): NonNullable<
  PortGenerationRunOptions["callbacks"]
> {
  return {
    publicUrl: process.env["NODETOOL_PUBLIC_URL"]?.trim() || null,
    encryptCallbackToken: (token, userId) =>
      encryptFernet(getMasterKey(), userId, token)
  };
}

/** Whether a fal call runs the durable lifecycle. An operator can turn it off. */
export function serverDurableGenerations(): boolean {
  return process.env["NODETOOL_DISABLE_DURABLE_GENERATIONS"] !== "1";
}

export function createGenerationRun(options: GenerationRunOptions): GenerationRun {
  return createPortGenerationRun({
    ...options,
    store: options.store ?? serverModelInterfaces(),
    callbacks: options.callbacks ?? serverGenerationCallbacks(),
    durable: options.durable ?? serverDurableGenerations()
  });
}
