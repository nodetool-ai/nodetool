import {
  encodeWav,
  type AudioSample
} from "@nodetool-ai/editor-kit/audioSample";
import type { MediaPort } from "@nodetool-ai/editor-kit/ports";
import type { AssetResponse } from "@nodetool-ai/protocol/api-schemas/assets.js";

/** Save an edited workspace sample under the original asset ID. */
export function saveAudioSample(
  media: MediaPort,
  assetId: string,
  sample: AudioSample,
  expectedUpdatedAt: string
): Promise<AssetResponse> {
  return media.replace(
    assetId,
    new Blob([encodeWav(sample)], { type: "audio/wav" }),
    { expectedUpdatedAt }
  );
}
