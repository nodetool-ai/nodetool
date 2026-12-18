/**
 * Live audio feedback node (realtime design sections 5.3, 10.1, 11.3).
 *
 * `BlockDelay` breaks audio cycles by delaying a stream by one or more audio
 * quanta (128+ frames). Delay length is structural and participates in the
 * WP18 state key across plan swaps.
 */

import {
  BaseNode,
  prop,
  type LiveDspDescriptor,
  type NodeClass
} from "@nodetool-ai/node-sdk";
import type { Chunk } from "@nodetool-ai/protocol";
import { tagAsHybrid } from "@nodetool-ai/nodes-utils";
import { CHUNK_PROP_DEFAULT } from "../lib/cv.js";

export class BlockDelayNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.live.BlockDelay";
  static readonly title = "Block Delay";
  static readonly description =
    "Delays a live audio stream by one or more audio quanta (128+ frames) for feedback loops.\n    audio, live, dsp, feedback, delay";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly isStreamingInput = true;
  static readonly liveDescriptor: LiveDspDescriptor = {
    kind: "dsp",
    kernel: "block-delay",
    stateVersion: 1,
    inputs: ["chunk"],
    output: "chunk",
    params: [],
    delayFrames: { property: "delay_frames", default: 128 },
    delayedInputs: true
  };

  @prop({
    type: "chunk",
    default: CHUNK_PROP_DEFAULT,
    title: "Chunk",
    description: "Audio signal to delay by one or more quanta."
  })
  declare chunk: Chunk;

  @prop({
    type: "int",
    default: 128,
    title: "Delay Frames",
    description: "Structural delay length in audio frames (at least one 128-frame quantum).",
    min: 128,
    max: 480000
  })
  declare delay_frames: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }
}

export const LIVE_FEEDBACK_AUDIO_NODES: readonly NodeClass[] = tagAsHybrid([
  BlockDelayNode
]);
