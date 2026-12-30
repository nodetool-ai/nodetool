import { useAssetReader } from "../../hostMedia.js";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { useTimelineInstance, useTimelinePreferences } from "../../stores/TimelineInstance.js";
import "../../styles/transportPreview.css";

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  DEFAULT_MIDI_INSTRUMENT,
  effectiveAssetId,
  instrumentCutoffControls,
  mergeTrackMidiControllers,
  midiRenderKey,
  resolveTempo,
  tracksWithPatternAutomation,
  videoClipsWithOwnAudio
} from "@nodetool-ai/timeline";
import type {
  MidiInstrument,
  TimelineClip,
  TimelineTrack
} from "@nodetool-ai/timeline";

import { PlayArrowIcon, PauseIcon, SkipPreviousIcon, RepeatIcon, SkipNextIcon, MoreVertIcon, FullscreenIcon, FullscreenExitIcon, FilterBAndWOutlinedIcon, VolumeUpIcon, VolumeDownIcon, VolumeOffIcon } from "@nodetool-ai/ui/icons";

import {
  Caption,
  ContextMenu,
  FlexRow,
  MenuItemPrimitive,
  Popover,
  PortalContainerProvider,
  Slider,
  ToolbarIconButton,
  SPACING
} from "@nodetool-ai/ui";

import {
  useTimelinePlaybackStore,
  useTimelinePlaybackStoreApi
} from "../../stores/TimelinePlaybackStore.js";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../stores/TimelineStore.js";
import { useTimelineUIStore } from "../../stores/TimelineUIStore.js";
import { PlaybackClock } from "./PlaybackClock.js";
import { AudioGraph } from "./AudioGraph.js";
import type { ScheduledAudioClip } from "./AudioGraph.js";
import { AudioScrubber } from "./audioScrub.js";
import { getMidiClipBuffer, liveMidiScheduleKey } from "./midiRender.js";
import { auditionedClips } from "./auditionedClips.js";
import { PreviewCompositor } from "./PreviewCompositor.js";
import { getAssetMediaUrl } from "@nodetool-ai/editor-kit/assetMedia";
import { readClipMedia } from "../packageClipMedia.js";
import { formatTimecode } from "../Inspector/InspectorPrimitives.helpers.js";
import type { PreviewQuality } from "./previewQuality.js";
import { resolvePlayStartMs } from "./playbackSync.js";
import { formatActionShortcut, formatBinding } from "../timelineKeymap.js";
import { liveDeviceFactory, type LiveDeviceFactories } from "../daw/devices/liveDevice.js";
import { DawTransport } from "../daw/transport/DawTransport.js";
import { EditableTimecode } from "../EditableTimecode.js";
import { Metronome } from "../daw/transport/metronome.js";
import { useTimelineLayoutStore } from "../../stores/TimelineLayoutStore.js";
import { useTimelineSimpleMode } from "../../stores/TimelineEditorMode.js";

/** Space is bound by the preview itself (useCombo below), not the keymap. */
const PLAY_PAUSE_KEY = formatBinding({ key: " " });

function frameDeltaMs(fps: number): number {
  return 1000 / Math.max(1, fps);
}

/** Schedule/top-up audio clips whose start falls within this horizon of the
 *  playhead — matches PreviewCompositor's PRELOAD_LOOKAHEAD_MS so video and
 *  audio preload the same window. Bounds play-gesture decode latency and
 *  resident PCM memory regardless of timeline length. */
const AUDIO_LOOKAHEAD_MS = 30_000;
/** How often the top-up interval re-scans for clips that entered the window
 *  while playing. Must stay well under AUDIO_LOOKAHEAD_MS so every clip is
 *  scheduled before the playhead reaches it. */
const AUDIO_TOPUP_INTERVAL_MS = 5_000;
/** Trailing debounce for the seek-while-playing audio restart. A ruler scrub
 *  delivers pointermove-rate seeks; only the last one in a burst should pay
 *  for asset resolution + decode + a fresh clock start. */
const SEEK_RESTART_DEBOUNCE_MS = 120;

/**
 * Ids of the video clips that sound their own audio (no extracted-audio
 * partner, unmuted, not silenced by a solo). The video elements stay muted;
 * these clips are played through the audio graph like an audio clip.
 */
function ownAudioClipIds(
  clips: readonly TimelineClip[],
  tracks: readonly TimelineTrack[]
): Set<string> {
  return new Set(videoClipsWithOwnAudio(clips, tracks).map((clip) => clip.id));
}

/**
 * True if `clip` is a schedulable sounding clip that hasn't finished by `atMs`.
 *
 * A midi clip has no asset and no generation to wait for — its notes are the
 * content — so it needs neither `currentAssetId` nor a status; an empty note
 * list would render silence, so it is skipped instead. An audio clip sounds
 * under the status rule its picture would be drawn under, and a video clip
 * only when it is in `ownAudio`.
 */
function isPendingAudioClip(
  clip: TimelineClip,
  atMs: number,
  ownAudio: ReadonlySet<string>
): boolean {
  if (clip.muted || clip.startMs + clip.durationMs <= atMs) return false;
  if (clip.mediaType === "midi") {
    return (
      (clip.notes?.length ?? 0) > 0 || (clip.controllers?.length ?? 0) > 0
    );
  }
  if (clip.mediaType === "video") return ownAudio.has(clip.id);
  return clip.mediaType === "audio" && effectiveAssetId(clip) !== undefined;
}

/** The voice a midi clip on this track plays. */
function instrumentForTrack(
  tracks: readonly TimelineTrack[],
  trackId: string
): MidiInstrument {
  return (
    tracks.find((t) => t.id === trackId)?.instrument ?? DEFAULT_MIDI_INSTRUMENT
  );
}

/**
 * Merge overlapping same-track controller clips onto note-bearing MIDI clips on
 * pre-rendered tracks so controller-only patterns affect overlapping note clips.
 * Live-device tracks share one device across all clips and schedule per clip.
 */
function clipsForPreviewAudio(
  clips: TimelineClip[],
  tracks: readonly TimelineTrack[],
  tempo: { bpm: number; offsetMs: number },
  liveDevices: LiveDeviceFactories | undefined
): TimelineClip[] {
  return mergeTrackMidiControllers(clips, tempo, {
    shouldMergeTrack: (trackId) =>
      !liveDeviceFactory(instrumentForTrack(tracks, trackId), liveDevices)
  });
}

interface PreviewAreaProps {
  /** Sequence fps — read from the parent so no extra query is needed here. */
  fps?: number;
  /** Sequence pixel width (pass-through to compositor). */
  sequenceWidth?: number;
  /** Sequence pixel height (pass-through to compositor). */
  sequenceHeight?: number;
  /** Playhead timecode. Default on. */
  showTimecode?: boolean;
  /** Duration readout after the timecode (`/HH:MM:SS:FF`). Default on. */
  showDuration?: boolean;
  /** Sequence fps readout (now shown in Project settings; kept for prop compat). */
  showFps?: boolean;
  /**
   * DAW mode: keep the audio graph, the clock and the Space binding, but
   * render no compositor (no canvas, no GPU work) and swap the control bar
   * for the DAW transport strip, which adds loop and a metronome.
   */
  audioOnly?: boolean;
  liveDevices?: LiveDeviceFactories;
}

export const PreviewArea: React.FC<PreviewAreaProps> = memo(
  ({
    fps = 30,
    showTimecode = true,
    showDuration = true,
    liveDevices: defaultLiveDevices,
    audioOnly = false
  }) => {
    const { t } = useTranslation();
    const simple = useTimelineSimpleMode();

    const {
      currentTimeMs,
      isPlaying,
      play,
      pause,
      stop,
      setCurrentTimeMs,
      seek,
      seekNonce,
      getTimeMs,
      rate
    } = useTimelinePlaybackStore(
      useShallow((s) => ({
        currentTimeMs: s.currentTimeMs,
        isPlaying: s.isPlaying,
        play: s.play,
        pause: s.pause,
        stop: s.stop,
        setCurrentTimeMs: s.setCurrentTimeMs,
        seek: s.seek,
        seekNonce: s.seekNonce,
        getTimeMs: s.getTimeMs,
        rate: s.rate
      }))
    );

    // `clips` is read imperatively via `timelineApi.getState()` inside
    // handlers (handlePlay, the audio top-up) rather than subscribed here —
    // it gets a new identity on every drag/trim/slider tick, which would
    // otherwise re-render this whole control bar per pointermove for a value
    // only ever read at click/gesture time. `tracks` stays a live
    // subscription: it feeds the `graph.updateTracks` effect below so DSP/
    // gain/solo/mute changes are audible immediately.
    const tracks = useTimelineStore((s) => s.tracks);
    const master = useTimelineStore((s) => s.master);
    const fxBpm = useTimelineStore((s) => resolveTempo(s).bpm);
    // `durationMs` is set only on load and is NOT recomputed when clips are
    // added/moved (see TracksRegion, which derives its own content extent).
    // For a new/unsaved sequence it stays 0, which would pin the scrubber's
    // range to [0, 1] (max ≤ step → every drag snaps to the end). Derive the
    // max from the actual clip extent, matching the ruler. When a sequence is
    // empty, retain its stored duration so an intentional blank sequence still
    // has a usable range. Returning a
    // primitive means the default equality skips re-renders for edits that
    // don't move the content boundary (e.g. an opacity slider drag).
    const contentEndMs = useTimelineStore((s) => {
      let end = 0;
      for (const c of s.clips) {
        end = Math.max(end, c.startMs + c.durationMs);
      }
      return s.clips.length > 0 ? end : s.durationMs || 0;
    });

    /** All unique clip boundary timestamps (start + end), sorted ascending.
     *  `useShallow` keeps the returned array's identity stable across clip
     *  edits that don't touch start/end (opacity, color, transform, ...), so
     *  boundary-jump navigation doesn't re-render on every unrelated drag
     *  tick. */
    const clipBoundaries = useTimelineStore(
      useShallow((s) => {
        const pts = new Set<number>();
        pts.add(0);
        for (const c of s.clips) {
          pts.add(c.startMs);
          pts.add(c.startMs + c.durationMs);
        }
        if (s.clips.length === 0 && s.durationMs) {
          pts.add(s.durationMs);
        }
        return Array.from(pts).sort((a, b) => a - b);
      })
    );

    // "Show matte": swap the composite for the selected clip's generated
    // matte, drawn on its own. Offered only when there is one to look at —
    // one clip selected, its matte cut and ready.
    const matteViewEnabled = useTimelineUIStore((s) => s.matteViewEnabled);
    const toggleMatteView = useTimelineUIStore((s) => s.toggleMatteView);
    const selectedClipId = useTimelineUIStore((s) =>
      s.selectedClipIds.size === 1 ? [...s.selectedClipIds][0] : null
    );
    const hasReadyMatte = useTimelineStore((s) => {
      if (!selectedClipId) return false;
      const matte = s.clips.find(
        (c) => c.id === selectedClipId
      )?.generatedMatte;
      return matte !== undefined && (matte.status ?? "ready") === "ready";
    });

    const { media } = useHost();
    const readAsset = useAssetReader();
    const audioRequests = useRef<AbortController | null>(null);
    const getAsset = useCallback((id: string) => {
      const active = audioRequests.current;
      if (!active) {
        throw new Error("Audio preview is no longer active");
      }
      return readClipMedia(id, readAsset, media, active.signal);
    }, [readAsset, media]);
    const { services, ui, layout } = useTimelineInstance();
    const timelineApi = useTimelineStoreApi();
    const playbackApi = useTimelinePlaybackStoreApi();

    const clockRef = useRef<PlaybackClock>(
      new PlaybackClock(() => playbackApi.getState())
    );
    const liveDevices = services.liveDevices ?? defaultLiveDevices;
    const audioGraph = useMemo(
      () => new AudioGraph(undefined, { media, liveDevices }),
      [media, liveDevices]
    );
    // Clicks on the beat in DAW mode. Not part of the mix, so never exported.
    const metronomeRef = useRef<Metronome>(new Metronome());
    const [volume, setVolume] = useState(1);
    const [isMuted, setIsMuted] = useState(false);
    const isSilent = isMuted || volume === 0;
    useEffect(() => {
      audioGraph.setMasterVolume(isMuted ? 0 : volume);
      metronomeRef.current.setVolume(isMuted ? 0 : volume);
    }, [audioGraph, volume, isMuted]);
    const handleVolumeChange = useCallback(
      (_event: Event, value: number | number[]) => {
        const next = Array.isArray(value) ? value[0] : value;
        setVolume(next);
        setIsMuted(false);
      },
      []
    );
    const toggleMute = useCallback(() => {
      if (isMuted || volume > 0) {
        setIsMuted(!isMuted);
      } else {
        // Unmuting at zero volume would stay silent.
        setVolume(1);
      }
    }, [isMuted, volume]);
    /** Bumped by every play/pause/stop/seek gesture. Async continuations in
     *  handlePlay compare against their captured value and bail when a later
     *  gesture has superseded them, so stale audio is never scheduled. */
    const playGenRef = useRef(0);
    /** Clip ids scheduled in AudioGraph for the current play session. Reset
     *  on every stop/restart so the top-up interval can tell which clips
     *  still need scheduling. */
    const scheduledClipIdsRef = useRef<Set<string>>(new Set());

    /** The source, timing, rate, and mix key of every sounding clip scheduled
     * this session. A changed key means its WebAudio source must be replaced
     * at the live playhead. Cleared with the rest of the session. */
    const scheduledAudioKeysRef = useRef<Map<string, string>>(new Map());
    /** True once the current forward-playback session has started its clock,
     * including sessions that began with every sound clip muted. */
    const audioSessionActiveRef = useRef(false);
    /** Serializes timer and edit-driven top-ups. A later MIDI edit must run
     * after an in-flight render so the newest source is always installed last. */
    const topUpQueueRef = useRef<Promise<void>>(Promise.resolve());
    /** Windowed-audio top-up interval id — started in handlePlay, cleared
     *  with the rest of the session. */
    const topUpIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
      null
    );
    /** Pending seek-while-playing restart — see the seekNonce effect. */
    const seekDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(
      null
    );

    const clearTopUpInterval = useCallback(() => {
      if (topUpIntervalRef.current !== null) {
        clearInterval(topUpIntervalRef.current);
        topUpIntervalRef.current = null;
      }
    }, []);

    const clearSeekDebounce = useCallback(() => {
      if (seekDebounceRef.current !== null) {
        clearTimeout(seekDebounceRef.current);
        seekDebounceRef.current = null;
      }
    }, []);

    /** Tear down the windowed-audio session: stop the top-up interval,
     *  cancel a pending seek-restart debounce, and forget which clips were
     *  scheduled so the next play/seek starts a clean window. Called on
     *  every path that stops or restarts audio — pause, stop, the
     *  end-of-timeline auto-pause, seek, and the top of handlePlay itself. */
    const stopAudioSession = useCallback(() => {
      metronomeRef.current.stop();
      audioSessionActiveRef.current = false;
      clearTopUpInterval();
      clearSeekDebounce();
      scheduledClipIdsRef.current.clear();
      scheduledAudioKeysRef.current.clear();
      topUpQueueRef.current = Promise.resolve();
    }, [clearTopUpInterval, clearSeekDebounce]);

    useEffect(() => {
      const clock = clockRef.current;
      const graph = audioGraph;
      const controller = new AbortController();
      audioRequests.current = controller;
      playbackApi.getState().setAudioGraph(graph);
      return () => {
        audioRequests.current = null;
        controller.abort();
        if (playbackApi.getState().audioGraph === graph) {
          playbackApi.getState().setAudioGraph(null);
        }
        clock.stop();
        graph.dispose();
        stopAudioSession();
      };
    }, [audioGraph, playbackApi, stopAudioSession]);

    // Live-apply track gain/solo/mute and DSP chain changes so effect tweaks
    // are audible immediately without waiting for the next play/seek cycle.
    useEffect(() => {
      const graph = audioGraph;
      if (!graph.context) return;
      const state = timelineApi.getState();
      graph.updateTracks(
        tracksWithPatternAutomation(state.tracks, state.clips, state)
      );
    }, [audioGraph, tracks, timelineApi]);

    // The master channel is kept by the graph until its context exists.
    useEffect(() => {
      audioGraph.setMaster(master);
    }, [audioGraph, master]);

    // Tempo-synced FableSynth inserts (tape echo SYNC, LAB divisions).
    useEffect(() => {
      audioGraph.setTempo(fxBpm);
    }, [audioGraph, fxBpm]);

    /**
     * The PCM a clip should play: an asset URL for an audio clip, or a freshly
     * rendered buffer for a midi one (cached by `midiRenderKey`, so a repeat
     * of the same notes/tempo/instrument costs nothing). `null` when the asset
     * cannot be resolved or the render fails — the clip is then skipped rather
     * than silencing the whole gesture.
     */
    const resolveScheduledClip = useCallback(
      async (
        clip: TimelineClip,
        lookupAsset: typeof getAsset = getAsset
      ): Promise<ScheduledAudioClip | null> => {
        if (clip.mediaType === "midi") {
          const state = timelineApi.getState();
          const instrument = instrumentForTrack(state.tracks, clip.trackId);
          const tempo = resolveTempo(state);
          if (liveDeviceFactory(instrument, liveDevices)) {
            return {
              clip,
              live: {
                bpm: tempo.bpm,
                gridOffsetMs: tempo.offsetMs
              }
            };
          }
          try {
            const ctx = audioGraph.getContext();
            const effectiveTracks = tracksWithPatternAutomation(
              state.tracks,
              state.clips,
              state
            );
            const track = effectiveTracks.find((t) => t.id === clip.trackId);
            const controls =
              instrument.type === "subtractive"
                ? instrumentCutoffControls(track, clip, ctx.sampleRate)
                : undefined;
            const buffer = await getMidiClipBuffer(
              ctx,
              clip,
              tempo.bpm,
              instrument,
              tempo.offsetMs,
              controls, media, services.vst
            );
            return { clip, buffer };
          } catch {
            return null;
          }
        }
        try {
          const asset = await lookupAsset(clip.currentAssetId!);
          const url = getAssetMediaUrl(asset);
          // Size and duration pick decoded or streamed playback in the graph.
          return url
            ? {
                clip,
                assetUrl: url,
                assetSize: asset.size,
                assetDurationSec: asset.duration
              }
            : null;
        } catch {
          return null;
        }
      },
      [audioGraph, liveDevices, getAsset, timelineApi, media, services.vst]
    );

    /** The key `clip`'s scheduled sound answers to, or null when it has no
     * schedulable sound. Track routing is part of the key because a source is
     * connected to its track chain when it is scheduled. A video clip has a
     * key only while it sounds its own audio, so muting its track, soloing a
     * sound track or adding an audio partner stops it. */
    const audioScheduleKeyOf = useCallback(
      (clip: TimelineClip, ownAudio: ReadonlySet<string>): string | null => {
        const ownVideoAudio =
          clip.mediaType === "video" && ownAudio.has(clip.id);
        if (
          clip.mediaType !== "audio" &&
          clip.mediaType !== "midi" &&
          !ownVideoAudio
        ) {
          return null;
        }
        const midiKey = (() => {
          if (clip.mediaType !== "midi") return null;
          const state = timelineApi.getState();
          const instrument = instrumentForTrack(state.tracks, clip.trackId);
          const tempo = resolveTempo(state);
          // A live device plays the notes as they are; its sound follows the
          // instrument without rescheduling, so only the notes and tempo key it.
          if (liveDeviceFactory(instrument, liveDevices)) {
            return liveMidiScheduleKey(clip, tempo.bpm, tempo.offsetMs);
          }
          const sampleRate = audioGraph.context?.sampleRate ?? 48_000;
          const effectiveTracks = tracksWithPatternAutomation(
            state.tracks,
            state.clips,
            state
          );
          const track = effectiveTracks.find((t) => t.id === clip.trackId);
          const controls =
            instrument.type === "subtractive"
              ? instrumentCutoffControls(track, clip, sampleRate)
              : undefined;
          return midiRenderKey({
            clip,
            bpm: tempo.bpm,
            gridOffsetMs: tempo.offsetMs,
            controls,
            instrument,
            sampleRate
          });
        })();
        return JSON.stringify({
          mediaType: clip.mediaType,
          assetId: clip.currentAssetId ?? null,
          assetUrl: clip.currentAssetId ? services.getCachedAssetUrl?.(clip.currentAssetId) : null,
          midiKey,
          trackId: clip.trackId,
          startMs: clip.startMs,
          durationMs: clip.durationMs,
          loopLengthMs: clip.loopLengthMs ?? null,
          inPointMs: clip.inPointMs ?? 0,
          outPointMs: clip.outPointMs ?? null,
          speedMultiplier: clip.speedMultiplier ?? 1,
          speedBaked: clip.speedBaked === true,
          timeRemap: clip.timeRemap ?? null,
          muted: clip.muted === true,
          volumeDb: clip.volumeDb ?? 0,
          fadeInMs: clip.fadeInMs ?? 0,
          fadeOutMs: clip.fadeOutMs ?? 0,
          fadeInShape: clip.fadeInShape ?? "linear",
          fadeOutShape: clip.fadeOutShape ?? "linear",
          audioEffects: clip.audioEffects ?? null,
          auditionTakeId: (() => {
            const audition = ui.getState().audition;
            return audition?.clipId === clip.id ? audition.takeId : null;
          })()
        });
      },
      [audioGraph, liveDevices, timelineApi, services, ui]
    );

    /** Plays a grain of the mix on each paused playhead move. */
    const scrubberRef = useRef<AudioScrubber | null>(null);
    useEffect(() => {
      const graph = audioGraph;
      // A grain must not wait on a server round trip per pointermove, so the
      // scrub keeps each asset lookup. A failed lookup is dropped and retried.
      const assetLookups = new Map<string, ReturnType<typeof getAsset>>();
      const lookupAsset = (id: string): ReturnType<typeof getAsset> => {
        let lookup = assetLookups.get(id);
        if (!lookup) {
          lookup = getAsset(id);
          assetLookups.set(id, lookup);
          lookup.catch(() => assetLookups.delete(id));
        }
        return lookup;
      };
      const scrubber = new AudioScrubber({
        start: async (position, isStale) => {
          while (!isStale()) {
            const atMs = position();
            const state = timelineApi.getState();
            const clipsNow = clipsForPreviewAudio(
              auditionedClips(
                state.clips,
                ui.getState().audition,
                state
              ),
              state.tracks,
              resolveTempo(state),
              liveDevices
            );
            const ownAudio = ownAudioClipIds(clipsNow, state.tracks);
            const sounding = clipsNow.filter((clip) =>
              clip.startMs <= atMs && isPendingAudioClip(clip, atMs, ownAudio)
            );
            if (sounding.length === 0) return atMs;
            const resolved = await Promise.all(
              sounding.map((clip) => resolveScheduledClip(clip, lookupAsset))
            );
            if (isStale()) return atMs;
            if (position() !== atMs) continue;
            // Movement during decoding invalidates this grain as well. Resolve
            // the destination before acknowledging the pending scrub request.
            await graph.playGrain(
              resolved.filter((c): c is ScheduledAudioClip => c !== null),
              tracksWithPatternAutomation(state.tracks, state.clips, state),
              atMs,
              () => isStale() || position() !== atMs
            );
            if (position() === atMs) return atMs;
          }
          return position();
        },
        release: (fadeMs) => graph.releaseGrain(fadeMs / 1000),
        stop: () => graph.stopAll(),
        idle: () => graph.suspend()
      });
      scrubberRef.current = scrubber;
      // A paused move is a scrub. A pause also writes the position, so a
      // change that crosses a play or pause transition is left out.
      const unsubscribe = playbackApi.subscribe((state, previous) => {
        if (state.isPlaying || previous.isPlaying) return;
        if (state.currentTimeMs === previous.currentTimeMs) return;
        scrubber.request(state.currentTimeMs);
      });
      return () => {
        unsubscribe();
        scrubber.cancel();
        scrubberRef.current = null;
      };
    }, [audioGraph, liveDevices, playbackApi, timelineApi, resolveScheduledClip, getAsset, ui]);

    /**
     * Re-scan for audio clips that entered the lookahead window since the
     * last check and schedule only those, without touching clips already
     * playing. Runs on a timer started in handlePlay so a long timeline's
     * audio is brought in incrementally instead of decoding everything up
     * front.
     *
     * The same pass replaces any scheduled clip whose source, timing, rate,
     * or mix key moved, and stops sources for clips removed from the document.
     */
    const topUpAudio = useCallback(
      async (isStale: () => boolean) => {
        if (isStale()) return;
        const graph = audioGraph;
        const liveMs = getTimeMs();
        const windowEndMs = liveMs + AUDIO_LOOKAHEAD_MS;
        const stateNow = timelineApi.getState();
        const clipsNow = clipsForPreviewAudio(
          auditionedClips(
            stateNow.clips,
            ui.getState().audition,
            stateNow
          ),
          stateNow.tracks,
          resolveTempo(stateNow),
          liveDevices
        );
        const clipIdsNow = new Set(clipsNow.map((c) => c.id));
        const ownAudio = ownAudioClipIds(clipsNow, stateNow.tracks);

        const removedClipIds = [...scheduledClipIdsRef.current].filter(
          (id) => !clipIdsNow.has(id)
        );
        if (removedClipIds.length > 0) {
          graph.stopClips(removedClipIds);
          for (const id of removedClipIds) {
            scheduledClipIdsRef.current.delete(id);
            scheduledAudioKeysRef.current.delete(id);
          }
        }

        const newlyEnteredClips = clipsNow.filter(
          (c) =>
            isPendingAudioClip(c, liveMs, ownAudio) &&
            c.startMs < windowEndMs &&
            !scheduledClipIdsRef.current.has(c.id)
        );

        // A scheduled clip whose sound key changed is stopped. Audible clips
        // are re-added at the live position; muted or finished clips are
        // forgotten so they can be scheduled again after a later edit.
        const changedAudioClips = clipsNow.filter((c) => {
          if (!scheduledClipIdsRef.current.has(c.id)) return false;
          return (
            audioScheduleKeyOf(c, ownAudio) !==
            scheduledAudioKeysRef.current.get(c.id)
          );
        });
        if (changedAudioClips.length > 0) {
          graph.stopClips(changedAudioClips.map((c) => c.id));
        }
        const restaleAudioClips = changedAudioClips.filter((c) =>
          isPendingAudioClip(c, liveMs, ownAudio)
        );
        const restaleAudioIds = new Set(restaleAudioClips.map((c) => c.id));
        for (const c of changedAudioClips) {
          if (restaleAudioIds.has(c.id)) continue;
          scheduledClipIdsRef.current.delete(c.id);
          scheduledAudioKeysRef.current.delete(c.id);
        }

        const pending = [...newlyEnteredClips, ...restaleAudioClips];
        if (pending.length === 0) return;

        // Mark up front so an overlapping tick (a slow asset fetch outliving
        // the 5 s interval) can't attempt the same clip twice.
        for (const c of pending) {
          scheduledClipIdsRef.current.add(c.id);
          const key = audioScheduleKeyOf(c, ownAudio);
          if (key !== null) scheduledAudioKeysRef.current.set(c.id, key);
        }

        const resolved = await Promise.all(
          pending.map((c) => resolveScheduledClip(c))
        );
        if (isStale()) return;

        const validClips = resolved.filter(
          (c): c is NonNullable<typeof c> => c !== null
        );
        if (validClips.length === 0) return;

        // `addClips` reuses scheduleClips' decode+schedule internals but
        // skips its "stop sources not in this list" prune, so sources
        // already playing from the initial window are left untouched.
        // A clip that becomes audible mid-playback may find the context
        // suspended (play began with nothing to hear, or it was suspended).
        const ctx = graph.getContext();
        if (ctx instanceof AudioContext && ctx.state === "suspended") {
          await ctx.resume();
          if (isStale()) return;
        }

        // Pass the clock reader: addClips awaits fetch and decode, and the
        // playhead keeps moving meanwhile.
        const st = timelineApi.getState();
        await graph.addClips(
          validClips,
          tracksWithPatternAutomation(st.tracks, st.clips, st),
          getTimeMs,
          isStale,
          playbackApi.getState().rate
        );
      },
      [
        audioGraph,
        liveDevices,
        getTimeMs,
        audioScheduleKeyOf,
        playbackApi,
        resolveScheduledClip,
        timelineApi,
        ui
      ]
    );

    const queueTopUpAudio = useCallback(
      (isStale: () => boolean) => {
        topUpQueueRef.current = topUpQueueRef.current
          .catch(() => undefined)
          .then(() => topUpAudio(isStale));
      },
      [topUpAudio]
    );

    const startAudioSession = useCallback(
      (isStale: () => boolean) => {
        audioSessionActiveRef.current = true;
        // Reconcile once after asynchronous initial rendering/scheduling. A
        // clip edit made while handlePlay was awaiting those steps otherwise
        // would leave the just-installed source stale until the timer fired.
        queueTopUpAudio(isStale);
        topUpIntervalRef.current = setInterval(() => {
          queueTopUpAudio(isStale);
        }, AUDIO_TOPUP_INTERVAL_MS);
      },
      [queueTopUpAudio]
    );

    // A timer keeps the lookahead window populated, but edits to a sounding
    // sounding clip must be audible immediately. Timeline subscriptions run
    // as soon as the document changes, so reconcile sources without waiting
    // for the next five-second top-up tick.
    useEffect(
      () =>
        timelineApi.subscribe(() => {
          const graph = audioGraph;
          if (graph.context) {
            const st = timelineApi.getState();
            graph.updateTracks(
              tracksWithPatternAutomation(st.tracks, st.clips, st)
            );
          }
          if (!audioSessionActiveRef.current) return;
          const generation = playGenRef.current;
          queueTopUpAudio(
            () =>
              playGenRef.current !== generation ||
              !audioSessionActiveRef.current
          );
        }),
      [audioGraph, queueTopUpAudio, timelineApi]
    );

    // Starting, switching or ending an audition changes what a clip sounds
    // like without touching the document, so it reconciles the same way.
    useEffect(
      () =>
        ui.subscribe((state, previous) => {
          if (state.audition === previous.audition) return;
          if (!audioSessionActiveRef.current) return;
          const generation = playGenRef.current;
          queueTopUpAudio(
            () =>
              playGenRef.current !== generation ||
              !audioSessionActiveRef.current
          );
        }),
      [queueTopUpAudio, ui]
    );

    /** Set by the loop wrap so the seek-restart effect skips its debounce. */
    const loopWrapRef = useRef(false);

    /** The rate the running clock was started with; the rate-change restart
     *  effect compares against it so a same-rate re-render is not a restart. */
    const startedRateRef = useRef(1);

    const handlePlay = useCallback(async () => {
      const generation = ++playGenRef.current;
      const isStale = () => playGenRef.current !== generation;

      const graph = audioGraph;
      const clock = clockRef.current;
      // A scrub grain's timer must not stop the sources scheduled below.
      scrubberRef.current?.cancel();

      // Kill any running clock now: during the async work below (context
      // resume, asset fetches) a still-ticking clock would keep overwriting
      // currentTimeMs from its old start position, stomping a fresh seek.
      clock.stop();
      // A fresh play/restart supersedes any top-up interval or debounced
      // seek-restart left over from a previous session.
      stopAudioSession();

      // Read fresh to avoid stale closure when the user scrubs before pressing play.
      let startMs = playbackApi.getState().currentTimeMs;
      // With loop on, playback wraps from the out point (or the content end)
      // back to the in point (or the top). Play In to Out stops at the out
      // point. Otherwise the marks do not bound playback and the live content
      // end stops it. The store `durationMs` is only set on load and never
      // recomputed as clips change.
      // Play Around and Play To Out bound their own playback and never loop.
      const {
        rangeInMs: markedIn,
        rangeOutMs: markedOut,
        playingInToOut,
        playingSpan
      } = playbackApi.getState();
      const loop =
        playingSpan === null && layout.getState().loopPlayback;
      const ranged = loop || playingInToOut;
      const rangeIn = ranged ? markedIn : null;
      const rangeOut = ranged ? markedOut : null;
      const loopStartMs = rangeIn ?? 0;
      const endMs = playingSpan?.endMs ?? rangeOut ?? contentEndMs;
      const returnToMs = playingSpan?.returnToMs ?? null;
      // Pressing Play while parked at the end restarts from the top (or the
      // in point).
      // Global playback speed, read fresh so a rate set before pressing play
      // (and the live rate-change restart below) takes effect. Feeds both the
      // clock and audio scheduling so the visual clock and audio stay locked.
      const globalRate = playbackApi.getState().rate;
      // The restart rule follows the rate's sign: reverse playback parked at
      // the end runs backwards from there instead of jumping to the top.
      const resolvedStartMs = resolvePlayStartMs({
        startMs,
        rate: globalRate,
        loopStartMs,
        endMs,
        frameMs: frameDeltaMs(fps)
      });
      if (resolvedStartMs !== startMs) {
        startMs = resolvedStartMs;
        setCurrentTimeMs(startMs);
      }

      play();

      startedRateRef.current = globalRate;
      const clockOptions = {
        floorMs: loopStartMs,
        // Loop wraps at the end; otherwise the clock parks there.
        onReachEnd:
          returnToMs !== null
            ? () => {
                // Play Around parks the playhead where it started.
                const playback = playbackApi.getState();
                playback.pause();
                playback.seek(returnToMs);
              }
            : loop && endMs > loopStartMs
            ? () => {
                // A loop wrap restarts at once: there is no scrub burst to
                // wait out, and the debounce would stall picture and audio.
                loopWrapRef.current = true;
                playbackApi.getState().seek(loopStartMs);
              }
            : undefined
      };

      // Read fresh rather than closing over the reactive `clips` value so
      // this component never needs to subscribe to (and re-render on) the
      // clips array itself.
      const playState = timelineApi.getState();
      const clipsNow = clipsForPreviewAudio(
        auditionedClips(
          playState.clips,
          ui.getState().audition,
          playState
        ),
        playState.tracks,
        resolveTempo(playState),
        liveDevices
      );
      // Backwards playback (J) is picture only: the audio graph schedules
      // forward from a source position.
      const ownAudio = ownAudioClipIds(clipsNow, playState.tracks);
      const remainingAudioClips =
        globalRate < 0
          ? []
          : clipsNow.filter((c) => isPendingAudioClip(c, startMs, ownAudio));
      // The metronome needs the audio clock even when nothing else sounds.
      const metronomeOn =
        audioOnly &&
        globalRate > 0 &&
        layout.getState().metronomeEnabled;

      if (remainingAudioClips.length === 0 && !metronomeOn) {
        // Nothing left to play — e.g. a seek landed past the last audio
        // clip. Silence whatever an older gesture left running, but skip
        // AudioContext creation/resume entirely rather than paying the
        // autoplay-policy round trip for silence.
        graph.stopAll();
        clock.start(startMs, globalRate, null, endMs || Infinity, clockOptions);
        if (globalRate >= 0) startAudioSession(isStale);
        return;
      }

      const ctx = graph.getContext();
      if (ctx instanceof AudioContext) await ctx.resume();
      if (isStale()) return;

      // Only decode/schedule what's audible now or about to become audible —
      // not the rest of the timeline. The top-up interval below brings in
      // the remaining clips as the playhead advances, so play latency and
      // resident PCM memory stop scaling with timeline length.
      const windowEndMs = startMs + AUDIO_LOOKAHEAD_MS;
      const windowedClips = remainingAudioClips.filter(
        (c) => c.startMs < windowEndMs
      );

      const scheduledClips = await Promise.all(
        windowedClips.map((c) => resolveScheduledClip(c))
      );

      const validClips = scheduledClips.filter(
        (c): c is NonNullable<typeof c> => c !== null
      );
      if (isStale()) return;

      // Clear any sources an older gesture registered, right before
      // scheduling the new ones — so the latest gesture always wins.
      graph.stopAll();
      const st = timelineApi.getState();
      const anchorSec = await graph.scheduleClips(
        validClips,
        tracksWithPatternAutomation(st.tracks, st.clips, st),
        startMs,
        isStale,
        globalRate
      );
      if (anchorSec === null || isStale()) return;

      for (const { clip } of validClips) {
        scheduledClipIdsRef.current.add(clip.id);
        const key = audioScheduleKeyOf(clip, ownAudio);
        if (key !== null) scheduledAudioKeysRef.current.set(clip.id, key);
      }

      // The playhead and the metronome start on the clock reading the clips
      // were scheduled against, so they stay on the beat of the audio.
      clock.start(startMs, globalRate, ctx, endMs || Infinity, {
        ...clockOptions,
        audioStartTimeSec: anchorSec
      });
      if (metronomeOn) {
        metronomeRef.current.start({
          context: ctx,
          anchorContextSec: anchorSec,
          anchorMs: startMs,
          rate: globalRate,
          tempo: resolveTempo(timelineApi.getState())
        });
      }
      startAudioSession(isStale);
    }, [
      audioGraph,
      liveDevices,
      audioOnly,
      play,
      tracks,
      contentEndMs,
      fps,
      audioScheduleKeyOf,
      resolveScheduledClip,
      setCurrentTimeMs,
      stopAudioSession,
      startAudioSession,
      playbackApi,
      timelineApi,
      layout,
      ui
    ]);

    const handlePause = useCallback(() => {
      playGenRef.current++;
      pause();
      clockRef.current.stop();
      audioGraph.stopAll();
      audioGraph.suspend();
      stopAudioSession();
    }, [audioGraph, pause, stopAudioSession]);

    const handleStop = useCallback(() => {
      playGenRef.current++;
      stop();
      clockRef.current.stop();
      audioGraph.stopAll();
      audioGraph.suspend();
      stopAudioSession();
    }, [audioGraph, stop, stopAudioSession]);

    // The clock auto-pauses via the store when it hits the timeline end —
    // a path that bypasses handlePause. Mirror its teardown here so audio
    // sources are released and the AudioContext suspends.
    useEffect(() => {
      if (isPlaying) return;
      playGenRef.current++;
      clockRef.current.stop();
      audioGraph.stopAll();
      audioGraph.suspend();
      stopAudioSession();
    }, [audioGraph, isPlaying, stopAudioSession]);

    // On external seek while playing, restart audio scheduling + clock at the
    // new position so audio re-aligns with the playhead. We key on seekNonce
    // (bumped only by store.seek()) so frame-by-frame clock updates don't
    // trigger a restart. Silence immediately (`stopAll`), but debounce the
    // actual restart: a ruler scrub delivers pointermove-rate seeks, and only
    // the last one in a burst should pay for asset resolution, decode, and a
    // fresh clock start. The effect cleanup cancels the pending restart when
    // a newer seek supersedes it (or the component unmounts); `stopAudioSession`
    // cancels it on pause/stop too.
    useEffect(() => {
      if (seekNonce === 0 || !isPlaying) {
        return;
      }
      // Stop the clock immediately — otherwise it keeps ticking off its old
      // start position and overwrites (via setTimeMs) the liveTimeMs that
      // seek() just set, so the seek is visually ignored until the debounced
      // restart below fires and calls handlePlay's own clock.stop().
      clockRef.current.stop();
      audioGraph.stopAll();
      stopAudioSession();

      if (loopWrapRef.current) {
        loopWrapRef.current = false;
        void handlePlay();
        return;
      }

      seekDebounceRef.current = setTimeout(() => {
        seekDebounceRef.current = null;
        void handlePlay();
      }, SEEK_RESTART_DEBOUNCE_MS);

      return clearSeekDebounce;
      // handlePlay reads the latest currentTimeMs from the store.
    }, [audioGraph, seekNonce]);

    // Changing the global rate mid-playback re-aligns the clock and audio.
    // Seek to the live position (rebasing currentTimeMs and bumping seekNonce)
    // so the seek-restart effect above re-runs handlePlay, which reads the new
    // rate. Guarded on isPlaying so a rate set while paused just applies on the
    // next play.
    useEffect(() => {
      if (!isPlaying || rate === startedRateRef.current) return;
      seek(getTimeMs());
      // Only restart on an actual rate change, not on play/pause transitions.
    }, [rate]);

    const loopPlayback = useTimelineLayoutStore((s) => s.loopPlayback);
    const handleToggleLoop = useCallback(() => {
      layout.getState().toggleLoopPlayback();
      // A running playback picks the new loop rule up from a restart.
      const playback = playbackApi.getState();
      if (playback.isPlaying) playback.seek(playback.getTimeMs());
    }, [playbackApi, layout]);

    // Space always plays at normal speed; a J/L shuttle speed does not
    // outlive the pause that ended it.
    const handlePlayPauseToggle = useCallback(() => {
      if (isPlaying) {
        handlePause();
      } else {
        playbackApi.getState().setRate(1);
        void handlePlay();
      }
    }, [isPlaying, handlePlay, handlePause, playbackApi]);

    const stepFrame = useCallback(
      (direction: 1 | -1) => {
        if (isPlaying) {
          return;
        }
        const delta = frameDeltaMs(fps) * direction;
        const next = Math.max(
          0,
          Math.min(contentEndMs || Infinity, currentTimeMs + delta)
        );
        setCurrentTimeMs(next);
      },
      [isPlaying, fps, contentEndMs, currentTimeMs, setCurrentTimeMs]
    );

    const jumpToPrevBoundary = useCallback(() => {
      // Read the live playhead: while playing, `currentTimeMs` is frozen at the
      // last discrete event, so jumps must use the transient position.
      const from = isPlaying ? getTimeMs() : currentTimeMs;
      const prev = clipBoundaries.filter((t) => t < from - 1).at(-1);
      if (prev !== undefined) {
        if (isPlaying) {
          handleStop();
        }
        setCurrentTimeMs(prev);
      }
    }, [
      clipBoundaries,
      currentTimeMs,
      isPlaying,
      handleStop,
      setCurrentTimeMs,
      getTimeMs
    ]);

    const jumpToNextBoundary = useCallback(() => {
      const from = isPlaying ? getTimeMs() : currentTimeMs;
      const next = clipBoundaries.find((t) => t > from + 1);
      if (next !== undefined) {
        if (isPlaying) {
          handleStop();
        }
        setCurrentTimeMs(next);
      }
    }, [
      clipBoundaries,
      currentTimeMs,
      isPlaying,
      handleStop,
      setCurrentTimeMs,
      getTimeMs
    ]);

    const goToStart = useCallback(() => {
      if (isPlaying) {
        handleStop();
      }
      setCurrentTimeMs(0);
    }, [isPlaying, handleStop, setCurrentTimeMs]);

    const goToEnd = useCallback(() => {
      if (isPlaying) {
        handleStop();
      }
      setCurrentTimeMs(contentEndMs || 0);
    }, [isPlaying, handleStop, setCurrentTimeMs, contentEndMs]);

    const containerRef = useRef<HTMLDivElement>(null);
    const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
    const setContainerNode = useCallback((node: HTMLDivElement | null) => {
      containerRef.current = node;
      setContainerEl(node);
    }, []);
    const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
    const [isExpanded, setIsExpanded] = useState(false);
    const [volumeAnchor, setVolumeAnchor] = useState<HTMLElement | null>(null);
    const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
    const previewQuality: PreviewQuality = "auto";
    const isFullscreen = isNativeFullscreen || isExpanded;

    useEffect(() => {
      const onFullscreenChange = () => {
        setIsNativeFullscreen(document.fullscreenElement === containerRef.current);
      };
      document.addEventListener("fullscreenchange", onFullscreenChange);
      return () => {
        document.removeEventListener("fullscreenchange", onFullscreenChange);
      };
    }, []);

    useEffect(() => {
      if (!isExpanded) {
        return;
      }
      const container = containerRef.current;
      const previousFocus = document.activeElement;
      // The top layer escapes workspace clipping without remounting the canvas.
      if (container?.showPopover) {
        container.setAttribute("popover", "manual");
        container.showPopover();
      }
      container?.focus();
      return () => {
        if (container?.hasAttribute("popover")) {
          container.hidePopover();
          container.removeAttribute("popover");
        }
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
          previousFocus.focus();
        }
      };
    }, [isExpanded]);

    const handleFullscreen = useCallback(async () => {
      const container = containerRef.current;
      if (!container) {
        return;
      }
      if (isExpanded) {
        setIsExpanded(false);
      } else if (document.fullscreenElement === container) {
        await document.exitFullscreen();
      } else if (container.requestFullscreen) {
        try {
          await container.requestFullscreen();
        } catch {
          // Embedded browsers can expose the API while refusing the request.
          setIsExpanded(true);
        }
      } else {
        setIsExpanded(true);
      }
    }, [isExpanded]);

    // Ctrl+` asks for full screen through the UI store. The count a mount
    // starts at is not a request.
    const fullscreenRequest = useTimelineUIStore((s) => s.previewFullscreenRequest);
    const handledFullscreenRequest = useRef(fullscreenRequest);
    useEffect(() => {
      if (handledFullscreenRequest.current === fullscreenRequest) {
        return;
      }
      handledFullscreenRequest.current = fullscreenRequest;
      if (!audioOnly) {
        void handleFullscreen();
      }
    }, [audioOnly, fullscreenRequest, handleFullscreen]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === " " && !e.repeat && !e.defaultPrevented && e.target === e.currentTarget) {
          e.preventDefault();
          handlePlayPauseToggle();
          return;
        }
        switch (e.key) {
          case "Escape":
            if (isExpanded && !volumeAnchor && !moreAnchor) {
              e.preventDefault();
              e.stopPropagation();
              setIsExpanded(false);
            }
            break;
          case "ArrowLeft":
            e.preventDefault();
            if (e.shiftKey) {
              jumpToPrevBoundary();
            } else {
              stepFrame(-1);
            }
            break;
          case "ArrowRight":
            e.preventDefault();
            if (e.shiftKey) {
              jumpToNextBoundary();
            } else {
              stepFrame(1);
            }
            break;
          case "Home":
            e.preventDefault();
            goToStart();
            break;
          case "End":
            e.preventDefault();
            goToEnd();
            break;
          default:
            break;
        }
      },
      [
        isExpanded,
        volumeAnchor,
        moreAnchor,
        jumpToPrevBoundary,
        jumpToNextBoundary,
        stepFrame,
        goToStart,
        goToEnd,
        handlePlayPauseToggle
      ]
    );

    // Transport tooltips name the keys of the active keyboard layout, the same
    // table the tracks window handler resolves against.
    const keyboardPreset = useTimelinePreferences((s) => s.keyboardPreset);

    const durationTimecode = formatTimecode(contentEndMs, fps);

    const loopShortcut = formatActionShortcut(keyboardPreset, "toggleLoop");
    const volumePercent = Math.round((isMuted ? 0 : volume) * 100);
    const volumeIcon = isSilent ? (
      <VolumeOffIcon />
    ) : volume < 0.5 ? (
      <VolumeDownIcon />
    ) : (
      <VolumeUpIcon />
    );

    if (audioOnly) {
      return (
        <div
          ref={containerRef}
          className="nt-timeline-preview-container"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          aria-label={t("i18n-next6.preview.transport")}
          data-testid="preview-area"
          data-audio-only="true"
        >
          <DawTransport
            isPlaying={isPlaying}
            onPlayPause={handlePlayPauseToggle}
            onStop={handleStop}
            fps={fps}
            volume={volume}
            isMuted={isMuted}
            onVolumeChange={handleVolumeChange}
            onToggleMute={toggleMute}
            playPauseKey={PLAY_PAUSE_KEY}
          />
        </div>
      );
    }

    return (
      <div
        ref={setContainerNode}
        className="nt-timeline-preview-container"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        aria-label={t("i18n-next6.preview.previewArea")}
        data-testid="preview-area"
        data-expanded={isExpanded}
      >
        <PortalContainerProvider container={isFullscreen ? containerEl : undefined}>
          <div className="nt-timeline-preview-viewport">
            <PreviewCompositor quality={previewQuality} />
          </div>

        <div className="nt-timeline-preview-controls">
          <ToolbarIconButton
            icon={<SkipPreviousIcon />}
            tooltip={`${t("i18n-next6.preview.goToStart")} (Home)`}
            onClick={goToStart}
            aria-label={t("i18n-next6.preview.goToStart")}
            size="small"
          />

          <ToolbarIconButton
            icon={isPlaying ? <PauseIcon /> : <PlayArrowIcon />}
            tooltip={`${isPlaying ? t("i18n-next6.preview.pause") : t("i18n-next6.preview.play")} (${PLAY_PAUSE_KEY}) · ${t("timelineRedesign.preview.stepFrameHint", { defaultValue: "←/→ step frame" })}`}
            onClick={handlePlayPauseToggle}
            aria-label={isPlaying ? t("i18n-next6.preview.pause") : t("i18n-next6.preview.play")}
            variant="primary"
            size="small"
          />

          <ToolbarIconButton
            icon={<SkipNextIcon />}
            tooltip={`${t("i18n-next6.preview.goToEnd")} (End)`}
            onClick={goToEnd}
            aria-label={t("i18n-next6.preview.goToEnd")}
            size="small"
            className="timeline-preview__secondary-control"
          />

          {showTimecode && (
            <EditableTimecode className="nt-timeline-preview-timecode" fps={fps} />
          )}
          {showDuration && (
            <Caption className="nt-timeline-preview-duration timeline-preview__duration">
              /{durationTimecode}
            </Caption>
          )}
          <div className="nt-timeline-preview-spacer" />

          <ToolbarIconButton
            icon={volumeIcon}
            tooltip={`${t("timelineRedesign.preview.volume", { defaultValue: "Volume" })} (${volumePercent}%)`}
            onClick={(event) => setVolumeAnchor(event.currentTarget)}
            aria-label={t("timelineRedesign.preview.volume", { defaultValue: "Volume" })}
            aria-haspopup="dialog"
            aria-expanded={Boolean(volumeAnchor)}
            active={Boolean(volumeAnchor) || isSilent}
            size="small"
          />
          <Popover
            open={Boolean(volumeAnchor)}
            anchorEl={volumeAnchor}
            onClose={() => setVolumeAnchor(null)}
            placement="top-right"
            paperSx={{ px: SPACING.md, py: SPACING.sm, minWidth: 180 }}
          >
            <FlexRow align="center" gap={SPACING.sm}>
              <ToolbarIconButton
                icon={volumeIcon}
                tooltip={isSilent ? t("i18n-next6.preview.unmute") : t("i18n-next6.preview.mute")}
                onClick={toggleMute}
                aria-label={isSilent ? t("i18n-next6.preview.unmute") : t("i18n-next6.preview.mute")}
                aria-pressed={isSilent}
                size="small"
              />
              <Slider
                aria-label={t("i18n-next6.preview.volume")}
                min={0}
                max={1}
                step={0.01}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                getAriaValueText={(v) => `${Math.round(v * 100)}%`}
                density="compact"
                sx={{ flex: 1, minWidth: 88 }}
              />
              <Caption sx={{ minWidth: 32, textAlign: "right" }}>
                {volumePercent}%
              </Caption>
            </FlexRow>
          </Popover>

          {!simple && (
            <>
              <ToolbarIconButton
                icon={<MoreVertIcon />}
                tooltip={t("timelineRedesign.preview.moreOptions", {
                  defaultValue: "Preview options"
                })}
                onClick={(event) => setMoreAnchor(event.currentTarget)}
                aria-label={t("timelineRedesign.preview.moreOptions", {
                  defaultValue: "Preview options"
                })}
                aria-haspopup="menu"
                aria-expanded={Boolean(moreAnchor)}
                active={loopPlayback || matteViewEnabled}
                size="small"
              />
              <ContextMenu
                open={Boolean(moreAnchor)}
                anchorEl={moreAnchor}
                onClose={() => setMoreAnchor(null)}
                aria-label={t("timelineRedesign.preview.moreOptions", {
                  defaultValue: "Preview options"
                })}
              >
                <MenuItemPrimitive
                  icon={<RepeatIcon fontSize="small" />}
                  label={t("i18n-next6.preview.loopPlayback")}
                  shortcut={loopShortcut || undefined}
                  checkable="checkbox"
                  checked={loopPlayback}
                  onClick={() => {
                    handleToggleLoop();
                    setMoreAnchor(null);
                  }}
                />
                <MenuItemPrimitive
                  icon={<FilterBAndWOutlinedIcon fontSize="small" />}
                  label={t("i18n-next6.preview.showMatte")}
                  checkable="checkbox"
                  checked={matteViewEnabled}
                  disabled={!hasReadyMatte}
                  onClick={() => {
                    toggleMatteView();
                    setMoreAnchor(null);
                  }}
                />
              </ContextMenu>
            </>
          )}

          <ToolbarIconButton
            icon={isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
            tooltip={isFullscreen ? t("i18n-next6.preview.exitFullscreen") : t("i18n-next6.preview.fullscreen")}
            onClick={handleFullscreen}
            aria-label={isFullscreen ? t("i18n-next6.preview.exitFullscreen") : t("i18n-next6.preview.fullscreen")}
            size="small"
            className="timeline-preview__fullscreen"
          />
          </div>
        </PortalContainerProvider>
      </div>
    );
  }
);

PreviewArea.displayName = "PreviewArea";
