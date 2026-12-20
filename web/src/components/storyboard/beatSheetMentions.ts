import type { Entity, Shot, StoryboardBeat } from "@nodetool-ai/protocol";
import { DEFAULT_BEAT_DURATION_SECONDS } from "@nodetool-ai/protocol";

export type BeatLineSegment =
  | { kind: "text"; text: string }
  | { kind: "entity"; entity: Entity };

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Split a beat prose line into plain text and inline entity mentions.
 *
 * Supports both explicit `{entityId}` tokens and plain entity names (longest
 * match first, case-insensitive) so a beat authored in natural language lights
 * up its cast and world references automatically.
 */
export function parseBeatLineMentions(
  line: string,
  entities: readonly Entity[]
): BeatLineSegment[] {
  if (!line || entities.length === 0) {
    return line ? [{ kind: "text", text: line }] : [];
  }

  const byId = new Map<string, Entity>();
  const byLowerName = new Map<string, Entity>();
  const namePatterns: string[] = [];

  for (const entity of entities) {
    byId.set(entity.id, entity);
    const trimmed = entity.name.trim();
    if (trimmed.length > 0 && !byLowerName.has(trimmed.toLowerCase())) {
      byLowerName.set(trimmed.toLowerCase(), entity);
      namePatterns.push(trimmed);
    }
  }

  // Match longer names before shorter prefixes (e.g. "2 a.m. Laundromat" before "Laundromat").
  namePatterns.sort((a, b) => b.length - a.length);

  const tokenParts: string[] = [
    ...entities.map((e) => `\\{${escapeRegex(e.id)}\\}`),
    ...namePatterns.map((name) => {
      const escaped = escapeRegex(name);
      const startWord = /^[A-Za-z0-9]/.test(name) ? "(?<![A-Za-z0-9])" : "";
      const endWord = /[A-Za-z0-9]$/.test(name) ? "(?![A-Za-z0-9])" : "";
      return `${startWord}${escaped}${endWord}`;
    })
  ];

  if (tokenParts.length === 0) {
    return [{ kind: "text", text: line }];
  }

  const matcher = new RegExp(`(${tokenParts.join("|")})`, "gi");
  const segments: BeatLineSegment[] = [];
  let cursor = 0;

  for (const match of line.matchAll(matcher)) {
    const start = match.index ?? 0;
    const raw = match[0];
    if (start > cursor) {
      segments.push({ kind: "text", text: line.slice(cursor, start) });
    }
    const idMatch = /^\{(.+)\}$/.exec(raw);
    const entity = idMatch
      ? byId.get(idMatch[1])
      : byLowerName.get(raw.toLowerCase());
    if (entity) {
      segments.push({ kind: "entity", entity });
    } else {
      segments.push({ kind: "text", text: raw });
    }
    cursor = start + raw.length;
  }

  if (cursor < line.length) {
    segments.push({ kind: "text", text: line.slice(cursor) });
  }

  return segments;
}

/**
 * Derive an initial beat sheet from an existing board's shots so boards built
 * before beat sheets can switch straight into Beat Sheet view.
 */
export function beatsFromShots(shots: readonly Shot[]): StoryboardBeat[] {
  return [...shots]
    .sort((a, b) => a.index - b.index)
    .map((shot, idx) => {
      const beat: StoryboardBeat = {
        id: `beat_${shot.id}`,
        label: shot.slug?.trim() || `Beat ${idx + 1}`,
        line: shot.action.trim() || shot.slug?.trim() || `Shot ${idx + 1}`,
        duration_seconds:
          typeof shot.duration_seconds === "number" &&
          Number.isFinite(shot.duration_seconds) &&
          shot.duration_seconds > 0
            ? shot.duration_seconds
            : DEFAULT_BEAT_DURATION_SECONDS,
        shot_id: shot.id
      };
      if (shot.entity_ids && shot.entity_ids.length > 0) {
        beat.entity_ids = [...shot.entity_ids];
      }
      return beat;
    });
}

/** Ids of the entities a line names, in reading order and without repeats. */
export function mentionedEntityIds(
  line: string,
  entities: readonly Entity[]
): string[] {
  const ids = new Set<string>();
  for (const segment of parseBeatLineMentions(line, entities)) {
    if (segment.kind === "entity") {
      ids.add(segment.entity.id);
    }
  }
  return [...ids];
}

/** The given entities a beat uses: named in its line, or tied to it by id. */
export function beatEntityIds(
  beat: Pick<StoryboardBeat, "line" | "entity_ids">,
  entities: readonly Entity[]
): ReadonlySet<string> {
  const known = new Set(entities.map((entity) => entity.id));
  return new Set([
    ...mentionedEntityIds(beat.line, entities),
    ...(beat.entity_ids ?? []).filter((id) => known.has(id))
  ]);
}

/**
 * The beat's `entity_ids` after its line changes to `nextLine`. A new mention
 * adds its id and a deleted mention drops it. An id the line never named, such
 * as one copied from a shot, stays.
 */
export function syncBeatEntityIds(
  beat: Pick<StoryboardBeat, "line" | "entity_ids">,
  nextLine: string,
  entities: readonly Entity[]
): string[] {
  const before = new Set(mentionedEntityIds(beat.line, entities));
  const after = mentionedEntityIds(nextLine, entities);
  const afterSet = new Set(after);
  const kept = (beat.entity_ids ?? []).filter(
    (id) => !before.has(id) || afterSet.has(id)
  );
  return [...new Set([...kept, ...after])];
}

/**
 * Put an entity mention in place of the `start`–`end` selection, with a space
 * on each side that needs one. Returns the new line and where the caret goes.
 */
export function insertMention(
  line: string,
  entity: Pick<Entity, "id" | "name">,
  start: number,
  end: number
): { line: string; caret: number } {
  const before = line.slice(0, start);
  const after = line.slice(end);
  const mention = entity.name.trim() || `{${entity.id}}`;
  const lead = before && !/[\s([{"“‘]$/.test(before) ? " " : "";
  const trail = after && /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  const head = `${before}${lead}${mention}`;
  return { line: `${head}${trail}${after}`, caret: head.length + trail.length };
}
