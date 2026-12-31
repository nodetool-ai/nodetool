import {
  makeClip,
  makeMarker,
  createTimeOrderedUuid,
  resolveTempo,
  applyShotTakeToClip,
  clipsFollowingShot,
  type TimelineClip,
  type ClipBindingKind
} from "@nodetool-ai/timeline";
import { requireTimelineService } from "../services.js";
import type { TimelineStoreState, TimelineSliceContext } from "./timelineStateTypes.js";
import {
  patchById,
  editableAllClips,
  clipLockError
} from "./timelineStoreHelpers.js";
import { splitClipsLinkAware, mergeClipsAtTime } from "./timelineLinkHelpers.js";

type SliceKeys =
  | "setClipLocked"
  | "applyShotTake"
  | "replaceClipOutput"
  | "markClipsStaleForWorkflow"
  | "setParamOverride"
  | "applyInputDrift"
  | "setClipsOutputNode"
  | "addGeneratedClip"
  | "addDirectGenClip"
  | "setClipPrompt"
  | "setClipDirectGenModel"
  | "patchClipBinding"
  | "regenerateAsCopy"
  | "setTranscriptAndClips"
  | "addMarker"
  | "deleteMarker"
  | "mergeClipsAt"
  | "addScene"
  | "removeScene";

export function createTimelineClipGenAndMarkersSlice(
  ctx: TimelineSliceContext
): Pick<TimelineStoreState, SliceKeys> {
  const { set, get, services, getMatchingLiveSession } = ctx;
  return {
  setClipLocked: (clipId, locked) =>
    set((state) => {
      const clips = patchById(state.clips, clipId, { locked });
      return clips === state.clips ? state : { clips };
    }),

  applyShotTake: (boardId, shotId, take) => {
    const followers = new Set(
      clipsFollowingShot(get().clips, boardId, shotId).map((c) => c.id)
    );
    const changed: string[] = [];
    set((state) => {
      const clips = state.clips.map((clip) => {
        if (!followers.has(clip.id)) {
          return clip;
        }
        const next = applyShotTakeToClip(clip, take);
        if (next !== clip) {
          changed.push(clip.id);
        }
        return next;
      });
      return changed.length > 0 ? { clips } : state;
    });
    return changed;
  },

  replaceClipOutput: (clipId, assetId) =>
    set((state) => {
      if (clipLockError(state, clipId)) return state;
      const clips = patchById(state.clips, clipId, {
        currentAssetId: assetId
      });
      return clips === state.clips ? state : { clips };
    }),

  markClipsStaleForWorkflow: (workflowId) =>
    set((state) => {
      // Skip the allocation when nothing actually changes status.
      const hasChange = state.clips.some(
        (c) => c.workflowId === workflowId && c.status !== "stale"
      );
      if (!hasChange) {
        return state;
      }
      return {
        clips: state.clips.map((c) =>
          c.workflowId === workflowId && c.status !== "stale"
            ? { ...c, status: "stale" }
            : c
        )
      };
    }),

  setParamOverride: (clipId, inputNodeName, value) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) {
        return state;
      }
      // Mark as stale only when the clip has already been generated.
      const status: TimelineClip["status"] = clip.lastGeneratedHash
        ? "stale"
        : clip.status;
      const unchanged =
        Object.is(clip.paramOverrides?.[inputNodeName], value) &&
        clip.status === status;
      if (unchanged) {
        return state;
      }
      return {
        clips: state.clips.map((c) => {
          if (c.id !== clipId) return c;
          const paramOverrides = {
            ...(c.paramOverrides ?? {}),
            [inputNodeName]: value
          };
          return { ...c, paramOverrides, status };
        })
      };
    }),

  applyInputDrift: (workflowId, added, removed) =>
    set((state) => {
      let changed = false;
      const clips = state.clips.map((c) => {
        if (c.workflowId !== workflowId) return c;
        const current = c.paramOverrides ?? {};
        const hasAddition = added.some(({ name }) => !(name in current));
        const hasRemoval = removed.some((name) => name in current);
        if (!hasAddition && !hasRemoval) {
          return c;
        }
        changed = true;
        const overrides = { ...current };
        for (const { name, defaultValue } of added) {
          if (!(name in overrides)) {
            overrides[name] = defaultValue;
          }
        }
        for (const name of removed) {
          delete overrides[name];
        }
        return { ...c, paramOverrides: overrides };
      });
      return changed ? { clips } : state;
    }),

  setClipsOutputNode: (workflowId, selectedOutputNodeId) =>
    set((state) => ({
      clips: state.clips.map((c) =>
        c.workflowId === workflowId
          ? { ...c, selectedOutputNodeId, status: "stale" }
          : c
      )
    })),

  addGeneratedClip: async (sourceWorkflowId, trackId, startMs, opts) => {
    const sequenceId = get().sequenceId;
    if (!sequenceId) {
      throw new Error("No timeline sequence loaded");
    }

    const newClip = await requireTimelineService(services, "createClip")({
      id: sequenceId,
      trackId,
      startMs,
      sourceWorkflowId,
      selectedOutputNodeId: opts?.selectedOutputNodeId,
      mediaTypeOverride: opts?.mediaTypeOverride
    });

    // The wire schema and the store's TimelineClip type the loose
    // forward-compat strings the same way, and the compiler tolerates a
    // value it cannot read at sample time, so the cast is safe here.
    set((state) => ({
      clips: [...state.clips, newClip as TimelineClip]
    }));

    return newClip.id;
  },

  addDirectGenClip: (opts) => {
    const bindingKind: ClipBindingKind =
      opts.bindingKind ?? "text-to-image";
    const mediaType = opts.mediaType ?? "image";
    const durationMs = opts.durationMs ?? 4000;
    const trimmedPrompt = opts.prompt.trim();
    const fallbackName =
      trimmedPrompt.length > 0
        ? trimmedPrompt.slice(0, 40)
        : bindingKind === "image-to-image"
          ? "Image-to-Image"
          : bindingKind === "text-to-video"
            ? "Text-to-Video"
            : bindingKind === "image-to-video"
              ? "Image-to-Video"
              : bindingKind === "text-to-music"
                ? "Text-to-Music"
                : bindingKind === "text-to-audio"
                  ? "Text-to-Audio"
                  : "Text-to-Image";

    const clip = makeClip({
      id: createTimeOrderedUuid(),
      name: opts.name ?? fallbackName,
      trackId: opts.trackId,
      startMs: opts.startMs,
      durationMs,
      mediaType,
      sourceType: "generated",
      bindingKind,
      prompt: opts.prompt,
      provider: opts.provider,
      model: opts.model,
      voice: opts.voice,
      sourceClipId: opts.sourceClipId ?? null,
      width: opts.width,
      height: opts.height,
      aspectRatio: opts.aspectRatio,
      resolution: opts.resolution,
      ...(opts.referenceImageIds?.length && {
        referenceImageIds: [...opts.referenceImageIds]
      }),
      ...(opts.referenceEntityIds?.length && {
        referenceEntityIds: [...opts.referenceEntityIds]
      }),
      strength: opts.strength,
      numInferenceSteps: opts.numInferenceSteps,
      status: "draft",
      locked: false,
      versions: []
    });

    set((state) => ({ clips: [...state.clips, clip] }));
    const addedKind = bindingKind;
    if (addedKind && opts.provider && opts.model) {
      services.rememberModel?.(addedKind, {
        provider: opts.provider,
        model: opts.model,
        voice: opts.voice
      });
    }
    return clip.id;
  },

  setClipPrompt: (clipId, prompt) =>
    set((state) => ({
      clips: state.clips.map((c) => {
        if (c.id !== clipId) return c;
        // Mark stale once a render exists, so the inspector hints "regenerate".
        const status: TimelineClip["status"] =
          c.lastGeneratedHash || c.currentAssetId ? "stale" : c.status;
        return { ...c, prompt, status };
      })
    })),

  setClipDirectGenModel: (clipId, provider, model) => {
    set((state) => ({
      clips: state.clips.map((c) => {
        if (c.id !== clipId) return c;
        const status: TimelineClip["status"] =
          c.lastGeneratedHash || c.currentAssetId ? "stale" : c.status;
        return { ...c, provider, model, status };
      })
    }));
    const clip = get().clips.find((c) => c.id === clipId);
    const kind = clip?.bindingKind;
    if (kind) {
      services.rememberModel?.(kind, { provider, model, voice: clip?.voice });
    }
  },

  patchClipBinding: (clipId, patch) => {
    set((state) => ({
      clips: state.clips.map((c) => {
        if (c.id !== clipId) return c;
        const status: TimelineClip["status"] =
          c.lastGeneratedHash || c.currentAssetId ? "stale" : c.status;
        return { ...c, ...patch, status };
      })
    }));
    if (patch.provider && patch.model) {
      const clip = get().clips.find((c) => c.id === clipId);
      const kind = clip?.bindingKind;
      if (kind) {
        services.rememberModel?.(kind, {
          provider: patch.provider,
          model: patch.model,
          voice: patch.voice ?? clip?.voice
        });
      }
    }
  },

  regenerateAsCopy: (clipId, deltaMs = 0) => {
    const source = get().clips.find((c) => c.id === clipId);
    if (
      source &&
      get().tracks.find((t) => t.id === source.trackId)?.locked
    ) {
      throw new Error(`Unlock the track to copy "${source.name}".`);
    }
    let newId: string | undefined;
    set((state) => {
      const src = state.clips.find((c) => c.id === clipId);
      if (!src) return state;
      const clone = makeClip({
        ...src,
        id: createTimeOrderedUuid(),
        startMs: src.startMs + src.durationMs + deltaMs,
        // The copy is a new clip, not a member of the source's link
        // group or group, and its animations edit independently.
        linkId: undefined,
        parentId: undefined,
        animations: src.animations?.map((a) => ({
          ...a,
          id: createTimeOrderedUuid()
        })),
        // Clone independent overrides / binding so edits diverge.
        paramOverrides: src.paramOverrides
          ? structuredClone(src.paramOverrides)
          : undefined,
        pattern: src.pattern ? structuredClone(src.pattern) : undefined,
        // Reset render state so it generates fresh.
        status: "draft",
        locked: false,
        currentAssetId: undefined,
        lastGeneratedHash: undefined,
        inPointMs: undefined,
        outPointMs: undefined,
        // The fresh generation has no window to repeat.
        loopLengthMs: undefined,
        versions: []
      });
      newId = clone.id;
      return { clips: [...state.clips, clone] };
    });
    if (!newId) {
      throw new Error(`Clip ${clipId} not found`);
    }
    return newId;
  },

  setTranscriptAndClips: (patch) =>
    set((state) => {
      const transcript = patch.transcript ?? state.transcript;
      const clips = patch.clips ?? state.clips;
      const durationMs = patch.durationMs ?? state.durationMs;
      // Transcript ripple/reflow ops return the SAME array reference when
      // nothing changed; skip the state update entirely so a no-op edit
      // doesn't re-render subscribers or push an undo entry.
      if (
        transcript === state.transcript &&
        clips === state.clips &&
        durationMs === state.durationMs
      ) {
        return state;
      }
      return { transcript, clips, durationMs };
    }),

  addMarker: (input) => {
    const marker = makeMarker({
      timeMs: Math.max(0, Math.round(input.timeMs)),
      label: input.label ?? ""
    });
    if (input.color !== undefined) marker.color = input.color;
    if (input.note !== undefined) marker.note = input.note;
    if (input.durationMs !== undefined && input.durationMs > 0) {
      marker.durationMs = Math.round(input.durationMs);
    }
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        {
          op: "markers.add",
          id: marker.id,
          timeMs: marker.timeMs,
          label: marker.label,
          ...(marker.color !== undefined && { color: marker.color }),
          ...(marker.note !== undefined && { note: marker.note }),
          ...(marker.durationMs !== undefined && {
            durationMs: marker.durationMs
          })
        },
        { label: "Add marker", allowIndependent: true }
      );
      return marker;
    }
    set((state) => ({ markers: [...state.markers, marker] }));
    return marker;
  },

  deleteMarker: (markerId) => {
    const live = getMatchingLiveSession();
    if (live) {
      live.applyOp(
        { op: "markers.remove", id: markerId },
        { label: "Delete marker", allowIndependent: true }
      );
      return;
    }
    set((state) => {
      const markers = state.markers.filter((m) => m.id !== markerId);
      return markers.length === state.markers.length ? {} : { markers };
    });
  },

  mergeClipsAt: (timeMs) =>
    set((state) => {
      const next = mergeClipsAtTime(
        state.clips,
        timeMs,
        editableAllClips(state),
        resolveTempo(state).bpm
      );
      return next === state.clips ? {} : { clips: next };
    }),

  addScene: (timeMs, label) =>
    set((state) => {
      const cut = splitClipsLinkAware(
        state.clips,
        state.mediaTracks,
        Math.round(timeMs),
        [...editableAllClips(state)],
        {
          bpm: resolveTempo(state).bpm,
          gridOffsetMs: resolveTempo(state).offsetMs
        }
      );
      return {
        markers: [
          ...state.markers,
          makeMarker({
            timeMs: Math.max(0, Math.round(timeMs)),
            label: label ?? ""
          })
        ],
        clips: cut.clips,
        mediaTracks: cut.mediaTracks
      };
    }),

  removeScene: (markerId) =>
    set((state) => {
      const marker = state.markers.find((m) => m.id === markerId);
      const markers = state.markers.filter((m) => m.id !== markerId);
      return {
        markers,
        clips: marker
          ? mergeClipsAtTime(
              state.clips,
              marker.timeMs,
              editableAllClips(state),
              resolveTempo(state).bpm
            )
          : state.clips
      };
    })
  };
}
