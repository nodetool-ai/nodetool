/**
 * Which clips sound, shared by the three mixers: the live preview, the browser
 * export and the server `RenderTimeline` node. A rule kept in only one of them
 * is a soundtrack the others render differently.
 */

import type { TimelineClip, TimelineTrack } from "./types.js";

/**
 * The asset a clip draws and plays in its current status. A failed or draft
 * regeneration keeps the previous `currentAssetId` on the clip, and that asset
 * is neither drawn nor heard.
 */
export function effectiveAssetId(
  clip: Pick<TimelineClip, "currentAssetId"> & { status?: TimelineClip["status"] }
): string | undefined {
  switch (clip.status) {
    case "generated":
    case "stale":
    case "locked":
    case "generating":
      return clip.currentAssetId;
    default:
      return undefined;
  }
}

/** Audio and midi tracks form the solo group; picture tracks cannot be soloed. */
export function soundTrackSoloed(tracks: readonly TimelineTrack[]): boolean {
  return tracks.some(
    (track) => (track.type === "audio" || track.type === "midi") && track.solo
  );
}

/**
 * linkIds of audio-track clips that are the linked audio of a video clip.
 */
export function extractedAudioLinkIds(
  clips: readonly TimelineClip[],
  tracks: readonly TimelineTrack[]
): Set<string> {
  const audioTrackIds = new Set(
    tracks.filter((track) => track.type === "audio").map((track) => track.id)
  );
  const ids = new Set<string>();
  for (const clip of clips) {
    if (
      audioTrackIds.has(clip.trackId) &&
      clip.mediaType === "audio" &&
      typeof clip.linkId === "string" &&
      clip.linkId.length > 0
    ) {
      ids.add(clip.linkId);
    }
  }
  return ids;
}

/**
 * Video tracks never play audio directly (Premiere/Resolve model): sound comes
 * exclusively from audio and MIDI tracks. Deleting, disabling, or muting a
 * linked audio clip permanently silences that clip without resurfacing audio
 * from the video file.
 */
export function videoClipsWithOwnAudio(
  _clips: readonly TimelineClip[],
  _tracks: readonly TimelineTrack[]
): TimelineClip[] {
  return [];
}
