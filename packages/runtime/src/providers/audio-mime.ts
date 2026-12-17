/**
 * Detect an audio container from its leading magic bytes.
 *
 * Used by providers that return an audio file (mp3/wav/…) without a reliable
 * Content-Type — e.g. FAL/KIE result URLs and ElevenLabs responses.
 */

/** Identify an audio container; `null` when nothing matches. */
export function sniffAudioMimeOrNull(bytes: Uint8Array): string | null {
  // RIFF is a generic container (WAVE, WEBP, AVI, …). Only "RIFF....WAVE" is
  // audio — claiming every RIFF is a WAV mislabels a WebP image as audio/wav.
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "audio/wav";
  }
  // "OggS"
  if (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return "audio/ogg";
  }
  // "fLaC"
  if (
    bytes[0] === 0x66 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x61 &&
    bytes[3] === 0x43
  ) {
    return "audio/flac";
  }
  // ID3-tagged MP3 ("ID3") or a raw MPEG frame sync (0xFFEx).
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    return "audio/mpeg";
  }
  return null;
}

/**
 * As {@link sniffAudioMimeOrNull}, plus an ISO BMFF file (an `ftyp` box) as
 * `audio/mp4`: the container a speech-to-text upload takes as m4a. Elsewhere
 * that container mostly holds video, so only a transcription upload reads it
 * as audio.
 */
export function sniffSpeechAudioMimeOrNull(bytes: Uint8Array): string | null {
  const audio = sniffAudioMimeOrNull(bytes);
  if (audio) return audio;
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return "audio/mp4";
  }
  return null;
}

/** As {@link sniffAudioMimeOrNull}, defaulting to the common TTS encoding. */
export function sniffAudioMime(bytes: Uint8Array): string {
  return sniffAudioMimeOrNull(bytes) ?? "audio/mpeg";
}
