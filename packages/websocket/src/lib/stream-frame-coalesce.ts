/**
 * Merges runs of queued streaming text frames into one, so a backlog of
 * single-token frames crosses the socket as a few frames. Only frames that are
 * already queued are merged, so an idle stream keeps its per-token latency.
 */

type Frame = Record<string, unknown>;

/** Largest merged text, so one frame cannot grow without limit. */
const MAX_MERGED_CHARS = 16 * 1024;

function isStreamText(frame: Frame): boolean {
  if (typeof frame.content === "string" && frame.type === "chunk") {
    const contentType = frame.content_type;
    return contentType === undefined || contentType === "text";
  }
  return (
    frame.type === "output_update" &&
    frame.disposition === "append" &&
    typeof frame.value === "string"
  );
}

function textKey(frame: Frame): "content" | "value" {
  return frame.type === "chunk" ? "content" : "value";
}

function isEmptyMetadata(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "object" && Object.keys(value as object).length === 0)
  );
}

/** Whether `next` continues the same text stream as `base`. */
export function canMergeStreamFrames(base: Frame, next: Frame): boolean {
  if (base.type !== next.type || !isStreamText(base) || !isStreamText(next)) {
    return false;
  }
  if (base.done === true) return false;
  const key = textKey(base);
  if (
    (base[key] as string).length + (next[key] as string).length >
    MAX_MERGED_CHARS
  ) {
    return false;
  }
  if (
    !isEmptyMetadata(base.content_metadata) ||
    !isEmptyMetadata(next.content_metadata)
  ) {
    return false;
  }
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
  for (const k of keys) {
    if (k === key || k === "done" || k === "content_metadata") continue;
    if (base[k] !== next[k]) return false;
  }
  return true;
}

/**
 * Appends the text of `next` to `base` and returns the merged frame. Callers
 * check {@link canMergeStreamFrames} first.
 */
export function mergeStreamFrames(base: Frame, next: Frame): Frame {
  const key = textKey(base);
  const merged: Frame = {
    ...base,
    [key]: (base[key] as string) + (next[key] as string)
  };
  if (next.done !== undefined) merged.done = next.done;
  return merged;
}

/**
 * Pulls queued frames that continue `first` off the queue and returns them
 * merged into `first`.
 */
export function drainMergedStreamFrames(
  first: Frame,
  queue: { peekMessage?(): unknown; popMessage(): unknown }
): Frame {
  // Test doubles and older contexts may not expose peekMessage.
  if (typeof queue.peekMessage !== "function" || !isStreamText(first)) {
    return first;
  }
  let merged = first;
  for (;;) {
    const next = queue.peekMessage() as Frame | undefined;
    if (!next || !canMergeStreamFrames(merged, next)) return merged;
    queue.popMessage();
    merged = mergeStreamFrames(merged, next);
  }
}
