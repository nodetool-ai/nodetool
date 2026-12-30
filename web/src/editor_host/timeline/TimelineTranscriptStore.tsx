/**
 * TimelineTranscriptStore — Studio's transcript-driven editing layer.
 *
 * The transcript is a *projection* of the timeline's clips (see
 * `transcriptOps.buildTranscriptDoc`): clips are the single source of truth and
 * the words ride on the voiceover/imported clip they index. This store is the
 * orchestration on top of that model:
 *
 *   - Authoring edits (add / edit / delete / reorder a beat) are pure
 *     `transcriptOps` transforms over the clips, committed atomically via
 *     `TimelineStore.setTranscriptAndClips` (one undo entry each).
 *   - Voicing a beat is a fixed, deterministic pipeline:
 *       beat text → text-to-audio (voiceover) → probe duration → transcribe
 *       (word-level captions written onto the clip) → re-flow.
 *     It reuses the unified WebSocket runner's `generate_media` RPC for the
 *     voiceover and the `transcribe_audio` RPC for caption timing — no inline
 *     graphs, no bespoke generation engine.
 *
 * The document state lives in `TimelineStore` so it persists and undoes with
 * the rest of the sequence; this store holds only generation config and the
 * transient per-clip generation status that drives panel spinners.
 */

import {
  createContext, useContext, useMemo, type ReactElement, type ReactNode
} from "react";
import { create } from "zustand";
import { makeClip, makeClipVersion, createTimeOrderedUuid } from "@nodetool-ai/timeline";
import type { CaptionWord, TimelineClip } from "@nodetool-ai/timeline";

import {
  lockedUserTargetIds, useTimelineStoreApi, type TimelineStoreApi, type TimelineStoreState
} from "./TimelineStore";
import { useTimelinePlaybackStoreApi, type TimelinePlaybackStoreApi } from "./TimelinePlaybackStore";
import * as ops from "@nodetool-ai/timeline-editor/stores/transcriptOps";

/** Locks a transcript edit must respect, read from the live timeline. */
function editLocks(
  store: Pick<TimelineStoreState, "clips" | "tracks">
): ops.TranscriptEditLocks {
  return { lockedClipIds: lockedUserTargetIds(store.clips, store.tracks) };
}
import type { TokenRef } from "@nodetool-ai/timeline-editor/stores/transcriptOps";
import { rpcRequest } from "../../lib/websocket/rpcRequest";
import { useAssetStore } from "../../stores/AssetStore";
import type { Asset } from "../../stores/ApiTypes";
import { getAssetUrl } from "../../utils/assetHelpers";
import {
  assetToClip,
  assetMediaType
} from "@nodetool-ai/timeline-editor/components/dnd/assetToClipAdapter";
import { isNumber, isObjectLike, isString } from "../../utils/typePredicates";

// ── Generation config ────────────────────────────────────────────────────────

interface TranscriptGenerationConfig {
  /** Text-to-speech provider/model/voice for the voiceover. */
  ttsProvider: string;
  ttsModel: string;
  ttsVoice: string;
  /** Speech-to-text provider/model for word-level caption timing. */
  asrProvider: string;
  asrModel: string;
}

const DEFAULT_CONFIG: TranscriptGenerationConfig = {
  ttsProvider: "openai",
  ttsModel: "tts-1",
  ttsVoice: "alloy",
  asrProvider: "openai",
  // whisper-1 returns word-level timestamps (verbose_json + word granularity).
  asrModel: "whisper-1"
};

export type LineGenerationStatus = "idle" | "generating" | "failed";

// ── RPC helpers (mirror useTimelineDirectGenJob's request/response pattern) ──

/** Decode an audio asset's duration (ms) from its metadata. */
async function probeAudioDurationMs(url: string): Promise<number | null> {
  if (typeof Audio === "undefined") return null;
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      resolve(
        Number.isFinite(audio.duration) && audio.duration > 0
          ? Math.round(audio.duration * 1000)
          : null
      );
    };
    audio.onerror = () => resolve(null);
    audio.src = url;
  });
}

async function resolveAssetUrl(assetId: string): Promise<string | null> {
  try {
    const asset = await useAssetStore.getState().get(assetId);
    return getAssetUrl(asset);
  } catch {
    return null;
  }
}

function parseCaptionWords(result: Record<string, unknown>): CaptionWord[] {
  const raw = Array.isArray(result.words) ? result.words : [];
  const words: CaptionWord[] = [];
  for (const entry of raw) {
    if (!isObjectLike(entry)) continue;
    const w = entry as Record<string, unknown>;
    if (
      isString(w.word) &&
      isNumber(w.startMs) &&
      isNumber(w.endMs)
    ) {
      words.push({ word: w.word, startMs: w.startMs, endMs: w.endMs });
    }
  }
  return words;
}

// ── Active-instance pinning ──────────────────────────────────────────────────

// ── Track helpers ────────────────────────────────────────────────────────────

/** Find-or-create the voiceover (audio) track and return its id. */
function ensureVoiceoverTrack(timeline: TimelineStoreApi): string {
  const store = timeline.getState();
  const existing = ops.voiceoverTrackId(store.clips, store.tracks);
  if (existing) return existing;
  const before = new Set(store.tracks.map((t) => t.id));
  store.addTrack("audio", "Voiceover");
  const track = timeline
    .getState()
    .tracks.find((t) => t.type === "audio" && !before.has(t.id));
  if (!track) throw new Error("Failed to create the voiceover track");
  return track.id;
}

/** Find-or-create a video track for imported video and return its id. */
function ensureVideoTrack(timeline: TimelineStoreApi): string {
  const store = timeline.getState();
  let track = store.tracks.find((t) => t.type === "video");
  if (!track) {
    store.addTrack("video", "Video");
    track = timeline.getState().tracks.find((t) => t.type === "video");
  }
  if (!track) throw new Error("Failed to create the video track");
  return track.id;
}

/** End of the last transcript clip — where the next beat or recording lands. */
function transcriptEndMs(timeline: TimelineStoreApi): number {
  return ops.transcriptEndMs(timeline.getState().clips);
}

// ── Store ────────────────────────────────────────────────────────────────────

interface TimelineTranscriptStoreState {
  config: TranscriptGenerationConfig;
  /** clipId → generation status, for per-beat spinners in the panel. */
  clipStatus: Record<string, LineGenerationStatus>;
  /** Clips cut from the transcript, awaiting paste (the move clipboard). */
  clipboard: TimelineClip[] | null;

  setConfig: (patch: Partial<TranscriptGenerationConfig>) => void;

  /** Append a new voiceover beat (a draft text-to-audio clip). Returns its id. */
  addBeat: (text?: string) => string;
  /** Edit a draft beat's text (its TTS prompt). */
  setBeatText: (clipId: string, text: string) => void;
  /** Ripple-delete a whole paragraph (its clips) and close the gap. */
  deleteParagraph: (clipIds: string[]) => void;
  /**
   * Ripple-delete the word range between two selection endpoints: the bound
   * clip(s) are split at the word boundaries, the span is removed, and the rest
   * of the timeline shifts left. The playhead lands at the cut.
   */
  deleteWords: (anchor: TokenRef, focus: TokenRef) => void;
  /** Correct a word's text without touching the audio (relabel, no regen). */
  relabelWord: (clipId: string, wordIndex: number, text: string) => void;
  /** Ripple-cut every filler word ("um", "uh", …) from the transcript. */
  removeFillers: () => void;
  /** Set (or clear, when empty) the speaker label on a paragraph's clips. */
  setSpeaker: (clipIds: string[], speaker: string) => void;
  /** Cut a word range to the clipboard (ripple-removed; paste reinserts it). */
  cutWords: (anchor: TokenRef, focus: TokenRef) => void;
  /** Paste the clipboard's clips at an absolute timeline position. */
  pasteAt: (targetMs: number) => void;
  /** Reorder beats to match `orderedClipIds`; re-flows so clips follow. */
  reorderBeats: (orderedClipIds: string[]) => void;

  /**
   * Voice (or re-voice) a beat: generate voiceover audio, probe its real
   * duration, transcribe word-level captions onto the clip, then re-flow.
   */
  generateBeat: (clipId: string) => Promise<void>;

  /**
   * Import an audio/video asset as a recorded transcript clip and transcribe
   * it: the clip lands on its track, joins the unified document, and every word
   * operation (seek, ripple-delete, filler removal, relabel) applies to it just
   * like a generated beat. Returns the new clip id.
   */
  importMedia: (asset: Asset) => Promise<string>;
}

export const createTimelineTranscriptStore = (
  timeline: TimelineStoreApi,
  playback: TimelinePlaybackStoreApi
) => create<TimelineTranscriptStoreState>(
  (set, get) => {
    const setClipStatus = (clipId: string, status: LineGenerationStatus) =>
      set((state) => ({
        clipStatus: { ...state.clipStatus, [clipId]: status }
      }));

    return {
      config: { ...DEFAULT_CONFIG },
      clipStatus: {},
      clipboard: null,

      setConfig: (patch) =>
        set((state) => ({ config: { ...state.config, ...patch } })),

      addBeat: (text = "") => {
        const audioTrackId = ensureVoiceoverTrack(timeline);
        const { ttsProvider, ttsModel, ttsVoice } = get().config;
        // A fresh paragraphId (= the clip id) keeps this beat its own paragraph,
        // while `splitClip` later shares it across an interior cut's halves.
        const id = createTimeOrderedUuid();
        const clip = makeClip({
          id,
          paragraphId: id,
          name: text.slice(0, 30).trim() || "Voiceover",
          trackId: audioTrackId,
          startMs: transcriptEndMs(timeline),
          durationMs: ops.PLACEHOLDER_BEAT_MS,
          mediaType: "audio",
          sourceType: "generated",
          bindingKind: "text-to-audio",
          prompt: text,
          provider: ttsProvider,
          model: ttsModel,
          voice: ttsVoice,
          status: "draft"
        });
        // Insert and reflow in a single `set` so the whole beat-add commits as
        // one undo entry — `addClip` then a separate `setTranscriptAndClips`
        // would push two history checkpoints for what the user sees as one
        // action.
        const store = timeline.getState();
        store.setTranscriptAndClips(
          ops.reflowGenerated([...store.clips, clip])
        );
        return id;
      },

      setBeatText: (clipId, text) => {
        timeline.getState().setClipPrompt(clipId, text);
      },

      deleteParagraph: (clipIds) => {
        const store = timeline.getState();
        const ids = new Set(clipIds);
        const members = store.clips.filter((c) => ids.has(c.id));
        if (members.length === 0) return;
        const startMs = Math.min(...members.map((c) => c.startMs));
        const endMs = Math.max(...members.map((c) => c.startMs + c.durationMs));
        store.setTranscriptAndClips(
          ops.rippleDeleteRange(store.clips, startMs, endMs, editLocks(store))
        );
        set((state) => {
          const next = { ...state.clipStatus };
          for (const id of clipIds) delete next[id];
          return { clipStatus: next };
        });
      },

      deleteWords: (anchor, focus) => {
        const store = timeline.getState();
        const doc = ops.buildTranscriptDoc(store.clips);
        const range = ops.resolveSelectionRange(doc, anchor, focus);
        if (!range) return;
        store.setTranscriptAndClips(
          ops.rippleDeleteRange(
            store.clips,
            range.startMs,
            range.endMs,
            editLocks(store)
          )
        );
        playback.getState().seek(range.startMs);
      },

      relabelWord: (clipId, wordIndex, text) => {
        const store = timeline.getState();
        store.setTranscriptAndClips({
          clips: ops.relabelWord(store.clips, clipId, wordIndex, text)
        });
      },

      removeFillers: () => {
        const store = timeline.getState();
        store.setTranscriptAndClips(ops.removeFillers(store.clips, editLocks(store)));
      },

      setSpeaker: (clipIds, speaker) => {
        const store = timeline.getState();
        const ids = new Set(clipIds);
        const value = speaker.trim() || undefined;
        // Skip the rewrite when every target already holds this speaker — only
        // rewrite the affected clips, leaving the rest object-identical.
        const hasChange = store.clips.some(
          (c) => ids.has(c.id) && c.speaker !== value
        );
        if (!hasChange) return;
        store.setTranscriptAndClips({
          clips: store.clips.map((c) =>
            ids.has(c.id) && c.speaker !== value ? { ...c, speaker: value } : c
          )
        });
      },

      cutWords: (anchor, focus) => {
        const store = timeline.getState();
        const doc = ops.buildTranscriptDoc(store.clips);
        const range = ops.resolveSelectionRange(doc, anchor, focus);
        if (!range) return;
        const { clips, durationMs, extracted } = ops.cutWordRange(
          store.clips,
          range.startMs,
          range.endMs,
          editLocks(store)
        );
        store.setTranscriptAndClips({ clips, durationMs });
        set({ clipboard: extracted });
        playback.getState().seek(range.startMs);
      },

      pasteAt: (targetMs) => {
        const { clipboard } = get();
        if (!clipboard || clipboard.length === 0) return;
        const store = timeline.getState();
        store.setTranscriptAndClips(
          ops.pasteClipsAt(store.clips, targetMs, clipboard, editLocks(store))
        );
        playback.getState().seek(targetMs);
      },

      reorderBeats: (orderedClipIds) => {
        const store = timeline.getState();
        store.setTranscriptAndClips(
          ops.reflowGenerated(store.clips, orderedClipIds)
        );
      },

      generateBeat: async (clipId) => {
        const { config } = get();
        const sequenceId = timeline.getState().sequenceId;
        const stillCurrent = (): boolean => {
          const state = timeline.getState();
          return state.sequenceId === sequenceId && state.clips.some((entry) => entry.id === clipId);
        };
        setClipStatus(clipId, "generating");
        try {
          const clip = timeline
            .getState()
            .clips.find((c) => c.id === clipId);
          if (!clip) throw new Error(`Transcript beat ${clipId} not found`);
          const prompt = (clip.prompt ?? "").trim();
          if (!prompt) throw new Error("Nothing to voice — the beat is empty");

          // 1. Voiceover via the unified runner's generate_media RPC.
          const ttsResult = await rpcRequest("generate_media", {
            mode: "audio",
            provider: config.ttsProvider,
            model: config.ttsModel,
            voice: config.ttsVoice,
            prompt
          });
          const assetIds = Array.isArray(ttsResult.asset_ids)
            ? (ttsResult.asset_ids as unknown[]).filter(
                (v): v is string => typeof v === "string"
              )
            : [];
          const audioAssetId = assetIds[0];
          if (!audioAssetId) throw new Error("No audio asset produced");

          if (!stillCurrent()) {
            setClipStatus(clipId, "idle");
            return;
          }
          const patchClip = timeline.getState().patchClip;
          const existing = timeline
            .getState()
            .clips.find((c) => c.id === clipId);
          const version = makeClipVersion({
            assetId: audioAssetId,
            paramOverridesSnapshot: { prompt }
          });
          patchClip(clipId, {
            status: "generated",
            currentAssetId: audioAssetId,
            activeTakeId: version.id,
            versions: [...(existing?.versions ?? []), version]
          });

          // 2. Probe the real audio duration → beat length. The length it had
          //    before is what the clips after it were laid out against.
          const previousDurationMs = existing?.durationMs ?? 0;
          const url = await resolveAssetUrl(audioAssetId);
          if (url) {
            const durationMs = await probeAudioDurationMs(url);
            if (durationMs && durationMs > 0 && stillCurrent()) {
              patchClip(clipId, { durationMs });
            }
          }

          // 3. Word-level captions via the transcribe_audio RPC — written
          //    directly onto the voiceover clip (its words are clip-local).
          let words: CaptionWord[] = [];
          try {
            const asrResult = await rpcRequest("transcribe_audio", {
              provider: config.asrProvider,
              model: config.asrModel,
              asset_id: audioAssetId
            });
            words = parseCaptionWords(asrResult);
          } catch {
            // Captions are best-effort; a failed transcription still leaves a
            // playable voiceover beat.
            words = [];
          }
          if (!stillCurrent()) {
            setClipStatus(clipId, "idle");
            return;
          }
          patchClip(clipId, { caption: { words } });

          // 4. Re-flow so the clips after the beat move by its change in length.
          //    Bail if the clip was deleted while generation was in flight —
          //    re-flowing then would reshuffle unrelated clips for nothing.
          const after = timeline.getState();
          if (!after.clips.some((c) => c.id === clipId)) {
            setClipStatus(clipId, "idle");
            return;
          }
          after.setTranscriptAndClips(
            ops.reflowGenerated(
              after.clips,
              undefined,
              new Map([[clipId, previousDurationMs]])
            )
          );

          setClipStatus(clipId, "idle");
        } catch (err) {
          setClipStatus(clipId, "failed");
          throw err instanceof Error ? err : new Error(String(err));
        }
      },

      importMedia: async (asset) => {
        const mediaType = assetMediaType(asset.content_type);
        if (mediaType !== "audio" && mediaType !== "video") {
          throw new Error("Only audio or video can be transcribed");
        }
        const sequenceId = timeline.getState().sequenceId;
        const trackId =
          mediaType === "audio" ? ensureVoiceoverTrack(timeline) : ensureVideoTrack(timeline);

        // An empty caption marks the clip as a (recorded) transcript clip up
        // front, so it shows a "transcribing…" paragraph before words arrive.
        const base = assetToClip(asset, trackId, transcriptEndMs(timeline));
        const clip = {
          ...base,
          paragraphId: base.id,
          caption: { words: [] as CaptionWord[] }
        };
        timeline.getState().addClip(clip);

        setClipStatus(clip.id, "generating");
        try {
          const { config } = get();
          const asrResult = await rpcRequest("transcribe_audio", {
            provider: config.asrProvider,
            model: config.asrModel,
            asset_id: asset.id
          });
          const words = parseCaptionWords(asrResult);
          const current = timeline.getState();
          if (current.sequenceId === sequenceId && current.clips.some((item) => item.id === clip.id)) {
            current.patchClip(clip.id, { caption: { words } });
          }
          setClipStatus(clip.id, "idle");
        } catch (err) {
          setClipStatus(clip.id, "failed");
          throw err instanceof Error ? err : new Error(String(err));
        }
        return clip.id;
      }
    };
  }
);

type TranscriptStore = ReturnType<typeof createTimelineTranscriptStore>;
const TranscriptContext = createContext<TranscriptStore | null>(null);

/** Keep the clipboard, voice settings and in-flight work with the editor
 * even when a panel closes or another tab receives focus. */
export function TimelineTranscriptProvider({ children }: { children: ReactNode }): ReactElement {
  const doc = useTimelineStoreApi();
  const playback = useTimelinePlaybackStoreApi();
  const store = useMemo(() => createTimelineTranscriptStore(doc, playback), [doc, playback]);
  return <TranscriptContext.Provider value={store}>{children}</TranscriptContext.Provider>;
}

export function useTimelineTranscriptStore<T>(selector: (state: TimelineTranscriptStoreState) => T): T {
  const useTranscript = useContext(TranscriptContext);
  if (!useTranscript) {
    throw new Error("Mount the transcript inside TimelineTranscriptProvider.");
  }
  return useTranscript(selector);
}
