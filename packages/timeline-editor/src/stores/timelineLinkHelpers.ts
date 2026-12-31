import {
  activeLoopMs,
  unrollLoopedClip,
  isGroupClip,
  splitClip,
  splitClipMediaTracks,
  ungroup,
  createTimeOrderedUuid,
  msToTicks,
  DEFAULT_TEMPO,
  stableSerialize,
  joinParamCurves,
  type TimelineClip,
  type MediaTrack
} from "@nodetool-ai/timeline";

/**
 * Remove `ids` from `clips`: a deleted group releases its children, and a
 * link group left with one member drops its linkId.
 */
export function removeClipsLinkAware(
  clips: readonly TimelineClip[],
  ids: ReadonlySet<string>
): TimelineClip[] {
  const affectedLinkIds = new Set<string>();
  let remaining: TimelineClip[] = [...clips];
  for (const c of clips) {
    if (!ids.has(c.id)) continue;
    if (c.linkId !== undefined) affectedLinkIds.add(c.linkId);
    if (isGroupClip(c)) remaining = ungroup(remaining, c.id);
  }
  const next = remaining.filter((c) => !ids.has(c.id));

  if (affectedLinkIds.size > 0) {
    const linkCounts = new Map<string, number>();
    const lastSeenLinkIndex = new Map<string, number>();
    for (let j = 0; j < next.length; j++) {
      const linkId = next[j].linkId;
      if (linkId !== undefined && affectedLinkIds.has(linkId)) {
        const count = (linkCounts.get(linkId) ?? 0) + 1;
        linkCounts.set(linkId, count);
        if (count === 1) {
          lastSeenLinkIndex.set(linkId, j);
        } else if (count === 2) {
          lastSeenLinkIndex.delete(linkId);
        }
      }
    }
    for (const idx of lastSeenLinkIndex.values()) {
      next[idx] = { ...next[idx], linkId: undefined };
    }
  }
  return next;
}

// ── Scene split/merge helpers (pure) ───────────────────────────────────────

/**
 * Split `targetIds` at absolute `atMs`, link-aware. When a split clip carries
 * a `linkId`, every linked sibling that contains `atMs` is split at the same
 * point so the link stays a pair on each side: all LEFT halves get one fresh
 * linkId, all RIGHT halves another (so neither side is a 3-member group). A
 * sibling that does not contain `atMs` (rare — links stay time-aligned) is
 * left untouched and excluded from the new groups. `targetIds` is deduped so a
 * sibling that is also a target is split only once. The media tracks each
 * split clip owned are resliced per half, and a half's reframe follows its
 * own half's track.
 */
export function splitClipsLinkAware(
  clips: TimelineClip[],
  mediaTracks: MediaTrack[],
  atMs: number,
  targetIds: string[],
  options?: { bpm?: number; gridOffsetMs?: number; crossing?: "shorten" | "split" }
): {
  clips: TimelineClip[];
  mediaTracks: MediaTrack[];
  /** Clips left whole because they cannot be cut, with their link partners. */
  skipped: Array<{ id: string; name: string }>;
} {
  // A group is a transform parent, not media: `splitClip` refuses it, so it is
  // never a target and its children are split individually.
  const contains = (c: TimelineClip) =>
    !isGroupClip(c) && atMs > c.startMs && atMs < c.startMs + c.durationMs;

  // Expand targets to include linked siblings that also contain atMs, deduped.
  const toSplit = new Map<string, TimelineClip>();
  const targetIdSet = new Set(targetIds);
  const affectedLinkIds = new Set<string>();

  // First pass: find target clips and record their link groups
  for (const clip of clips) {
    if (targetIdSet.has(clip.id) && contains(clip)) {
      toSplit.set(clip.id, clip);
      if (clip.linkId !== undefined) {
        affectedLinkIds.add(clip.linkId);
      }
    }
  }

  // Second pass: add linked siblings that also contain atMs
  if (affectedLinkIds.size > 0) {
    for (const clip of clips) {
      if (
        clip.linkId !== undefined &&
        affectedLinkIds.has(clip.linkId) &&
        contains(clip) &&
        !toSplit.has(clip.id)
      ) {
        toSplit.set(clip.id, clip);
      }
    }
  }
  if (toSplit.size === 0) {
    return { clips, mediaTracks, skipped: [] };
  }
  // A clip that cannot be cut (a time remap) refuses its own group: its link
  // partners stay whole so they stay in step. Unrelated clips still split.
  const refused = new Set<string>();
  const skipped: Array<{ id: string; name: string }> = [];
  const groupOf = (c: TimelineClip): string => c.linkId ?? c.id;
  for (const original of toSplit.values()) {
    const loopMs = activeLoopMs(original);
    const pieces =
      loopMs === undefined
        ? [original]
        : unrollLoopedClip(original, options?.bpm ?? 120, loopMs, {
            newId: createTimeOrderedUuid,
            gridOffsetMs: options?.gridOffsetMs
          });
    const clip = pieces.find(
      (p) => atMs > p.startMs && atMs < p.startMs + p.durationMs
    );
    if (!clip) continue;
    try {
      splitClip(clip, atMs, options);
    } catch {
      refused.add(groupOf(original));
    }
  }
  if (refused.size > 0) {
    for (const [id, original] of [...toSplit]) {
      if (!refused.has(groupOf(original))) continue;
      toSplit.delete(id);
      skipped.push({ id, name: original.name });
    }
    if (toSplit.size === 0) {
      return { clips, mediaTracks, skipped };
    }
  }

  // One fresh linkId per original group, for each side. Lone (unlinked) clips
  // keep no link on their halves.
  const leftLinkByGroup = new Map<string, string>();
  const rightLinkByGroup = new Map<string, string>();
  const groupLink = (
    map: Map<string, string>,
    sourceLinkId: string
  ): string => {
    let id = map.get(sourceLinkId);
    if (id === undefined) {
      id = createTimeOrderedUuid();
      map.set(sourceLinkId, id);
    }
    return id;
  };

  const next: TimelineClip[] = [];
  let nextMediaTracks = mediaTracks;
  for (const original of clips) {
    if (toSplit.has(original.id)) {
      // A looped clip is written out as plain copies first (CE3); the cut
      // lands in the copy that holds it, as part of the same set.
      const loopMs = activeLoopMs(original);
      const pieces =
        loopMs === undefined
          ? [original]
          : unrollLoopedClip(original, options?.bpm ?? 120, loopMs, {
              newId: createTimeOrderedUuid,
              gridOffsetMs: options?.gridOffsetMs
            });
      const clip = pieces.find(
        (p) => atMs > p.startMs && atMs < p.startMs + p.durationMs
      );
      if (!clip) {
        // The cut falls on a repeat boundary: the unroll is the split. The
        // pieces beside the cut join the link halves of the partners.
        if (original.linkId !== undefined) {
          const before = pieces.find(
            (p) => Math.abs(p.startMs + p.durationMs - atMs) < 1e-6
          );
          const after = pieces.find((p) => Math.abs(p.startMs - atMs) < 1e-6);
          if (before) {
            before.linkId = groupLink(leftLinkByGroup, original.linkId);
          }
          if (after) {
            after.linkId = groupLink(rightLinkByGroup, original.linkId);
          }
        }
        next.push(...pieces);
        continue;
      }
      try {
        const [left, right] = splitClip(clip, atMs, options);
        // Later repeats of an unrolled clip carry no link, so the group is the original's.
        const sourceLinkId = original.linkId ?? clip.linkId;
        if (sourceLinkId !== undefined) {
          left.linkId = groupLink(leftLinkByGroup, sourceLinkId);
          right.linkId = groupLink(rightLinkByGroup, sourceLinkId);
        } else {
          delete left.linkId;
          delete right.linkId;
        }
        const resliced = splitClipMediaTracks(
          nextMediaTracks,
          clip.id,
          left,
          right,
          createTimeOrderedUuid
        );
        nextMediaTracks = resliced.mediaTracks;
        next.push(
          ...pieces.filter((p) => p !== clip && p.startMs < clip.startMs),
          resliced.left,
          resliced.right,
          ...pieces.filter((p) => p.startMs > clip.startMs)
        );
      } catch {
        // The clip cannot be cut (a time remap): leave it, and its loop, as it was.
        next.push(original);
      }
    } else {
      next.push(original);
    }
  }
  // A link that a cut or an unroll left with one clip links nothing.
  const touched = new Set<string>([
    ...affectedLinkIds,
    ...leftLinkByGroup.values(),
    ...rightLinkByGroup.values()
  ]);
  const counts = new Map<string, number>();
  for (const c of next) {
    if (c.linkId !== undefined && touched.has(c.linkId)) {
      counts.set(c.linkId, (counts.get(c.linkId) ?? 0) + 1);
    }
  }
  const pruned = next.map((c) => {
    if (c.linkId === undefined || counts.get(c.linkId) !== 1) return c;
    const { linkId: _alone, ...rest } = c;
    return rest as TimelineClip;
  });
  return { clips: pruned, mediaTracks: nextMediaTracks, skipped };
}

/**
 * Merge clip halves split at `timeMs` back into single clips — inverse of
 * `splitClip`. Returns the same array reference when nothing merges.
 */
export function mergeClipsAtTime(
  clips: TimelineClip[],
  timeMs: number,
  editable?: ReadonlySet<string>,
  bpm = DEFAULT_TEMPO.bpm
): TimelineClip[] {
  const EPS = 1;
  const removed = new Set<string>();
  const replaced = new Map<string, TimelineClip>();

  // Pre-group potential left clips that end near timeMs by track and asset ID
  // for O(1) candidate lookup instead of an O(N) array search on every right clip.
  const candidatesByTrackAsset = new Map<string, TimelineClip[]>();
  for (const c of clips) {
    if (Math.abs(c.startMs + c.durationMs - timeMs) <= EPS) {
      const key = `${c.trackId}::${c.currentAssetId}`;
      let list = candidatesByTrackAsset.get(key);
      if (!list) {
        list = [];
        candidatesByTrackAsset.set(key, list);
      }
      list.push(c);
    }
  }

  if (candidatesByTrackAsset.size === 0) return clips;

  for (const right of clips) {
    if (removed.has(right.id)) continue;
    if (Math.abs(right.startMs - timeMs) > EPS) continue;
    // A looped clip is not half of a split: its repeats are not contiguous source.
    if (activeLoopMs(right) !== undefined) continue;

    const key = `${right.trackId}::${right.currentAssetId}`;
    const potentialLefts = candidatesByTrackAsset.get(key);

    let left: TimelineClip | undefined;
    if (potentialLefts) {
      for (const c of potentialLefts) {
        if (
          c.id === right.id ||
          removed.has(c.id) ||
          activeLoopMs(c) !== undefined
        ) {
          continue;
        }
        const leftIsPattern = c.pattern !== undefined;
        const rightIsPattern = right.pattern !== undefined;
        if (leftIsPattern !== rightIsPattern) continue;
        if (leftIsPattern && rightIsPattern) {
          if (stableSerialize(c.pattern) !== stableSerialize(right.pattern)) {
            continue;
          }
          const leftPhase =
            (c.patternPhaseTicks ?? 0) +
            Math.round(msToTicks(c.inPointMs ?? 0, bpm));
          const rightPhase =
            (right.patternPhaseTicks ?? 0) +
            Math.round(msToTicks(right.inPointMs ?? 0, bpm));
          const expectedPhase =
            leftPhase + Math.round(msToTicks(c.durationMs, bpm));
          if (Math.abs(rightPhase - expectedPhase) <= 2) {
            left = c;
            break;
          }
          continue;
        }
        if (
          // Source contiguity: the left half's source out-point must meet the
          // right half's source in-point. Use outPointMs (set on every split half)
          // rather than inPointMs + durationMs, which only holds at 1× speed.
          Math.abs(
            (c.outPointMs ?? (c.inPointMs ?? 0) + c.durationMs) -
              (right.inPointMs ?? 0)
          ) <= EPS
        ) {
          left = c;
          break;
        }
      }
    }

    if (!left) continue;
    if (editable && !(editable.has(left.id) && editable.has(right.id))) {
      continue;
    }
    const base = replaced.get(left.id) ?? left;
    const isPatternMerge =
      base.pattern !== undefined && right.pattern !== undefined;
    const mergedDurationMs = base.durationMs + right.durationMs;
    const merged: TimelineClip = {
      ...base,
      durationMs: mergedDurationMs,
      outPointMs: isPatternMerge
        ? mergedDurationMs
        : (right.outPointMs ??
          (base.inPointMs ?? 0) + base.durationMs + right.durationMs)
    };
    if (isPatternMerge) {
      const mergedPhase =
        (base.patternPhaseTicks ?? 0) +
        Math.round(msToTicks(base.inPointMs ?? 0, bpm));
      merged.inPointMs = 0;
      if (mergedPhase > 0) merged.patternPhaseTicks = mergedPhase;
      else delete merged.patternPhaseTicks;
      delete merged.notes;
      delete merged.controllers;
    }
    // Inverse of splitClip: the right half's outgoing fade, caption words and
    // end/emphasis animations belong to the merged clip.
    if (right.fadeOutMs !== undefined) merged.fadeOutMs = right.fadeOutMs;
    else delete merged.fadeOutMs;
    if (right.fadeOutShape !== undefined) {
      merged.fadeOutShape = right.fadeOutShape;
    } else {
      delete merged.fadeOutShape;
    }
    const shiftMs = base.durationMs;
    if (right.caption?.words.length) {
      merged.caption = {
        ...(base.caption ?? right.caption),
        words: [
          ...(base.caption?.words ?? []),
          ...right.caption.words.map((w) => ({
            ...w,
            startMs: w.startMs + shiftMs,
            endMs: w.endMs + shiftMs
          }))
        ]
      };
    }
    if (right.animations?.length) {
      const carried = right.animations
        .filter((a) => a.role === "out" || a.role === "emphasis")
        .map((a) =>
          a.role === "emphasis"
            ? {
                ...a,
                id: createTimeOrderedUuid(),
                delayMs: (a.delayMs ?? 0) + shiftMs
              }
            : { ...a }
        );
      const leftOut = (base.animations ?? []).filter((a) => a.role !== "out");
      merged.animations = [
        ...leftOut,
        ...carried.filter(
          (a) =>
            a.role !== "out" ||
            !(base.animations ?? []).some(
              (b) => b.role === "out" && b.preset === a.preset
            )
        )
      ];
    }
    const paramCurves = joinParamCurves(
      base.paramCurves,
      right.paramCurves,
      base.durationMs,
      right.durationMs
    );
    if (paramCurves) merged.paramCurves = paramCurves;
    replaced.set(left.id, merged);
    removed.add(right.id);
  }
  if (removed.size === 0) return clips;
  return clips
    .filter((c) => !removed.has(c.id))
    .map((c) => replaced.get(c.id) ?? c);
}
