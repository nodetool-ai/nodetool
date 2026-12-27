/**
 * Pure conversion from a selection of beat cards, frames, stills, and remarks
 * on the creative canvas into an ordered list of draft storyboard shots (1:1
 * per beat, ordered left to right across rows).
 */

import { absoluteRect, contains, intersects, type Rect } from "./layout";
import type {
  CanvasItem,
  CanvasRelationship,
  FrameItem,
  ImageItem,
  LinkedItem,
  NoteItem,
  TextItem
} from "./types";

export type BeatStillItem = ImageItem | LinkedItem;
export type BeatCardItem = TextItem | NoteItem;

export interface BeatBoardInput {
  items: readonly CanvasItem[];
  relationships: readonly CanvasRelationship[];
  title?: string;
}

export interface DraftShotFromBeat {
  /** 0-based shot order (left to right, row by row). */
  index: number;
  /** Short heading when the beat carries a distinct title. */
  slug?: string;
  /** Beat text used as the shot's concrete action. */
  action: string;
  /** Combined pinned notes, stroke words, and connected annotation notes. */
  notes?: string;
  /** Best matched still for this beat, or null when the beat has none. */
  still: BeatStillItem | null;
  /** Canvas item ids that contributed to this beat (card/frame and still). */
  sourceIds: string[];
}

export interface BeatsToShotsResult {
  title: string;
  shots: DraftShotFromBeat[];
}

interface StillCandidate {
  item: BeatStillItem;
  explicitArrow: boolean;
  selected: boolean;
  distance: number;
  order: number;
}

interface BeatBucket {
  id: string;
  rect: Rect;
  frame?: FrameItem;
  cards: BeatCardItem[];
  still: BeatStillItem | null;
  sourceIds: string[];
}

const isImageLinked = (item: CanvasItem): item is LinkedItem =>
  item.type === "linked" &&
  item.kind === "asset" &&
  Boolean(item.contentType?.startsWith("image/"));

const isStillItem = (item: CanvasItem): item is BeatStillItem =>
  (item.type === "image" || isImageLinked(item)) && item.status !== "set_aside";

const isPinnedNote = (item: CanvasItem): item is NoteItem =>
  item.type === "note" && Boolean(item.parentId);

const isBeatEligible = (item: CanvasItem): boolean =>
  item.type !== "ink" &&
  item.type !== "slot" &&
  item.type !== "storyboard-strip" &&
  item.type !== "storyboard-shot" &&
  item.type !== "take";

const centerOf = (rect: Rect): { x: number; y: number } => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2
});

const distanceBetween = (a: Rect, b: Rect): number => {
  const ca = centerOf(a);
  const cb = centerOf(b);
  return Math.hypot(ca.x - cb.x, ca.y - cb.y);
};

const verticalOverlapRatio = (a: Rect, b: Rect): number => {
  const overlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlap <= 0) {
    return 0;
  }
  const minHeight = Math.max(1, Math.min(a.height, b.height));
  return overlap / minHeight;
};

const horizontalOverlap = (a: Rect, b: Rect): number =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);

const verticalGap = (a: Rect, b: Rect): number =>
  Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));

/**
 * Order items left-to-right within each visual row, top-to-bottom across rows.
 * Tolerates hand-placed vertical jitter inside a row while preserving order
 * across multi-row grids (such as 2x3 beat sheets).
 */
const sortReadingOrder = <T extends { id: string; rect: Rect }>(
  entries: readonly T[]
): T[] => {
  if (entries.length <= 1) {
    return [...entries];
  }
  const byTop = [...entries].sort(
    (a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || a.id.localeCompare(b.id)
  );
  const bands: Array<{ top: number; bottom: number; items: T[] }> = [];
  for (const entry of byTop) {
    const band = bands[bands.length - 1];
    if (band) {
      const bandRect: Rect = {
        x: 0,
        y: band.top,
        width: 1,
        height: Math.max(1, band.bottom - band.top)
      };
      if (verticalOverlapRatio(entry.rect, bandRect) >= 0.25) {
        band.items.push(entry);
        band.top = Math.min(band.top, entry.rect.y);
        band.bottom = Math.max(band.bottom, entry.rect.y + entry.rect.height);
        continue;
      }
    }
    bands.push({
      top: entry.rect.y,
      bottom: entry.rect.y + entry.rect.height,
      items: [entry]
    });
  }
  return bands.flatMap((band) =>
    band.items.sort((a, b) => {
      const dx = centerOf(a.rect).x - centerOf(b.rect).x;
      if (Math.abs(dx) > 1) {
        return dx;
      }
      return a.rect.x - b.rect.x || a.rect.y - b.rect.y || a.id.localeCompare(b.id);
    })
  );
};

const statusRank = (still: BeatStillItem): number => {
  if (still.status === "picked") {
    return 2;
  }
  if (still.status === "approved") {
    return 1;
  }
  return 0;
};

const pickBestStill = (candidates: readonly StillCandidate[]): BeatStillItem | null => {
  if (candidates.length === 0) {
    return null;
  }
  const sorted = [...candidates].sort((a, b) => {
    const statusDiff = statusRank(b.item) - statusRank(a.item);
    if (statusDiff !== 0) {
      return statusDiff;
    }
    const arrowDiff = Number(b.explicitArrow) - Number(a.explicitArrow);
    if (arrowDiff !== 0) {
      return arrowDiff;
    }
    const selDiff = Number(b.selected) - Number(a.selected);
    if (selDiff !== 0) {
      return selDiff;
    }
    if (Math.abs(a.distance - b.distance) > 1) {
      return a.distance - b.distance;
    }
    return a.order - b.order;
  });
  return sorted[0].item;
};

const splitBeatText = (
  rawContent: string,
  frameTitle?: string
): { slug?: string; action: string } => {
  const content = rawContent.trim();
  const cleanFrameTitle = frameTitle?.trim();
  if (cleanFrameTitle) {
    return {
      slug: cleanFrameTitle,
      action: content || cleanFrameTitle
    };
  }
  const parts = content.split(/\r?\n\s*\r?\n/);
  if (parts.length >= 2) {
    const head = parts[0].trim();
    const body = parts.slice(1).join("\n\n").trim();
    if (head.length > 0 && head.length <= 80 && !head.includes("\n") && body.length > 0) {
      return { slug: head, action: body };
    }
  }
  return { action: content };
};

const stillCaption = (still: BeatStillItem | null): string => {
  if (!still) {
    return "";
  }
  if (still.type === "image") {
    return still.caption?.trim() ?? "";
  }
  return still.title?.trim() ?? "";
};

const formatAnnotatedText = (label: string | undefined, content: string): string => {
  const cleanLabel = label?.trim() ?? "";
  const cleanContent = content.trim();
  if (cleanLabel && cleanContent) {
    return `${cleanLabel}: ${cleanContent}`;
  }
  return cleanContent || cleanLabel;
};

const dedupeLines = (lines: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || seen.has(line)) {
      continue;
    }
    seen.add(line);
    out.push(line);
  }
  return out;
};

const resolveDefaultTitle = (
  explicitTitle: string | undefined,
  canvasTitle: string | undefined
): string => {
  const trimmedExplicit = explicitTitle?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const trimmedCanvas = canvasTitle?.trim();
  if (trimmedCanvas && trimmedCanvas !== "Untitled canvas") {
    return trimmedCanvas;
  }
  return "Untitled storyboard";
};

/**
 * Convert selected canvas items (a row of beat cards, frames, stills, and
 * attached notes/strokes/arrows) into an ordered sequence of draft shots.
 */
export const beatsToShots = (
  board: BeatBoardInput,
  selectedIds: readonly string[]
): BeatsToShotsResult => {
  const selectedSet = new Set(selectedIds);
  const byId = new Map(board.items.map((item) => [item.id, item]));
  const rectCache = new Map<string, Rect>();
  const rectOf = (item: CanvasItem): Rect => {
    const cached = rectCache.get(item.id);
    if (cached) {
      return cached;
    }
    const rect = absoluteRect(item, board.items);
    rectCache.set(item.id, rect);
    return rect;
  };
  const orderOf = new Map(board.items.map((item, idx) => [item.id, idx]));

  const allFrames = board.items.filter(
    (item): item is FrameItem => item.type === "frame"
  );
  const itemsInsideFrame = (frame: FrameItem): CanvasItem[] => {
    const frameRect = rectOf(frame);
    const frameArea = frame.width * frame.height;
    return board.items.filter(
      (candidate) =>
        candidate.id !== frame.id &&
        isBeatEligible(candidate) &&
        !isPinnedNote(candidate) &&
        contains(frameRect, rectOf(candidate)) &&
        (candidate.type !== "frame" ||
          candidate.width * candidate.height < frameArea)
    );
  };

  const selectedRaw = board.items.filter(
    (item) => selectedSet.has(item.id) && isBeatEligible(item)
  );
  const selectedFrames = selectedRaw.filter(
    (item): item is FrameItem => item.type === "frame"
  );

  // Separate outer container frames (e.g. a single "Beats" frame wrapping the
  // whole row) from peer beat frames (one frame per beat).
  let outerFrame: FrameItem | undefined;
  let beatFrames: FrameItem[] = [];
  const expandedFromOuter = new Set<string>();

  if (selectedFrames.length === 1) {
    const onlyFrame = selectedFrames[0];
    const inside = itemsInsideFrame(onlyFrame);
    const innerFrames = inside.filter(
      (item): item is FrameItem => item.type === "frame"
    );
    if (innerFrames.length >= 2) {
      outerFrame = onlyFrame;
      beatFrames = innerFrames;
    } else {
      outerFrame = onlyFrame;
      for (const item of inside) {
        expandedFromOuter.add(item.id);
      }
    }
  } else if (selectedFrames.length >= 2) {
    const containsAnotherSelected = (frame: FrameItem): boolean => {
      const fRect = rectOf(frame);
      const fArea = frame.width * frame.height;
      return selectedFrames.some(
        (other) =>
          other.id !== frame.id &&
          other.width * other.height < fArea &&
          contains(fRect, rectOf(other))
      );
    };
    const wrappers = selectedFrames.filter(containsAnotherSelected);
    const leaves = selectedFrames.filter((frame) => !containsAnotherSelected(frame));
    if (wrappers.length > 0) {
      outerFrame = wrappers.sort(
        (a, b) => b.width * b.height - a.width * a.height
      )[0];
    }
    if (leaves.length >= 2) {
      beatFrames = leaves;
    } else if (outerFrame) {
      for (const item of itemsInsideFrame(outerFrame)) {
        expandedFromOuter.add(item.id);
      }
    }
  }

  const annotationRels = board.relationships.filter(
    (rel) => rel.type === "annotation"
  );
  const derivedRels = board.relationships.filter(
    (rel) => rel.type === "derived_from"
  );

  const itemsClaimedByBeatFrames = new Set<string>();
  const beatFrameBuckets: BeatBucket[] = [];

  for (const frame of beatFrames) {
    itemsClaimedByBeatFrames.add(frame.id);
    const inside = itemsInsideFrame(frame);
    for (const item of inside) {
      itemsClaimedByBeatFrames.add(item.id);
    }
    const frameStills = inside.filter(isStillItem);
    const insideIds = new Set(inside.map((item) => item.id));
    const isFrameRemarkNote = (item: CanvasItem): boolean =>
      item.type === "note" &&
      annotationRels.some(
        (rel) => rel.source === item.id && insideIds.has(rel.target)
      );
    const frameCards = sortReadingOrder(
      inside
        .filter(
          (item): item is BeatCardItem =>
            (item.type === "text" ||
              (item.type === "note" && !item.parentId && !isFrameRemarkNote(item)))
        )
        .map((item) => ({ id: item.id, rect: rectOf(item), item }))
    ).map((entry) => entry.item);

    const frameRect = rectOf(frame);
    const candidates: StillCandidate[] = frameStills.map((still) => ({
      item: still,
      explicitArrow: false,
      selected: selectedSet.has(still.id) || expandedFromOuter.has(still.id),
      distance: distanceBetween(rectOf(still), frameRect),
      order: orderOf.get(still.id) ?? 0
    }));

    // Also accept stills connected to this frame or its cards via arrow or picked derived_from.
    const ownedIds = new Set([frame.id, ...frameCards.map((card) => card.id)]);
    const seenCandidateIds = new Set(candidates.map((c) => c.item.id));
    for (const rel of annotationRels) {
      const otherId = ownedIds.has(rel.source)
        ? rel.target
        : ownedIds.has(rel.target)
          ? rel.source
          : null;
      if (!otherId || seenCandidateIds.has(otherId)) {
        continue;
      }
      const other = byId.get(otherId);
      if (other && isStillItem(other)) {
        seenCandidateIds.add(other.id);
        candidates.push({
          item: other,
          explicitArrow: true,
          selected: selectedSet.has(other.id),
          distance: distanceBetween(rectOf(other), frameRect),
          order: orderOf.get(other.id) ?? 0
        });
      }
    }
    for (const rel of derivedRels) {
      const otherId = ownedIds.has(rel.source)
        ? rel.target
        : ownedIds.has(rel.target)
          ? rel.source
          : null;
      if (!otherId || seenCandidateIds.has(otherId)) {
        continue;
      }
      const other = byId.get(otherId);
      if (
        other &&
        isStillItem(other) &&
        (other.status === "picked" || other.status === "approved")
      ) {
        seenCandidateIds.add(other.id);
        candidates.push({
          item: other,
          explicitArrow: false,
          selected: selectedSet.has(other.id),
          distance: distanceBetween(rectOf(other), frameRect),
          order: orderOf.get(other.id) ?? 0
        });
      }
    }

    const bestStill = pickBestStill(candidates);
    const sourceIds = [
      frame.id,
      ...frameCards.map((card) => card.id),
      ...(bestStill ? [bestStill.id] : [])
    ];
    beatFrameBuckets.push({
      id: frame.id,
      rect: frameRect,
      frame,
      cards: frameCards,
      still: bestStill,
      sourceIds
    });
  }

  // Remaining pool items outside peer beat frames.
  const poolItems: CanvasItem[] = [];
  const seenPool = new Set<string>();
  for (const item of board.items) {
    if (
      !isBeatEligible(item) ||
      item.type === "frame" ||
      isPinnedNote(item) ||
      itemsClaimedByBeatFrames.has(item.id)
    ) {
      continue;
    }
    if (selectedSet.has(item.id) || expandedFromOuter.has(item.id)) {
      if (!seenPool.has(item.id)) {
        seenPool.add(item.id);
        poolItems.push(item);
      }
    }
  }

  const poolIds = new Set(poolItems.map((item) => item.id));
  const poolStills = poolItems.filter(isStillItem);
  let textAndNotes = poolItems.filter(
    (item): item is BeatCardItem =>
      item.type === "text" || (item.type === "note" && !item.parentId)
  );

  // Detect a single wide board heading text sitting strictly above a row of >= 2 items.
  let headingTitle: string | undefined;
  const headingCandidates = textAndNotes.filter((item): item is TextItem => {
    if (item.type !== "text") {
      return false;
    }
    const others = [
      ...textAndNotes.filter((other) => other.id !== item.id),
      ...poolStills
    ];
    if (others.length < 2) {
      return false;
    }
    const hRect = rectOf(item);
    const hBottom = hRect.y + hRect.height;
    if (!others.every((other) => hBottom <= rectOf(other).y + 8)) {
      return false;
    }
    const overlapped = others.filter((other) => horizontalOverlap(hRect, rectOf(other)) > 0);
    if (overlapped.length < 2) {
      return false;
    }
    const hasAttached =
      board.items.some((it) => it.parentId === item.id) ||
      annotationRels.some((rel) => rel.source === item.id || rel.target === item.id);
    return !hasAttached;
  });

  if (headingCandidates.length === 1) {
    const heading = headingCandidates[0];
    headingTitle = heading.content.trim() || undefined;
    textAndNotes = textAndNotes.filter((item) => item.id !== heading.id);
  }

  // Classify annotation-connected notes caught in the selection as remarks rather
  // than separate beat cards, while preserving beat chains (Card 1 -> Card 2 -> Card 3).
  const remarkNoteIds = new Set<string>();
  const textAndNoteIds = new Set(textAndNotes.map((item) => item.id));
  const poolStillIds = new Set(poolStills.map((item) => item.id));

  const enclosingFrameOf = (item: CanvasItem): FrameItem | undefined => {
    const r = rectOf(item);
    return allFrames
      .filter((frame) => contains(rectOf(frame), r))
      .sort((a, b) => a.width * a.height - b.width * b.height)[0];
  };

  for (const item of textAndNotes) {
    if (item.type !== "note") {
      continue;
    }
    const touching = annotationRels.filter(
      (rel) =>
        (rel.source === item.id && poolIds.has(rel.target)) ||
        (rel.target === item.id && poolIds.has(rel.source))
    );
    if (touching.length === 0) {
      continue;
    }
    const outgoing = touching.filter((rel) => rel.source === item.id);
    const incoming = touching.filter((rel) => rel.target === item.id);

    // A note pointing to a still when there are no other standalone beat cards
    // (e.g. a row of stills plus a feedback sticky note) is a remark.
    const pointsToStill = outgoing.some((rel) => poolStillIds.has(rel.target));
    const unattachedCards = textAndNotes.filter(
      (candidate) =>
        candidate.id !== item.id &&
        !annotationRels.some(
          (rel) => rel.source === candidate.id && poolStillIds.has(rel.target)
        )
    );
    if (pointsToStill && unattachedCards.length === 0) {
      remarkNoteIds.add(item.id);
      continue;
    }

    // A sticky note pointing to or from a plain TextItem beat card is a remark.
    const linkedToTextCard = touching.some((rel) => {
      const otherId = rel.source === item.id ? rel.target : rel.source;
      const other = byId.get(otherId);
      return other?.type === "text" && textAndNoteIds.has(otherId);
    });
    if (linkedToTextCard) {
      remarkNoteIds.add(item.id);
      continue;
    }

    // A leaf note attached to another NoteItem card is a remark when it differs
    // in author, sits outside the card's frame, or sits off the card's beat row.
    const isLeafInNoteGraph =
      !(
        outgoing.some((rel) => textAndNoteIds.has(rel.target)) &&
        incoming.some((rel) => textAndNoteIds.has(rel.source))
      );
    if (!isLeafInNoteGraph) {
      continue;
    }
    for (const rel of touching) {
      const otherId = rel.source === item.id ? rel.target : rel.source;
      if (!textAndNoteIds.has(otherId)) {
        continue;
      }
      const other = byId.get(otherId);
      if (!other || other.type !== "note") {
        continue;
      }
      // If `other` itself points onward to another note card, this is likely a sequence chain.
      const otherChainsOnward = annotationRels.some(
        (candidate) =>
          candidate.source === other.id &&
          candidate.target !== item.id &&
          textAndNoteIds.has(candidate.target)
      );
      if (otherChainsOnward && rel.source === item.id) {
        continue;
      }
      if (remarkNoteIds.has(other.id)) {
        continue;
      }
      const differentAuthor = item.createdBy !== other.createdBy;
      const otherFrame = enclosingFrameOf(other);
      const outsideOtherFrame =
        Boolean(otherFrame) && enclosingFrameOf(item)?.id !== otherFrame?.id;

      const sameRowAs = (targetItem: CanvasItem): CanvasItem[] =>
        [...textAndNotes, ...poolStills].filter(
          (peer) => verticalOverlapRatio(rectOf(targetItem), rectOf(peer)) >= 0.25
        );
      const itemRow = sameRowAs(item);
      const otherRow = sameRowAs(other);
      const crossRow = verticalOverlapRatio(rectOf(item), rectOf(other)) <= 0;
      const itemRowIds = new Set(itemRow.map((peer) => peer.id));
      const otherRowIds = new Set(otherRow.map((peer) => peer.id));
      const linksBetweenRows = (id: string, opposingRow: Set<string>): boolean =>
        annotationRels.some(
          (candidate) =>
            (candidate.source === id && opposingRow.has(candidate.target)) ||
            (candidate.target === id && opposingRow.has(candidate.source))
        );
      const itemCorePeers = itemRow.filter(
        (peer) => !linksBetweenRows(peer.id, otherRowIds)
      ).length;
      const otherCorePeers = otherRow.filter(
        (peer) => !linksBetweenRows(peer.id, itemRowIds)
      ).length;
      const offRow =
        crossRow &&
        (otherCorePeers > itemCorePeers ||
          (otherCorePeers === itemCorePeers &&
            rel.source === item.id &&
            otherRow.length >= 2));

      if (
        (rel.source === item.id && (differentAuthor || outsideOtherFrame || offRow)) ||
        (rel.target === item.id && (outsideOtherFrame || offRow))
      ) {
        remarkNoteIds.add(item.id);
        break;
      }
    }
  }

  const beatCards = textAndNotes.filter((item) => !remarkNoteIds.has(item.id));
  const beatCardIds = new Set(beatCards.map((card) => card.id));

  // Build buckets from loose beat cards and stills.
  const looseBuckets: BeatBucket[] = [];

  if (beatCards.length === 0) {
    // Stills-only selection: each non-rejected still becomes a beat.
    for (const still of poolStills) {
      looseBuckets.push({
        id: still.id,
        rect: rectOf(still),
        cards: [],
        still,
        sourceIds: [still.id]
      });
    }
  } else {
    const candidatesByCard = new Map<string, StillCandidate[]>(
      beatCards.map((card) => [card.id, []])
    );
    const assignedStillIds = new Set<string>();
    const standaloneStills: BeatStillItem[] = [];

    for (const still of poolStills) {
      const sRect = rectOf(still);

      // 1. Explicit arrow between this still and a beat card.
      const arrowTargets = [
        ...annotationRels,
        ...derivedRels
      ]
        .map((rel) =>
          rel.source === still.id && beatCardIds.has(rel.target)
            ? { cardId: rel.target, explicitArrow: rel.type === "annotation" }
            : rel.target === still.id && beatCardIds.has(rel.source)
              ? { cardId: rel.source, explicitArrow: rel.type === "annotation" }
              : null
        )
        .filter((entry): entry is { cardId: string; explicitArrow: boolean } => entry !== null);

      if (arrowTargets.length > 0) {
        const bestTarget = arrowTargets.sort((a, b) => {
          const arrowDiff = Number(b.explicitArrow) - Number(a.explicitArrow);
          if (arrowDiff !== 0) {
            return arrowDiff;
          }
          const cardA = byId.get(a.cardId);
          const cardB = byId.get(b.cardId);
          return (
            (cardA ? distanceBetween(sRect, rectOf(cardA)) : Infinity) -
            (cardB ? distanceBetween(sRect, rectOf(cardB)) : Infinity)
          );
        })[0];
        const targetCard = byId.get(bestTarget.cardId);
        if (targetCard) {
          candidatesByCard.get(targetCard.id)?.push({
            item: still,
            explicitArrow: bestTarget.explicitArrow,
            selected: true,
            distance: distanceBetween(sRect, rectOf(targetCard)),
            order: orderOf.get(still.id) ?? 0
          });
          assignedStillIds.add(still.id);
          continue;
        }
      }

      // 2. Shared enclosing frame containing only this single beat card.
      const stillFrame = enclosingFrameOf(still);
      if (stillFrame) {
        const cardsInSameFrame = beatCards.filter((card) =>
          contains(rectOf(stillFrame), rectOf(card))
        );
        if (cardsInSameFrame.length === 1) {
          const targetCard = cardsInSameFrame[0];
          candidatesByCard.get(targetCard.id)?.push({
            item: still,
            explicitArrow: false,
            selected: true,
            distance: distanceBetween(sRect, rectOf(targetCard)),
            order: orderOf.get(still.id) ?? 0
          });
          assignedStillIds.add(still.id);
          continue;
        }
      }

      // 3. Spatial pairing: overlapping or column-aligned above/below a card.
      const spatialMatches = beatCards
        .map((card) => {
          const cRect = rectOf(card);
          const overlapping = intersects(sRect, cRect);
          const hOverlap = horizontalOverlap(sRect, cRect);
          const hCenterDist = Math.abs(centerOf(sRect).x - centerOf(cRect).x);
          const vGap = verticalGap(sRect, cRect);
          const maxColumnDist = Math.max(sRect.width, cRect.width) * 0.65;
          const maxVGap = Math.max(sRect.height, cRect.height) * 2.5 + 160;
          const columnAligned =
            (hOverlap > 0 || hCenterDist <= maxColumnDist) && vGap <= maxVGap;
          if (!overlapping && !columnAligned) {
            return null;
          }
          return {
            card,
            overlapping,
            score: hCenterDist * 2 + vGap,
            distance: distanceBetween(sRect, cRect)
          };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

      if (spatialMatches.length > 0) {
        spatialMatches.sort((a, b) => {
          const overlapDiff = Number(b.overlapping) - Number(a.overlapping);
          if (overlapDiff !== 0) {
            return overlapDiff;
          }
          return a.score - b.score;
        });
        const best = spatialMatches[0];
        candidatesByCard.get(best.card.id)?.push({
          item: still,
          explicitArrow: false,
          selected: true,
          distance: best.distance,
          order: orderOf.get(still.id) ?? 0
        });
        assignedStillIds.add(still.id);
      } else {
        // Sits in its own column in the row with no paired text card.
        standaloneStills.push(still);
      }
    }

    // 4. Pull in unselected stills explicitly arrowed to a beat card or picked
    //    from its generated `derived_from` takes.
    for (const card of beatCards) {
      const list = candidatesByCard.get(card.id) ?? [];
      const seen = new Set(list.map((c) => c.item.id));
      const cRect = rectOf(card);

      for (const rel of annotationRels) {
        const otherId =
          rel.source === card.id ? rel.target : rel.target === card.id ? rel.source : null;
        if (!otherId || seen.has(otherId) || assignedStillIds.has(otherId)) {
          continue;
        }
        const other = byId.get(otherId);
        if (other && isStillItem(other)) {
          seen.add(other.id);
          list.push({
            item: other,
            explicitArrow: true,
            selected: false,
            distance: distanceBetween(rectOf(other), cRect),
            order: orderOf.get(other.id) ?? 0
          });
        }
      }

      for (const rel of derivedRels) {
        const otherId =
          rel.source === card.id ? rel.target : rel.target === card.id ? rel.source : null;
        if (!otherId || seen.has(otherId) || assignedStillIds.has(otherId)) {
          continue;
        }
        const other = byId.get(otherId);
        if (
          other &&
          isStillItem(other) &&
          (other.status === "picked" || other.status === "approved")
        ) {
          seen.add(other.id);
          list.push({
            item: other,
            explicitArrow: false,
            selected: false,
            distance: distanceBetween(rectOf(other), cRect),
            order: orderOf.get(other.id) ?? 0
          });
        }
      }

      candidatesByCard.set(card.id, list);
    }

    for (const card of beatCards) {
      const bestStill = pickBestStill(candidatesByCard.get(card.id) ?? []);
      looseBuckets.push({
        id: card.id,
        rect: rectOf(card),
        cards: [card],
        still: bestStill,
        sourceIds: [card.id, ...(bestStill ? [bestStill.id] : [])]
      });
    }

    for (const still of standaloneStills) {
      looseBuckets.push({
        id: still.id,
        rect: rectOf(still),
        cards: [],
        still,
        sourceIds: [still.id]
      });
    }
  }

  const orderedBuckets = sortReadingOrder([...beatFrameBuckets, ...looseBuckets]);

  // All primary beat items across the whole output (so another beat's card is
  // never mistakenly copied into a neighbor's notes).
  const allBeatPrimaryIds = new Set<string>();
  for (const bucket of orderedBuckets) {
    for (const id of bucket.sourceIds) {
      allBeatPrimaryIds.add(id);
    }
  }

  const shots: DraftShotFromBeat[] = orderedBuckets.map((bucket, index) => {
    const ownedIds = new Set(bucket.sourceIds);
    const frameTitle = bucket.frame?.title?.trim();

    let slug: string | undefined;
    let action = "";
    const extraCardNotes: string[] = [];

    if (bucket.cards.length > 0) {
      const [first, ...rest] = bucket.cards;
      const parsed = splitBeatText(first.content, frameTitle);
      slug = parsed.slug;
      action = parsed.action;
      for (const extra of rest) {
        const text = extra.content.trim();
        if (text) {
          extraCardNotes.push(text);
        }
      }
    } else if (frameTitle) {
      slug = frameTitle;
      action = stillCaption(bucket.still) || frameTitle;
    } else {
      action = stillCaption(bucket.still) || `Shot ${index + 1}`;
    }

    if (!action.trim()) {
      action = slug || stillCaption(bucket.still) || `Shot ${index + 1}`;
    }

    const noteLines: string[] = [...extraCardNotes];

    // 1. Pinned notes attached to any item in this beat (card, frame, or still).
    for (const item of board.items) {
      if (isPinnedNote(item) && item.parentId && ownedIds.has(item.parentId)) {
        if (item.content.trim()) {
          noteLines.push(item.content.trim());
        }
      }
    }

    // 2. Ink stroke words drawn on any item in this beat.
    for (const item of board.items) {
      if (item.type === "ink" && item.parentId && ownedIds.has(item.parentId)) {
        const strokeText = item.text?.trim();
        if (strokeText) {
          noteLines.push(strokeText);
        }
      }
    }

    // 3. Connected annotation notes and arrow labels.
    for (const rel of annotationRels) {
      const sourceOwned = ownedIds.has(rel.source);
      const targetOwned = ownedIds.has(rel.target);
      if (!sourceOwned && !targetOwned) {
        continue;
      }
      if (sourceOwned && targetOwned) {
        if (rel.label?.trim()) {
          noteLines.push(rel.label.trim());
        }
        continue;
      }
      const otherId = sourceOwned ? rel.target : rel.source;
      const other = byId.get(otherId);
      if (!other) {
        continue;
      }
      if (
        (other.type === "note" || other.type === "text") &&
        (!allBeatPrimaryIds.has(other.id) || remarkNoteIds.has(other.id))
      ) {
        const formatted = formatAnnotatedText(rel.label, other.content);
        if (formatted) {
          noteLines.push(formatted);
        }
      }
    }

    const mergedNotes = dedupeLines(noteLines);

    const draftShot: DraftShotFromBeat = {
      index,
      action,
      still: bucket.still,
      sourceIds: bucket.sourceIds
    };
    if (slug) {
      draftShot.slug = slug;
    }
    if (mergedNotes.length > 0) {
      draftShot.notes = mergedNotes.join("\n");
    }
    return draftShot;
  });

  // Fallback title from an unselected frame that encloses all ordered beats.
  let enclosingTitle: string | undefined;
  if (!outerFrame?.title?.trim() && !headingTitle && orderedBuckets.length > 0) {
    const commonFrame = allFrames
      .filter(
        (frame) =>
          frame.title.trim().length > 0 &&
          orderedBuckets.every((bucket) => contains(rectOf(frame), bucket.rect))
      )
      .sort((a, b) => a.width * a.height - b.width * b.height)[0];
    enclosingTitle = commonFrame?.title.trim();
  }

  return {
    title: resolveDefaultTitle(
      outerFrame?.title?.trim() || headingTitle || enclosingTitle,
      board.title
    ),
    shots
  };
};

/**
 * Whether the current selection can be turned into a storyboard (a multi-item
 * selection with at least one convertible beat, or a frame holding beats).
 */
export const canMakeStoryboardFromSelection = (
  board: BeatBoardInput,
  selectedIds: readonly string[]
): boolean => {
  if (selectedIds.length === 0) {
    return false;
  }
  const selectedSet = new Set(selectedIds);
  const selected = board.items.filter(
    (item) => selectedSet.has(item.id) && isBeatEligible(item)
  );
  if (selected.length === 0) {
    return false;
  }
  const singleFrame = selected.length === 1 && selected[0].type === "frame";
  if (selected.length < 2 && !singleFrame) {
    return false;
  }
  const { shots } = beatsToShots(board, selectedIds);
  return shots.length >= 1;
};
