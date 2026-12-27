/**
 * Resolves a timeline debug target into a document plus its sequence settings.
 *
 * A timeline is named two ways, and both end up in the same shape:
 *
 * - a **JSON file** — either a bare `TimelineDocument` (`tracks`/`clips`/
 *   `markers`) or a wrapper carrying one under `document`, as the
 *   `timeline_sequences` row and the `GET /api/timeline/:id` response do;
 * - a **timeline_sequences row id**, read through an injected loader so this
 *   module needs no database.
 *
 * A path that exists on disk wins over an id, so a file named like an id is
 * still readable.
 */
import { existsSync, readFileSync } from "node:fs";
import type { TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { TimelineDebugTarget } from "@nodetool-ai/execution/timeline-debug";
import {
  isBoolean,
  isFiniteNumber,
  isRecord,
  isString
} from "@nodetool-ai/cli-common/predicates";
import { documentOf, type JsonValue } from "@nodetool-ai/cli-common/document-json";

/** A `timeline_sequences` row as the harness needs it. */
export interface TimelineSequenceRecord {
  id: string;
  name?: string;
  fps?: number;
  width?: number;
  height?: number;
  /** The stored document — a JSON string or an already-parsed object. */
  document: unknown;
}

export interface TimelineTargetDeps {
  /** Load a timeline sequence by DB id. */
  loadSequence: (id: string) => Promise<TimelineSequenceRecord | null>;
}

/** The sequence settings a document does not carry itself. */
export interface TimelineSequenceSettings {
  fps?: number;
  width?: number;
  height?: number;
  durationMs?: number;
}

export interface ResolvedTimelineTarget {
  target: TimelineDebugTarget;
  /** The document exactly as loaded — validation's input, unrepaired. */
  raw: unknown;
  /** The same document, read as tracks + clips + markers. */
  document: TimelineDocument;
  meta: TimelineSequenceSettings;
}

const numberOr = (value: unknown): number | undefined =>
  isFiniteNumber(value) ? value : undefined;

/** Read fps/width/height off whatever wrapper carried the document. */
function settingsOf(raw: unknown): TimelineSequenceSettings {
  if (!isRecord(raw)) return {};
  const settings: TimelineSequenceSettings = {};
  const fps = numberOr(raw.fps);
  const width = numberOr(raw.width);
  const height = numberOr(raw.height);
  const durationMs = numberOr(raw.durationMs);
  if (fps !== undefined) settings.fps = fps;
  if (width !== undefined) settings.width = width;
  if (height !== undefined) settings.height = height;
  if (durationMs !== undefined) settings.durationMs = durationMs;
  return settings;
}

/** A document is anything with `tracks` and `clips` arrays. */
const looksLikeDocument = (value: JsonValue): boolean =>
  isRecord(value) && Array.isArray(value.tracks) && Array.isArray(value.clips);

/** Read a document as tracks + clips + markers, defaulting what is missing. */
function asDocument(raw: JsonValue): TimelineDocument {
  const record = isRecord(raw) ? raw : {};
  const document: TimelineDocument = {
    tracks: Array.isArray(record.tracks)
      ? (record.tracks as TimelineDocument["tracks"])
      : [],
    clips: Array.isArray(record.clips)
      ? (record.clips as TimelineDocument["clips"])
      : [],
    markers: Array.isArray(record.markers)
      ? (record.markers as TimelineDocument["markers"])
      : []
  };
  if (Array.isArray(record.transcript)) {
    document.transcript = record.transcript as TimelineDocument["transcript"];
  }
  if (isBoolean(record.scriptEnabled)) {
    document.scriptEnabled = record.scriptEnabled;
  }
  if (Array.isArray(record.mediaTracks)) {
    document.mediaTracks = record.mediaTracks as TimelineDocument["mediaTracks"];
  }
  if (record.tempo !== undefined) {
    document.tempo = record.tempo as TimelineDocument["tempo"];
  }
  if (record.master !== undefined) {
    document.master = record.master as TimelineDocument["master"];
  }
  if (record.music !== undefined) {
    document.music = record.music as TimelineDocument["music"];
  }
  if (record.camera2d !== undefined) {
    document.camera2d = record.camera2d as TimelineDocument["camera2d"];
  }
  if (record.workingColorSpaceVersion !== undefined) {
    document.workingColorSpaceVersion =
      record.workingColorSpaceVersion as TimelineDocument["workingColorSpaceVersion"];
  }
  return document;
}

/**
 * `preview_storyboard_design` wraps the sequence under `{ timeline: { type: "timeline", data: { ... } } }`.
 * Unwrap that envelope so `timeline validate`, `timeline render`, and `timeline debug` accept preview JSON directly.
 */
function unwrapTimelinePreview(parsed: unknown): unknown {
  if (!isRecord(parsed)) {
    return parsed;
  }
  const envelope = parsed.timeline;
  if (isRecord(envelope) && envelope.type === "timeline" && isRecord(envelope.data)) {
    return envelope.data;
  }
  return parsed;
}

/** Resolve a timeline target: a JSON file path or a sequence row id. */
export async function resolveTimelineTarget(
  ref: string,
  deps: TimelineTargetDeps
): Promise<ResolvedTimelineTarget> {
  if (existsSync(ref)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(ref, "utf8"));
    } catch (e) {
      throw new Error(`${ref} is not valid JSON: ${(e as Error).message}`);
    }
    const unwrapped = unwrapTimelinePreview(parsed);
    const raw = documentOf(unwrapped);
    if (!looksLikeDocument(raw)) {
      throw new Error(
        `${ref} is not a timeline document (no \`tracks\`/\`clips\` arrays, and no \`document\` field carrying them).`
      );
    }
    const name =
      isRecord(unwrapped) && isString(unwrapped.name)
        ? unwrapped.name
        : undefined;
    const target: TimelineDebugTarget = { kind: "file", ref };
    if (name) {
      target.name = name;
    }
    return {
      target,
      raw,
      document: asDocument(raw),
      meta: { ...settingsOf(unwrapped), ...settingsOf(raw) }
    };
  }

  const record = await deps.loadSequence(ref);
  if (!record) {
    throw new Error(`Timeline sequence not found: ${ref}`);
  }
  const raw = documentOf(record);
  const target: TimelineDebugTarget = { kind: "id", ref };
  if (record.name) {
    target.name = record.name;
  }
  return {
    target,
    raw,
    document: asDocument(raw),
    meta: settingsOf(record)
  };
}
