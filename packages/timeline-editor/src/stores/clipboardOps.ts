import {
  makeClip,
  createTimeOrderedUuid,
  clipFitsTrack
} from "@nodetool-ai/timeline";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";

/** Share a clipboard explicitly between views that can read the same media. */
export function createClipClipboard(): ClipClipboard {
  let clips: TimelineClip[] = [];
  return {
    copy(selection) {
      clips = structuredClone([...selection]);
      return clips.length;
    },
    clear() {
      clips = [];
    },
    hasClips: () => clips.length > 0,
    first: () => clips[0] && structuredClone(clips[0]),
    paste: (tracks, atMs, targetedTrackIds) =>
      buildPastedClips(clips, tracks, atMs, targetedTrackIds)
  };
}

export interface ClipClipboard {
  copy(selection: readonly TimelineClip[]): number;
  clear(): void;
  hasClips(): boolean;
  first(): TimelineClip | undefined;
  paste(
    tracks: readonly TimelineTrack[],
    atMs: number,
    targetedTrackIds?: ReadonlySet<string>
  ): TimelineClip[];
}

/** Anchor the earliest clip at the playhead and retain relative offsets. */
function buildPastedClips(
  clipboard: readonly TimelineClip[],
  tracks: readonly TimelineTrack[],
  atMs: number,
  targetedTrackIds?: ReadonlySet<string>
): TimelineClip[] {
  if (clipboard.length === 0) {
    return [];
  }
  const minStartMs = Math.min(...clipboard.map((c) => c.startMs));
  const writableTrackIds = new Set(
    tracks
      .filter(
        (t) =>
          !t.locked &&
          (targetedTrackIds === undefined || targetedTrackIds.has(t.id))
      )
      .map((t) => t.id)
  );
  const pasted: TimelineClip[] = [];
  for (const c of clipboard) {
    let trackId = c.trackId;
    if (!writableTrackIds.has(trackId)) {
      const fallback = [...tracks]
        .sort((a, b) => a.index - b.index)
        .find(
          (t) =>
            writableTrackIds.has(t.id) && clipFitsTrack(c.mediaType, t.type)
        );
      if (!fallback) {
        continue;
      }
      trackId = fallback.id;
    }
    pasted.push({
      ...c,
      trackId,
      startMs: Math.max(0, Math.round(atMs + (c.startMs - minStartMs)))
    });
  }
  return cloneClips(pasted);
}

/**
 * Copies of `clips` re-homed onto `trackId`, each under a fresh id and at its
 * original time. A link group whose members are all in `clips` keeps a link
 * under a fresh shared id, so the copies form their own group; a lone half of
 * a link (its partner lives on another track) is copied unlinked.
 */
export function cloneClipsToTrack(
  clips: readonly TimelineClip[],
  trackId: string
): TimelineClip[] {
  return cloneClips(clips).map((clip) => ({ ...clip, trackId }));
}

export function cloneClips(clips: readonly TimelineClip[]): TimelineClip[] {
  const groupCount = new Map<string, number>();
  const freshIdByClip = new Map<string, string>();
  const copies = clips.map((c) => {
    const copy = makeClip({
      ...structuredClone(c),
      id: createTimeOrderedUuid()
    });
    freshIdByClip.set(c.id, copy.id);
    if (c.linkId !== undefined) {
      groupCount.set(c.linkId, (groupCount.get(c.linkId) ?? 0) + 1);
    }
    return copy;
  });
  const freshLinkByGroup = new Map<string, string>();
  for (const c of copies) {
    if (c.parentId !== undefined) {
      const parentId = freshIdByClip.get(c.parentId);
      if (parentId === undefined) {
        delete c.parentId;
      } else {
        c.parentId = parentId;
      }
    }
    if (c.linkId !== undefined && (groupCount.get(c.linkId) ?? 0) >= 2) {
      let fresh = freshLinkByGroup.get(c.linkId);
      if (fresh === undefined) {
        fresh = createTimeOrderedUuid();
        freshLinkByGroup.set(c.linkId, fresh);
      }
      c.linkId = fresh;
    } else {
      delete c.linkId;
    }
  }
  return copies;
}
