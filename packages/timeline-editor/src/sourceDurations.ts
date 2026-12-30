import { sourceRate, type TimelineClip } from "@nodetool-ai/timeline";

type SourceClip = Pick<
  TimelineClip,
  | "mediaType"
  | "currentAssetId"
  | "inPointMs"
  | "outPointMs"
  | "durationMs"
  | "speedBaked"
  | "speedMultiplier"
>;

/** Share trim limits between the document store, inspector and keyboard for one view. */
export function createSourceDurations() {
  const resolved = new Map<string, number>();
  const observedEnds = new Map<string, number>();
  const video = new Map<string, number>();
  const probing = new Map<string, Promise<number | null>>();

  function get(assetId: string | null | undefined): number | undefined {
    return assetId ? resolved.get(assetId) : undefined;
  }

  // Before the probe completes, keep the furthest out point already seen
  // on this source, even if the user has since trimmed that clip shorter.
  function cap(clip: SourceClip): number | undefined {
    const id = clip.currentAssetId;
    if (!id || (clip.mediaType !== "audio" && clip.mediaType !== "video")) {
      return undefined;
    }
    const duration = get(id);
    if (duration !== undefined) {
      return duration;
    }
    const end = clip.outPointMs ?? (clip.inPointMs ?? 0) + clip.durationMs * sourceRate(clip);
    const seen = Math.max(end, observedEnds.get(id) ?? 0);
    observedEnds.set(id, seen);
    return seen;
  }

  return { resolved, video, probing, get, cap };
}

export type SourceDurations = ReturnType<typeof createSourceDurations>;
