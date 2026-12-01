import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { NodeClass } from "@nodetool-ai/node-sdk";
import { DEFAULT_VOICE, resolveVoiceId, VOICE_NAMES } from "../elevenlabs-base.js";

/** Output handles StandardVoiceNode.process() emits. */
type StandardVoiceNodeOutputs = {
  voice_id: string;
};

export class StandardVoiceNode extends BaseNode {
  static readonly nodeType = "elevenlabs.StandardVoice";
  static readonly body = "small";
  static readonly title = "Standard Voice";
  static readonly description =
    "Select a standard ElevenLabs voice and output its voice ID.\n" +
    "audio, tts, speech, voice, voice-id, elevenlabs\n\n" +
    "Use cases:\n" +
    "- Pick a built-in ElevenLabs voice by name\n" +
    "- Feed a voice ID into text-to-speech nodes\n" +
    "- Reuse the same voice across a workflow";
  static readonly metadataOutputTypes = { voice_id: "str" };
  static readonly inlineFields: string[] = ["voice"];
  static readonly inputFields: string[] = [];

  @prop({
    type: "enum",
    default: DEFAULT_VOICE,
    title: "Voice",
    description: "Standard ElevenLabs voice to use.",
    values: VOICE_NAMES
  })
  declare voice: any;

  async process(): Promise<StandardVoiceNodeOutputs> {
    const voice = String(this.voice ?? DEFAULT_VOICE);
    const voiceId = resolveVoiceId(voice);
    if (!voiceId) throw new Error(`Unknown voice: ${voice}`);

    return { voice_id: voiceId };
  }
}

export const STANDARD_VOICE_NODES: readonly NodeClass[] = [StandardVoiceNode];
