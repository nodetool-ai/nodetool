import {
  makeClip,
  createTimeOrderedUuid,
  clearGeneratedMatte as clearMatteOnClip,
  selectGeneratedMatteVersion as selectMatteVersionOnClip,
  applyTakeToClip,
  selectTake,
  renameTake as renameTakeOnClip,
  deleteTake as deleteTakeOnClip,
  addReframeKeyframe as addReframeKeyframeOnClip,
  clearReframe as clearReframeOnClip,
  type TimelineClip,
  type ClipGeneratedMatte
} from "@nodetool-ai/timeline";
import { requireTimelineService, type IsolateSubjectResult } from "../services.js";
import type { TimelineStoreState, TimelineSliceContext } from "./timelineStateTypes.js";
import {
  MATTE_POLL_INTERVAL_MS,
  MATTE_POLL_TIMEOUT_MS,
  sleep,
  GENERATED_MATTE_FIELD,
  bakedAudioAnimationField,
  type PendingUserResolution
} from "./timelineTypes.js";
import { clipLockError } from "./timelineStoreHelpers.js";
import {
  type TimelineSyncedDoc,
  persistOpenDocument,
  adoptServerSequence
} from "./timelinePersistenceHelpers.js";

type SliceKeys =
  | "setClipAnimations"
  | "bakeAudioAnimation"
  | "setGeneratedMatteKnobs"
  | "selectGeneratedMatteVersion"
  | "clearGeneratedMatte"
  | "bindToTrack"
  | "unbindTrack"
  | "setClipReframeSubject"
  | "addClipReframeKeyframe"
  | "clearClipReframe"
  | "isolateSubject"
  | "restoreVersion"
  | "applyTake"
  | "renameTake"
  | "deleteTake"
  | "duplicateClip";

export function createTimelineClipMediaSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, get, services } = ctx;
  return {
  // patchClip replaces the `animations` array wholesale (spread, no
  // array merge) and flows through the temporal middleware, so this is
  // just a typed, discoverable entry point for animation edits.
  setClipAnimations: (clipId, animations) =>
    get().patchClip(clipId, { animations }),

  bakeAudioAnimation: async (body) => {
    const sequenceId = get().sequenceId;
    if (!sequenceId) {
      throw new Error("No timeline is open.");
    }

    // The bake measures and writes against the STORED document, so the
    // open one is persisted first — unconditionally, because a save that
    // is only "probably" unnecessary is not worth the chance that the
    // reload below hands the user back a document without their last
    // edit. Autosave's own debounce may have the same bytes in flight;
    // it is single-flight against the same token, so the loser reports a
    // conflict rather than writing twice.
    // What the server now holds, and so the base the bake's own write
    // is merged against below — captured from the document that was
    // SENT, not from the store after the save, which may already carry
    // an edit the user made while the save was in flight.
    const base = await persistOpenDocument(services, get, sequenceId);

    const result = await requireTimelineService(services, "bakeAudioAnimation")(sequenceId, body);
    const sequence = await requireTimelineService(services, "getSequence")({
      id: sequenceId
    });

    // The editor may have moved to another sequence while the bake ran;
    // loading this one over it is the clobber every reload path avoids.
    if (get().sequenceId !== sequenceId) return result;

    const { pending } = adoptServerSequence(
      services, get,
      sequence,
      base,
      [result.clip_id || body.target_clip_id],
      // The id of the curve THIS bake wrote, so an append beside an
      // earlier bake of the same property adopts the new curve.
      bakedAudioAnimationField(
        result.property || body.property,
        result.animationId
      )
    );
    return pending ? { ...result, pendingUserResolution: true } : result;
  },

  setGeneratedMatteKnobs: (clipId, knobs) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      const matte = clip?.generatedMatte;
      if (!clip || !matte) return state;
      const next: ClipGeneratedMatte = { ...matte };
      if (knobs.invert !== undefined) next.invert = knobs.invert;
      if (knobs.strength !== undefined) {
        next.strength = Math.min(1, Math.max(0, knobs.strength));
      }
      if (knobs.featherPx !== undefined) {
        next.featherPx = Math.max(0, knobs.featherPx);
      }
      // A knob set to the value it already holds is not an edit, so it
      // gets no undo entry and no re-render.
      if (
        next.invert === matte.invert &&
        next.strength === matte.strength &&
        next.featherPx === matte.featherPx
      ) {
        return state;
      }
      return {
        clips: state.clips.map((c) =>
          c.id === clipId ? { ...c, generatedMatte: next } : c
        )
      };
    }),

  selectGeneratedMatteVersion: (clipId, assetId) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return state;
      const next = selectMatteVersionOnClip(clip, assetId);
      if (next === clip) return state;
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  clearGeneratedMatte: (clipId) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return state;
      const next = clearMatteOnClip(clip);
      if (next === clip) return state;
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  bindToTrack: (clipId, trackId, mode, opts = {}) => {
    if (mode !== "position" && mode !== "position_scale") return;
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return state;
      const trackBinding: TimelineClip["trackBinding"] = {
        trackId,
        mode
      };
      if (opts.offset !== undefined) trackBinding.offset = opts.offset;
      if (opts.scale !== undefined) trackBinding.scale = opts.scale;
      if (opts.rotationOffset !== undefined) {
        trackBinding.rotationOffset = opts.rotationOffset;
      }
      if (opts.smoothing !== undefined) {
        trackBinding.smoothing = opts.smoothing;
      }
      return {
        clips: state.clips.map((c) =>
          c.id === clipId ? { ...c, trackBinding } : c
        )
      };
    });
  },

  unbindTrack: (clipId) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip || !clip.trackBinding) return state;
      return {
        clips: state.clips.map((c) => {
          if (c.id !== clipId) return c;
          const { trackBinding: _dropped, ...rest } = c;
          return rest;
        })
      };
    }),

  setClipReframeSubject: (clipId, mode, trackId, options = {}) =>
    set((state) => ({
      clips: state.clips.map((clip) => {
        if (clip.id !== clipId) return clip;
        const reframe = {
          ...(clip.reframe ?? { mode }),
          mode,
          ...options
        };
        if (mode === "track" && trackId) {
          return { ...clip, reframe: { ...reframe, trackId } };
        }
        const { trackId: _trackId, ...withoutTrack } = reframe;
        return { ...clip, reframe: withoutTrack };
      })
    })),

  addClipReframeKeyframe: (clipId, sourceMs, x, y, zoom) =>
    set((state) => ({
      clips: state.clips.map((clip) => {
        if (clip.id !== clipId) return clip;
        const reframe = clip.reframe ?? { mode: "auto" as const };
        const keyframe: {
          sourceMs: number;
          x: number;
          y: number;
          zoom?: number;
        } = { sourceMs, x, y };
        if (zoom !== undefined) {
          keyframe.zoom = zoom;
        }
        return {
          ...clip,
          reframe: addReframeKeyframeOnClip(reframe, keyframe)
        };
      })
    })),

  clearClipReframe: (clipId) =>
    set((state) => ({
      clips: state.clips.map((clip) =>
        clip.id === clipId ? clearReframeOnClip(clip) : clip
      )
    })),

  isolateSubject: async (clipId, options) => {
    const sequenceId = get().sequenceId;
    if (!sequenceId) {
      throw new Error("No timeline is open.");
    }
    const clip = get().clips.find((c) => c.id === clipId);
    if (!clip) {
      throw new Error(`Clip ${clipId} not found`);
    }
    const previous = clip.generatedMatte;

    const {
      pollIntervalMs = MATTE_POLL_INTERVAL_MS,
      timeoutMs = MATTE_POLL_TIMEOUT_MS,
      ...body
    } = options;

    /**
     * The matte this action writes optimistically at `status`. Pure, so
     * the merge base below can carry the same placeholder built from the
     * clip as it was SENT instead of reading it back off the store.
     */
    const placeholderMatte = (
      source: TimelineClip,
      status: ClipGeneratedMatte["status"],
      error?: string
    ): ClipGeneratedMatte => {
      // A new run supersedes the last failure's reason.
      const { error: _superseded, ...kept } = previous ?? {};
      const matte: ClipGeneratedMatte = {
        // Nothing has been cut yet on a first run, so the placeholder
        // carries no asset — the scene model draws a matte only when it
        // is `ready`, so it never reaches the picture.
        assetId: "",
        sourceAssetId: source.currentAssetId ?? "",
        sourceRange: { fromMs: 0, toMs: 0 },
        settings: { provider: body.provider, model: body.model },
        ...kept,
        status
      };
      if (error) matte.error = error;
      return matte;
    };

    /** Write one status onto the clip's matte without touching the rest. */
    const mark = (
      status: ClipGeneratedMatte["status"],
      error?: string
    ): void => {
      set((state) => ({
        clips: state.clips.map((c) =>
          c.id === clipId
            ? { ...c, generatedMatte: placeholderMatte(c, status, error) }
            : c
        )
      }));
    };

    /** The failure in front of the user, with the provider's reason. */
    const notifyFailure = (reason: string | undefined): void => {
      services.notify?.notify({
        severity: "error",
        message: reason
          ? `Isolate subject failed: ${reason}`
          : "Isolate subject failed."
      });
    };

    /**
     * Take back the document the server wrote, in one undo entry,
     * merged against `base` so an edit the user made while the matte ran
     * survives. Answers with the SERVER's copy of the clip — whether the
     * run has settled is a question about the row, not about the draft —
     * and with the base for the next round.
     */
    const adopt = async (
      base: TimelineSyncedDoc
    ): Promise<{
      clip: TimelineClip | undefined;
      base: TimelineSyncedDoc;
      pending: boolean;
    }> => {
      const sequence = await requireTimelineService(services, "getSequence")({
        id: sequenceId
      });
      const clips = (sequence.clips ?? []) as TimelineClip[];
      // The editor may have moved to another sequence while the matte
      // ran; loading this one over it is the clobber every reload path
      // avoids.
      if (get().sequenceId !== sequenceId) {
        return { clip: undefined, base, pending: false };
      }
      const adopted = adoptServerSequence(
        services, get,
        sequence,
        base,
        [clipId],
        GENERATED_MATTE_FIELD
      );
      return {
        clip: clips.find((c) => c.id === clipId),
        base: adopted.synced,
        pending: adopted.pending
      };
    };

    try {
      // The segmentation reads the STORED document, so the open one is
      // persisted first — unconditionally, for the reason the audio bake
      // gives above.
      const persisted = await persistOpenDocument(services, get, sequenceId);

      mark("generating");
      // What the server started from: the document that was SENT, with
      // this action's own placeholder folded onto the target clip. The
      // placeholder is optimistic state, not a user edit — leaving it
      // out of the base would make the clip read as edited on both sides
      // and the merge would refuse the matte the run produced.
      //
      // Only the placeholder is folded in: reading the marked clip back
      // off the store would carry in every edit the user made while the
      // save was in flight, and telling the merge those already existed
      // on the server is how a rename made during the save was silently
      // reverted to the server's copy.
      const sent = persisted;
      const sentClip = sent.clips.find((c) => c.id === clipId);
      let base: TimelineSyncedDoc = sentClip
        ? {
            ...sent,
            clips: sent.clips.map((c) =>
              c.id === clipId
                ? {
                    ...sentClip,
                    generatedMatte: placeholderMatte(
                      sentClip,
                      "generating"
                    )
                  }
                : c
            )
          }
        : sent;

      const result = await requireTimelineService(services, "isolateSubject")(sequenceId, {
        ...body,
        clip_id: clipId
      });

      if (result.status !== "generating") {
        const settled = await adopt(base);
        // A run that failed still answers 200, with the provider's
        // reason, so the failure is reported here and not only inline.
        if (result.status === "failed") notifyFailure(result.error);
        return settled.pending
          ? { ...result, pendingUserResolution: true }
          : result;
      }

      // The generation outlives this call's socket and settles in the
      // document, so waiting for it is reading the row until it stops
      // saying "generating".
      const deadline = Date.now() + timeoutMs;
      // A round the draft refused stays refused until the user answers
      // the banner, so the flag survives the rounds that follow it.
      let pendingUserResolution = false;
      const answer = ():
        | IsolateSubjectResult
        | (IsolateSubjectResult & PendingUserResolution) =>
        pendingUserResolution
          ? { ...result, pendingUserResolution: true }
          : result;
      for (;;) {
        await sleep(pollIntervalMs);
        if (get().sequenceId !== sequenceId) return answer();
        const settled = await adopt(base);
        base = settled.base;
        pendingUserResolution = pendingUserResolution || settled.pending;
        if (
          settled.clip === undefined ||
          (settled.clip.generatedMatte?.status ?? "ready") !==
            "generating"
        ) {
          return answer();
        }
        if (Date.now() >= deadline) return answer();
      }
    } catch (error) {
      // A run that never landed costs the clip nothing: the result it had
      // goes back exactly as it was, and only a clip with no result to
      // keep gets a `failed` marker carrying the reason — the same rule
      // the server-side capability follows. A failed first run's marker
      // carries no mask, so it is not a result to put back.
      const reason = error instanceof Error ? error.message : undefined;
      if (get().clips.some((c) => c.id === clipId)) {
        if (previous && previous.assetId !== "") {
          set((state) => ({
            clips: state.clips.map((c) =>
              c.id === clipId ? { ...c, generatedMatte: previous } : c
            )
          }));
        } else {
          mark("failed", reason);
        }
      }
      notifyFailure(reason);
      return null;
    }
  },

  restoreVersion: (clipId, versionId) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return state;
      const next = selectTake(clip, versionId);
      if (next === clip) return state;
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  applyTake: (clipId, versionId) => {
    const clip = get().clips.find((c) => c.id === clipId);
    if (!clip) return `Clip ${clipId} not found`;
    const locked = clipLockError(get(), clipId);
    if (locked) return locked;
    const result = applyTakeToClip(clip, versionId);
    if (result.error) return result.error;
    if (result.clip === clip) return null;
    set((state) => ({
      clips: state.clips.map((c) => (c.id === clipId ? result.clip : c))
    }));
    return null;
  },

  renameTake: (clipId, versionId, label) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return state;
      const next = renameTakeOnClip(clip, versionId, label);
      if (next === clip) return state;
      return {
        clips: state.clips.map((c) => (c.id === clipId ? next : c))
      };
    }),

  deleteTake: (clipId, versionId) => {
    const clip = get().clips.find((c) => c.id === clipId);
    if (!clip) return `Clip ${clipId} not found`;
    const locked = clipLockError(get(), clipId);
    if (locked) return locked;
    const { clip: next, error } = deleteTakeOnClip(clip, versionId);
    if (error) return error;
    set((state) => ({
      clips: state.clips.map((c) => (c.id === clipId ? next : c))
    }));
    return null;
  },

  duplicateClip: async (clipId, deltaMs = 0) => {
    const src = get().clips.find((c) => c.id === clipId);
    if (!src) {
      throw new Error(`Clip ${clipId} not found`);
    }

    if (get().tracks.find((t) => t.id === src.trackId)?.locked) {
      throw new Error(`Unlock the track to duplicate "${src.name}".`);
    }
    let newClipId: string | undefined;
    set((state) => {
      const currentSrc = state.clips.find((c) => c.id === clipId);
      if (!currentSrc) {
        return state;
      }
      // Imported media has nothing to regenerate, so its copy keeps the
      // asset. A generated clip's copy is a fresh draft of the binding.
      const media =
        currentSrc.sourceType === "imported"
          ? {}
          : {
              status: "draft" as const,
              currentAssetId: undefined,
              lastGeneratedHash: undefined,
              versions: []
            };
      const newClip = makeClip({
        ...currentSrc,
        id: createTimeOrderedUuid(),
        startMs: currentSrc.startMs + currentSrc.durationMs + deltaMs,
        workflowId: currentSrc.workflowId,
        paramOverrides: currentSrc.paramOverrides
          ? structuredClone(currentSrc.paramOverrides)
          : undefined,
        pattern: currentSrc.pattern
          ? structuredClone(currentSrc.pattern)
          : undefined,
        ...media,
        locked: false,
        // A lone duplicate is not linked to the source group.
        linkId: undefined,
        // Copy animations with fresh ids so the two clips edit
        // independently (trim/split re-derive windows per clip).
        animations: currentSrc.animations?.map((a) => ({
          ...a,
          id: createTimeOrderedUuid()
        })),
        versions:
          currentSrc.sourceType === "imported"
            ? structuredClone(currentSrc.versions)
            : []
      });
      newClipId = newClip.id;
      return { clips: [...state.clips, newClip] };
    });

    if (!newClipId) {
      throw new Error(
        `Source clip ${clipId} was deleted before duplicate could be created`
      );
    }
    return newClipId;
  }
  };
}
