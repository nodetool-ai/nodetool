/**
 * Track / clip visual language
 *
 * Single source of truth for the track-type accents used by TrackHeader,
 * TrackLane, Clip and the index chip (V1/A1/T1/O1). Keeping this in one
 * file means the header dot, the chip prefix, and the clip tint can't drift
 * out of sync.
 */
import type { TimelineTrack, TimelineClip } from "@nodetool-ai/timeline";

import { VideocamOutlinedIcon, AudiotrackOutlinedIcon, LayersOutlinedIcon, SubtitlesOutlinedIcon, PianoOutlinedIcon, QueueMusicOutlinedIcon, type IconComponent as SvgIconComponent } from "@nodetool-ai/ui/icons";

export type TrackTypeKey = TimelineTrack["type"];
type ClipMediaKey = TimelineClip["mediaType"];

interface TrackTypeMeta {
  /** Single-letter prefix used in the index chip: V1, A1, T1, O1. */
  prefix: string;
  /** Long-form label for tooltips and aria. */
  label: string;
  Icon: SvgIconComponent;
}

const TRACK_TYPES = {
  video: { prefix: "V", label: "Video", Icon: VideocamOutlinedIcon },
  audio: { prefix: "A", label: "Audio", Icon: AudiotrackOutlinedIcon },
  overlay: { prefix: "O", label: "Overlay", Icon: LayersOutlinedIcon },
  subtitle: { prefix: "T", label: "Text", Icon: SubtitlesOutlinedIcon },
  midi: { prefix: "M", label: "MIDI", Icon: PianoOutlinedIcon },
  chord: { prefix: "C", label: "Chords", Icon: QueueMusicOutlinedIcon }
} satisfies Record<TrackTypeKey, TrackTypeMeta>;

export function trackTypeMeta(type: TrackTypeKey): TrackTypeMeta {
  return TRACK_TYPES[type] ?? TRACK_TYPES.video;
}

/** The dot/border/text accent for a track row. */
export function trackTypeAccent(type: TrackTypeKey): string;
export function trackTypeAccent(theme: unknown, type: TrackTypeKey): string;
export function trackTypeAccent(
  themeOrType: unknown,
  maybeType?: TrackTypeKey
): string {
  const type = (maybeType ?? themeOrType) as TrackTypeKey;
  switch (type) {
    case "video":
      return "var(--nt-color-info)"; // cyan — visible on dark canvas
    case "audio":
      return "var(--nt-color-success)"; // green — distinguishes waveform tracks
    case "overlay":
      return "var(--nt-color-secondary)"; // magenta — overlays read as "on top"
    case "subtitle":
      return "var(--nt-color-warning)"; // amber — type/captions
    case "midi":
      return "var(--nt-color-primary)"; // the synth lane reads apart from audio
    case "chord":
      return "var(--palette-warning-light, var(--nt-color-warning))"; // harmony, read with the midi lanes
    default:
      return "var(--nt-color-info)";
  }
}


/** Subtle border tint for an unselected clip; resolves over the lane. */
export function clipBorderTint(type: ClipMediaKey): string;
export function clipBorderTint(theme: unknown, type: ClipMediaKey): string;
export function clipBorderTint(
  themeOrType: unknown,
  maybeType?: ClipMediaKey
): string {
  const type = (maybeType ?? themeOrType) as ClipMediaKey;
  switch (type) {
    case "video":
    case "image":
      return "rgba(34, 211, 238, 0.35)";
    case "audio":
      return "rgba(80, 250, 123, 0.35)";
    case "overlay":
      return "rgba(232, 121, 249, 0.40)";
    case "midi":
      return "rgba(167, 139, 250, 0.40)";
    default:
      return "var(--nt-color-divider)";
  }
}

/**
 * Precompute a map from trackId → per-type index (1-based) in a single O(n) pass.
 */
export function buildTypedIndexMap(
  tracks: readonly TimelineTrack[]
): Map<string, number> {
  const result = new Map<string, number>();
  const counters: Partial<Record<TrackTypeKey, number>> = {};
  for (const t of tracks) {
    counters[t.type] = (counters[t.type] ?? 0) + 1;
    result.set(t.id, counters[t.type]!);
  }
  return result;
}
