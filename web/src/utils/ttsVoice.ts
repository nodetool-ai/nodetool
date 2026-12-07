/**
 * The voice to keep when the TTS model changes. A voice the new model lists
 * stays. A typed voice id (one the old model did not list, such as a cloned
 * voice or a script cast entry's voice_id) stays too. Otherwise the new
 * model's first preset, or nothing.
 */
export function voiceForNewModel(
  current: string,
  currentPresets: readonly string[],
  nextPresets: readonly string[]
): string {
  if (current) {
    if (nextPresets.includes(current)) return current;
    if (!currentPresets.includes(current)) return current;
  }
  return nextPresets[0] ?? "";
}
