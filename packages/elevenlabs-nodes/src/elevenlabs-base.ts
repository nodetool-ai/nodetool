import type { EndpointCallResult, ProcessingContext } from "@nodetool-ai/runtime";
import {
  ELEVENLABS_DEFAULT_VOICE,
  ELEVENLABS_VOICE_ID_MAP,
  ELEVENLABS_VOICE_NAMES,
  isElevenLabsVoiceName,
  resolveElevenLabsVoiceId
} from "@nodetool-ai/runtime";

/** The PROVIDER_IDS value of the runtime ElevenLabs provider. */
export const ELEVENLABS_PROVIDER_ID = "elevenlabs";

type EndpointCall = Parameters<ProcessingContext["callProviderEndpoint"]>[0];

/**
 * Call an ElevenLabs REST endpoint through the runtime provider, inside the
 * generation seam. The provider holds the API key. See
 * `ElevenLabsProvider.callEndpoint` for the routes and their input shapes.
 */
export async function callElevenLabs(
  context: ProcessingContext | undefined,
  call: Omit<EndpointCall, "provider">
): Promise<EndpointCallResult> {
  if (!context) {
    throw new Error("ElevenLabs nodes need a processing context to run");
  }
  const request: EndpointCall = { ...call, provider: ELEVENLABS_PROVIDER_ID };
  // A node outside a graph run has no id. Record none rather than "".
  if (!request.nodeId) delete request.nodeId;
  return context.callProviderEndpoint(request);
}

/** Standard voice name → voice id. */
export const VOICE_ID_MAP = ELEVENLABS_VOICE_ID_MAP;

export const VOICE_NAMES = [...ELEVENLABS_VOICE_NAMES];

/** The standard voice used when none is chosen. */
export const DEFAULT_VOICE = ELEVENLABS_DEFAULT_VOICE;

/** The id of the standard voice used when none is chosen. */
export const DEFAULT_VOICE_ID = resolveElevenLabsVoiceId(DEFAULT_VOICE);

/**
 * The voice id for a standard voice name, or undefined when unknown. A retired
 * ElevenLabs Default voice name ("Aria") resolves to its replacement.
 */
export function resolveVoiceId(name: string): string | undefined {
  return isElevenLabsVoiceName(name) ? resolveElevenLabsVoiceId(name) : undefined;
}
