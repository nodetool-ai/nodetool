/**
 * transcriptOps — the clip↔text projection and the pure edits behind it.
 *
 * Descript's core trick is that the transcript is an editable *index* over the
 * media, not a separate document. Here that means the timeline's **clips are
 * the single source of truth** and the transcript is *projected* from the
 * word-level captions the clips carry. `buildTranscriptDoc` walks the
 * transcript-bearing clips in timeline order and emits word tokens with
 * absolute timings; every text operation maps back to a clip cut / move /
 * relabel and commits through `TimelineStore.setTranscriptAndClips` so one user
 * action lands as one coherent edit (and one undo entry).
 *
 * Word timings are clip-local (relative to `clip.startMs`), so splitting,
 * moving, or re-flowing a clip never rewrites the words — they travel with the
 * clip and stay valid against its new position.
 *
 * Nothing here touches the DOM, the network, or any store — it is trivially
 * unit-testable, mirroring `sceneModel`.
 */

import { activeLoopMs, unrollLoopedClip } from "./clipLoop.js";
import { createTimeOrderedUuid, makeClip } from "./defaults.js";
import { isGroupClip } from "./group.js";
import { DEFAULT_TEMPO } from "./midi/tempo.js";
import { splitClip } from "./splitClip.js";
import type {
  CaptionWord,
  CaptionWordKind,
  ClipStatus,
  TimelineClip,
  TranscriptLine
} from "./types.js";

/** Beat length used before a line's voiceover has been generated/probed. */
export const PLACEHOLDER_BEAT_MS = 3000;

// ── Projected document ───────────────────────────────────────────────────────

/** How a transcript segment's media was produced. */
export type TranscriptSegmentKind = "generated" | "imported";

/** One word of the projected transcript, located on the absolute timeline. */
interface TranscriptToken {
  /** The media clip this word indexes into (the span a cut would remove). */
  clipId: string;
  /** Index of the word within `clip.caption.words`. */
  wordIndex: number;
  text: string;
  /** Absolute timeline start = `clip.startMs + word.startMs`. */
  startMs: number;
  /** Absolute timeline end = `clip.startMs + word.endMs`. */
  endMs: number;
  kind: CaptionWordKind;
  confidence?: number;
}

/**
 * A paragraph of the transcript: a maximal run of consecutive transcript clips
 * that share a `paragraphId` (so the two halves of an interior word-deletion
 * read as one paragraph, while distinct authored beats stay separate). It is
 * the unit the editor renders as a block and a whole-paragraph delete / reorder
 * operates on; each token still carries its own `clipId` so word edits map to
 * the right media span.
 */
export interface TranscriptSegment {
  /**
   * Stable id, unique across the doc. Normally the paragraph key (shared
   * `paragraphId` of its clips); when that same `paragraphId` recurs in a
   * later, non-contiguous group (a differently-paragraphed clip lands between
   * two pieces of the same paragraph), later occurrences get a `#n` suffix so
   * no two segments ever share an id — segment ids back React keys and
   * DOM-ref map keys downstream (see `ScriptLane`).
   */
  id: string;
  /** Backing clips, in timeline order. A single draft, or 1..n voiced pieces. */
  clipIds: string[];
  kind: TranscriptSegmentKind;
  speaker?: string;
  startMs: number;
  endMs: number;
  /** True when the paragraph is one un-voiced draft beat (no words yet). */
  isDraft: boolean;
  /** For a draft segment, the un-aligned text to show (the TTS prompt). */
  draftText: string;
  /** Generation / transcription status (failed if any piece failed). */
  status: ClipStatus;
  tokens: TranscriptToken[];
}

/** The transcript projected from the timeline's clips. */
export interface TranscriptDoc {
  segments: TranscriptSegment[];
  /** End of the last transcript clip on the timeline. */
  durationMs: number;
}

interface ReflowedClips {
  clips: TimelineClip[];
  /** Total timeline length after the edit. */
  durationMs: number;
}

// ── Clip classification ──────────────────────────────────────────────────────

/** The clip is a generated voiceover beat (TTS), voiced or still a draft. */
export function isVoiceoverBeat(clip: TimelineClip): boolean {
  return clip.bindingKind === "text-to-audio";
}

/** The clip carries transcribed words. */
export function hasWords(clip: TimelineClip): boolean {
  return (clip.caption?.words?.length ?? 0) > 0;
}

/**
 * A clip belongs to the transcript when it carries a caption (words, or an
 * imported clip awaiting transcription) or is a voiceover beat awaiting
 * generation. Plain media with no caption (background music, B-roll dragged
 * straight onto a track) is excluded.
 */
export function isTranscriptClip(clip: TimelineClip): boolean {
  return clip.caption !== undefined || isVoiceoverBeat(clip);
}

// ── Projection ───────────────────────────────────────────────────────────────

/**
 * Non-lexical disfluencies that filler-word removal targets by default. Kept
 * conservative (clear non-words only) so removal never eats meaningful speech;
 * context-dependent fillers like "like" / "so" / "you know" are deliberately
 * excluded.
 */
const FILLER_WORDS = new Set([
  "um",
  "umm",
  "uh",
  "uhh",
  "uhm",
  "erm",
  "er",
  "eh",
  "ah",
  "hmm",
  "mhm",
  "mm",
  "uh-huh",
  "mm-hmm"
]);

/** Normalize a token for filler matching: lowercase, trim trailing punctuation. */
function normalizeToken(text: string): string {
  return text.toLowerCase().replace(/[.,!?;:]+$/, "").trim();
}

/** Whether a word reads as a filler ("um", "uh", …). */
export function isFillerWord(text: string): boolean {
  return FILLER_WORDS.has(normalizeToken(text));
}

/** A word's effective kind: its explicit kind, else filler-or-word by lexicon. */
function normalizeKind(word: CaptionWord): CaptionWordKind {
  return word.kind ?? (isFillerWord(word.word) ? "filler" : "word");
}

/** Order transcript clips by timeline position, with a stable id tie-break. */
function byTimeline(a: TimelineClip, b: TimelineClip): number {
  return a.startMs - b.startMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The paragraph a clip belongs to — its `paragraphId`, or itself when unset. */
function paragraphKey(clip: TimelineClip): string {
  return clip.paragraphId ?? clip.id;
}

/** End of the last clip of any kind — the transcript's covered length. */
function maxEnd(clips: TimelineClip[]): number {
  return clips.reduce((max, c) => Math.max(max, c.startMs + c.durationMs), 0);
}

function buildSegment(id: string, members: TimelineClip[]): TranscriptSegment {
  const tokens: TranscriptToken[] = [];
  for (const clip of members) {
    const offset = clip.startMs;
    (clip.caption?.words ?? []).forEach((word, wordIndex) => {
      tokens.push({
        clipId: clip.id,
        wordIndex,
        text: word.word,
        startMs: offset + word.startMs,
        endMs: offset + word.endMs,
        kind: normalizeKind(word),
        confidence: word.confidence
      });
    });
  }

  const first = members[0];
  const last = members[members.length - 1];
  // A draft is an un-voiced authored beat; an imported clip awaiting
  // transcription is not a draft (it has no prompt to edit).
  const isDraft =
    members.length === 1 &&
    tokens.length === 0 &&
    first.sourceType !== "imported";
  return {
    id,
    clipIds: members.map((c) => c.id),
    kind: first.sourceType === "imported" ? "imported" : "generated",
    speaker: first.speaker,
    startMs: first.startMs,
    endMs: last.startMs + last.durationMs,
    isDraft,
    draftText: isDraft ? (first.prompt ?? "") : "",
    status: members.some((c) => c.status === "failed") ? "failed" : first.status,
    tokens
  };
}

/**
 * `buildTranscriptDoc` runs per store publish from three consumers
 * (`ScriptLane`, `TranscriptPanel`, `TranscriptEditor`'s `SyncPlugin`) and its
 * own recursive callers (`fillerRanges`, `reconcileTranscript`). Clips arrays
 * are never mutated in place (every mutation in this module and in
 * `TimelineStore` replaces the array), so the same array reference always
 * projects to the same doc — safe to memoize by identity. A `WeakMap` lets
 * both the array and its cached doc be collected together once the array is
 * no longer referenced.
 */
const transcriptDocCache = new WeakMap<readonly TimelineClip[], TranscriptDoc>();

/**
 * Project the editable transcript from the timeline's clips. Consecutive clips
 * sharing a `paragraphId` collapse into one paragraph (segment); each word
 * becomes an absolute-timed token tagged with its source clip. The result is
 * the read model the editor renders and the map a click-to-seek / select /
 * delete uses to translate text positions back to the timeline.
 */
export function buildTranscriptDoc(clips: TimelineClip[]): TranscriptDoc {
  const cached = transcriptDocCache.get(clips);
  if (cached) return cached;

  const sorted = clips.filter(isTranscriptClip).sort(byTimeline);
  const segments: TranscriptSegment[] = [];
  // A paragraphId can recur in more than one non-contiguous group (a clip
  // with a different paragraphId lands between two pieces of the same
  // paragraph) — track how many groups each key has produced so far and
  // disambiguate every group after the first, keeping ids unique doc-wide.
  const occurrences = new Map<string, number>();

  let i = 0;
  while (i < sorted.length) {
    const key = paragraphKey(sorted[i]);
    const members: TimelineClip[] = [];
    while (i < sorted.length && paragraphKey(sorted[i]) === key) {
      members.push(sorted[i]);
      i += 1;
    }
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    const id = occurrence === 0 ? key : `${key}#${occurrence}`;
    segments.push(buildSegment(id, members));
  }

  const doc: TranscriptDoc = { segments, durationMs: maxEnd(sorted) };
  transcriptDocCache.set(clips, doc);
  return doc;
}

// ── Layout ───────────────────────────────────────────────────────────────────

function beatLength(clip: TimelineClip): number {
  return clip.durationMs > 0 ? clip.durationMs : PLACEHOLDER_BEAT_MS;
}

/** Length a transcript clip takes in the layout: a beat's placeholder until voiced. */
function layoutLength(clip: TimelineClip): number {
  return isVoiceoverBeat(clip) ? beatLength(clip) : clip.durationMs;
}

/** End of the last transcript clip — where the next paragraph is appended. */
export function transcriptEndMs(clips: TimelineClip[]): number {
  return maxEnd(clips.filter(isTranscriptClip));
}

/**
 * The audio track a new voiceover paragraph lands on: the track already
 * carrying the voiceover (its last transcript audio clip), else an audio track
 * named "Voiceover", else the first audio track. A linked cut puts its shot
 * audio on the first audio track, so "first audio track" alone would drop a
 * recording or a new line among the shots' sound.
 */
export function voiceoverTrackId(
  clips: TimelineClip[],
  tracks: ReadonlyArray<{ id: string; type: string; name?: string }>
): string | undefined {
  const audioTracks = tracks.filter((t) => t.type === "audio");
  const audioIds = new Set(audioTracks.map((t) => t.id));
  const voiced = clips
    .filter((c) => isTranscriptClip(c) && audioIds.has(c.trackId))
    .sort(byTimeline);
  // Without a voiceover, only an empty audio track will do: a new beat on the
  // music track would sit on top of the music.
  const used = new Set(clips.map((c) => c.trackId));
  return (
    voiced[voiced.length - 1]?.trackId ??
    audioTracks.find((t) => t.name === "Voiceover")?.id ??
    audioTracks.find((t) => !used.has(t.id))?.id
  );
}

/**
 * Re-lay the transcript after a beat changed length or the paragraphs were
 * reordered. Transcript clips (voiceover beats and imported recordings with
 * captions) form one sequence in timeline order, or in `orderedClipIds` order
 * when given. Each clip keeps the offset it has from the end of the clip
 * before it, so pauses, a recording placed between two beats, and lines parked
 * inside their shots all stay where they are; when a clip grows or shrinks,
 * everything after it moves by the difference. A draft beat with no length
 * takes `PLACEHOLDER_BEAT_MS`. Words are clip-local so they need no rewrite.
 * Clips outside the transcript (B-roll, music, shots) keep their positions.
 *
 * `previousDurations` gives the length a clip had when the current offsets
 * were laid out, for a caller that already wrote the new length (voicing
 * probes the real duration before it re-lays the beats).
 *
 * `durationMs` is the end of the last clip of *any* kind, so imported media
 * extending past the voiceover still counts toward the sequence length.
 */
export function reflowGenerated(
  clips: TimelineClip[],
  orderedClipIds?: string[],
  previousDurations?: ReadonlyMap<string, number>
): ReflowedClips {
  const timeOrder = clips.filter(isTranscriptClip).sort(byTimeline);

  const offsets = new Map<string, number>();
  let previousEnd = 0;
  for (const clip of timeOrder) {
    offsets.set(clip.id, clip.startMs - previousEnd);
    previousEnd =
      clip.startMs + (previousDurations?.get(clip.id) ?? clip.durationMs);
  }

  let ordered: TimelineClip[];
  if (orderedClipIds) {
    const byId = new Map(timeOrder.map((c) => [c.id, c]));
    ordered = orderedClipIds
      .map((id) => byId.get(id))
      .filter((c): c is TimelineClip => c !== undefined);
    const orderedSet = new Set(orderedClipIds);
    for (const clip of timeOrder) {
      if (!orderedSet.has(clip.id)) ordered.push(clip);
    }
  } else {
    ordered = timeOrder;
  }

  const patched = new Map<string, TimelineClip>();
  let cursor = 0;
  let lastStart = 0;
  for (const clip of ordered) {
    const startMs = Math.max(0, lastStart, cursor + (offsets.get(clip.id) ?? 0));
    const durationMs = layoutLength(clip);
    if (clip.startMs !== startMs || clip.durationMs !== durationMs) {
      patched.set(clip.id, { ...clip, startMs, durationMs });
    }
    lastStart = startMs;
    cursor = startMs + durationMs;
  }

  const nextClips = patched.size
    ? clips.map((c) => patched.get(c.id) ?? c)
    : clips;
  return { clips: nextClips, durationMs: maxEnd(nextClips) };
}

// ── Word-level editing ops ───────────────────────────────────────────────────

/** A reference to a single transcript word — a selection endpoint. */
export interface TokenRef {
  clipId: string;
  wordIndex: number;
}

/**
 * Resolve a word selection (two endpoints, in any order) against a projected
 * document to the absolute time span it covers and the tokens within it.
 * Returns null when either endpoint is no longer present (e.g. after an edit).
 */
export function resolveSelectionRange(
  doc: TranscriptDoc,
  anchor: TokenRef,
  focus: TokenRef
): { startMs: number; endMs: number; tokens: TranscriptToken[] } | null {
  const flat = doc.segments.flatMap((s) => s.tokens);
  const findIndex = (ref: TokenRef): number =>
    flat.findIndex(
      (t) => t.clipId === ref.clipId && t.wordIndex === ref.wordIndex
    );
  const a = findIndex(anchor);
  const b = findIndex(focus);
  if (a === -1 || b === -1) return null;
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const tokens = flat.slice(lo, hi + 1);
  return {
    startMs: tokens[0].startMs,
    endMs: tokens[tokens.length - 1].endMs,
    tokens
  };
}

/**
 * Clips a transcript edit must leave exactly where they are: the ids of clips
 * whose edit unit holds a lock (clip, track, link or group).
 */
export interface TranscriptEditLocks {
  lockedClipIds?: ReadonlySet<string>;
}

/**
 * Whether [startMs, endMs) covers any word of a locked clip. A transcript
 * deletion over such a word is refused outright: cutting around the locked
 * clip would still ripple every other track while the word stays put.
 */
function overlapsLockedWords(
  clips: TimelineClip[],
  startMs: number,
  endMs: number,
  locks: TranscriptEditLocks
): boolean {
  const locked = locks.lockedClipIds;
  if (!locked || locked.size === 0) return false;
  return clips.some(
    (clip) =>
      locked.has(clip.id) &&
      (clip.caption?.words ?? []).some(
        (w) => clip.startMs + w.startMs < endMs && clip.startMs + w.endMs > startMs
      )
  );
}

/** Whether `clip` can be cut by `splitClip` (a time remap refuses a cut). */
function isCuttable(clip: TimelineClip): boolean {
  return clip.timeRemap === undefined;
}

/**
 * The head remnant of `clip`, keeping clip-local [0, lengthMs). Built with
 * `splitClip` so fades, transitions, animations and captions follow the same
 * rules as a timeline cut. The head keeps the original id.
 */
function headRemnant(clip: TimelineClip, lengthMs: number): TimelineClip {
  const [head] = splitClip(clip, clip.startMs + lengthMs);
  return { ...head, id: clip.id };
}

/** The tail remnant of `clip`, keeping clip-local [fromMs, dur), placed at `startMs`. */
function tailRemnant(
  clip: TimelineClip,
  fromMs: number,
  startMs: number
): TimelineClip {
  const [, tail] = splitClip(clip, clip.startMs + fromMs);
  return { ...tail, startMs };
}

/**
 * Relinks the remnants on one side of a cut: one fresh `linkId` per original
 * link group, so the head halves of a linked pair stay linked to each other but
 * not to the tail halves (mirrors the store's link-aware split). Unlinked
 * clips pass through.
 */
function sideRelinker(): (clip: TimelineClip) => TimelineClip {
  const byGroup = new Map<string, string>();
  return (clip) => {
    if (clip.linkId === undefined) return clip;
    let linkId = byGroup.get(clip.linkId);
    if (linkId === undefined) {
      linkId = createTimeOrderedUuid();
      byGroup.set(clip.linkId, linkId);
    }
    return { ...clip, linkId };
  };
}

/**
 * Tracks whose clips stay in place across an edit touching `[startMs, endMs)`:
 * any track carrying a locked clip at or after `startMs`, or a non-cuttable
 * (time-remapped) clip overlapping the cut. Shifting other clips on that track
 * would move them onto the clip that cannot follow.
 */
function heldTracksForRange(
  clips: readonly TimelineClip[],
  startMs: number,
  endMs: number,
  locks: TranscriptEditLocks
): Set<string> {
  const heldTracks = new Set<string>();
  for (const clip of clips) {
    const cStart = clip.startMs;
    const cEnd = clip.startMs + clip.durationMs;
    if (cEnd <= startMs) continue;
    if (
      locks.lockedClipIds?.has(clip.id) ||
      (!isCuttable(clip) && cStart < endMs)
    ) {
      heldTracks.add(clip.trackId);
    }
  }
  return heldTracks;
}

/** Unroll an actively looped clip into plain copies before cutting or slicing. */
function expandIfLooped(clip: TimelineClip): TimelineClip[] {
  const loopMs = activeLoopMs(clip);
  if (loopMs === undefined) return [clip];
  return unrollLoopedClip(clip, DEFAULT_TEMPO.bpm, loopMs, {
    newId: createTimeOrderedUuid
  });
}

/**
 * Ripple-delete the absolute time span [startMs, endMs) across every track:
 * clips fully inside are dropped, clips overlapping an edge are trimmed (their
 * words partitioned and the tail's rebased), and everything after shifts left
 * by the span length so the gap closes — the "editing text = editing media"
 * core. B-roll on other tracks ripples too, keeping the composition in sync.
 * A track with a locked clip at or after the cut, or a time-remapped clip over
 * it, stays as it is. Groups shrink to what is left of their window.
 */
export function rippleDeleteRange(
  clips: TimelineClip[],
  startMs: number,
  endMs: number,
  locks: TranscriptEditLocks = {}
): ReflowedClips {
  if (endMs <= startMs || overlapsLockedWords(clips, startMs, endMs, locks)) {
    return { clips, durationMs: maxEnd(clips) };
  }
  const span = endMs - startMs;
  // Where a time before the cut, inside it or after it lands once it is removed.
  const shifted = (t: number): number =>
    t <= startMs ? t : t >= endMs ? t - span : startMs;
  const heldTracks = heldTracksForRange(clips, startMs, endMs, locks);
  const next: TimelineClip[] = [];
  const removedGroups = new Map<string, string | undefined>();
  const relinkHead = sideRelinker();
  const relinkTail = sideRelinker();

  for (const clip of clips) {
    const cStart = clip.startMs;
    const cEnd = clip.startMs + clip.durationMs;

    if (cEnd <= startMs || heldTracks.has(clip.trackId)) {
      next.push(clip); // entirely before the cut, or on a held track: never cut or moved
      continue;
    }
    if (cStart >= endMs) {
      next.push({ ...clip, startMs: cStart - span }); // entirely after → ripple
      continue;
    }
    if (isGroupClip(clip)) {
      // A group is a transform parent, not media: it spans what is left of
      // its window. A group inside the cut goes, and its children move to its
      // parent.
      const from = shifted(cStart);
      const to = shifted(cEnd);
      if (to > from) {
        next.push({ ...clip, startMs: from, durationMs: to - from });
      } else {
        removedGroups.set(clip.id, clip.parentId);
      }
      continue;
    }

    // Overlaps the cut: unroll an active loop into plain copies first so each
    // repeat keeps its real source window, then keep head/tail remnants.
    for (const piece of expandIfLooped(clip)) {
      const pStart = piece.startMs;
      const pEnd = piece.startMs + piece.durationMs;
      if (pEnd <= startMs) {
        next.push(piece);
        continue;
      }
      if (pStart >= endMs) {
        next.push({ ...piece, startMs: pStart - span });
        continue;
      }
      const headLen = Math.max(0, startMs - pStart);
      const tailFromLocal = Math.min(piece.durationMs, endMs - pStart);
      if (headLen > 0) next.push(relinkHead(headRemnant(piece, headLen)));
      if (piece.durationMs - tailFromLocal > 0) {
        next.push(relinkTail(tailRemnant(piece, tailFromLocal, startMs)));
      }
      // Neither remnant → the piece was fully covered and is dropped.
    }
  }

  const reparented =
    removedGroups.size === 0
      ? next
      : next.map((clip) => {
          if (clip.parentId === undefined || !removedGroups.has(clip.parentId)) {
            return clip;
          }
          let parent: string | undefined = clip.parentId;
          // Bounded: a parent cycle among removed groups must not loop.
          for (
            let step = 0;
            step <= removedGroups.size && parent !== undefined && removedGroups.has(parent);
            step++
          ) {
            parent = removedGroups.get(parent);
          }
          if (parent !== undefined && removedGroups.has(parent)) parent = undefined;
          const { parentId: _removed, ...rest } = clip;
          return parent ? { ...rest, parentId: parent } : rest;
        });

  return { clips: reparented, durationMs: maxEnd(reparented) };
}

/**
 * Change a single word's text without touching its timing or media — Descript's
 * "correct the transcript without changing the audio": you are fixing the
 * label, not the timestamped media behind it.
 */
export function relabelWord(
  clips: TimelineClip[],
  clipId: string,
  wordIndex: number,
  text: string
): TimelineClip[] {
  const target = clips.find((c) => c.id === clipId);
  // Nothing to relabel (clip gone, no caption, out-of-range index, or the
  // text is already what's stored) → return the same array so the commit is a
  // no-op and avoids a needless full-array allocation + re-render.
  if (
    !target ||
    !target.caption ||
    wordIndex < 0 ||
    wordIndex >= target.caption.words.length ||
    target.caption.words[wordIndex].word === text
  ) {
    return clips;
  }
  return clips.map((c) => {
    if (c.id !== clipId || !c.caption) return c;
    const words = c.caption.words.map((w, i) =>
      i === wordIndex ? { ...w, word: text } : w
    );
    return { ...c, caption: { ...c.caption, words } };
  });
}

/** Absolute time spans of every filler word in the projected transcript. */
function fillerRanges(clips: TimelineClip[]): Array<{ startMs: number; endMs: number }> {
  return buildTranscriptDoc(clips)
    .segments.flatMap((s) => s.tokens)
    .filter((t) => t.kind === "filler")
    .map((t) => ({ startMs: t.startMs, endMs: t.endMs }));
}

/**
 * Ripple-cut every filler word ("um", "uh", …) in one pass. Ranges are removed
 * right-to-left so each deletion leaves the earlier (left) ranges' absolute
 * times valid — the bulk version of {@link rippleDeleteRange}.
 */
export function removeFillers(
  clips: TimelineClip[],
  locks: TranscriptEditLocks = {}
): ReflowedClips {
  const ranges = fillerRanges(clips).sort((a, b) => b.startMs - a.startMs);
  let result = clips;
  let durationMs = maxEnd(clips);
  for (const range of ranges) {
    const out = rippleDeleteRange(result, range.startMs, range.endMs, locks);
    result = out.clips;
    durationMs = out.durationMs;
  }
  return { clips: result, durationMs };
}

// ── Reconcile a freeform text edit back to the media ─────────────────────────

/** One transcript word still present in the editor, with its current text. */
interface SurvivingWord {
  clipId: string;
  wordIndex: number;
  text: string;
}

/**
 * What the editor showed when it was last seeded from the clips. Clips can
 * change while the editor has focus (a split gives new ids, a voicing or
 * transcription rewrites words), and those changes are not in the editor tree.
 * A token or draft missing from this snapshot was never in the editor, so its
 * absence from the edit is not a deletion.
 */
export interface SeededTranscript {
  /** {@link seededTokenKey} of every word the editor was seeded with. */
  tokenKeys: ReadonlySet<string>;
  /** Ids of the draft beats the editor was seeded with. */
  draftIds: ReadonlySet<string>;
}

/** Identity of a word as seeded: its source position, text and timing. */
function seededTokenKey(tok: TranscriptToken): string {
  return `${tok.clipId}:${tok.wordIndex}:${tok.startMs}-${tok.endMs}:${tok.text}`;
}

/** Snapshot the words and drafts an editor seeded from `clips` shows. */
export function snapshotSeededTranscript(clips: TimelineClip[]): SeededTranscript {
  return {
    tokenKeys: new Set(
      buildTranscriptDoc(clips)
        .segments.flatMap((s) => s.tokens)
        .map(seededTokenKey)
    ),
    draftIds: new Set(clips.filter(isDraftBeat).map((c) => c.id))
  };
}

/**
 * Reconcile a freeform edit of the transcript text back onto the clips. Given
 * the words that survived the edit (each still tagged with its source word and
 * carrying its possibly-edited text), this:
 *   1. relabels surviving words whose text changed (label only — no media move,
 *      matching Descript's "fix the transcript without changing the audio"),
 *   2. ripple-cuts the words that were deleted from the text (right-to-left so
 *      the earlier ranges stay valid as the later ones are removed).
 * New text typed between words is folded into the adjacent word upstream (so it
 * arrives here as a relabel); authoring brand-new audio stays an explicit
 * "add line" → voice action.
 *
 * With `seededTokenKeys`, only words the editor was seeded with are relabeled
 * or cut; words that appeared or changed since seeding are left alone.
 */
export function reconcileTranscript(
  clips: TimelineClip[],
  survivors: SurvivingWord[],
  locks: TranscriptEditLocks = {},
  seededTokenKeys?: ReadonlySet<string>
): ReflowedClips {
  const doc = buildTranscriptDoc(clips);
  const tokens = doc.segments.flatMap((s) => s.tokens);
  const isSeeded = (tok: TranscriptToken): boolean =>
    !seededTokenKeys || seededTokenKeys.has(seededTokenKey(tok));
  const key = (clipId: string, wordIndex: number): string =>
    `${clipId}:${wordIndex}`;
  const survivingText = new Map(
    survivors.map((s) => [key(s.clipId, s.wordIndex), s.text])
  );

  // 1. Relabels (geometry unchanged, so token times stay valid for step 2).
  let next = clips;
  for (const tok of tokens) {
    const edited = survivingText.get(key(tok.clipId, tok.wordIndex));
    if (edited === undefined || !isSeeded(tok)) continue;
    const trimmed = edited.trim();
    if (trimmed && trimmed !== tok.text) {
      next = relabelWord(next, tok.clipId, tok.wordIndex, trimmed);
    }
  }

  // 2. Ripple-cut removed words, latest first. Adjacent removed words become
  // one span so the silence between them goes too, instead of surviving as a
  // tiny clip fragment.
  const spans: Array<{ clipId: string; startMs: number; endMs: number }> = [];
  let previousRemoved = false;
  for (const tok of tokens) {
    const isRemoved =
      isSeeded(tok) && !survivingText.has(key(tok.clipId, tok.wordIndex));
    if (isRemoved) {
      const last = spans[spans.length - 1];
      if (previousRemoved && last && last.clipId === tok.clipId) {
        last.startMs = Math.min(last.startMs, tok.startMs);
        last.endMs = Math.max(last.endMs, tok.endMs);
      } else {
        spans.push({
          clipId: tok.clipId,
          startMs: tok.startMs,
          endMs: tok.endMs
        });
      }
    }
    previousRemoved = isRemoved;
  }
  const removed = spans.sort((a, b) => b.startMs - a.startMs);

  let durationMs = doc.durationMs;
  for (const range of removed) {
    const out = rippleDeleteRange(next, range.startMs, range.endMs, locks);
    next = out.clips;
    durationMs = out.durationMs;
  }

  return { clips: next, durationMs };
}

/** The structured result of reading a freeform edit out of the editor. */
export interface EditorEdits {
  /** Voiced words still present, with their (possibly edited) text. */
  survivors: SurvivingWord[];
  /** Existing draft beats still present, with their current prompt text. */
  draftUpdates: Array<{ clipId: string; text: string }>;
  /** Text in word-less, draft-less paragraphs — brand-new lines to author. */
  newDraftTexts: string[];
}

/** Whether a clip is an un-voiced authored beat (a draft awaiting voicing). */
function isDraftBeat(clip: TimelineClip): boolean {
  return isVoiceoverBeat(clip) && !hasWords(clip);
}

/**
 * Close the gaps left by removed draft beats: voiceover beats on the same
 * track that start at or after a removed draft's end shift left by its length.
 * Every other clip, and every gap the edit did not create, stays put.
 */
function removeDraftBeats(
  clips: TimelineClip[],
  removedIds: ReadonlySet<string>
): TimelineClip[] {
  const gone = clips
    .filter((c) => removedIds.has(c.id))
    .sort((a, b) => b.startMs - a.startMs);
  let next = clips.filter((c) => !removedIds.has(c.id));
  for (const draft of gone) {
    const end = draft.startMs + draft.durationMs;
    next = next.map((c) =>
      isVoiceoverBeat(c) && c.trackId === draft.trackId && c.startMs >= end
        ? { ...c, startMs: c.startMs - draft.durationMs }
        : c
    );
  }
  return next;
}

/**
 * Apply a whole freeform edit to the clips in one transform: reconcile voiced
 * words (relabel + ripple-cut), update existing draft prompts, drop drafts
 * whose text was deleted (closing only their gaps), and append draft beats for
 * newly-typed lines after the last paragraph. Beats the edit did not add or remove
 * keep their starts and the gaps between them. Returns the same array when
 * nothing changed. With `seeded`, only words and drafts the editor was seeded
 * with can be cut or removed.
 */
export function applyEditorEdits(
  clips: TimelineClip[],
  edits: EditorEdits,
  audioTrackId: string,
  locks: TranscriptEditLocks = {},
  seeded?: SeededTranscript
): ReflowedClips {
  let next = reconcileTranscript(
    clips,
    edits.survivors,
    locks,
    seeded?.tokenKeys
  ).clips;

  // Existing drafts: write back the edited prompt.
  const updateById = new Map(edits.draftUpdates.map((d) => [d.clipId, d.text.trim()]));
  const promptChanged = (c: TimelineClip): boolean =>
    updateById.has(c.id) && (c.prompt ?? "") !== updateById.get(c.id);
  if (next.some(promptChanged)) {
    next = next.map((c) =>
      promptChanged(c) ? { ...c, prompt: updateById.get(c.id) } : c
    );
  }

  // Drafts whose text was deleted entirely are removed.
  const kept = new Set(edits.draftUpdates.map((d) => d.clipId));
  const removed = new Set(
    clips
      .filter(isDraftBeat)
      .map((c) => c.id)
      .filter((id) => !kept.has(id) && (!seeded || seeded.draftIds.has(id)))
  );
  if (removed.size > 0) next = removeDraftBeats(next, removed);

  // Newly-typed lines become draft beats to voice.
  for (const text of edits.newDraftTexts) {
    const trimmed = text.trim();
    if (!trimmed) continue;
    const id = createTimeOrderedUuid();
    next = [
      ...next,
      makeClip({
        id,
        paragraphId: id,
        name: trimmed.slice(0, 40),
        trackId: audioTrackId,
        startMs: transcriptEndMs(next),
        durationMs: PLACEHOLDER_BEAT_MS,
        mediaType: "audio",
        sourceType: "generated",
        bindingKind: "text-to-audio",
        prompt: trimmed,
        status: "draft"
      })
    ];
  }

  return { clips: next, durationMs: maxEnd(next) };
}

// ── Move (cut / paste a word range) ──────────────────────────────────────────

interface CutResult extends ReflowedClips {
  /** The removed media as standalone, 0-based clips ready to paste elsewhere. */
  extracted: TimelineClip[];
}

/** The middle slice of `clip` (clip-local [loMs, hiMs)), placed at `blockMs`. */
function midRemnant(
  clip: TimelineClip,
  loMs: number,
  hiMs: number,
  blockMs: number
): TimelineClip {
  let slice = clip;
  if (loMs > 0) {
    [, slice] = splitClip(slice, clip.startMs + loMs);
  }
  if (hiMs < clip.durationMs) {
    [slice] = splitClip(slice, clip.startMs + hiMs);
  }
  return {
    ...slice,
    id: createTimeOrderedUuid(),
    startMs: blockMs
  };
}

/**
 * Ripple-delete [startMs, endMs) like {@link rippleDeleteRange}, but also return
 * the removed media as a 0-based block of clips — the "cut" half of a move.
 */
export function cutWordRange(
  clips: TimelineClip[],
  startMs: number,
  endMs: number,
  locks: TranscriptEditLocks = {}
): CutResult {
  if (endMs <= startMs || overlapsLockedWords(clips, startMs, endMs, locks)) {
    return { clips, durationMs: maxEnd(clips), extracted: [] };
  }
  const heldTracks = heldTracksForRange(clips, startMs, endMs, locks);
  const extracted: TimelineClip[] = [];
  for (const clip of clips) {
    if (heldTracks.has(clip.trackId) || isGroupClip(clip)) {
      continue;
    }
    const cStart = clip.startMs;
    const cEnd = clip.startMs + clip.durationMs;
    if (cEnd <= startMs || cStart >= endMs) {
      continue;
    }
    for (const piece of expandIfLooped(clip)) {
      const pStart = piece.startMs;
      const pEnd = piece.startMs + piece.durationMs;
      const lo = Math.max(pStart, startMs);
      const hi = Math.min(pEnd, endMs);
      if (hi <= lo) continue;
      extracted.push(midRemnant(piece, lo - pStart, hi - pStart, lo - startMs));
    }
  }
  extracted.sort(byTimeline);
  const removed = rippleDeleteRange(clips, startMs, endMs, locks);
  return { clips: removed.clips, durationMs: removed.durationMs, extracted };
}

/**
 * Ripple-insert a 0-based `block` of clips at `targetMs`: clips at or after the
 * target shift right by the block length (splitting any clip straddling it),
 * then the block is placed at the target. The paste half of a move.
 */
export function pasteClipsAt(
  clips: TimelineClip[],
  targetMs: number,
  block: TimelineClip[],
  locks: TranscriptEditLocks = {}
): ReflowedClips {
  if (block.length === 0) return { clips, durationMs: maxEnd(clips) };
  const heldTracks = heldTracksForRange(clips, targetMs, targetMs, locks);
  if (block.some((b) => heldTracks.has(b.trackId))) {
    return { clips, durationMs: maxEnd(clips) };
  }
  const blockLen = block.reduce((m, c) => Math.max(m, c.startMs + c.durationMs), 0);
  const next: TimelineClip[] = [];
  const relinkHead = sideRelinker();
  const relinkTail = sideRelinker();

  for (const clip of clips) {
    const cStart = clip.startMs;
    const cEnd = clip.startMs + clip.durationMs;
    if (cEnd <= targetMs || heldTracks.has(clip.trackId)) {
      next.push(clip);
    } else if (cStart >= targetMs) {
      next.push({ ...clip, startMs: cStart + blockLen });
    } else if (isGroupClip(clip)) {
      next.push({ ...clip, durationMs: clip.durationMs + blockLen });
    } else {
      for (const piece of expandIfLooped(clip)) {
        const pStart = piece.startMs;
        const pEnd = piece.startMs + piece.durationMs;
        if (pEnd <= targetMs) {
          next.push(piece);
        } else if (pStart >= targetMs) {
          next.push({ ...piece, startMs: pStart + blockLen });
        } else {
          const headLen = targetMs - pStart;
          next.push(relinkHead(headRemnant(piece, headLen)));
          next.push(relinkTail(tailRemnant(piece, headLen, targetMs + blockLen)));
        }
      }
    }
  }

  for (const b of block) {
    next.push({ ...b, id: createTimeOrderedUuid(), startMs: b.startMs + targetMs });
  }

  return { clips: next, durationMs: maxEnd(next) };
}

// ── Migration: legacy line/caption-clip model → clip-sourced captions ─────────

/**
 * One-time, idempotent migration from the legacy transcript model (a
 * `TranscriptLine[]` binding a voiceover audio clip + a separate caption clip)
 * to the clip-sourced model (words carried directly by the voiceover clip).
 *
 * For each line: fold the bound caption clip's words onto the voiceover audio
 * clip and drop the now-redundant caption clip. A line that was typed but never
 * voiced (no audio clip) becomes a draft voiceover beat on `audioTrackId` so
 * its text survives. Run only when `transcript` is non-empty; callers clear the
 * `transcript` field afterwards since clips are now the source of truth.
 */
export function migrateTranscriptToClips(
  transcript: TranscriptLine[],
  clips: TimelineClip[],
  audioTrackId: string
): TimelineClip[] {
  if (transcript.length === 0) return clips;

  const byId = new Map(clips.map((c) => [c.id, c]));
  const patched = new Map<string, TimelineClip>();
  const removeIds = new Set<string>();
  const created: TimelineClip[] = [];

  for (const line of transcript) {
    const bound = line.clipIds
      .map((id) => byId.get(id))
      .filter((c): c is TimelineClip => c !== undefined);
    const audio = bound.find((c) => c.mediaType === "audio");
    // Exclude the audio clip itself: if it already carries the caption it
    // must not be treated as the redundant caption clip and removed.
    const caption = bound.find((c) => c !== audio && c.caption !== undefined);

    if (audio) {
      const base = patched.get(audio.id) ?? audio;
      patched.set(audio.id, {
        ...base,
        caption: hasWords(base) ? base.caption : caption?.caption ?? base.caption,
        prompt: base.prompt || line.text,
        paragraphId: base.paragraphId ?? base.id
      });
      if (caption) removeIds.add(caption.id);
    } else if (line.text.trim()) {
      const id = createTimeOrderedUuid();
      created.push(
        makeClip({
          id,
          paragraphId: id,
          name: line.text.slice(0, 40).trim() || "Voiceover",
          trackId: audioTrackId,
          startMs: line.beatStartMs,
          durationMs: PLACEHOLDER_BEAT_MS,
          mediaType: "audio",
          sourceType: "generated",
          bindingKind: "text-to-audio",
          prompt: line.text,
          status: "draft"
        })
      );
    }
  }

  const next = clips
    .filter((c) => !removeIds.has(c.id))
    .map((c) => patched.get(c.id) ?? c);
  return [...next, ...created];
}
