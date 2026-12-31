import type { TimelineSequenceResponse } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { TimelineSequence } from "@nodetool-ai/timeline";
import { timelineTemporalOf, type TimelineStoreApi } from "./stores/TimelineStore.js";

/** A domain sequence or the JSON record supplied by a host. */
export type WireSequence = TimelineSequence | TimelineSequenceResponse;

/** The wire sequence as the store loads it. */
export const storeSequenceOf = (sequence: WireSequence): TimelineSequence =>
  // SAFETY: `timeline.get` returns the JSON form of the stored sequence, which
  // the store loads. The wire type only marks its collections optional.
  sequence as TimelineSequence;

/**
 * Load a snapshot as the new autosave baseline. Clear the load step from
 * history so undo cannot jump back to the previous sequence or revision.
 */
export function applyTimelineSequenceToStore(
  store: TimelineStoreApi,
  sequence: WireSequence
): void {
  store.getState().loadSequence(storeSequenceOf(sequence));
  timelineTemporalOf(store).clear();
}

/** A withdrawn document must also release its session and undo history. */
export function clearTimelineSequence(store: TimelineStoreApi): void {
  if (store.getState().sequenceId !== null) {
    store.getState().reset();
  }
  timelineTemporalOf(store).clear();
}
