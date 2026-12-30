/**
 * useClipSourceDuration
 *
 * The real length of a clip's source media, used to cap trim-end: extending
 * a clip past its source has no sensible result (playback stops at
 * outPointMs and the thumbnails/waveform stretch).
 *
 * Audio comes from the server's waveform peaks (useAudioPeaks, cached per
 * URL), which carry the decoded length, so the cap reflects the actual audio
 * rather than asset metadata, which can be null. Video is probed through a
 * detached media element, cached in the view per URL so hundreds of clips
 * on one asset probe it once. A failed probe is not cached, so the next
 * mount tries again.
 *
 * Until the real length is known (probe pending or failed, no peaks), an
 * audio or video clip is capped at the furthest out-point seen on its asset:
 * the source is at least that long, and growing past it could run off the
 * end. The pointer trim, the inspector and the keyboard trims share this cap.
 * Image, text, shape and group clips have no source length and return
 * undefined.
 */

import { useEffect, useState } from "react";

import { useTimelineInstance } from "../../stores/TimelineInstance.js";
import type { SourceDurations } from "../../sourceDurations.js";
import { type TimelineClip } from "@nodetool-ai/timeline";
import { probeMediaDurationMs } from "../../probeMediaDuration.js";
import { useAssetUrl } from "./useAssetUrl.js";
import { useAudioPeaks } from "./useAudioPeaks.js";

function probeVideoDuration(
  url: string,
  { video: videoDurationCache, probing: videoProbesInFlight }: SourceDurations
): Promise<number | null> {
  const cached = videoDurationCache.get(url);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  const pending = videoProbesInFlight.get(url);
  if (pending) {
    return pending;
  }
  const probe = probeMediaDurationMs(url, "video").then((ms) => {
    // A failure (null) stays uncached so a later mount probes again.
    if (ms !== null) {
      videoDurationCache.set(url, ms);
    }
    videoProbesInFlight.delete(url);
    return ms;
  });
  videoProbesInFlight.set(url, probe);
  return probe;
}

function useVideoDuration(url: string | undefined, durations: SourceDurations): number | undefined {
  const [durationMs, setDurationMs] = useState<number | undefined>(() =>
    url ? (durations.video.get(url)) : undefined
  );

  useEffect(() => {
    if (!url) {
      setDurationMs(undefined);
      return;
    }
    let cancelled = false;
    void probeVideoDuration(url, durations).then((ms) => {
      if (!cancelled) {
        setDurationMs(ms ?? undefined);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [url, durations]);

  return durationMs;
}

export function useClipSourceDuration(
  clip: TimelineClip | undefined
): number | undefined {
  const { sourceDurations } = useTimelineInstance();
  const mediaType = clip?.mediaType;
  const hasSource = mediaType === "audio" || mediaType === "video";
  const url = useAssetUrl(hasSource ? clip?.currentAssetId : undefined);

  const { durationMs: audioMs } = useAudioPeaks(
    mediaType === "audio" ? clip?.currentAssetId : undefined,
    mediaType === "audio" ? url : undefined
  );
  const videoMs = useVideoDuration(mediaType === "video" ? url : undefined, sourceDurations);

  const resolved =
    mediaType === "audio"
      ? audioMs
      : mediaType === "video"
        ? videoMs
        : undefined;
  const assetId = clip?.currentAssetId;
  useEffect(() => {
    if (assetId && resolved && resolved > 0) {
      sourceDurations.resolved.set(assetId, resolved);
    }
  }, [assetId, resolved, sourceDurations]);

  if (!clip || (mediaType !== "audio" && mediaType !== "video")) {
    return undefined;
  }
  return resolved && resolved > 0 ? resolved : sourceDurations.cap(clip);
}
