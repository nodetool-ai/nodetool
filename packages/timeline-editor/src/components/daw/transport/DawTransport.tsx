/**
 * The DAW-mode transport strip. It replaces the preview's control bar when the
 * preview is mounted audio-only: play, stop, return to start, loop, metronome,
 * the position in bars:beats:ticks and timecode, tempo and time signature, the
 * listener volume and a master level meter.
 *
 * Playback itself stays with `PreviewArea`, which owns the audio graph and
 * the clock and passes its handlers in. The loop and the metronome restart a
 * running playback through a seek, the same path a rate change takes.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "../../../styles/transportPreview.css";
import { resolveTempo } from "@nodetool-ai/timeline";
import { PlayArrowIcon, PauseIcon, StopIcon, SkipPreviousIcon, RepeatIcon, AvTimerOutlinedIcon, VolumeUpIcon, VolumeDownIcon, VolumeOffIcon } from "@nodetool-ai/ui/icons";

import {
  useTimelinePlaybackStore,
  useTimelinePlaybackStoreApi
} from "../../../stores/TimelinePlaybackStore.js";
import { useTimelineStore, useTimelineStoreApi } from "../../../stores/TimelineStore.js";
import { useTimelineUIStoreApi } from "../../../stores/TimelineInstance.js";
import { useTimelineLayoutStore } from "../../../stores/TimelineLayoutStore.js";
import {
  NumberField,
  SelectField,
  Slider,
  Text,
  ToolbarIconButton
} from "@nodetool-ai/ui";
import { formatTimecode } from "../../Inspector/InspectorPrimitives.helpers.js";
import { defaultLoopRange, formatBarsBeatsTicks } from "./loopRange.js";
import { MasterMeter } from "./MasterMeter.js";

const MIN_BPM = 20;
const MAX_BPM = 300;

const TIME_SIGNATURES = ["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8"] as const;

export interface DawTransportProps {
  isPlaying: boolean;
  onPlayPause: () => void;
  onStop: () => void;
  fps: number;
  volume: number;
  isMuted: boolean;
  onVolumeChange: (event: Event, value: number | number[]) => void;
  onToggleMute: () => void;
  /** Tooltip suffix naming the play/pause key. */
  playPauseKey: string;
}

export const DawTransport: React.FC<DawTransportProps> = memo(
  ({ isPlaying, onPlayPause, onStop, fps, volume, isMuted, onVolumeChange, onToggleMute, playPauseKey }) => {
    const { t } = useTranslation();
    const playbackApi = useTimelinePlaybackStoreApi();
    const timelineApi = useTimelineStoreApi();
    const uiApi = useTimelineUIStoreApi();
    const currentTimeMs = useTimelinePlaybackStore((s) => s.currentTimeMs);
    const subscribeTime = useTimelinePlaybackStore((s) => s.subscribeTime);
    const loopOn = useTimelineLayoutStore((s) => s.loopPlayback);
    const setLoopPlayback = useTimelineLayoutStore((s) => s.setLoopPlayback);
    const tempo = useTimelineStore((s) => resolveTempo(s));
    const setTempo = useTimelineStore((s) => s.setTempo);
    const metronomeOn = useTimelineLayoutStore((s) => s.metronomeEnabled);
    const toggleMetronome = useTimelineLayoutStore((s) => s.toggleMetronome);

    /** Re-align a running playback with a changed loop or metronome. */
    const restartIfPlaying = useCallback(() => {
      const playback = playbackApi.getState();
      if (playback.isPlaying) playback.seek(playback.getTimeMs());
    }, [playbackApi]);

    const returnToStart = useCallback(() => {
      const playback = playbackApi.getState();
      if (playback.isPlaying) playback.seek(0);
      else playback.setCurrentTimeMs(0);
    }, [playbackApi]);

    // Loop is the editor-wide loop toggle. Turning it on with no out point
    // marks the selection or the bars on screen; turning it off keeps the
    // marks, which then no longer bound playback.
    const toggleLoop = useCallback(() => {
      const playback = playbackApi.getState();
      if (!loopOn && playback.rangeOutMs === null) {
        const doc = timelineApi.getState();
        const ui = uiApi.getState();
        const selectedClips = doc.clips.filter((clip) => ui.selectedClipIds.has(clip.id));
        const viewStartMs = ui.scrollLeftPx * ui.msPerPx;
        const range = defaultLoopRange({
          selectedClips,
          viewStartMs,
          viewEndMs: viewStartMs + ui.lanesViewportWidthPx * ui.msPerPx,
          playheadMs: playback.getTimeMs(),
          tempo: resolveTempo(doc)
        });
        playback.clearRange();
        playback.setRangeIn(range.inMs);
        playback.setRangeOut(range.outMs);
      }
      setLoopPlayback(!loopOn);
      restartIfPlaying();
    }, [loopOn, playbackApi, timelineApi, uiApi, restartIfPlaying, setLoopPlayback]);

    const handleMetronome = useCallback(() => {
      toggleMetronome();
      restartIfPlaying();
    }, [toggleMetronome, restartIfPlaying]);

    // Position readouts: written to the DOM while playing, so playback does
    // not re-render the strip on every frame.
    const barsRef = useRef<HTMLElement>(null);
    const timecodeRef = useRef<HTMLElement>(null);
    useEffect(() => {
      if (!isPlaying) return;
      return subscribeTime((ms) => {
        if (barsRef.current) barsRef.current.textContent = formatBarsBeatsTicks(ms, tempo);
        if (timecodeRef.current) timecodeRef.current.textContent = formatTimecode(ms, fps);
      });
    }, [isPlaying, subscribeTime, tempo, fps]);

    const [bpmText, setBpmText] = useState(String(tempo.bpm));
    useEffect(() => setBpmText(String(tempo.bpm)), [tempo.bpm]);
    const commitBpm = useCallback(() => {
      const bpm = Number.parseFloat(bpmText);
      if (!Number.isFinite(bpm)) {
        setBpmText(String(tempo.bpm));
        return;
      }
      const next = Math.round(Math.min(MAX_BPM, Math.max(MIN_BPM, bpm)) * 100) / 100;
      setBpmText(String(next));
      if (next !== tempo.bpm) {
        setTempo({ ...tempo, bpm: next });
        restartIfPlaying();
      }
    }, [bpmText, restartIfPlaying, setTempo, tempo]);
    const handleBpmKeyDown = useCallback(
      (event: React.KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commitBpm();
        } else if (event.key === "Escape") {
          setBpmText(String(tempo.bpm));
        }
      },
      [commitBpm, tempo.bpm]
    );

    const signature = `${tempo.timeSignature.beatsPerBar}/${tempo.timeSignature.beatUnit}`;
    const signatureOptions = useMemo(() => {
      const values: string[] = [...TIME_SIGNATURES];
      if (!values.includes(signature)) values.push(signature);
      return values.map((value) => ({ value, label: value }));
    }, [signature]);
    const handleSignature = useCallback(
      (value: string) => {
        const [beatsPerBar, beatUnit] = value.split("/").map(Number);
        if (!beatsPerBar || !beatUnit) return;
        setTempo({ ...tempo, timeSignature: { beatsPerBar, beatUnit } });
        restartIfPlaying();
      },
      [restartIfPlaying, setTempo, tempo]
    );

    const isSilent = isMuted || volume === 0;

    return (
      <div className="nt-timeline-daw-transport" role="toolbar" aria-label={t("batch2_26.daw.transport.toolbar")} data-testid="daw-transport">
        <div className="daw-transport__group">
          <ToolbarIconButton
            icon={<SkipPreviousIcon />}
            tooltip={t("batch2_26.daw.transport.returnToStart")}
            aria-label={t("batch2_26.daw.transport.returnToStart")}
            onClick={returnToStart}
            size="small"
          />
          <ToolbarIconButton
            icon={isPlaying ? <PauseIcon /> : <PlayArrowIcon />}
            tooltip={`${isPlaying ? t("batch2_26.daw.transport.pause") : t("batch2_26.daw.transport.play")} (${playPauseKey})`}
            aria-label={isPlaying ? t("batch2_26.daw.transport.pause") : t("batch2_26.daw.transport.play")}
            onClick={onPlayPause}
            variant="primary"
            size="small"
          />
          <ToolbarIconButton
            icon={<StopIcon />}
            tooltip={t("batch2_26.daw.transport.stopAndReturn")}
            aria-label={t("batch2_26.daw.transport.stop")}
            onClick={onStop}
            size="small"
          />
          <ToolbarIconButton
            icon={<RepeatIcon />}
            tooltip={loopOn ? t("batch2_26.daw.transport.loopOn") : t("batch2_26.daw.transport.loopOff")}
            aria-label={t("batch2_26.daw.transport.loop")}
            aria-pressed={loopOn}
            active={loopOn}
            onClick={toggleLoop}
            size="small"
          />
          <ToolbarIconButton
            icon={<AvTimerOutlinedIcon />}
            tooltip={metronomeOn ? t("batch2_26.daw.transport.metronomeOn") : t("batch2_26.daw.transport.metronomeOff")}
            aria-label={t("batch2_26.daw.transport.metronome")}
            aria-pressed={metronomeOn}
            active={metronomeOn}
            onClick={handleMetronome}
            size="small"
          />
        </div>

        <div className="daw-transport__group" aria-label={t("batch2_26.daw.transport.position")}>
          <Text ref={barsRef} component="span" className="daw-transport__position" aria-label={t("batch2_26.daw.transport.barsBeatsTicks")}>
            {formatBarsBeatsTicks(currentTimeMs, tempo)}
          </Text>
          <Text ref={timecodeRef} component="span" className="daw-transport__timecode" aria-label={t("batch2_26.daw.transport.timecode")}>
            {formatTimecode(currentTimeMs, fps)}
          </Text>
        </div>

        <div className="daw-transport__group">
          <NumberField
            className="daw-transport__bpm"
            ariaLabel={t("batch2_26.daw.transport.tempoBpm")}
            value={bpmText}
            onValueChange={setBpmText}
            onBlur={commitBpm}
            onKeyDown={handleBpmKeyDown}
            min={MIN_BPM}
            max={MAX_BPM}
            step={1}
            unit="BPM"
          />
          <SelectField
            label={t("batch2_26.daw.transport.timeSignature")}
            hideLabel
            size="small"
            value={signature}
            options={signatureOptions}
            onChange={handleSignature}
            className="daw-transport__signature"
          />
        </div>

        <div className="daw-transport__group daw-transport__output">
          <ToolbarIconButton
            icon={isSilent ? <VolumeOffIcon /> : volume < 0.5 ? <VolumeDownIcon /> : <VolumeUpIcon />}
            tooltip={isSilent ? t("batch2_26.daw.transport.unmute") : t("batch2_26.daw.transport.mute")}
            aria-label={isSilent ? t("batch2_26.daw.transport.unmute") : t("batch2_26.daw.transport.mute")}
            aria-pressed={isSilent}
            onClick={onToggleMute}
            size="small"
          />
          <div className="daw-transport__volume">
            <Slider
              aria-label={t("batch2_26.daw.transport.volume")}
              min={0}
              max={1}
              step={0.01}
              value={isMuted ? 0 : volume}
              onChange={onVolumeChange}
              getAriaValueText={(v) => `${Math.round(v * 100)}%`}
              density="compact"
            />
          </div>
          <div className="daw-transport__master">
            <Text component="span" className="daw-transport__master-label" aria-hidden>
              {t("batch2_26.daw.transport.master")}
            </Text>
            <MasterMeter />
          </div>
        </div>
      </div>
    );
  }
);

DawTransport.displayName = "DawTransport";
