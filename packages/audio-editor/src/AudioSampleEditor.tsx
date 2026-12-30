import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement
} from "react";
import {
  editorHostKey,
  EditorHostProvider,
  useHost
} from "@nodetool-ai/editor-kit/host";
import { validateAudioEffectParams } from "@nodetool-ai/protocol/api-schemas/asset-editor-tool-contracts.js";
import {
  Box,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  TruncatedText,
  TYPOGRAPHY
} from "@nodetool-ai/ui";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { audioLocale, useAudioTranslation } from "./i18n.js";
import type { AudioEditorProps } from "./types.js";
import WaveformView, { type Selection } from "./WaveformView.js";
import AudioEditorToolbar from "./AudioEditorToolbar.js";
import AudioTransportBar from "./AudioTransportBar.js";
import { formatEditorTime } from "./formatEditorTime.js";
import AudioEffectDialog from "./AudioEffectDialog.js";
import {
  applyEffect,
  defaultEffectParams,
  getAudioEffect,
  type AudioEffect,
  type EffectParams
} from "./audioEffects.js";
import { MAX_HISTORY, useEditHistory } from "./useEditHistory.js";
import { applyAudioEdit, summarizePeaks } from "./audioAgentOps.js";
import type { AudioAgentHandler, AudioSnapshot } from "./agent.js";
import { createPlayheadStore } from "./playheadStore.js";
import { saveAudioSample } from "./save.js";
import {
  applyGain,
  arrayBufferToBase64,
  audioBufferToSample,
  encodeWav,
  cropToRange,
  deleteRange,
  fade,
  normalize,
  reverseRange,
  sampleDuration,
  sampleToAudioBuffer,
  silenceRange,
  type AudioSample
} from "@nodetool-ai/editor-kit/audioSample";

export function AudioEditor({
  host,
  language,
  ...props
}: AudioEditorProps): ReactElement {
  return (
    <EditorHostProvider host={host}>
      <EditorLocaleProvider {...audioLocale} language={language}>
        <AudioSampleEditor
          key={editorHostKey(host, props.documentId)}
          {...props}
        />
      </EditorLocaleProvider>
    </EditorHostProvider>
  );
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 64;
const ZOOM_STEP = 1.5;

const getAudioContextCtor = (): typeof AudioContext | null => {
  if (typeof window === "undefined") {
    return null;
  }
  if (window.AudioContext) {
    return window.AudioContext;
  }
  if ("webkitAudioContext" in window) {
    return window.webkitAudioContext as typeof AudioContext;
  }
  return null;
};

/** The playhead has its own subscriptions, so playback never renders the editor per frame. */
function AudioSampleEditor({
  documentId: assetId,
  name,
  sourceUri,
  sourceUpdatedAt,
  onClose,
  active = true,
  onSaveSample,
  onAssetReplaced,
  onDirtyChange,
  initialSelection,
  globalShortcuts = false,
  slots
}: Omit<AudioEditorProps, "host">): ReactElement {
  const { t } = useAudioTranslation();
  const translation = useRef(t);
  translation.current = t;
  const { media, notify, readOnly } = useHost();
  const { documentBar, workflow, registerAgent, report } = slots ?? {};
  const root = useRef<HTMLDivElement>(null);
  const assetName = name ?? assetId;
  const history = useEditHistory<AudioSample>();
  const resetHistory = history.reset;
  const sample = history.present;
  const [savedSample, setSavedSample] = useState<AudioSample | null>(null);
  const sampleRef = useRef<AudioSample | null>(null);
  sampleRef.current = sample;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selection, setSelection] = useState<Selection | null>(null);
  const selectionRef = useRef<Selection | null>(null);
  selectionRef.current = selection;

  const [playhead] = useState(createPlayheadStore);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const loopRef = useRef(loop);
  loopRef.current = loop;
  const [zoom, setZoom] = useState(1);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const playBufferRef = useRef<{
    sample: AudioSample;
    buffer: AudioBuffer;
  } | null>(null);
  const rafRef = useRef<number | null>(null);
  const startCtxTimeRef = useRef(0);
  const startOffsetRef = useRef(0);
  const endRef = useRef(0);

  const source = {
    sourceUri,
    sourceUpdatedAt,
    replacesAsset: !readOnly && !onSaveSample
  };
  const assetSource = useRef(source);
  assetSource.current = source;
  const loadedRevision = useRef<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const save = useCallback(
    async (next: AudioSample): Promise<boolean> => {
      if (readOnly) {
        return false;
      }
      setSaving(true);
      try {
        if (onSaveSample) {
          const saved = await onSaveSample(next);
          setSaveError(saved ? null : t("audio.saveFailed"));
          return saved;
        }
        const revision = loadedRevision.current;
        if (!revision?.trim()) {
          throw new Error(t("audio.versionMissing"));
        }
        const updated = await saveAudioSample(media, assetId, next, revision);
        loadedRevision.current = updated.updated_at;
        setSaveError(null);
        onAssetReplaced?.(updated);
        notify.notify({ severity: "success", message: t("audio.saved") });
        return true;
      } catch (error) {
        const cause = error instanceof Error ? error : new Error(String(error));
        const reason =
          "conflictCode" in cause && cause.conflictCode === "revision_conflict"
            ? new Error(t("audio.saveConflict"))
            : cause;
        setSaveError(reason.message);
        notify.reportError(reason, t("audio.saveFailed"));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [assetId, onSaveSample, onAssetReplaced, media, notify, readOnly, t]
  );
  const initialSelectionRef = useRef(initialSelection);

  const getCtx = useCallback((): AudioContext => {
    if (!audioCtxRef.current) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) {
        throw new Error(translation.current("audio.webAudioUnavailable"));
      }
      audioCtxRef.current = new Ctor();
    }
    return audioCtxRef.current;
  }, []);

  const teardownSource = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const src = sourceRef.current;
    if (src) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // already stopped
      }
      src.disconnect();
      sourceRef.current = null;
    }
  }, []);

  const play = useCallback(() => {
    const current = sampleRef.current;
    if (!current) {
      return;
    }
    const ctx = getCtx();
    void ctx.resume();
    teardownSource();

    const duration = sampleDuration(current);
    const sel = selectionRef.current;
    const useLoop = loopRef.current;
    const begin = Math.max(
      0,
      Math.min(sel ? sel.start : playhead.get(), duration)
    );
    const end = sel ? sel.end : duration;

    const src = ctx.createBufferSource();
    // Building the AudioBuffer copies every channel, so reuse it while the
    // sample is unchanged (replay, loop, seek-and-play).
    if (playBufferRef.current?.sample !== current) {
      playBufferRef.current = {
        sample: current,
        buffer: sampleToAudioBuffer(current, ctx)
      };
    }
    src.buffer = playBufferRef.current.buffer;
    src.connect(ctx.destination);
    if (useLoop) {
      src.loop = true;
      if (sel) {
        src.loopStart = sel.start;
        src.loopEnd = sel.end;
      }
    }

    startCtxTimeRef.current = ctx.currentTime;
    startOffsetRef.current = begin;
    endRef.current = end;
    src.start(0, begin, useLoop ? undefined : Math.max(0, end - begin));
    src.onended = () => {
      if (loopRef.current) {
        return;
      }
      teardownSource();
      setIsPlaying(false);
      playhead.set(selectionRef.current ? selectionRef.current.start : begin);
    };
    sourceRef.current = src;
    setIsPlaying(true);

    const tick = () => {
      const elapsed = getCtx().currentTime - startCtxTimeRef.current;
      let t = startOffsetRef.current + elapsed;
      const s = selectionRef.current;
      if (loopRef.current && s && s.end > s.start) {
        t = s.start + ((t - s.start) % (s.end - s.start));
      } else if (t > endRef.current) {
        t = endRef.current;
      }
      playhead.set(t);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [getCtx, teardownSource, playhead]);

  const pause = useCallback(() => {
    teardownSource();
    setIsPlaying(false);
  }, [teardownSource]);

  const stop = useCallback(() => {
    teardownSource();
    setIsPlaying(false);
    playhead.set(selectionRef.current ? selectionRef.current.start : 0);
  }, [teardownSource, playhead]);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  }, [isPlaying, pause, play]);

  useEffect(() => {
    if (active) {
      return;
    }
    pause();
    if (audioCtxRef.current) {
      void audioCtxRef.current.suspend();
    }
  }, [active, loading, pause]);

  useEffect(() => {
    onDirtyChange?.(assetId, sample !== null && sample !== savedSample);
  }, [assetId, sample, savedSample, onDirtyChange]);

  useEffect(
    () => () => onDirtyChange?.(assetId, false),
    [assetId, onDirtyChange]
  );

  // A renewed signed URL after saving must not discard the current history.
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        // Pin the revision before reading the bytes. A refreshed asset record
        // must never authorize overwriting a file the user has not heard.
        const {
          sourceUri: uri,
          sourceUpdatedAt: version,
          replacesAsset
        } = assetSource.current;
        const revision =
          replacesAsset && !uri && !version
            ? (await media.get(assetId, signal)).updated_at
            : version;
        signal.throwIfAborted();
        const bytes = await media.readBytes(
          uri || { asset_id: assetId },
          signal
        );
        signal.throwIfAborted();
        const decoded = await getCtx().decodeAudioData(bytes);
        signal.throwIfAborted();
        const initial = audioBufferToSample(decoded);
        loadedRevision.current = revision;
        resetHistory(initial);
        setSavedSample(initial);
        const region = initialSelectionRef.current;
        const duration = sampleDuration(initial);
        if (region && region.end > region.start && region.start < duration) {
          setSelection({
            start: Math.max(0, region.start),
            end: Math.min(duration, region.end)
          });
        }
        setLoading(false);
      } catch (e) {
        if (signal.aborted) {
          return;
        }
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [assetId, getCtx, resetHistory, media, loadAttempt]);

  // Stop playback and re-clamp selection/playhead whenever the sample changes
  // (edit, undo, or redo).
  useEffect(() => {
    if (!sample) {
      return;
    }
    teardownSource();
    setIsPlaying(false);
    const duration = sampleDuration(sample);
    setSelection((sel) => {
      if (!sel) {
        return null;
      }
      const start = Math.min(sel.start, duration);
      const end = Math.min(sel.end, duration);
      return end > start ? { start, end } : null;
    });
    if (playhead.get() > duration) {
      playhead.set(duration);
    }
  }, [sample, teardownSource, playhead]);

  const transformRequest = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      sampleRef.current = null;
      transformRequest.current?.abort();
      teardownSource();
      if (audioCtxRef.current) {
        void audioCtxRef.current.close();
        audioCtxRef.current = null;
      }
    },
    [teardownSource]
  );

  // Element state (not a ref) so the observer attaches when the wave area
  // mounts — it only appears after loading finishes, past the mount effect.
  const [waveArea, setWaveArea] = useState<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  useEffect(() => {
    if (!waveArea) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      setContainerWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(waveArea);
    return () => observer.disconnect();
  }, [waveArea]);

  const duration = sample ? sampleDuration(sample) : 0;
  const fitPps =
    duration > 0 && containerWidth > 0 ? containerWidth / duration : 100;
  const pixelsPerSecond = Math.max(1, fitPps * zoom);

  const hasSelection = !!selection && selection.end > selection.start;

  const commitEdit = useCallback(
    (fn: (s: AudioSample) => AudioSample) => {
      const current = sampleRef.current;
      if (!current) {
        return;
      }
      history.commit(fn(current));
    },
    [history]
  );

  const handleTrim = useCallback(() => {
    if (!selection) {
      return;
    }
    commitEdit((s) => cropToRange(s, selection.start, selection.end));
    setSelection(null);
    playhead.set(0);
  }, [selection, commitEdit, playhead]);

  const handleDelete = useCallback(() => {
    if (!selection) {
      return;
    }
    const start = selection.start;
    commitEdit((s) => deleteRange(s, selection.start, selection.end));
    setSelection(null);
    playhead.set(start);
  }, [selection, commitEdit, playhead]);

  const handleSilence = useCallback(() => {
    if (!selection) {
      return;
    }
    commitEdit((s) => silenceRange(s, selection.start, selection.end));
  }, [selection, commitEdit]);

  const handleFade = useCallback(
    (direction: "in" | "out") => {
      if (!selection) {
        return;
      }
      commitEdit((s) => fade(s, selection.start, selection.end, direction));
    },
    [selection, commitEdit]
  );

  const handleNormalize = useCallback(() => {
    commitEdit((s) => normalize(s, selection?.start, selection?.end));
  }, [selection, commitEdit]);

  const handleReverse = useCallback(() => {
    commitEdit((s) => reverseRange(s, selection?.start, selection?.end));
  }, [selection, commitEdit]);

  const handleGain = useCallback(
    (factor: number) => {
      commitEdit((s) => applyGain(s, factor, selection?.start, selection?.end));
    },
    [selection, commitEdit]
  );

  const handleFadeIn = useCallback(() => handleFade("in"), [handleFade]);
  const handleFadeOut = useCallback(() => handleFade("out"), [handleFade]);
  const handleAmplify = useCallback(() => handleGain(1.4), [handleGain]);
  const handleQuieten = useCallback(() => handleGain(0.7), [handleGain]);
  const handleToggleLoop = useCallback(() => setLoop((v) => !v), []);

  const [openEffect, setOpenEffect] = useState<AudioEffect | null>(null);
  // Last-used settings per effect, so reopening an effect keeps its values.
  const [effectParams, setEffectParams] = useState<
    Record<string, EffectParams>
  >({});
  const [effectError, setEffectError] = useState<string | null>(null);

  const runEffect = useCallback(
    async (effect: AudioEffect, params: EffectParams) => {
      const current = sampleRef.current;
      if (!current) {
        return;
      }
      const sel = selectionRef.current;
      const result = await applyEffect(
        current,
        effect,
        params,
        sel?.start,
        sel?.end
      );
      // Edits made while an async render ran win; drop this result.
      if (sampleRef.current !== current) {
        return;
      }
      history.commit(result);
      if (effect.changesLength) {
        setSelection(null);
      }
    },
    [history]
  );

  // An unedited sample runs as the asset itself; an edited one as the WAV the
  // editor would save. A returned clip replaces the sample as one undo step.
  const [transformSource, setTransformSource] = useState<{
    editedWav?: string;
  } | null>(null);
  const handleTransform = useCallback(() => {
    const current = sampleRef.current;
    if (!current) {
      return;
    }
    pause();
    setTransformSource(
      current === savedSample
        ? {}
        : {
            editedWav:
              "data:audio/wav;base64," + arrayBufferToBase64(encodeWav(current))
          }
    );
  }, [pause, savedSample]);
  const applyTransform = useCallback(
    async (uri: string) => {
      transformRequest.current?.abort();
      const request = new AbortController();
      transformRequest.current = request;
      const before = history.current();
      const bytes = await media.readBytes(uri, request.signal);
      request.signal.throwIfAborted();
      const decoded = await getCtx().decodeAudioData(bytes);
      request.signal.throwIfAborted();
      if (history.current() !== before) {
        throw new Error(t("audio.transformStale"));
      }
      history.commit(audioBufferToSample(decoded));
      setSelection(null);
    },
    [getCtx, history, media, t]
  );

  const handleApplyEffect = useCallback(
    async (effect: AudioEffect, params: EffectParams) => {
      setEffectParams((prev) => ({ ...prev, [effect.id]: params }));
      await runEffect(effect, params);
    },
    [runEffect]
  );

  const handleEffect = useCallback(
    (effectId: string) => {
      const effect = getAudioEffect(effectId);
      if (!effect) {
        return;
      }
      pause();
      setEffectError(null);
      if (effect.params.length > 0) {
        setOpenEffect(effect);
        return;
      }
      runEffect(effect, {}).catch((e: unknown) =>
        setEffectError(e instanceof Error ? e.message : String(e))
      );
    },
    [pause, runEffect]
  );

  const closeEffect = useCallback(() => setOpenEffect(null), []);

  const handleSave = useCallback(async () => {
    const savingSample = sampleRef.current;
    if (!savingSample) {
      return;
    }
    const saved = await save(savingSample);
    if (saved) {
      setSavedSample(savingSample);
    }
  }, [save]);

  const zoomIn = useCallback(
    () => setZoom((z) => Math.min(MAX_ZOOM, z * ZOOM_STEP)),
    []
  );
  const zoomOut = useCallback(
    () => setZoom((z) => Math.max(MIN_ZOOM, z / ZOOM_STEP)),
    []
  );
  const zoomFit = useCallback(() => setZoom(1), []);

  const ready = !loading && !error && !!sample;

  useEffect(() => {
    if (!active || !ready || openEffect || transformSource) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      if (event.code !== "Space" && event.key !== " ") {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (
        (!globalShortcuts &&
          !root.current?.contains(target ?? document.activeElement)) ||
        target?.closest(
          'input, textarea, select, button, [contenteditable="true"], .monaco-editor, .editor-placeholder'
        ) ||
        target?.closest('[role="dialog"], [role="menu"], [role="listbox"]')
      ) {
        return;
      }
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, ready, openEffect, transformSource, togglePlay, globalShortcuts]);

  const savedSampleRef = useRef(savedSample);
  savedSampleRef.current = savedSample;
  const commitHistory = history.commit;
  const undoHistory = history.undo;
  const historyPrevious = history.previous;
  const historyCurrent = history.current;
  /**
   * The agent's own steps, newest last: the sample before and after each.
   * Undo walks back only while the editor still shows the agent's result, so
   * it never takes back an edit the user made.
   */
  const agentStepsRef = useRef<
    Array<{ before: AudioSample; after: AudioSample }>
  >([]);
  useEffect(() => {
    if (!registerAgent || !ready || readOnly) {
      return;
    }
    // The history, not the rendered sample: a user edit or undo in the same
    // batch has already moved it, and the agent must see that.
    const current = (): AudioSample => {
      const value = historyCurrent();
      if (!value) {
        throw new Error("The audio is not loaded yet.");
      }
      return value;
    };
    const snapshot = (): AudioSnapshot => {
      const value = current();
      const { peaks, windowSeconds } = summarizePeaks(value);
      const sel = selectionRef.current;
      return {
        assetId,
        name: assetName,
        durationSeconds: sampleDuration(value),
        sampleRate: value.sampleRate,
        channels: value.channels.length,
        dirty: value !== savedSampleRef.current,
        selection: sel && sel.end > sel.start ? { ...sel } : null,
        peaks,
        peakWindowSeconds: windowSeconds
      };
    };
    // Tool calls in one turn can outrun a render, so the ref moves with the
    // commit instead of waiting for it.
    const agentSteps = agentStepsRef.current;
    const commit = (next: AudioSample) => {
      if (next === historyCurrent()) {
        return;
      }
      const before = current();
      commitHistory(next);
      sampleRef.current = next;
      agentSteps.push({ before, after: next });
      // The editor keeps MAX_HISTORY past states. An agent step older than
      // that cannot be undone there, so it must not be undoable here.
      if (agentSteps.length > MAX_HISTORY) {
        agentSteps.shift();
      }
    };
    const handler: AudioAgentHandler = {
      getSnapshot: snapshot,
      edit: (op, range, gainDb) => {
        commit(applyAudioEdit(current(), op, range, gainDb));
        if (op === "trim" || op === "delete") {
          setSelection(null);
          selectionRef.current = null;
          playhead.set(op === "trim" ? 0 : (range?.start ?? 0));
        }
        return snapshot();
      },
      applyEffect: async (effectId, params, range) => {
        const checked = validateAudioEffectParams(effectId, params);
        const effect = getAudioEffect(checked.effect.id);
        if (!effect) {
          throw new Error(`The editor cannot render "${effectId}".`);
        }
        const before = current();
        const result = await applyEffect(
          before,
          effect,
          checked.params,
          range?.start,
          range?.end
        );
        if (historyCurrent() !== before) {
          throw new Error(
            "The audio changed while the effect rendered, so the result was dropped. Read it again with ui_audio_get_state and retry."
          );
        }
        commit(result);
        if (effect.changesLength) {
          setSelection(null);
          selectionRef.current = null;
        }
        return snapshot();
      },
      undo: () => {
        const last = agentSteps.at(-1);
        if (!last) {
          throw new Error("Nothing you applied to this audio is left to undo.");
        }
        // The editor must show the agent's result, with the state before it
        // as the one step its undo returns to. The user may have edited since,
        // or pushed that step out of the history.
        if (
          historyCurrent() !== last.after ||
          historyPrevious() !== last.before
        ) {
          throw new Error(
            "The user changed the audio after your last edit, so it was not undone. Read it again with ui_audio_get_state."
          );
        }
        undoHistory();
        agentSteps.pop();
        sampleRef.current = last.before;
        setSelection(null);
        selectionRef.current = null;
        return snapshot();
      },
      save: async () => {
        const value = current();
        if (value !== savedSampleRef.current) {
          const saved = await save(value);
          if (!saved) {
            throw new Error(
              "Saving the audio failed. The edits are still in the editor."
            );
          }
          setSavedSample(value);
          savedSampleRef.current = value;
        }
        return snapshot();
      }
    };
    return registerAgent(assetId, handler);
  }, [
    registerAgent,
    readOnly,
    ready,
    assetId,
    assetName,
    commitHistory,
    undoHistory,
    historyPrevious,
    historyCurrent,
    save,
    playhead
  ]);
  const saveFailure = sample !== savedSample ? saveError : null;
  const bar = documentBar?.(
    ready && !readOnly
      ? {
          dirty: sample !== savedSample,
          failed: saveFailure !== null,
          saving,
          canUndo: history.canUndo,
          canRedo: history.canRedo,
          undo: history.undo,
          redo: history.redo,
          save: handleSave,
          transform: workflow ? handleTransform : undefined
        }
      : undefined
  );

  if (loading) {
    return (
      <FlexColumn fullWidth fullHeight>
        {bar}
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          <LoadingSpinner />
        </FlexColumn>
      </FlexColumn>
    );
  }

  if (error || !sample) {
    return (
      <FlexColumn fullWidth fullHeight>
        {bar}
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          <EmptyState
            variant="error"
            title={t("audio.couldNotOpen")}
            description={error ?? t("audio.decodeFailed")}
            actionText={t("audio.retry")}
            onAction={() => setLoadAttempt((attempt) => attempt + 1)}
          />
          {error && report?.(t("audio.couldNotOpen"), error)}
        </FlexColumn>
      </FlexColumn>
    );
  }

  const statusText =
    hasSelection && selection
      ? t("audio.selection", {
          start: formatEditorTime(selection.start),
          end: formatEditorTime(selection.end),
          duration: formatEditorTime(selection.end - selection.start)
        })
      : t("audio.dragHint");
  const status =
    saveFailure || effectError ? (
      <FlexRow align="center" gap={SPACING.xs} sx={{ minWidth: 0 }}>
        <TruncatedText
          role="alert"
          showTooltip
          color="error.main"
          sx={TYPOGRAPHY.sans.caption}
        >
          {saveFailure ?? effectError}
        </TruncatedText>
        {!saveFailure &&
          effectError &&
          report?.(t("audio.effectFailed"), effectError)}
      </FlexRow>
    ) : (
      <TruncatedText color="text.secondary" sx={TYPOGRAPHY.sans.caption}>
        {statusText}
      </TruncatedText>
    );

  return (
    <FlexColumn
      ref={root}
      tabIndex={0}
      fullWidth
      fullHeight
      sx={{ overflow: "hidden" }}
    >
      {bar}
      {!readOnly && (
        <AudioEditorToolbar
          hasSelection={hasSelection}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          saving={saving}
          canSave={!loading && !error}
          onTrim={handleTrim}
          onDelete={handleDelete}
          onSilence={handleSilence}
          onFadeIn={handleFadeIn}
          onFadeOut={handleFadeOut}
          onNormalize={handleNormalize}
          onAmplify={handleAmplify}
          onQuieten={handleQuieten}
          onReverse={handleReverse}
          onEffect={handleEffect}
          onTransform={documentBar || !workflow ? undefined : handleTransform}
          onUndo={documentBar ? undefined : history.undo}
          onRedo={documentBar ? undefined : history.redo}
          onSave={documentBar ? undefined : handleSave}
          onDone={documentBar ? undefined : onClose}
        />
      )}

      <Box
        ref={setWaveArea}
        sx={{ flex: 1, minHeight: 0, position: "relative" }}
      >
        <WaveformView
          sample={sample}
          pixelsPerSecond={pixelsPerSecond}
          selection={selection}
          playhead={playhead}
          onSelectionChange={setSelection}
          onSeek={playhead.set}
        />
      </Box>

      <AudioTransportBar
        isPlaying={isPlaying}
        loop={loop}
        playhead={playhead}
        duration={duration}
        zoom={zoom}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        status={status}
        onTogglePlay={togglePlay}
        onStop={stop}
        onToggleLoop={handleToggleLoop}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onZoomFit={zoomFit}
        onZoomChange={setZoom}
      />

      {openEffect && (
        <AudioEffectDialog
          key={openEffect.id}
          effect={openEffect}
          sample={sample}
          selection={hasSelection ? selection : null}
          initialParams={
            effectParams[openEffect.id] ?? defaultEffectParams(openEffect)
          }
          getAudioContext={getCtx}
          report={report}
          onApply={handleApplyEffect}
          onClose={closeEffect}
        />
      )}

      {transformSource &&
        workflow?.({
          ...transformSource,
          close: () => setTransformSource(null),
          apply: applyTransform
        })}
    </FlexColumn>
  );
}
