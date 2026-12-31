export {
  AUDIO_EDIT_OPS,
  type AudioEditOp
} from "@nodetool-ai/protocol/api-schemas/asset-editor-tool-contracts.js";
import type {
  AudioEditOp,
  AudioToolRange
} from "@nodetool-ai/protocol/api-schemas/asset-editor-tool-contracts.js";

/** A region of the audio, in seconds. */
export type AudioRange = AudioToolRange;

/** What the agent reads from an open audio editor before it edits. */
export interface AudioSnapshot {
  assetId: string;
  name: string;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  /** The draft differs from the saved asset. */
  dirty: boolean;
  /** The region the user has selected on the waveform, if any. */
  selection: AudioRange | null;
  /**
   * Peak level (0–1, across channels) of consecutive windows of
   * `peakWindowSeconds`, so the agent can find silence and loud passages.
   */
  peaks: number[];
  peakWindowSeconds: number;
}

/** Operations an open audio editor exposes to the agent. */
export interface AudioAgentHandler {
  getSnapshot: () => AudioSnapshot;
  /**
   * Apply one toolbar edit. `range` omitted means the whole sample; `gainDb`
   * is required for `gain`.
   */
  edit: (op: AudioEditOp, range?: AudioRange, gainDb?: number) => AudioSnapshot;
  applyEffect: (
    effectId: string,
    params: Record<string, number>,
    range?: AudioRange
  ) => Promise<AudioSnapshot>;
  /**
   * Step back over the agent's last edit or effect. Throws when none is left,
   * or when the user changed the audio after it.
   */
  undo: () => AudioSnapshot;
  /** Write the draft back to the asset as WAV. */
  save: () => Promise<AudioSnapshot>;
}
