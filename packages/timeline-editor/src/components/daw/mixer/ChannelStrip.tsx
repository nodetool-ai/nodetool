/**
 * One mixer channel strip, top to bottom: the channel's name and type, the
 * instrument of a midi track (opens its device), the insert slots, the pan
 * knob, mute and solo, the fader beside its stereo meter and the dB readout
 * (click to type a level). The master strip is the same strip without
 * instrument, pan, mute or solo; a spacer keeps its fader level with the
 * tracks' faders.
 *
 * Fader and pan drags write at most once a frame and record one undo entry
 * per gesture (`useBatchedGesture`).
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TimelineTrack, TrackEffect } from "@nodetool-ai/timeline";

import { useTimelineStore } from "../../../stores/TimelineInstance.js";
import { useBatchedGesture } from "../../../hooks/useBatchedGesture.js";
import {
  useAutomationLiveValue,
  useAutomationRecorder
} from "../../../stores/automationRecorder.js";
import {
  CONTROL,
  Fader,
  Knob,
  LevelMeter,
  Tooltip
} from "@nodetool-ai/ui";
import { trackTypeMeta } from "../../Tracks/trackVisuals.js";
import { INSTRUMENT_NAMES } from "../dock/DeviceChainView.js";
import {
  FADER_MARKS,
  FADER_MAX_DB,
  FADER_MIN_DB,
  dbToFaderPosition,
  faderPositionToDb,
  formatDb,
  formatPan,
  panValueText,
  parseDb
} from "./faderTaper.js";
import { InsertSlots } from "./InsertSlots.js";
import "../../../styles/dawWorkspace.css";

/** D67: a strip is 72 px wide and never grows (spec 7.1). */
export const MIXER_STRIP_WIDTH_PX = 88;

/**
 * The instrument name a narrow slot shows: the model code ("WT-1 ") dropped
 * when a product name follows it. The tooltip keeps the full name.
 */
export function shortInstrumentName(name: string): string {
  const short = name.replace(/^[A-Z]{1,4}-\d+\s+/, "");
  return short.length > 0 ? short : name;
}

/**
 * Below this mixer width (the `daw-mixer` container) the strip stacks pan,
 * mute and solo above the fader instead of beside it.
 */
export const MIXER_PHONE_MAX_PX = 520;
/** Pan knob diameter. */
const KNOB_PX = CONTROL.height.sm;

/** The class every strip carries, for the mixer's phone layout. */
export const STRIP_CLASS = "mixer-strip";

/** The level readout: shows the fader in dB, and takes a typed level on click. */
const DbReadout: React.FC<{
  channel: string;
  db: number;
  onCommit: (db: number) => void;
}> = memo(({ channel, db, onCommit }) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = useCallback(() => {
    if (draft === null) return;
    const parsed = parseDb(draft);
    if (parsed !== null && !cancelled.current) onCommit(parsed);
    cancelled.current = false;
    setDraft(null);
  }, [draft, onCommit]);
  if (draft === null) {
    return (
      <button
        type="button"
        className="strip__readout"
        aria-label={t("batch2_26.daw.mixer.levelEdit", { channel, level: formatDb(db) })}
        onClick={() =>
          setDraft(db <= FADER_MIN_DB ? "-inf" : (Math.round(db * 10) / 10).toFixed(1))
        }
      >
        {formatDb(db)}
      </button>
    );
  }
  return (
    <input
      className="strip__readout-input"
      aria-label={t("batch2_26.daw.mixer.levelDb", { channel })}
      value={draft}
      // The readout was clicked to type a level; the field takes focus.
      autoFocus
      inputMode="decimal"
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          cancelled.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
});
DbReadout.displayName = "DbReadout";

export interface StripChannel {
  name: string;
  type: TimelineTrack["type"] | "master";
  volumeDb: number;
  pan?: number;
  muted?: boolean;
  solo?: boolean;
  /** Midi track's instrument label. */
  instrument?: string;
  effects: readonly TrackEffect[];
}

export interface ChannelStripViewProps {
  channel: StripChannel;
  readLevels: () => ArrayLike<number> | null;
  onVolumeStart: () => void;
  onVolume: (db: number) => void;
  onVolumeEnd: () => void;
  onVolumeCommit: (db: number) => void;
  onPanStart?: () => void;
  onPan?: (pan: number) => void;
  onPanEnd?: () => void;
  onMute?: () => void;
  onSolo?: () => void;
  onOpenDevice?: () => void;
  onAddEffect: (effect: TrackEffect["type"] | TrackEffect) => void;
  onToggleEffect: (effectId: string, enabled: boolean) => void;
  onOpenEffect: (effectId: string, anchor: HTMLElement) => void;
  onRemoveEffect: (effectId: string) => void;
}

/** The strip itself, from plain values, so the master and tracks share it. */
export const ChannelStripView: React.FC<ChannelStripViewProps> = memo((props) => {
  const { t } = useTranslation();
  const { channel } = props;
  const master = channel.type === "master";
  const Icon = master ? null : trackTypeMeta(channel.type as TimelineTrack["type"]).Icon;
  const faderMax = Math.max(FADER_MAX_DB, channel.volumeDb);

  return (
    <section
      className={`nt-timeline-mixer-strip ${STRIP_CLASS}`}
      data-channel-type={channel.type}
      aria-label={t("batch2_26.daw.mixer.channelAriaLabel", { channel: channel.name })}
      data-testid={master ? "mixer-strip-master" : undefined}
      data-muted={channel.muted ? "true" : undefined}
    >
      <div className="strip__head">
        {Icon && <Icon aria-hidden="true" />}
        <Tooltip title={channel.name}>
          <span className="strip__name">{channel.name}</span>
        </Tooltip>
      </div>
      {channel.instrument !== undefined ? (
        <Tooltip title={t("batch2_26.daw.mixer.openInstrument", { instrument: channel.instrument })}>
          <button
            type="button"
            className="strip__device"
            onClick={props.onOpenDevice}
            aria-label={t("batch2_26.daw.mixer.openTrackInstrument", { channel: channel.name, instrument: channel.instrument })}
          >
            {shortInstrumentName(channel.instrument)}
          </button>
        </Tooltip>
      ) : (
        <span className="strip__device" data-static="true">
          {master ? t("batch2_26.daw.mixer.stereoOut") : t("batch2_26.daw.devices.audio")}
        </span>
      )}
      <InsertSlots
        channel={channel.name}
        effects={channel.effects}
        onAdd={props.onAddEffect}
        onToggle={props.onToggleEffect}
        onOpen={props.onOpenEffect}
        onRemove={props.onRemoveEffect}
      />
      <div className="strip__body">
        {props.onPan || props.onMute ? (
          <div className="strip__side">
            {props.onPan ? (
              <div className="strip__pan">
                <Knob
                  value={channel.pan ?? 0}
                  min={-1}
                  max={1}
                  step={0.01}
                  bipolar
                  defaultValue={0}
                  size={KNOB_PX}
                  label={t("batch2_26.daw.mixer.pan", { channel: channel.name })}
                  valueText={panValueText}
                  onChangeStart={props.onPanStart}
                  onChange={props.onPan}
                  onChangeEnd={props.onPanEnd}
                />
                <span className="strip__pan-value" aria-hidden="true">
                  {formatPan(channel.pan)}
                </span>
              </div>
            ) : null}
            {props.onMute && props.onSolo ? (
              <div className="strip__buttons">
                <Tooltip title={channel.muted ? t("batch2_26.daw.transport.unmute") : t("batch2_26.daw.transport.mute")}>
                  <button
                    type="button"
                    className="strip__toggle"
                    data-tone="warning"
                    aria-pressed={!!channel.muted}
                    aria-label={t(channel.muted ? "batch2_26.daw.mixer.unmuteChannel" : "batch2_26.daw.mixer.muteChannel", { channel: channel.name })}
                    onClick={props.onMute}
                  >
                    M
                  </button>
                </Tooltip>
                <Tooltip title={channel.solo ? t("batch2_26.daw.mixer.unsolo") : t("batch2_26.daw.mixer.solo")}>
                  <button
                    type="button"
                    className="strip__toggle"
                    data-tone="success"
                    aria-pressed={!!channel.solo}
                    aria-label={t(channel.solo ? "batch2_26.daw.mixer.unsoloChannel" : "batch2_26.daw.mixer.soloChannel", { channel: channel.name })}
                    onClick={props.onSolo}
                  >
                    S
                  </button>
                </Tooltip>
              </div>
            ) : (
              // The master has pan but no mute or solo; this keeps its fader
              // level with the tracks' faders.
              <div className="strip__buttons-spacer" aria-hidden="true" />
            )}
          </div>
        ) : (
          <div className="strip__spacer" aria-hidden="true" />
        )}
        <div className="strip__level">
          <Fader
            value={channel.volumeDb}
            min={FADER_MIN_DB}
            max={faderMax}
            toPosition={dbToFaderPosition}
            fromPosition={faderPositionToDb}
            defaultValue={0}
            marks={FADER_MARKS}
            label={`${channel.name} volume`}
            valueText={formatDb}
            onChangeStart={props.onVolumeStart}
            onChange={props.onVolume}
            onChangeEnd={props.onVolumeEnd}
          />
          <div className="strip__meter">
            <LevelMeter
              read={props.readLevels}
              toPosition={dbToFaderPosition}
              label={`${channel.name} level`}
            />
          </div>
        </div>
      </div>
      <DbReadout channel={channel.name} db={channel.volumeDb} onCommit={props.onVolumeCommit} />
    </section>
  );
});
ChannelStripView.displayName = "ChannelStripView";

export interface TrackStripProps {
  trackId: string;
  readLevels: () => ArrayLike<number> | null;
  onOpenDevice: (trackId: string) => void;
  onOpenEffect: (trackId: string | null, effectId: string, anchor: HTMLElement) => void;
}

const NO_EFFECTS: TrackEffect[] = [];

/** A track's strip, bound to the timeline store. */
export const TrackStrip: React.FC<TrackStripProps> = memo(
  ({ trackId, readLevels, onOpenDevice, onOpenEffect }) => {
    const track = useTimelineStore((s) => s.tracks.find((t) => t.id === trackId));
    const setTrackVolume = useTimelineStore((s) => s.setTrackVolume);
    const setTrackPan = useTimelineStore((s) => s.setTrackPan);
    const setTrackMuted = useTimelineStore((s) => s.setTrackMuted);
    const setTrackSolo = useTimelineStore((s) => s.setTrackSolo);
    const addTrackEffect = useTimelineStore((s) => s.addTrackEffect);
    const updateTrackEffect = useTimelineStore((s) => s.updateTrackEffect);
    const removeTrackEffect = useTimelineStore((s) => s.removeTrackEffect);

    // While a recording pass runs, the control shows and plays the value the
    // user holds and the track keeps its own (automation contract AU7).
    const recorder = useAutomationRecorder();
    const liveVolume = useAutomationLiveValue(trackId, "volumeDb");
    const livePan = useAutomationLiveValue(trackId, "pan");
    // A gesture a pass took never writes the track, even after the pass
    // ended under the pointer (loop, end of sequence): AU7.
    const tookGesture = useRef({ volumeDb: false, pan: false });
    const volume = useBatchedGesture<number>((db) => {
      if (recorder.record(trackId, "volumeDb", db)) tookGesture.current.volumeDb = true;
      else if (!tookGesture.current.volumeDb) setTrackVolume(trackId, db);
    });
    const pan = useBatchedGesture<number>((value) => {
      if (recorder.record(trackId, "pan", value)) tookGesture.current.pan = true;
      else if (!tookGesture.current.pan) setTrackPan(trackId, value);
    });
    // A control that unmounts under the pointer releases its Touch pass.
    useEffect(
      () => () => {
        recorder.gestureEnd(trackId, "volumeDb");
        recorder.gestureEnd(trackId, "pan");
      },
      [recorder, trackId]
    );

    const channel = useMemo<StripChannel | null>(
      () =>
        track
          ? {
              name: track.name,
              type: track.type,
              volumeDb: liveVolume ?? track.volumeDb ?? 0,
              pan: livePan ?? track.pan ?? 0,
              muted: track.muted,
              solo: track.solo,
              instrument:
                track.type === "midi"
                  ? INSTRUMENT_NAMES[track.instrument?.type ?? "subtractive"]
                  : undefined,
              effects: track.effects ?? NO_EFFECTS
            }
          : null,
      [track, liveVolume, livePan]
    );

    const handlers = useMemo(
      () => ({
        onVolumeStart: () => {
          recorder.gestureStart(trackId, "volumeDb", liveVolume ?? track?.volumeDb ?? 0);
          tookGesture.current.volumeDb = recorder.liveValue(trackId, "volumeDb") !== undefined;
          volume.begin();
        },
        onVolume: volume.schedule,
        onVolumeEnd: () => {
          volume.commit();
          recorder.gestureEnd(trackId, "volumeDb");
          tookGesture.current.volumeDb = false;
        },
        onVolumeCommit: (db: number) => {
          if (!recorder.commit(trackId, "volumeDb", db)) setTrackVolume(trackId, db);
        },
        onPanStart: () => {
          recorder.gestureStart(trackId, "pan", livePan ?? track?.pan ?? 0);
          tookGesture.current.pan = recorder.liveValue(trackId, "pan") !== undefined;
          pan.begin();
        },
        onPan: pan.schedule,
        onPanEnd: () => {
          pan.commit();
          recorder.gestureEnd(trackId, "pan");
          tookGesture.current.pan = false;
        },
        onMute: () => setTrackMuted(trackId, !track?.muted),
        onSolo: () => setTrackSolo(trackId, !track?.solo),
        onOpenDevice: () => onOpenDevice(trackId),
        onAddEffect: (effect: TrackEffect["type"] | TrackEffect) => addTrackEffect(trackId, effect),
        onToggleEffect: (effectId: string, enabled: boolean) =>
          updateTrackEffect(trackId, effectId, { enabled }),
        onOpenEffect: (effectId: string, anchor: HTMLElement) =>
          onOpenEffect(trackId, effectId, anchor),
        onRemoveEffect: (effectId: string) => removeTrackEffect(trackId, effectId)
      }),
      [
        volume,
        pan,
        recorder,
        liveVolume,
        livePan,
        track?.volumeDb,
        track?.pan,
        trackId,
        track?.muted,
        track?.solo,
        setTrackVolume,
        setTrackMuted,
        setTrackSolo,
        onOpenDevice,
        addTrackEffect,
        updateTrackEffect,
        removeTrackEffect,
        onOpenEffect
      ]
    );

    if (!channel) return null;
    return <ChannelStripView channel={channel} readLevels={readLevels} {...handlers} />;
  }
);
TrackStrip.displayName = "TrackStrip";

export interface MasterStripProps {
  readLevels: () => ArrayLike<number> | null;
  onOpenEffect: (trackId: string | null, effectId: string, anchor: HTMLElement) => void;
}

/** The master channel's strip, bound to the timeline store. */
export const MasterStrip: React.FC<MasterStripProps> = memo(({ readLevels, onOpenEffect }) => {
  const master = useTimelineStore((s) => s.master);
  const setMasterVolume = useTimelineStore((s) => s.setMasterVolume);
  const setMasterPan = useTimelineStore((s) => s.setMasterPan);
  const addMasterEffect = useTimelineStore((s) => s.addMasterEffect);
  const updateMasterEffect = useTimelineStore((s) => s.updateMasterEffect);
  const removeMasterEffect = useTimelineStore((s) => s.removeMasterEffect);
  const volume = useBatchedGesture<number>(setMasterVolume);
  const pan = useBatchedGesture<number>(setMasterPan);

  const channel = useMemo<StripChannel>(
    () => ({
      name: "Master",
      type: "master",
      volumeDb: master?.volumeDb ?? 0,
      pan: master?.pan ?? 0,
      effects: master?.effects ?? NO_EFFECTS
    }),
    [master]
  );
  const handlers = useMemo(
    () => ({
      onVolumeStart: volume.begin,
      onVolume: volume.schedule,
      onVolumeEnd: () => volume.commit(),
      onVolumeCommit: setMasterVolume,
      onPanStart: pan.begin,
      onPan: pan.schedule,
      onPanEnd: () => pan.commit(),
      onAddEffect: addMasterEffect,
      onToggleEffect: (effectId: string, enabled: boolean) =>
        updateMasterEffect(effectId, { enabled }),
      onOpenEffect: (effectId: string, anchor: HTMLElement) => onOpenEffect(null, effectId, anchor),
      onRemoveEffect: removeMasterEffect
    }),
    [volume, pan, setMasterVolume, addMasterEffect, updateMasterEffect, removeMasterEffect, onOpenEffect]
  );
  return <ChannelStripView channel={channel} readLevels={readLevels} {...handlers} />;
});
MasterStrip.displayName = "MasterStrip";
