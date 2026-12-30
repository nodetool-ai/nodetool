import { useCallback } from "react";
import type { TimelineOperation } from "@nodetool-ai/protocol";
import {
  makeClip,
  createTimeOrderedUuid,
  type DropMode
} from "@nodetool-ai/timeline";
import type { Asset } from "../../../stores/ApiTypes";
import {
  useTimelineStoreApi,
  type TimelineStoreApi
} from "../TimelineStore";
import { assetToClip } from "@nodetool-ai/timeline-editor/components/dnd/assetToClipAdapter";
import { restFetch } from "../../../lib/rest-fetch";
import { getAssetUrl } from "../../../utils/assetHelpers";
import { probeMediaDurationMs } from "../../../utils/probeMediaDuration";
import {
  runAsOneUndoEntry,
  runWithoutUndoEntry
} from "@nodetool-ai/timeline-editor/stores/useTimelineHistoryBatch";

interface ExtractAudioResponse {
  has_audio: boolean;
  asset?: { id: string; duration?: number | null };
}

/** Abort the extract-audio request if the server hasn't responded in time. */
const EXTRACT_AUDIO_TIMEOUT_MS = 60_000;

/**
 * Add a video clip on `videoTrackId` and, if the video has an audio track,
 * a linked audio clip on an audio track at the same position. The audio clip
 * appears immediately in an "extracting" (generating) state and is filled in
 * (or removed) once server-side extraction completes.
 *
 * Exported as a standalone function (taking the store api) so it is testable
 * without React; the hook below binds it to the active store.
 */
export async function importVideoWithAudio(
  store: TimelineStoreApi,
  asset: Asset,
  videoTrackId: string | (() => string),
  startMs: number,
  dropMode: DropMode = "overlap"
): Promise<void> {
  const linkId = createTimeOrderedUuid();

  let videoClip = {
    ...assetToClip(
      asset,
      typeof videoTrackId === "string" ? videoTrackId : "",
      startMs
    ),
    linkId
  };

  // Resolve the real video span before applying overwrite/insert. Uploaded
  // assets often omit duration, and resolving against the fallback length
  // would trim or ripple the existing timeline by the wrong amount.
  const sourceUrl = getAssetUrl(asset);
  if (asset.duration == null && sourceUrl) {
    const realMs = await probeMediaDurationMs(sourceUrl, "video");
    if (realMs && realMs > 0) {
      videoClip = { ...videoClip, durationMs: realMs };
    }
  }

  // Place the extracted audio on an audio track that is free at the drop
  // position. If every existing audio track already has a clip overlapping
  // this span, a new audio track is created. Remember whether THIS import
  // created the track so it can be cleaned up if the video has no audio.
  // Track creation, both clips and the drop resolution are one atomic step.
  const initialState = store.getState();
  const activeLive =
    initialState.liveSession &&
    !initialState.liveSession.isDisposed() &&
    initialState.sequenceId !== null &&
    initialState.liveSession.sequenceId === initialState.sequenceId
      ? initialState.liveSession
      : null;

  let audioTrackId: string;
  let createdAudioTrack: boolean;
  let audioClip: ReturnType<typeof makeClip>;

  if (activeLive) {
    if (typeof videoTrackId === "function") {
      videoClip = { ...videoClip, trackId: videoTrackId() };
    }
    const state = store.getState();
    const audioTracks = state.tracks.filter((t) => t.type === "audio");
    const endMs = startMs + videoClip.durationMs;
    const reusable = audioTracks.find(
      (track) =>
        !state.clips.some(
          (c) =>
            c.trackId === track.id &&
            c.startMs < endMs &&
            c.startMs + c.durationMs > startMs
        )
    );
    createdAudioTrack = reusable === undefined;
    audioTrackId = reusable ? reusable.id : createTimeOrderedUuid();
    audioClip = makeClip({
      trackId: audioTrackId,
      name: `${asset.name} (audio)`,
      startMs,
      durationMs: videoClip.durationMs,
      mediaType: "audio",
      sourceType: "imported",
      status: "generating",
      linkId
    });
    const ops: TimelineOperation[] = [];
    if (createdAudioTrack) {
      ops.push({
        op: "createTrack",
        type: "audio",
        name: "Audio",
        atIndex: state.tracks.length,
        trackId: audioTrackId
      });
    }
    ops.push({
      op: "addClips",
      clips: [videoClip, audioClip].map((clip) => ({
        ...(clip as unknown as Record<string, unknown>),
        trackId: clip.trackId,
        startMs: clip.startMs,
        durationMs: clip.durationMs
      }))
    });
    if (dropMode !== "overlap") {
      ops.push({
        op: "resolveDropAction",
        selectedIds: [videoClip.id],
        mode: dropMode,
        linked: state.linkedSelection
      });
    }
    const batchResult = activeLive.applyBatch(ops, { label: "Import video" });
    if (batchResult !== null && !batchResult.ok) {
      return;
    }
  } else {
    ({ audioTrackId, createdAudioTrack, audioClip } = runAsOneUndoEntry(
      store,
      () => {
        if (typeof videoTrackId === "function") {
          videoClip = { ...videoClip, trackId: videoTrackId() };
        }
        const trackIdsBefore = new Set(store.getState().tracks.map((t) => t.id));
        const nextAudioTrackId = store.getState().getOrCreateAudioTrack({
          startMs,
          durationMs: videoClip.durationMs
        });
        const didCreate = !trackIdsBefore.has(nextAudioTrackId);

        const nextAudioClip = makeClip({
          trackId: nextAudioTrackId,
          name: `${asset.name} (audio)`,
          startMs,
          durationMs: videoClip.durationMs,
          mediaType: "audio",
          sourceType: "imported",
          status: "generating",
          linkId
        });

        store.getState().addClips([videoClip, nextAudioClip]);
        // The audio track was chosen to be free across this span. Resolve the video
        // mover only so a placeholder that is later removed cannot split or
        // overwrite unrelated audio clips. Its link still protects the placeholder
        // from the global insert shift.
        store.getState().resolveDrop(new Set([videoClip.id]), dropMode);
        return {
          audioTrackId: nextAudioTrackId,
          createdAudioTrack: didCreate,
          audioClip: nextAudioClip
        };
      }
    ));
  }

  // Abort the request if it hangs so the audio clip doesn't sit in
  // "generating" forever; the abort surfaces as a rejection in the catch.
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    EXTRACT_AUDIO_TIMEOUT_MS
  );

  // The fill-in follows the recorded drop and is not an undo step of its own.
  const untracked = (fn: () => void) => runWithoutUndoEntry(store, fn);

  try {
    const res = await restFetch(`/api/assets/${asset.id}/extract-audio`, {
      method: "POST",
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (!res.ok) {
      untracked(() =>
        store.getState().patchClip(audioClip.id, { status: "failed" })
      );
      return;
    }
    // SAFETY: the extract-audio endpoint answers with the body that
    // `ExtractAudioResponse` describes.
    const data = (await res.json()) as ExtractAudioResponse;

    if (!data.has_audio || !data.asset) {
      // No audio in the video — remove the placeholder (which unlinks the
      // video automatically) and drop the audio track if we just created it
      // and it is now empty.
      untracked(() => {
        store.getState().deleteClip(audioClip.id, { linked: false });
        if (
          createdAudioTrack &&
          !store.getState().clips.some((c) => c.trackId === audioTrackId)
        ) {
          store.getState().removeTrack(audioTrackId);
        }
      });
      return;
    }

    const extracted = data.asset;
    const durationMs =
      extracted.duration != null
        ? Math.round(extracted.duration * 1000)
        : audioClip.durationMs;
    untracked(() =>
      store.getState().patchClip(audioClip.id, {
        currentAssetId: extracted.id,
        durationMs,
        status: "generated"
      })
    );
  } catch {
    clearTimeout(timeout);
    untracked(() =>
      store.getState().patchClip(audioClip.id, { status: "failed" })
    );
  }
}

/** React binding: returns `importVideoWithAudio` bound to the active store. */
export function useVideoAudioImport() {
  const store = useTimelineStoreApi();
  return useCallback(
    (
      asset: Asset,
      videoTrackId: string | (() => string),
      startMs: number,
      dropMode: DropMode = "overlap"
    ) => importVideoWithAudio(store, asset, videoTrackId, startMs, dropMode),
    [store]
  );
}
