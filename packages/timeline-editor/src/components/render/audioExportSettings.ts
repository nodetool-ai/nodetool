/**
 * The audio export choices, apart from the encoder so the export dialog can
 * list them without loading the mixdown.
 */

export type AudioFileFormat = "wav" | "mp3";

/**
 * WAV sample formats, as native's export offers them: 16 and 24-bit integer
 * PCM, and 32-bit IEEE float.
 */
export type WavBitDepth = 16 | 24 | 32;

/** Sample rates each audio format offers, in Hz, matching native's export. */
export const AUDIO_SAMPLE_RATES: Record<AudioFileFormat, readonly number[]> = {
  wav: [44_100, 48_000, 88_200, 96_000, 192_000],
  mp3: [44_100, 48_000]
};
