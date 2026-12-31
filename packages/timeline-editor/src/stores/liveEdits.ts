import type {
  TimelineOperation,
  TimelinePatchClipOp
} from "@nodetool-ai/protocol";
import { structuralEqual } from "@nodetool-ai/editor-kit/documentMerge";
import type { TimelineClip } from "@nodetool-ai/timeline";
import type { TimelineStoreState } from "./timelineStateTypes.js";
import { timelineStateToLiveDocument } from "./timelineDocument.js";
import type { TimelineLiveSession } from "./timelineLiveSession.js";

function hasField<T extends object>(source: T, field: string): field is keyof T & string {
  return Object.hasOwn(source, field);
}

/** `patchClip` preserves sibling edits and interprets null as a field removal. */
function clipEdits(
  before: TimelineClip[],
  after: TimelineClip[]
): TimelinePatchClipOp[] | null {
  if (before.length !== after.length) {
    return null;
  }
  const edits: TimelinePatchClipOp[] = [];
  for (let i = 0; i < before.length; i++) {
    const old = before[i];
    const next = after[i];
    if (old === next) {
      continue;
    }
    if (
      old.id !== next.id ||
      old.mediaType !== next.mediaType ||
      old.sourceType !== next.sourceType
    ) {
      return null;
    }
    const patch: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(next)) {
      if (!structuralEqual(hasField(old, field) ? old[field] : undefined, value)) {
        patch[field] = value ?? null;
      }
    }
    for (const field of Object.keys(old)) {
      if (!Object.hasOwn(next, field)) {
        patch[field] = null;
      }
    }
    if (Object.keys(patch).length) {
      edits.push({ op: "patchClip", clipId: old.id, patch });
    }
  }
  return edits;
}

/**
 * Translate local store transforms that have no dedicated live command.
 * The WASM delta is the only writer of document fields once attached.
 */
export function writeTimelineEdit(
  live: TimelineLiveSession,
  state: TimelineStoreState,
  patch: Partial<TimelineStoreState>,
  report: (message: string) => void
): Partial<TimelineStoreState> {
  const before = timelineStateToLiveDocument(state);
  const after = timelineStateToLiveDocument({ ...state, ...patch });
  const local = { ...patch };
  const fields: string[] = [];
  for (const field of Object.keys(patch)) {
    if (!hasField(patch, field)) {
      continue;
    }
    if (Object.hasOwn(before, field) || Object.hasOwn(after, field)) {
      delete local[field];
      if (!structuralEqual(before[field], after[field])) {
        fields.push(field);
      }
    } else if (state[field] === patch[field]) {
      delete local[field];
    }
  }
  if (!fields.length) {
    return local;
  }

  const edits: TimelineOperation[] = [];
  let replace = false;
  const meta: Record<string, unknown> = {};
  for (const field of fields) {
    if (field === "clips") {
      const clips = clipEdits(before.clips, after.clips);
      if (!clips) {
        replace = true;
        break;
      }
      edits.push(...clips);
    } else if (
      [
        "fps",
        "width",
        "height",
        "durationMs",
        "scriptEnabled",
        "setup",
        "camera2d"
      ].includes(field)
    ) {
      meta[field] = after[field] ?? null;
    } else {
      replace = true;
      break;
    }
  }
  if (replace) {
    // Keep source, template, color space and other fields outside this view's
    // store. A preview in progress must never leak into an unrelated edit.
    const document = { ...(live.getOptimisticDoc() ?? before) };
    for (const field of fields) {
      if (after[field] === undefined) {
        delete document[field];
      } else {
        document[field] = after[field];
      }
    }
    edits.length = 0;
    edits.push({
      op: "replaceTimeline",
      document: { ...document, setup: document.setup ?? undefined }
    });
  } else if (Object.keys(meta).length) {
    edits.push({ op: "setTimelineMeta", ...meta });
  }
  if (!edits.length) {
    return local;
  }
  const [op] = edits;
  const keys = op.op === "patchClip" ? Object.keys(op.patch) : [];
  const groupId =
    op.op === "patchClip" && keys.length === 1
      ? `clip:${op.clipId}:${keys[0]}`
      : undefined;
  const result =
    edits.length === 1
      ? live.applyOp(op, { label: "Edit timeline", groupId })
      : live.applyBatch(edits, { label: "Edit timeline" });
  if (result && !result.ok) {
    report(result.message);
  }
  return local;
}
