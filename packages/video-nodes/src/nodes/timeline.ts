/**
 * Timeline nodes — operate on persisted timeline sequences (the video
 * editor's documents) referenced by the `timeline` type.
 *
 * RenderTimeline runs the editor's own exporter in headless Chromium
 * (`timeline/browserRender.ts`): the compositor, scene model, WebCodecs decode
 * and mux the Export button uses, so a workflow render is the picture the user
 * previewed — clip placement, transforms, opacity, blend modes, transitions,
 * animations, effects, captions, text and shapes, across every visual track —
 * and variable-frame-rate clips decode at their own timestamps.
 *
 * Where no Chromium can be launched, the Node compositor renders instead
 * (`timeline/compositeRender.ts`): the same scene model and compositor through
 * Dawn, with libav decoding clip media into RGBA and encoding the result. It
 * needs a WebGPU device; a host with no adapter falls back further, to the
 * rough cut — video/image clips normalized and concatenated in start
 * order — which ignores everything above. Each fallback is a `warning` on the
 * job, and `metadata.render_mode` on the output says which path ran:
 * "browser", "composited" or "rough_cut". `NODETOOL_TIMELINE_RENDERER=node`
 * skips the browser.
 *
 * `format` picks the container and `alpha` decides whether the frames keep a
 * transparency channel: `webm` (VP9, `yuva420p`), `mov` (ProRes 4444,
 * `yuva444p10le`) and `png_sequence` (a zip of PNGs plus a `manifest.json`)
 * carry it, `mp4` does not and refuses the pair. The table is
 * `timeline/outputFormats.ts`.
 */

import { assertTimelineColorSpaceSupported } from "@nodetool-ai/timeline";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { AudioRef, DocumentRef, TimelineRef, VideoRef } from "@nodetool-ai/protocol";
import type {
  ProcessingContext,
  TimelineSequenceCreate,
  Workspace
} from "@nodetool-ai/runtime";
import {
  createLocalWorkspace,
  isHostError,
  loadMediaRefBytes
} from "@nodetool-ai/runtime";
import {
  computeModel3DBakeHash,
  createTimeOrderedUuid,
  DEFAULT_MIDI_INSTRUMENT,
  effectiveAssetId,
  extractedAudioLinkIds as sharedExtractedAudioLinkIds,
  soundTrackSoloed,
  videoClipsWithOwnAudio,
  encodeWavPcm16,
  ffmpegFadeCurve,
  fillTimelineText,
  resolveClipFades,
  retargetSequence,
  hasTimeRemap,
  sourceRate,
  makeClip,
  makeSequence,
  makeTrack,
  renderMidiClip,
  applyAutoCrossfade,
  autoCrossfadeMsOf,
  automationBreakpoints,
  automationModeOf,
  automationModePlays,
  harmonizeClips,
  instrumentCutoffControls,
  isAutomationLaneActive,
  loadSamplerSamples,
  mergeTrackMidiControllers,
  tracksWithPatternAutomation,
  type AutomationLane,
  type SamplerAudio,
  resolveTempo,
  timeRemapAudioSegments,
  activeLoopMs,
  type TimeRemapAudioSegment,
  type TimelineClip,
  clipAudioTailSec,
  type ClipAudioEffect,
  type TrackCompressorEffect,
  type TimelineMasterChannel,
  type TrackEffect,
  type TimelineSequence,
  type TimelineTrack
} from "@nodetool-ai/timeline";
import { tagAsNode, tagAsServer } from "@nodetool-ai/nodes-utils";
import { createHash } from "node:crypto";
import path from "node:path";
import { AssetFiles } from "./timeline/assetFiles.js";
import { atempoChain, videoRef } from "./video-helpers.js";
import {
  concatSegments,
  decodeAudioToPcm,
  encodeAudioToFile,
  muxAudioWithVideoCopy,
  openFilterComplex,
  probeDurationSec,
  probeHasAudio,
  probeMedia,
  type ConcatSegment,
  type FilterComplexInput
} from "@nodetool-ai/runtime/media";
import {
  CompositorUnavailableError,
  renderTimelineComposited
} from "./timeline/compositeRender.js";
import {
  BrowserRenderUnavailableError,
  renderTimelineInBrowser
} from "./timeline/browserRender.js";
import {
  ALPHA_OUTPUT_FORMATS,
  DEFAULT_WAV_BIT_DEPTH,
  MissingEncoderError,
  resolveTimelineOutput,
  TIMELINE_OUTPUT_FORMATS,
  type ResolvedTimelineOutput
} from "./timeline/outputFormats.js";
import { libavHasEncoder } from "./timeline/rawFrames.js";
import { stringValues } from "./placeholder-values.js";
import {
  DEFAULT_SHUTTER_ANGLE,
  MAX_MOTION_BLUR_SAMPLES
} from "@nodetool-ai/timeline/render";
import {
  isNonEmptyString,
  isNumber,
  isPositiveNumber,
  isString
} from "@nodetool-ai/node-sdk";

interface TimelineRefLike {
  type?: string;
  id?: string | null;
  data?: unknown;
}

async function loadTimelineSequence(
  ref: unknown,
  context: ProcessingContext | undefined
): Promise<TimelineSequence> {
  const timelineRef = (ref ?? {}) as TimelineRefLike;
  if (!timelineRef.id) {
    throw new Error(
      "Timeline input is empty — connect a Constant Timeline node and pick a timeline"
    );
  }
  if (!context) {
    throw new Error("Timeline nodes require a processing context");
  }
  const seq = (await context.host.db.timelineSequences.get(
    timelineRef.id
  )) as TimelineSequence | null;
  if (!seq) {
    throw new Error(`Timeline sequence not found: ${timelineRef.id}`);
  }
  return seq;
}

function toTimelineDocument(
  seq: TimelineSequence
): NonNullable<TimelineSequenceCreate["document"]> {
  const {
    id: _id,
    projectId: _projectId,
    name: _name,
    fps: _fps,
    width: _width,
    height: _height,
    durationMs: _durationMs,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...rest
  } = seq;
  return {
    ...rest,
    tracks: seq.tracks,
    clips: seq.clips,
    markers: seq.markers ?? []
  } as NonNullable<TimelineSequenceCreate["document"]>;
}

function trackById(
  tracks: TimelineTrack[]
): Map<string, TimelineTrack> {
  return new Map(tracks.map((t) => [t.id, t]));
}

/** Clips that take part in the rough cut, in render order. */
function renderableVideoClips(seq: TimelineSequence): TimelineClip[] {
  const tracks = trackById(seq.tracks);
  return seq.clips
    .filter((clip) => {
      const track = tracks.get(clip.trackId);
      return (
        track?.type === "video" &&
        track.visible !== false &&
        !clip.hidden &&
        (clip.mediaType === "video" || clip.mediaType === "image") &&
        !!clip.currentAssetId &&
        clip.durationMs > 0
      );
    })
    .sort((a, b) => a.startMs - b.startMs);
}

/**
 * Clips the mix draws from: audio-track clips backed by an asset, and midi
 * clips, whose sound is rendered from the notes they carry rather than fetched
 * (they have no `currentAssetId` at all). An audio clip sounds under the same
 * status rule its picture would be drawn under (`effectiveAssetId`).
 */
export function mixableAudioClips(seq: TimelineSequence): TimelineClip[] {
  const tracks = trackById(seq.tracks);
  const hasSolo = soundTrackSoloed(seq.tracks);
  // A midi clip with `harmony` plays its arp or comp expansion, not its written notes.
  // Overlapping same-track controller clips (e.g. controller-only pitch-bend
  // patterns) merge onto each note-bearing clip before per-clip rendering.
  const audible = mergeTrackMidiControllers(
    harmonizeClips(seq.clips, seq),
    resolveTempo(seq)
  )
    .filter((clip) => {
      const track = tracks.get(clip.trackId);
      if (!track || track.muted === true || clip.muted || clip.hidden) {
        return false;
      }
      if (hasSolo && !track.solo) return false;
      if (clip.durationMs <= 0) return false;
      if (track.type === "midi") {
        return (
          clip.mediaType === "midi" &&
          ((clip.notes?.length ?? 0) > 0 || (clip.controllers?.length ?? 0) > 0)
        );
      }
      return (
        track.type === "audio" &&
        clip.mediaType === "audio" &&
        !!effectiveAssetId(clip)
      );
    })
    .sort((a, b) => a.startMs - b.startMs);
  // CE7 (D54): a music project crossfades touching clips on one track.
  return [...applyAutoCrossfade(audible, autoCrossfadeMsOf(seq))];
}

/** The detached-audio linkIds of a sequence; see the shared rule. */
export function extractedAudioLinkIds(seq: TimelineSequence): Set<string> {
  return sharedExtractedAudioLinkIds(seq.clips, seq.tracks);
}

/** Scale + letterbox to the sequence frame. */
function segmentVideoFilter(width: number, height: number): string {
  return (
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`
  );
}

/**
 * Clips whose embedded audio the composited path must mix in itself: the
 * rough cut carried a video clip's audio through its segment, but a
 * frame-by-frame composite has no audio at all. The preview and browser
 * export pick the same clips through `videoClipsWithOwnAudio`.
 */
function embeddedAudioClips(seq: TimelineSequence): TimelineClip[] {
  return videoClipsWithOwnAudio(seq.clips, seq.tracks).sort(
    (a, b) => a.startMs - b.startMs
  );
}

/** Seconds, at millisecond resolution, for an ffmpeg filter argument. */
function ffSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(3);
}

/**
 * An `adelay` value in milliseconds. It keeps a fraction (to the microsecond),
 * so a clip lands where the document puts it: a whole-millisecond delay moves
 * the edge of a 5 ms automatic crossfade by up to a tenth of its length.
 */
function adelayMs(ms: number): number {
  return Number(Math.max(0, ms).toFixed(3));
}

/** The shortest fade `ffSeconds` can name. A shorter one prints `d=0.000`, which ffmpeg rejects. */
const MIN_FADE_MS = 0.5;

/**
 * `afade` steps for a clip's fades over a stream in which the clip begins at
 * `clipStartInStreamMs`. Both edges read the curve the document authored, the
 * same one the editor draws and the preview sounds: every `ClipFadeShape` maps
 * to the `afade` curve with that gain function.
 *
 * Lengths come from `resolveClipFades`, so two fades longer together than the
 * clip meet in its middle here exactly as they do on screen.
 */
export function clipFadeSteps(clip: TimelineClip, clipStartInStreamMs: number): string[] {
  const fades = resolveClipFades(clip, clip.durationMs);
  const steps: string[] = [];
  if (fades.fadeInMs >= MIN_FADE_MS) {
    steps.push(
      `afade=t=in:st=${ffSeconds(clipStartInStreamMs)}:d=${ffSeconds(fades.fadeInMs)}:curve=${ffmpegFadeCurve(fades.fadeInShape)}`
    );
  }
  if (fades.fadeOutMs >= MIN_FADE_MS) {
    const startMs = clipStartInStreamMs + clip.durationMs - fades.fadeOutMs;
    steps.push(
      `afade=t=out:st=${ffSeconds(startMs)}:d=${ffSeconds(fades.fadeOutMs)}:curve=${ffmpegFadeCurve(fades.fadeOutShape)}`
    );
  }
  return steps;
}

/** Whether either edge of the clip carries a fade worth rendering. */
function hasClipFade(clip: TimelineClip): boolean {
  const fades = resolveClipFades(clip, clip.durationMs);
  return fades.fadeInMs >= MIN_FADE_MS || fades.fadeOutMs >= MIN_FADE_MS;
}

/**
 * Per-clip audio chain: trim to in/out, apply gain, fade both edges, delay to
 * timeline start. The fades precede the delay, so their times are measured
 * from the clip's own start.
 */
export function audioClipFilter(
  clip: TimelineClip,
  inputIndex: number,
  label: string
): string {
  const steps: string[] = [];
  // A midi clip's WAV *is* its window: `renderMidiClip` already dropped
  // everything before `inPointMs` and stopped at `durationMs`. Trimming by the
  // source in/out again would cut the same window twice and lose the head of
  // every trimmed clip.
  const isMidi = clip.mediaType === "midi";
  const inS = !isMidi && isNumber(clip.inPointMs) ? clip.inPointMs / 1000 : 0;
  const outS =
    !isMidi && isPositiveNumber(clip.outPointMs)
      ? clip.outPointMs / 1000
      : inS + clip.durationMs / 1000;
  steps.push(`atrim=start=${inS}:end=${outS}`, "asetpts=PTS-STARTPTS");
  if (isNumber(clip.volumeDb) && clip.volumeDb !== 0) {
    steps.push(`volume=${clip.volumeDb}dB`);
  }
  // The source can end before the clip does (a rounded or baked out point).
  // The fade-out then belongs at the end of the audio that plays.
  const playedMs = (outS - inS) * 1000;
  const faded =
    !isMidi && playedMs > 0 && playedMs < clip.durationMs
      ? { ...clip, durationMs: playedMs }
      : clip;
  steps.push(...clipFadeSteps(faded, 0));
  steps.push(...clipEffectChainSteps(clip));
  const delay = adelayMs(clip.startMs);
  steps.push(`adelay=${delay}|${delay}`);
  return `[${inputIndex}:a]${steps.join(",")}[${label}]`;
}

/**
 * One constant-rate stretch of a time-remapped clip: trim the source span the
 * curve names, retime it to the stretch's timeline length, apply the clip's
 * gain, and delay it to where the stretch starts.
 *
 * `atempo` retimes without moving the pitch and needs no knowledge of the
 * input's sample rate, which `asetrate` would. The browser preview has no
 * time-stretch to reach for — WebAudio offers only `playbackRate` — so a steep
 * ramp is pitched there and is not here.
 */
function audioRemapSegmentFilter(
  clip: TimelineClip,
  segment: TimeRemapAudioSegment,
  inputIndex: number,
  label: string
): string {
  const steps: string[] = [
    `atrim=start=${segment.sourceStartMs / 1000}:end=${segment.sourceEndMs / 1000}`,
    "asetpts=PTS-STARTPTS",
    ...atempoChain(segment.rate).map((f) => `atempo=${f}`)
  ];
  if (isNumber(clip.volumeDb) && clip.volumeDb !== 0) {
    steps.push(`volume=${clip.volumeDb}dB`);
  }
  const delay = adelayMs(segment.timelineStartMs);
  steps.push(`adelay=${delay}|${delay}`);
  return `[${inputIndex}:a]${steps.join(",")}[${label}]`;
}

/** Clamp for an ffmpeg option that refuses values outside its range. */
function clampTo(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Sample rate a track's effect chain runs at, the mix's own `-ar`. */
const EFFECT_SAMPLE_RATE = 48000;

/** A biquad frequency ffmpeg accepts, held below Nyquist as Web Audio holds it. */
function biquadHz(frequency: number): number {
  return clampTo(frequency, 1, EFFECT_SAMPLE_RATE / 2 - 1);
}

/**
 * Web Audio's compressor adds makeup gain of its own: the gain that brings a
 * full-scale input back to full scale, raised to the power 0.6. ffmpeg's
 * `acompressor` adds none, so it is computed here from the curve at 0 dBFS
 * with a quadratic soft knee, which is close to but not exactly the spec's.
 */
function compressorMakeupGain(e: TrackCompressorEffect): number {
  const threshold = clampTo(e.thresholdDb, -100, 0);
  const ratio = clampTo(e.ratio, 1, 20);
  const knee = clampTo(e.kneeDb, 0, 40);
  const over = -threshold;
  let gainDb: number;
  if (2 * over < -knee) {
    gainDb = 0;
  } else if (2 * Math.abs(over) <= knee) {
    gainDb = ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * Math.max(knee, 1e-6));
  } else {
    gainDb = threshold + over / ratio;
  }
  return clampTo(Math.pow(10, (-gainDb * 0.6) / 20), 1, 64);
}

/**
 * ffmpeg steps for one enabled effect, matching the Web Audio node
 * `AudioGraph.buildEffectUnit` builds for the preview. The shelves use Web
 * Audio's fixed slope of 1, a lowpass/highpass Q is in dB as it is there, and
 * a bandpass Q is linear. The compressor detects peaks; its knee is capped at
 * the 18 dB `acompressor` allows.
 */
function audioEffectStepsNamed(
  effect: TrackEffect,
  instancePrefix?: string
): string[] {
  const tag = (name: string, suffix = ""): string =>
    instancePrefix ? `${name}@${instancePrefix}${suffix}` : name;
  switch (effect.type) {
    case "gain":
      return [`${tag("volume")}=${effect.gainDb}dB`];
    case "eq3":
      return [
        `${tag("lowshelf", "_lo")}=f=${biquadHz(effect.lowFreq)}:g=${effect.lowGainDb}:t=s:w=1`,
        `${tag("equalizer", "_mid")}=f=${biquadHz(effect.midFreq)}:t=q:w=${Math.max(0.0001, effect.midQ)}:g=${effect.midGainDb}`,
        `${tag("highshelf", "_hi")}=f=${biquadHz(effect.highFreq)}:g=${effect.highGainDb}:t=s:w=1`
      ];
    case "filter": {
      if (
        effect.mode !== "lowpass" &&
        effect.mode !== "highpass" &&
        effect.mode !== "bandpass"
      ) {
        return [];
      }
      const q =
        effect.mode === "bandpass"
          ? Math.max(0.0001, effect.q)
          : Math.max(0.0001, Math.pow(10, effect.q / 20));
      return [`${tag(effect.mode)}=f=${biquadHz(effect.frequency)}:t=q:w=${q}`];
    }
    case "compressor":
      return [
        "acompressor=" +
          [
            `threshold=${clampTo(Math.pow(10, effect.thresholdDb / 20), 0.000976563, 1)}`,
            `ratio=${clampTo(effect.ratio, 1, 20)}`,
            `attack=${clampTo(effect.attackMs, 0.01, 2000)}`,
            `release=${clampTo(effect.releaseMs, 0.01, 9000)}`,
            `knee=${clampTo(Math.pow(10, effect.kneeDb / 20), 1, 8)}`,
            `makeup=${compressorMakeupGain(effect)}`,
            "detection=peak"
          ].join(":")
      ];
    case "fable":
      // FableSynth FX are browser-only (the `fable-fx` AudioWorklet in the
      // preview and the browser export); the server render passes the
      // signal through dry.
      return [];
    default:
      return [];
  }
}

function audioEffectSteps(effect: TrackEffect): string[] {
  return audioEffectStepsNamed(effect);
}

/** Most taps an `aecho` is given, so a long feedback echo stays cheap. */
const MAX_ECHO_TAPS = 32;
/** A tap quieter than this (-60 dB) is left out. */
const SILENT_TAP_GAIN = 0.001;
/** Taps the reverb approximation spreads over its decay. */
const REVERB_TAPS = 24;

/** An `aecho` from a dry gain and taps of `[delayMs, gain]`. */
function aechoStep(dryGain: number, taps: Array<[number, number]>): string {
  const delays = taps.map(([ms]) => clampTo(Math.round(ms), 1, 90000));
  const decays = taps.map(([, gain]) => clampTo(gain, 0.0001, 1).toFixed(5));
  return `aecho=${clampTo(dryGain, 0.001, 1).toFixed(5)}:1:${delays.join("|")}:${decays.join("|")}`;
}

/**
 * ffmpeg steps for one clip effect, matching `audioEffectNodes.ts` in the
 * browser. The track DSP types reuse {@link audioEffectSteps}.
 *
 * An echo is a delay line feeding itself; unrolled, it is a tap at every
 * multiple of the delay, each `feedback` times the one before, which is what
 * `aecho` plays. A reverb in the browser convolves with decaying noise, and
 * ffmpeg has no convolver without a second input stream, so here it is a
 * spread of taps on the same -60 dB envelope: the same decay and level, with
 * a grainier tail.
 */
function clipAudioEffectSteps(effect: ClipAudioEffect): string[] {
  switch (effect.type) {
    case "echo": {
      const mix = clampTo(effect.mix, 0, 1);
      const feedback = clampTo(effect.feedback, 0, 0.95);
      const taps: Array<[number, number]> = [];
      for (let k = 1; k <= MAX_ECHO_TAPS; k += 1) {
        const gain = mix * Math.pow(feedback, k - 1);
        if (k > 1 && gain < SILENT_TAP_GAIN) break;
        taps.push([effect.delayMs * k, gain]);
      }
      return [aechoStep(1 - mix, taps)];
    }
    case "reverb": {
      const mix = clampTo(effect.mix, 0, 1);
      const decayMs = Math.max(50, effect.decaySec * 1000);
      const times = Array.from(
        { length: REVERB_TAPS },
        (_, i) => 10 + decayMs * 0.8 * Math.pow((i + 1) / REVERB_TAPS, 1.6)
      );
      // ln(1000): -60 dB at the end of the decay.
      const raw = times.map((ms) => Math.exp((-Math.log(1000) * ms) / decayMs));
      const norm = Math.sqrt(raw.reduce((sum, g) => sum + g * g, 0));
      return [
        aechoStep(
          1 - mix,
          times.map((ms, i) => [ms, (mix * raw[i]) / norm])
        )
      ];
    }
    case "distortion": {
      // tanh(k·x) / tanh(k), as the browser's wave shaper curve.
      const drive = Math.pow(10, Math.max(0, effect.driveDb) / 20);
      const normDb = -20 * Math.log10(Math.tanh(drive));
      return [
        `volume=${Math.max(0, effect.driveDb)}dB`,
        "asoftclip=type=tanh",
        `volume=${(effect.outputDb + normDb).toFixed(3)}dB`
      ];
    }
    default:
      return audioEffectSteps(effect);
  }
}

/**
 * A clip's real-time effects, after its gain and fades. The stream is padded
 * by the effects' tail first, so an echo or reverb rings on past the clip's
 * last sample instead of stopping with it.
 */
function clipEffectChainSteps(clip: TimelineClip): string[] {
  const effects = (clip.audioEffects ?? []).filter((effect) => effect.enabled);
  if (effects.length === 0) return [];
  const tailSec = clipAudioTailSec(effects);
  return [
    `aresample=${EFFECT_SAMPLE_RATE}`,
    ...(tailSec > 0 ? [`apad=pad_dur=${tailSec.toFixed(3)}`] : []),
    ...effects.flatMap(clipAudioEffectSteps)
  ];
}

/** Build ffmpeg `asendcmd` commands for a track's automated effects and fader. */
function buildTrackAutomationCmds(
  lanes: readonly AutomationLane[],
  effectTargets: Map<string, { effect: TrackEffect; prefix: string }>,
  faderInstance: string | undefined
): string[] {
  const events: Array<{ timeSec: number; cmd: string }> = [];
  const pushLane = (
    lane: AutomationLane,
    targetFilter: string,
    command: string,
    formatValue: (v: number) => string
  ): void => {
    const bps = automationBreakpoints(lane.points, 0, {
      maxStepMs: 25,
      subdivideLinear: true
    });
    // Deduplicate identical timestamps (hold jumps emit pre/post at the same ms):
    // keep the last value at each instant so `asendcmd` jumps cleanly.
    const dedup: Array<{ timeMs: number; value: number }> = [];
    for (const bp of bps) {
      const last = dedup[dedup.length - 1];
      if (last && Math.abs(last.timeMs - bp.timeMs) < 1e-4) {
        last.value = bp.value;
      } else {
        dedup.push({ timeMs: bp.timeMs, value: bp.value });
      }
    }
    for (const pt of dedup) {
      events.push({
        timeSec: Math.max(0, pt.timeMs) / 1000,
        cmd: `${(Math.max(0, pt.timeMs) / 1000).toFixed(4)} ${targetFilter} ${command} ${formatValue(pt.value)}`
      });
    }
  };

  for (const lane of lanes) {
    if (!isAutomationLaneActive(lane)) continue;
    if (lane.target.kind === "mixer" && lane.target.param === "volumeDb" && faderInstance) {
      pushLane(lane, `volume@${faderInstance}`, "volume", (v) => `${clampTo(v, -96, 36).toFixed(3)}dB`);
      continue;
    }
    if (lane.target.kind !== "device") continue;
    const entry = effectTargets.get(lane.target.deviceId);
    if (!entry) continue;
    const { effect, prefix } = entry;
    const param = lane.target.param;
    if (effect.type === "filter") {
      if (param === "frequency" || param === "cutoffHz") {
        pushLane(lane, `${effect.mode}@${prefix}`, "f", (v) => biquadHz(v).toFixed(2));
      } else if (param === "q") {
        pushLane(lane, `${effect.mode}@${prefix}`, "w", (v) =>
          (effect.mode === "bandpass"
            ? Math.max(0.0001, v)
            : Math.max(0.0001, Math.pow(10, v / 20))
          ).toFixed(4)
        );
      }
    } else if (effect.type === "gain" && param === "gainDb") {
      pushLane(lane, `volume@${prefix}`, "volume", (v) => `${clampTo(v, -96, 36).toFixed(3)}dB`);
    } else if (effect.type === "eq3") {
      if (param === "lowFreq") pushLane(lane, `lowshelf@${prefix}_lo`, "f", (v) => biquadHz(v).toFixed(2));
      else if (param === "lowGainDb") pushLane(lane, `lowshelf@${prefix}_lo`, "g", (v) => clampTo(v, -40, 40).toFixed(3));
      else if (param === "midFreq") pushLane(lane, `equalizer@${prefix}_mid`, "f", (v) => biquadHz(v).toFixed(2));
      else if (param === "midQ") pushLane(lane, `equalizer@${prefix}_mid`, "w", (v) => Math.max(0.0001, v).toFixed(4));
      else if (param === "midGainDb") pushLane(lane, `equalizer@${prefix}_mid`, "g", (v) => clampTo(v, -40, 40).toFixed(3));
      else if (param === "highFreq") pushLane(lane, `highshelf@${prefix}_hi`, "f", (v) => biquadHz(v).toFixed(2));
      else if (param === "highGainDb") pushLane(lane, `highshelf@${prefix}_hi`, "g", (v) => clampTo(v, -40, 40).toFixed(3));
    }
  }
  events.sort((a, b) => a.timeSec - b.timeSec);
  return events.map((e) => e.cmd);
}

/**
 * The DSP chain of a track, in array order. Only audio and midi tracks carry
 * one, as in the preview, where `AudioGraph.updateTracks` applies effects to
 * those tracks alone. Automated track effects and volume lanes drive runtime
 * parameter updates via `asendcmd` (SQ41).
 */
function trackEffectSteps(
  track: TimelineTrack | undefined,
  trackSlot = 0
): string[] {
  if (!track || (track.type !== "audio" && track.type !== "midi")) return [];
  const playsAuto = automationModePlays(automationModeOf(track));
  const activeLanes = playsAuto
    ? (track.automation ?? []).filter(isAutomationLaneActive)
    : [];
  const enabledEffects = (track.effects ?? []).filter((effect) => effect.enabled);
  const automatedDeviceIds = new Set(
    activeLanes
      .filter((l) => l.target.kind === "device")
      .map((l) => (l.target as { kind: "device"; deviceId: string }).deviceId)
  );
  const hasVolumeAuto = activeLanes.some(
    (l) => l.target.kind === "mixer" && l.target.param === "volumeDb"
  );

  const effectTargets = new Map<string, { effect: TrackEffect; prefix: string }>();
  const fxSteps: string[] = [];
  enabledEffects.forEach((effect, idx) => {
    const isAuto = automatedDeviceIds.has(effect.id);
    const prefix = isAuto ? `t${trackSlot}_e${idx}` : undefined;
    if (prefix) effectTargets.set(effect.id, { effect, prefix });
    fxSteps.push(...audioEffectStepsNamed(effect, prefix));
  });

  const faderInstance = hasVolumeAuto ? `t${trackSlot}_fader` : undefined;
  const fader = faderInstance
    ? [`volume@${faderInstance}=${isNumber(track.volumeDb) ? track.volumeDb : 0}dB`]
    : faderSteps(track.volumeDb);

  const cmds =
    activeLanes.length > 0
      ? buildTrackAutomationCmds(activeLanes, effectTargets, faderInstance)
      : [];

  const chain: string[] = [];
  if (fxSteps.length > 0 || cmds.length > 0) {
    chain.push(`aresample=${EFFECT_SAMPLE_RATE}`);
  }
  if (cmds.length > 0) {
    chain.push(`asendcmd=c='${cmds.join("; ")}'`);
  }
  chain.push(...fxSteps, ...fader, ...panSteps(track.pan));
  return chain;
}

/** Enabled effects in array order, resampled first as the preview runs at 48 kHz. */
function effectChainSteps(effects: TrackEffect[] | undefined): string[] {
  const steps = (effects ?? [])
    .filter((effect) => effect.enabled)
    .flatMap(audioEffectSteps);
  return steps.length > 0 ? [`aresample=${EFFECT_SAMPLE_RATE}`, ...steps] : [];
}

/** A channel fader, as the preview's fader gain after the effects. */
function faderSteps(volumeDb: number | undefined): string[] {
  return isNumber(volumeDb) && volumeDb !== 0 ? [`volume=${volumeDb}dB`] : [];
}

/**
 * A stereo position, as Web Audio's `StereoPannerNode` pans a stereo input:
 * the far channel's level falls along an equal-power curve and the part it
 * loses is added to the near one. The preview upmixes a mono channel to
 * stereo before its panner, so the stream is made stereo here too.
 */
export function panSteps(pan: number | undefined): string[] {
  if (!isNumber(pan) || pan === 0) return [];
  const p = clampTo(pan, -1, 1);
  const x = p <= 0 ? p + 1 : p;
  const near = Math.sin((x * Math.PI) / 2).toFixed(6);
  const far = Math.cos((x * Math.PI) / 2).toFixed(6);
  const channels =
    p <= 0
      ? `c0=c0+${far}*c1|c1=${near}*c1`
      : `c0=${far}*c0|c1=c1+${near}*c0`;
  return ["aformat=channel_layouts=stereo", `pan=stereo|${channels}`];
}

/**
 * The master channel over the whole mix: its inserts, then its fader and pan.
 * A `fable` insert passes the signal dry, as it does on a track.
 */
function masterSteps(master: TimelineMasterChannel | undefined): string[] {
  if (!master) return [];
  return [
    ...effectChainSteps(master.effects),
    ...faderSteps(master.volumeDb),
    ...panSteps(master.pan)
  ];
}

/**
 * Anything that draws: media, titles, shapes, a caption riding a clip, or a 3D
 * clip with a source model or current bake. Live or stale-bake 3D clips render
 * in the browser path and report an explicit incomplete-export diagnostic if
 * sent through the Node compositor.
 */
export function hasRenderableVisual(seq: TimelineSequence): boolean {
  const tracks = trackById(seq.tracks);
  return seq.clips.some((clip) => {
    const track = tracks.get(clip.trackId);
    if (!track || track.visible === false || clip.hidden) return false;
    if (clip.caption) return true;
    if (track.type !== "video" && track.type !== "overlay") return false;
    if (clip.mediaType === "text") return !!clip.textStyle;
    if (clip.mediaType === "shape") return !!clip.shapeStyle;
    if (clip.mediaType === "model3d") {
      const style = clip.model3dStyle;
      if (!style) return false;
      const bake = style.bake;
      if (
        bake !== undefined &&
        Boolean(bake.assetId) &&
        computeModel3DBakeHash(clip, seq) === bake.dependencyHash
      ) {
        return true;
      }
      return effectiveAssetId(clip) !== undefined;
    }
    return (
      (clip.mediaType === "video" ||
        clip.mediaType === "image" ||
        clip.mediaType === "overlay") &&
      !!clip.currentAssetId
    );
  });
}

/** The sequence's own length, or the end of its last clip when it has none. */
function totalDurationMs(seq: TimelineSequence): number {
  if (seq.durationMs > 0) return seq.durationMs;
  return seq.clips.reduce(
    (end, clip) => Math.max(end, clip.startMs + clip.durationMs),
    0
  );
}

/**
 * The file libav reads for each clip asset, resolved once per asset: the
 * asset's own local file when it has one, else a copy in the work dir.
 */
/** Sample rate the midi renderer runs at, matching the mix's own `-ar`. */
const MIDI_SAMPLE_RATE = 48000;

/**
 * Renders each midi clip's notes to a WAV on disk once, for libav to read.
 *
 * The buffer `renderMidiClip` returns is exactly the clip's window — it starts
 * at the clip's timeline start and is `durationMs` long — so the file needs no
 * source-side trim, only the `adelay` that puts it at its offset.
 */
class MidiFiles {
  private readonly files = new Map<string, Promise<string>>();
  private readonly tracks: Map<string, TimelineTrack>;
  private readonly samples = new Map<string, Promise<SamplerAudio>>();
  private readonly bpm: number;
  private readonly gridOffsetMs: number;

  private workspace: Workspace | null;

  constructor(
    private readonly workDirOrWorkspace: string | Workspace,
    seq: TimelineSequence,
    private readonly resolveAssetPath: (id: string) => Promise<string | null>,
    private readonly signal?: AbortSignal,
    private readonly subDir?: string
  ) {
    this.workspace =
      typeof workDirOrWorkspace === "string" ? null : workDirOrWorkspace;
    this.tracks = trackById(seq.tracks);
    const tempo = resolveTempo(seq);
    this.bpm = tempo.bpm;
    this.gridOffsetMs = tempo.offsetMs;
  }

  path(clip: TimelineClip): Promise<string> {
    let pending = this.files.get(clip.id);
    if (!pending) {
      pending = this.write(clip);
      this.files.set(clip.id, pending);
    }
    return pending;
  }

  private loadSample(id: string): Promise<SamplerAudio> {
    let pending = this.samples.get(id);
    if (!pending) {
      pending = (async () => {
        const source = await this.resolveAssetPath(id);
        if (!source) throw new Error(`Sample unavailable: ${id}`);
        const probe = await probeMedia(source, { signal: this.signal });
        const channels = probe.audio?.channels ?? 0;
        if (!Number.isInteger(channels) || channels < 1 || channels > 32) {
          throw new Error("Sampler recordings must contain between 1 and 32 audio channels");
        }
        // Match the browser's arithmetic mean. libav's default stereo downmix adds 3 dB.
        const downmix = `pan=mono|c0=${Array.from({ length: channels }, (_, i) => `${1 / channels}*c${i}`).join("+")}`;
        // Decode one extra frame to distinguish an overlong recording from a valid one.
        const { samples } = await decodeAudioToPcm(source, {
          sampleRate: MIDI_SAMPLE_RATE,
          filter: downmix,
          maxSeconds: 60.001,
          signal: this.signal
        });
        if (samples.length > 60 * MIDI_SAMPLE_RATE) throw new Error("Sampler recordings must be 60 seconds or shorter. Trim this asset first.");
        return { samples, sampleRate: MIDI_SAMPLE_RATE };
      })();
      this.samples.set(id, pending);
    }
    return pending;
  }

  private async write(clip: TimelineClip): Promise<string> {
    // The instrument belongs to the track, not the clip.
    const track = this.tracks.get(clip.trackId);
    const instrument = track?.instrument ?? DEFAULT_MIDI_INSTRUMENT;
    if (instrument.type === "vst") {
      // The plug-in is native code on the machine that chose it; only the
      // desktop editor's export can host it. Refuse rather than render silence.
      throw new Error(
        `Track "${track?.name ?? clip.trackId}" plays a VST instrument, which renders only in the NodeTool desktop app's export. Export from the desktop editor, or mute the track.`
      );
    }
    const controls =
      instrument.type === "subtractive"
        ? instrumentCutoffControls(track, clip, MIDI_SAMPLE_RATE)
        : undefined;
    const mono = renderMidiClip({
      clip,
      bpm: this.bpm,
      gridOffsetMs: this.gridOffsetMs,
      samples: await loadSamplerSamples(instrument, id => this.loadSample(id)),
      controls,
      instrument,
      sampleRate: MIDI_SAMPLE_RATE
    });
    const safeId = /^[A-Za-z0-9_-]{1,128}$/.test(clip.id)
      ? clip.id
      : createHash("sha256").update(clip.id).digest("hex").slice(0, 24);
    const workspace =
      this.workspace ??
      (this.workspace = createLocalWorkspace(this.workDirOrWorkspace as string));
    const name = `midi_${safeId}.wav`;
    const key = this.subDir ? `${this.subDir}/${name}` : name;
    await workspace.write(key, encodeWavPcm16(mono, MIDI_SAMPLE_RATE));
    return workspace.materialize(key);
  }
}

/**
 * The file libav reads one audible clip from: the materialized asset, or the
 * WAV rendered from a midi clip's notes.
 */
function audioSourcePath(
  clip: TimelineClip,
  assets: { path(assetId: string): Promise<string | null> },
  midi: MidiFiles
): Promise<string | null> {
  if (clip.mediaType === "midi") return midi.path(clip);
  return clip.currentAssetId
    ? assets.path(clip.currentAssetId)
    : Promise.resolve(null);
}

/**
 * The pre-compositor rough cut, kept as the fallback for hosts without a GPU:
 * each video/image clip is normalized to the sequence frame and the segments
 * are concatenated in start order. Gaps, overlaps, transforms and every other
 * layer property are lost — it is a cut, not a render.
 */
async function renderRoughCut(opts: {
  seq: TimelineSequence;
  clips: TimelineClip[];
  audioClips: TimelineClip[];
  assets: AssetFiles;
  workDir: string;
  width: number;
  height: number;
  fps: number;
  audioSampleRate?: number;
}): Promise<string> {
  const { clips, audioClips, assets, workDir, width, height, fps } = opts;

  const segments: ConcatSegment[] = [];
  for (const clip of clips) {
    const srcPath = clip.currentAssetId
      ? await assets.path(clip.currentAssetId)
      : null;
    if (!srcPath) {
      console.warn(
        `RenderTimeline: skipping clip "${clip.name}" — asset ${clip.currentAssetId} not found`
      );
      continue;
    }
    const durationSec = clip.durationMs / 1000;
    if (clip.mediaType === "image") {
      segments.push({ kind: "image", filePath: srcPath, durationSec });
      continue;
    }
    // Picture tracks never carry audio directly; sound is mixed strictly from audio tracks.
    segments.push({
      kind: "video",
      filePath: srcPath,
      inSec: isPositiveNumber(clip.inPointMs) ? clip.inPointMs / 1000 : undefined,
      outSec: isPositiveNumber(clip.outPointMs) ? clip.outPointMs / 1000 : undefined,
      durationSec,
      withAudio: false
    });
  }

  if (segments.length === 0) {
    // Audio-only cut: a black picture carries the mix.
    //
    // `Math.max()` with no arguments is -Infinity, and spreading an empty
    // array is exactly that call. A timeline holding neither video nor audio
    // once reached the encoder as `-t -Infinity`, naming neither the timeline
    // nor the absent clips. Nothing renders from an empty timeline, so say so.
    if (audioClips.length === 0) {
      throw new Error(
        "Timeline has no clips to render. Add at least one video, image or " +
          "audio clip before rendering."
      );
    }
    const totalS =
      audioClips.reduce((end, c) => Math.max(end, c.startMs + c.durationMs), 0) /
      1000;
    segments.push({ kind: "blank", durationSec: totalS });
  }

  const basePath = path.join(workDir, "base.mp4");
  // Each clip scaled and letterboxed to the sequence frame and resampled to
  // its rate, then all of them end to end.
  await concatSegments({
    outPath: basePath,
    width,
    height,
    fps,
    segments,
    videoFilter: segmentVideoFilter(width, height),
    video: { codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast" } },
    audioCodec: "aac",
    audioSampleRate: opts.audioSampleRate
  });
  return basePath;
}

/**
 * Mix `clips` into `basePath` at their timeline offsets. `baseHasAudio` says
 * whether the base video carries a soundtrack of its own to keep (the rough
 * cut does; a composited render does not).
 *
 * The mux copies the video stream, so the container has to be the one the base
 * was encoded into and the audio codec has to be legal inside it — AAC is not a
 * WebM track, which is why `audioCodec` is passed rather than assumed.
 */
/**
 * Build the libav filter_complex inputs and graph string for mixing `clips`,
 * track effect chains, and master channel into `[aout]`. Returns `null` when
 * none of `clips` resolved to an audible stream.
 */
async function buildAudioMixGraph(opts: {
  basePath?: string;
  baseHasAudio: boolean;
  clips: TimelineClip[];
  tracks: TimelineTrack[];
  master?: TimelineMasterChannel;
  assets: { path(assetId: string): Promise<string | null> };
  midi: MidiFiles;
}): Promise<{ inputs: FilterComplexInput[]; graph: string } | null> {
  const { basePath, baseHasAudio, clips, tracks, master, assets, midi } = opts;
  // Input 0 is the base when present, so labels keep their numbers.
  const inputs: FilterComplexInput[] =
    baseHasAudio && basePath
      ? [{ filePath: basePath, kind: "audio", label: "0:a" }]
      : [];
  const filters: string[] = [];
  const labels: string[] = [];
  // Each clip's stream(s), grouped by track so a track's effect chain runs
  // over the sum of its clips, as the preview's chain does.
  const trackLabels = new Map<string, string[]>();
  const labelsOf = (clip: TimelineClip): string[] => {
    let list = trackLabels.get(clip.trackId);
    if (!list) {
      list = [];
      trackLabels.set(clip.trackId, list);
    }
    return list;
  };
  let inputIndex = 1;

  for (const [i, clip] of clips.entries()) {
    const audioPath = await audioSourcePath(clip, assets, midi);
    if (!audioPath) {
      console.warn(
        `RenderTimeline: skipping audio of clip "${clip.name}" — asset ${clip.currentAssetId} not found`
      );
      continue;
    }
    if (!baseHasAudio && !(await probeHasAudio(audioPath))) continue;
    // Only a clip that plays at source rate can use the plain chain: a
    // speedMultiplier is a rate too, and without atempo (and the wider source
    // window it needs) a 2x clip's audio ran on past the clip.
    if (
      !hasTimeRemap(clip) &&
      sourceRate(clip) === 1 &&
      // A midi clip's WAV already holds every repeat of its window.
      (clip.mediaType === "midi" || activeLoopMs(clip) === undefined)
    ) {
      inputs.push({ filePath: audioPath, kind: "audio", label: `${inputIndex}:a` });
      const label = `a${i}`;
      filters.push(audioClipFilter(clip, inputIndex, label));
      labelsOf(clip).push(`[${label}]`);
      inputIndex += 1;
      continue;
    }
    // A remapped clip is not one span at one rate: the curve becomes
    // constant-rate stretches and each is decoded, retimed and delayed on its
    // own. A stretch the curve runs backwards over — or holds still on — is
    // silent, as it is in the preview.
    const segmentLabels: string[] = [];
    for (const [j, segment] of timeRemapAudioSegments(clip).entries()) {
      if (segment.reverse || !Number.isFinite(segment.rate)) continue;
      inputs.push({ filePath: audioPath, kind: "audio", label: `${inputIndex}:a` });
      const label = `a${i}_${j}`;
      filters.push(audioRemapSegmentFilter(clip, segment, inputIndex, label));
      segmentLabels.push(`[${label}]`);
      inputIndex += 1;
    }
    // A fade spans the clip, not one stretch of it, and a stretch that covers
    // only part of the ramp cannot carry it — `afade` always runs a full 0→1.
    // So a faded remapped clip is mixed back into one stream first, at its
    // timeline offsets, and faded there. `normalize=0` keeps the level: the
    // stretches abut rather than overlap, so nothing is summed.
    // Clip effects likewise run on the whole clip, after its fades.
    const effectSteps = clipEffectChainSteps(clip);
    if (
      segmentLabels.length > 0 &&
      (hasClipFade(clip) || effectSteps.length > 0)
    ) {
      const faded = `a${i}_fade`;
      const clipSteps = [...clipFadeSteps(clip, clip.startMs), ...effectSteps];
      const steps =
        segmentLabels.length > 1
          ? [
              `amix=inputs=${segmentLabels.length}:duration=longest:normalize=0`,
              ...clipSteps
            ]
          : clipSteps;
      filters.push(`${segmentLabels.join("")}${steps.join(",")}[${faded}]`);
      labelsOf(clip).push(`[${faded}]`);
      continue;
    }
    labelsOf(clip).push(...segmentLabels);
  }
  const byTrack = trackById(tracks);
  let trackSlot = 0;
  for (const [trackId, streams] of trackLabels) {
    const steps = trackEffectSteps(byTrack.get(trackId), trackSlot++);
    if (steps.length === 0) {
      labels.push(...streams);
      continue;
    }
    const label = `t${filters.length}`;
    const head =
      streams.length > 1
        ? [`amix=inputs=${streams.length}:duration=longest:normalize=0`]
        : [];
    filters.push(`${streams.join("")}${[...head, ...steps].join(",")}[${label}]`);
    labels.push(`[${label}]`);
  }
  if (labels.length === 0) return null;

  const sources = baseHasAudio ? [`[0:a]`, ...labels] : labels;
  const mixSteps = [
    ...(sources.length === 1
      ? []
      : [`amix=inputs=${sources.length}:duration=longest:normalize=0`]),
    ...masterSteps(master),
    "apad"
  ];
  const mix = `${sources.join("")}${mixSteps.join(",")}[aout]`;
  return { inputs, graph: [...filters, mix].join(";") };
}

async function mixAudioInto(opts: {
  basePath: string;
  clips: TimelineClip[];
  /** The sequence's tracks, whose effect chains run over their clips' sum. */
  tracks: TimelineTrack[];
  /** The master channel, run over the whole mix. */
  master?: TimelineMasterChannel;
  baseHasAudio: boolean;
  assets: { path(assetId: string): Promise<string | null> };
  midi: MidiFiles;
  workDir: string;
  extension: string;
  audioCodec: string;
  audioSampleRate?: number;
}): Promise<string> {
  const {
    basePath,
    clips,
    tracks,
    master,
    baseHasAudio,
    assets,
    midi,
    workDir,
    extension,
    audioCodec,
    audioSampleRate = 48000
  } = opts;
  const built = await buildAudioMixGraph({
    basePath,
    baseHasAudio,
    clips,
    tracks,
    master,
    assets,
    midi
  });
  if (!built) return basePath;

  const outPath = path.join(workDir, `mixed.${extension}`);
  const mixed = await openFilterComplex({
    inputs: built.inputs,
    graph: built.graph,
    output: "aout",
    outputKind: "audio"
  });
  try {
    // The picture is copied; the mix is encoded beside it at `audioSampleRate` stereo.
    // `apad` runs the mix past the picture, and the mux stops it at the
    // picture's end, so the render is exactly as long as the video.
    await muxAudioWithVideoCopy({
      videoPath: basePath,
      audio: mixed.frames(),
      outPath,
      codec: audioCodec,
      sampleRate: audioSampleRate
    });
  } finally {
    await mixed.close();
  }
  return outPath;
}

/** Mix audible timeline clips into an audio-only file (e.g. WAV PCM 16/24/32f). */
async function renderAudioOnly(opts: {
  clips: TimelineClip[];
  tracks: TimelineTrack[];
  master?: TimelineMasterChannel;
  assets: { path(assetId: string): Promise<string | null> };
  midi: MidiFiles;
  workDir: string;
  extension: string;
  audioCodec: string;
  audioSampleRate: number;
  durationSec: number;
  signal?: AbortSignal;
}): Promise<string> {
  const built = await buildAudioMixGraph({
    baseHasAudio: false,
    clips: opts.clips,
    tracks: opts.tracks,
    master: opts.master,
    assets: opts.assets,
    midi: opts.midi
  });
  if (!built) {
    throw new Error("Timeline has no readable audio streams to export.");
  }
  const outPath = path.join(opts.workDir, `rendered.${opts.extension}`);
  const mixed = await openFilterComplex({
    inputs: built.inputs,
    graph: built.graph,
    output: "aout",
    outputKind: "audio",
    signal: opts.signal
  });
  try {
    await encodeAudioToFile({
      audio: mixed.frames(),
      outPath,
      codec: opts.audioCodec,
      sampleRate: opts.audioSampleRate,
      durationSec: opts.durationSec,
      signal: opts.signal
    });
  } finally {
    await mixed.close();
  }
  return outPath;
}

/** Add the sequence's audible tracks and embedded video audio to a composited video. */
export async function mixCompositedTimelineAudio(opts: {
  sequence: TimelineSequence;
  basePath: string;
  workDir: string;
  output: ResolvedTimelineOutput;
  resolveAssetPath: (assetId: string) => Promise<string | null>;
}): Promise<string> {
  const { sequence, basePath, workDir, output, resolveAssetPath } = opts;
  if (output.format === "png_sequence") return basePath;
  const clips = [...embeddedAudioClips(sequence), ...mixableAudioClips(sequence)];
  if (clips.length === 0) return basePath;
  const effectiveTracks = tracksWithPatternAutomation(
    sequence.tracks,
    sequence.clips,
    sequence
  );
  return mixAudioInto({
    basePath,
    clips,
    tracks: effectiveTracks,
    master: sequence.master,
    baseHasAudio: false,
    assets: { path: resolveAssetPath },
    midi: new MidiFiles(workDir, { ...sequence, tracks: effectiveTracks }, resolveAssetPath),
    workDir,
    extension: output.extension,
    audioCodec: output.audioCodec ?? "aac",
    audioSampleRate: output.audioSampleRate
  });
}

async function readOptionalSetting(
  context: ProcessingContext,
  key: string
): Promise<string | null> {
  try {
    return await context.host.secrets.setting(key);
  } catch (err) {
    if (isHostError(err) && err.code === "not_granted") return null;
    throw err;
  }
}

/**
 * Whether `RenderTimeline` tries headless Chromium first. On unless
 * `NODETOOL_TIMELINE_RENDERER=node` asks for the Node compositor.
 */
async function browserRendererEnabled(
  context: ProcessingContext
): Promise<boolean> {
  const renderer = await readOptionalSetting(
    context,
    "NODETOOL_TIMELINE_RENDERER"
  );
  return renderer?.trim().toLowerCase() !== "node";
}

async function createScratchRunDir(
  scratch: Workspace,
  prefix: string
): Promise<{
  runDir: string;
  workDir: string;
  cleanup: () => Promise<void>;
}> {
  const runDir = `${prefix}${createTimeOrderedUuid()}`;
  await scratch.mkdir(runDir);
  const root = await scratch.scratchDir();
  const workDir = path.join(root, runDir);
  if (!scratch.localDir) {
    await createLocalWorkspace(root).mkdir(runDir);
  }
  return {
    runDir,
    workDir,
    cleanup: async () => {
      await scratch.deleteAll(runDir).catch(() => undefined);
      if (!scratch.localDir) {
        await createLocalWorkspace(root).deleteAll(runDir).catch(() => undefined);
      }
    }
  };
}

/** Shortest gap between two `node_progress` posts — four a second. */
const PROGRESS_INTERVAL_MS = 250;

/**
 * The PNG-sequence archive on the `frames` handle. `DocumentRef` in the
 * protocol declares only `uri` and `asset_id`; the document nodes' own refs
 * carry `data` and `metadata` as well, and that is how a node hands fresh bytes
 * to the next node.
 */
type TimelineFramesRef = DocumentRef & {
  data?: string | null;
  metadata?: Record<string, unknown> | null;
};
/** Smallest draft render. Below this a frame says nothing about the cut. */
const MIN_PREVIEW_SCALE = 0.1;

/**
 * The fraction of the sequence size this render runs at.
 *
 * Unset, non-finite, and anything at or above 1 mean full size; anything
 * smaller is clamped up to {@link MIN_PREVIEW_SCALE} rather than refused, so a
 * draft is never rendered at a size nobody could read.
 */
function previewScaleOf(value: unknown): number {
  const scale = Number(value);
  if (!Number.isFinite(scale) || scale >= 1) return 1;
  return Math.max(MIN_PREVIEW_SCALE, scale);
}

/** A scaled edge, rounded to an even number — h.264 encodes nothing else. */
function evenScaled(edge: number, scale: number): number {
  if (scale >= 1) return edge;
  return Math.max(2, Math.round((edge * scale) / 2) * 2);
}

/** Output handles RenderTimelineNode.process() emits. */
type RenderTimelineNodeOutputs = {
  output: VideoRef;
  frames: TimelineFramesRef;
  audio: AudioRef;
};

/** An unset ref on the handle this render did not fill. */
function emptyVideoRef(): VideoRef {
  return { type: "video", uri: "", data: null, asset_id: null };
}

function emptyFramesRef(): TimelineFramesRef {
  return { type: "document", uri: "", asset_id: null, data: null };
}

function emptyAudioRef(): AudioRef {
  return { type: "audio", uri: "", asset_id: null, data: null };
}

/**
 * Store a finished render in the host's asset store and describe it by id.
 *
 * A minute of 1080p is tens of megabytes; base64 of that sits at V8's string
 * cap, so encoding the artifact into the ref fails after the whole render has
 * already been paid for. With an asset store the bytes go there and the ref
 * carries `asset_id` plus an `asset://` uri and no inline `data`. A host
 * without one (the CLI, a unit test) keeps the inline encoding, which is the
 * only way those callers see the result at all.
 */
async function storeRenderArtifact(args: {
  context: ProcessingContext;
  scratch: Workspace;
  runDir: string;
  workDir: string;
  filePath: string;
  name: string;
  contentType: string;
}): Promise<{ asset_id: string | null; uri: string; data: string | null }> {
  const relPath = path
    .relative(args.workDir, args.filePath)
    .split(path.sep)
    .join("/");
  const key = `${args.runDir}/${relPath}`;
  await args.scratch.absorb(args.filePath, key);
  const bytes = await args.scratch.read(key);
  if (!bytes) {
    throw new Error(`Rendered output file not found: ${args.filePath}`);
  }
  const toBase64 = (): string =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
      "base64"
    );
  if (typeof args.context.createAsset !== "function") {
    return { asset_id: null, uri: "", data: toBase64() };
  }
  const created = (await args.context.createAsset({
    name: args.name,
    contentType: args.contentType,
    content: new Uint8Array(bytes)
  })) as { id?: unknown } | null;
  const assetId =
    created && typeof created.id === "string" && created.id.length > 0
      ? created.id
      : null;
  if (!assetId) {
    return { asset_id: null, uri: "", data: toBase64() };
  }
  return { asset_id: assetId, uri: `asset://${assetId}`, data: null };
}

export class RenderTimelineNode extends BaseNode {
  static readonly nodeType = "nodetool.timeline.RenderTimeline";
  static readonly title = "Render Timeline";
  static readonly description =
    "Render a timeline sequence to a video, composited exactly as the timeline editor previews it (tracks, transforms, transitions, effects, captions and text), with audio mixed in at each clip's offset. Writes MP4, WebM, MOV or a zipped PNG sequence, with an optional transparent background.\n    timeline, render, video, export, cut, alpha\n\n    Use cases:\n    - Turn an edit assembled in the timeline editor into a shareable video\n    - Export a title or lower third over transparency to composite elsewhere\n    - Feed a rough cut into captioning, review, or upload nodes\n    - Automate exports of timelines built by other workflow nodes";
  static readonly metadataOutputTypes = {
    output: "video",
    frames: "document",
    audio: "audio"
  };
  static readonly inlineFields = ["timeline"];
  static readonly inputFields = [];

  @prop({
    type: "timeline",
    default: { type: "timeline", id: null, data: null },
    title: "Timeline",
    description: "The timeline sequence to render."
  })
  declare timeline: TimelineRef;

  @prop({
    type: "bool",
    default: true,
    title: "Include audio",
    description: "Mix audio-track clips into the rendered video."
  })
  declare include_audio: boolean;

  @prop({
    type: "enum",
    default: "mp4",
    title: "Format",
    description:
      "Output container. mp4 is H.264, webm is VP9, mov is ProRes, png_sequence is a zip of PNGs with a manifest.json (those three carry alpha), and wav writes uncompressed PCM audio.",
    values: [...TIMELINE_OUTPUT_FORMATS]
  })
  declare format: string;

  @prop({
    type: "bool",
    default: false,
    title: "Transparent background",
    description:
      "Composite over a transparent ground and keep the alpha channel. Needs a format that carries alpha: " +
      `${ALPHA_OUTPUT_FORMATS.join(", ")}.`
  })
  declare alpha: boolean;

  @prop({
    type: "str",
    default: "",
    title: "Video codec",
    description:
      "Override the container's default video encoder (mp4 only — webm pins VP9 and mov pins ProRes, the codecs that carry their alpha). Empty uses the default."
  })
  declare video_codec: string;

  @prop({
    type: "int",
    default: 1,
    title: "Motion blur samples",
    description:
      "Average this many sub-frame instants into every frame, so fast motion " +
      "smears instead of strobing. 1 is off. Each extra sample costs another " +
      "full render pass.",
    min: 1,
    max: MAX_MOTION_BLUR_SAMPLES
  })
  declare motion_blur_samples: number;

  @prop({
    type: "float",
    default: DEFAULT_SHUTTER_ANGLE,
    title: "Shutter angle",
    description:
      "How far the shutter opens, in degrees of one frame. 180 is the film " +
      "convention (open for half the frame); 360 smears across the whole " +
      "frame. Ignored unless motion blur samples is above 1.",
    min: 0,
    max: 360
  })
  declare shutter_angle: number;

  @prop({
    type: "int",
    default: 0,
    title: "Bitrate",
    description:
      "Target video bitrate in bits per second. 0 leaves the rate to the encoder.",
    min: 0
  })
  declare bitrate: number;

  @prop({
    type: "float",
    default: 1,
    title: "Preview scale",
    description:
      "Render at this fraction of the sequence size. 0.5 is a quarter of the pixels and roughly a quarter of the time — a draft to look at before spending on the full render. 1 is full size."
  })
  declare preview_scale: number;

  @prop({
    type: "int",
    default: 48000,
    title: "Audio sample rate",
    description:
      "Output audio sample rate in Hz. wav accepts 44100, 48000, 88200, 96000, or 192000; mp4 and mov accept 44100, 48000, 88200, or 96000; webm accepts 48000 only; ignored for png_sequence."
  })
  declare audio_sample_rate: number;

  @prop({
    type: "int",
    default: DEFAULT_WAV_BIT_DEPTH,
    title: "Audio bit depth",
    description:
      "PCM bit depth for WAV exports: 16, 24, or 32 (32-bit IEEE 754 float). Ignored for video and PNG sequence formats."
  })
  declare audio_bit_depth: number;

  async process(
    context?: ProcessingContext
  ): Promise<RenderTimelineNodeOutputs> {
    const seq = await loadTimelineSequence(this.timeline, context);
    assertTimelineColorSpaceSupported(seq);
    const ctx = context as ProcessingContext;
    const scale = previewScaleOf(this.preview_scale);
    const width = evenScaled(seq.width > 0 ? seq.width : 1920, scale);
    const height = evenScaled(seq.height > 0 ? seq.height : 1080, scale);
    const fps = seq.fps > 0 ? seq.fps : 30;

    const includeAudio = this.include_audio !== false;
    const audioClips = includeAudio ? mixableAudioClips(seq) : [];
    const durationMs = totalDurationMs(seq);

    // Resolved before anything is decoded: an impossible format/alpha/rate/bit-depth
    // combination, or a libav build with no encoder for it, must fail immediately.
    const output = resolveTimelineOutput({
      format: this.format,
      alpha: this.alpha === true,
      videoCodec: this.video_codec,
      bitrate: this.bitrate,
      motionBlurSamples: this.motion_blur_samples,
      shutterAngle: this.shutter_angle,
      audioSampleRate: this.audio_sample_rate,
      audioBitDepth: this.audio_bit_depth
    });
    if (output.format === "wav" && !includeAudio) {
      throw new Error("WAV export requires include_audio to be enabled.");
    }
    if (output.format !== "wav" && !hasRenderableVisual(seq) && audioClips.length === 0) {
      throw new Error(
        `Timeline "${seq.name}" has no renderable clips with media — generate or import clip media first`
      );
    }
    if (durationMs <= 0) {
      throw new Error(`Timeline "${seq.name}" has zero duration`);
    }
    await this.assertEncoderAvailable(output);

    const scratch = ctx.host.io.files("scratch");
    const { runDir, workDir, cleanup } = await createScratchRunDir(
      scratch,
      "nodetool-timeline-"
    );
    try {
      const assets = new AssetFiles(scratch, ctx, runDir);
      const effectiveTracks = tracksWithPatternAutomation(seq.tracks, seq.clips, seq);
      const midi = new MidiFiles(
        scratch,
        { ...seq, tracks: effectiveTracks },
        (id) => assets.path(id),
        ctx.signal,
        runDir
      );

      if (output.format === "wav") {
        const audioToMix = [...embeddedAudioClips(seq), ...audioClips];
        if (audioToMix.length === 0) {
          throw new Error(
            `Timeline "${seq.name}" has no audible clips to export as WAV.`
          );
        }
        const wavPath = await renderAudioOnly({
          clips: audioToMix,
          tracks: effectiveTracks,
          master: seq.master,
          assets,
          midi,
          workDir,
          extension: output.extension,
          audioCodec: output.audioCodec ?? "pcm_s16le",
          audioSampleRate: output.audioSampleRate,
          durationSec: durationMs / 1000,
          signal: ctx.signal
        });
        const duration = (await probeDurationSec(wavPath)) ?? durationMs / 1000;
        const stored = await storeRenderArtifact({
          context: ctx,
          scratch,
          runDir,
          workDir,
          filePath: wavPath,
          name: `${seq.name || "timeline"}.${output.extension}`,
          contentType: output.mimeType
        });
        return {
          output: emptyVideoRef(),
          frames: emptyFramesRef(),
          audio: {
            type: "audio",
            asset_id: stored.asset_id,
            uri: stored.uri,
            data: stored.data,
            duration: duration > 0 ? duration : null,
            metadata: {
              render_mode: "audio",
              format: output.format,
              audio_bit_depth: output.audioBitDepth,
              audio_sample_rate: output.audioSampleRate,
              audio_codec: output.audioCodec,
              content_type: output.mimeType
            }
          }
        };
      }
      let basePath: string;
      let baseHasAudio: boolean;
      let audioToMix: TimelineClip[];
      let renderMode: "browser" | "composited" | "rough_cut";

      const browserPath = path.join(workDir, `rendered.${output.extension}`);
      const missingBrowserAssets = new Set<string>();
      const resolveFinalAssetPath = async (assetId: string): Promise<string | null> => {
        // Managed preview sidecars may be supplied as URIs as well as asset IDs.
        const proxy = /(?:^|[/\\])[a-f0-9]{32}_proxy(?:\.(?:mp4|webm|json))?(?:[?#].*)?$/;
        if (proxy.test(assetId)) {
          return null;
        }
        const file = await assets.path(assetId);
        return file && !proxy.test(file) ? file : null;
      };
      const renderedInBrowser = (await browserRendererEnabled(ctx))
        ? await this.renderInBrowser(ctx, {
            sequence: seq,
            width,
            height,
            fps,
            durationMs,
            output,
            bitrate: Math.max(0, Number(this.bitrate) || 0),
            resolveAssetPath: async (assetId) => {
              const file = await resolveFinalAssetPath(assetId);
              if (!file) {
                missingBrowserAssets.add(assetId);
              }
              return file;
            },
            outPath: browserPath,
            workDir,
            chromePath: await readOptionalSetting(ctx, "CHROME_PATH")
          })
        : false;
      if (renderedInBrowser) {
        if (missingBrowserAssets.size > 0) {
          throw new Error(
            `Timeline export is incomplete: media asset ${[...missingBrowserAssets].map((id) => `"${id}"`).join(", ")} has no readable original. Restore the original media and export again.`
          );
        }
        basePath = browserPath;
        renderMode = "browser";
        // The browser writes picture only: every audible clip is mixed in
        // below, exactly as for a Node composite.
        baseHasAudio = false;
        audioToMix = includeAudio
          ? [...embeddedAudioClips(seq), ...audioClips]
          : [];
      } else try {
        basePath = path.join(workDir, `composited.${output.extension}`);
        const result = await renderTimelineComposited({
          sequence: seq,
          width,
          height,
          fps,
          durationMs,
          resolveAssetPath: resolveFinalAssetPath,
          outPath: basePath,
          output,
          onProgress: this.progressReporter(ctx),
          signal: ctx.signal
        });
        const { skippedClips, fontsUnavailable } = result;
        if (result.complete === false) {
          throw new Error(`Timeline export is incomplete: ${result.diagnostics.map((item) => `${item.clipId} (${item.startMs}–${item.endMs}ms): ${item.detail}`).join("; ")}`);
        }
        for (const name of skippedClips) {
          this.log(
            ctx,
            `Clip "${name}" was skipped — its media could not be decoded`,
            "warning"
          );
        }
        for (const family of fontsUnavailable) {
          this.log(
            ctx,
            `Font "${family}" could not be resolved from Google Fonts — drawn in the fallback face`,
            "warning"
          );
        }
        this.log(
          ctx,
          `Rendered ${result.totalFrames} frames with the Node/Dawn WebGPU compositor (${result.adapter ?? "unknown adapter"}).`,
          "info"
        );
        renderMode = "composited";
        // A composite carries no sound: every audible clip is mixed in below,
        // including the audio muxed into video clips.
        baseHasAudio = false;
        audioToMix = includeAudio
          ? [...embeddedAudioClips(seq), ...audioClips]
          : [];
      } catch (error) {
        if (!(error instanceof CompositorUnavailableError)) throw error;
        // The rough cut is H.264 in MP4 over opaque black — it concatenates
        // normalized segments and never touches the compositor. Handing that
        // back for an alpha or non-MP4 request would answer a different
        // question than the one asked, so the request fails instead.
        if (output.format !== "mp4" || output.alpha) {
          throw new Error(
            `${error.message} The "${output.format}" format` +
              `${output.alpha ? " with transparency" : ""} needs the ` +
              "compositor; the rough-cut fallback only writes opaque MP4."
          );
        }
        this.log(
          ctx,
          `${error.message} Falling back to a rough cut — clip transforms, ` +
            "effects, transitions, captions and overlay tracks are not applied.",
          "warning"
        );
        basePath = await renderRoughCut({
          seq,
          clips: renderableVideoClips(seq),
          audioClips,
          assets,
          workDir,
          width,
          height,
          fps,
          audioSampleRate: output.audioSampleRate
        });
        renderMode = "rough_cut";
        baseHasAudio = true;
        audioToMix = audioClips;
      }

      // A PNG sequence is a zip of stills: there is no stream to mux a
      // soundtrack onto, so the audio clips are reported rather than dropped
      // silently.
      if (output.format === "png_sequence") {
        if (audioToMix.length > 0) {
          this.log(
            ctx,
            "A PNG sequence carries no audio; the timeline's audio clips were not mixed in.",
            "warning"
          );
        }
        const stored = await storeRenderArtifact({
          context: ctx,
          scratch,
          runDir,
          workDir,
          filePath: basePath,
          name: `${seq.name || "timeline"}-frames.zip`,
          contentType: output.mimeType
        });
        return {
          output: emptyVideoRef(),
          frames: {
            type: "document",
            uri: stored.uri,
            asset_id: stored.asset_id,
            data: stored.data,
            metadata: {
              render_mode: renderMode,
              format: output.format,
              alpha: output.alpha,
              content_type: output.mimeType
            }
          },
          audio: emptyAudioRef()
        };
      }

      const outPath =
        audioToMix.length > 0
          ? await mixAudioInto({
              basePath,
              clips: audioToMix,
              tracks: effectiveTracks,
              master: seq.master,
              baseHasAudio,
              assets,
              midi,
              workDir,
              extension: output.extension,
              audioCodec: output.audioCodec ?? "aac",
              audioSampleRate: output.audioSampleRate
            })
          : basePath;

      const duration = (await probeDurationSec(outPath)) ?? 0;
      const stored = await storeRenderArtifact({
        context: ctx,
        scratch,
        runDir,
        workDir,
        filePath: outPath,
        name: `${seq.name || "timeline"}.${output.extension}`,
        contentType: output.mimeType
      });
      return {
        output: {
          type: "video",
          asset_id: stored.asset_id,
          uri: stored.uri,
          data: stored.data,
          format: output.extension,
          duration: duration > 0 ? duration : null,
          // Which of the two paths produced these bytes. The docker smoke test
          // asserts "composited": it is what proves the image renders the
          // picture the editor previews rather than a concatenation.
          metadata: {
            render_mode: renderMode,
            format: output.format,
            alpha: output.alpha
          }
        },
        frames: emptyFramesRef(),
        audio: emptyAudioRef()
      };
    } finally {
      await cleanup();
    }
  }

  /**
   * Refuse a format the bundled libav cannot encode, by name.
   *
   * ProRes and VP9 are optional at libav build time, and an MP4 may name any
   * codec. Without this the render composites every frame first and then
   * fails to open the encoder, which says nothing about what to pick instead.
   */
  private async assertEncoderAvailable(
    output: ResolvedTimelineOutput
  ): Promise<void> {
    const encoder = output.requiredEncoder;
    if (!encoder) return;
    if (await libavHasEncoder(encoder)) return;
    throw new MissingEncoderError(encoder, output.format);
  }

  /**
   * Render in headless Chromium. False when no browser could be launched,
   * after a warning that the Node compositor renders instead.
   */
  private async renderInBrowser(
    ctx: ProcessingContext,
    options: Omit<Parameters<typeof renderTimelineInBrowser>[0], "onProgress" | "signal">
  ): Promise<boolean> {
    try {
      const result = await renderTimelineInBrowser({
        ...options,
        onProgress: this.progressReporter(ctx),
        signal: ctx.signal
      });
      const compositor =
        result.backend === "webgpu"
          ? `the WebGPU compositor (${result.adapter ?? "unknown adapter"})`
          : result.webgpuUnusable
            ? `the Canvas 2D compositor (WebGPU could not be read back: ${result.webgpuUnusable})`
            : "the Canvas 2D compositor (no WebGPU adapter)";
      const encoding =
        result.encoding.kind === "png"
          ? "PNG frames"
          : `${result.encoding.codec} in ${result.encoding.container}`;
      this.log(
        ctx,
        `Rendered ${result.frames} frames in headless Chromium (${result.browser}) ` +
          `with ${compositor}, encoded as ${encoding}` +
          `${result.transcoded ? " and transcoded" : ""}.`,
        "info"
      );
      for (const family of result.fontsUnavailable) {
        this.log(
          ctx,
          `Font "${family}" could not be resolved from Google Fonts — drawn in the fallback face`,
          "warning"
        );
      }
      if (result.convertedSources > 0) {
        this.log(
          ctx,
          `This browser cannot decode ${result.convertedSources} of the clips, so they were ` +
            "converted to VP9 before rendering. Google Chrome decodes them directly.",
          "warning"
        );
      }
      if (result.degradedBakes > 0) {
        this.log(
          ctx,
          `${result.degradedBakes} baked 3D clip(s) could not be decoded and were drawn from the live 3D layer instead.`,
          "warning"
        );
      }
      return true;
    } catch (error) {
      if (!(error instanceof BrowserRenderUnavailableError)) throw error;
      this.log(
        ctx,
        `${error.message} Rendering with the Node compositor instead, which can ` +
          "differ from the editor preview and decodes variable-frame-rate clips more slowly.",
        "warning"
      );
      return false;
    }
  }

  /** Post on the node's log channel, where the run has one. */
  private log(
    context: ProcessingContext,
    content: string,
    severity: "info" | "warning" | "error"
  ): void {
    if (!this.__node_id) return;
    context.postMessage({
      type: "log_update",
      node_id: this.__node_id,
      node_name: RenderTimelineNode.title,
      content,
      severity,
      workflow_id: context.workflowId
    });
  }

  /**
   * A `node_progress` reporter for the frame loop, rate-limited to four posts a
   * second. A minute of 1080p is thousands of frames and every post crosses the
   * websocket; the final frame always posts, so the bar reaches its end.
   */
  private progressReporter(
    context: ProcessingContext
  ): (frame: number, totalFrames: number) => void {
    const nodeId = this.__node_id;
    let lastPostMs = 0;
    return (frame, totalFrames) => {
      if (!nodeId) return;
      const now = Date.now();
      if (frame < totalFrames && now - lastPostMs < PROGRESS_INTERVAL_MS) {
        return;
      }
      lastPostMs = now;
      context.postMessage({
        type: "node_progress",
        node_id: nodeId,
        progress: frame,
        total: totalFrames,
        workflow_id: context.workflowId
      });
    };
  }
}

/** Output handles TimelineTranscriptNode.process() emits. */
type TimelineTranscriptNodeOutputs = {
  text: string;
  lines: string[];
};

export class TimelineTranscriptNode extends BaseNode {
  static readonly nodeType = "nodetool.timeline.Transcript";
  static readonly title = "Timeline Transcript";
  static readonly description =
    "Extract the transcript of a timeline sequence as text.\n    timeline, transcript, text, script, voiceover\n\n    Use cases:\n    - Summarize or rewrite an edit's narration with an LLM\n    - Generate titles, descriptions, or chapters from the spoken script\n    - Translate a voiceover script before re-recording with TTS";
  static readonly metadataOutputTypes = {
    text: "str",
    lines: "list[str]"
  };
  static readonly inlineFields = ["timeline"];
  static readonly inputFields = [];

  @prop({
    type: "timeline",
    default: { type: "timeline", id: null, data: null },
    title: "Timeline",
    description: "The timeline sequence to read the transcript from."
  })
  declare timeline: TimelineRef;

  async process(
    context?: ProcessingContext
  ): Promise<TimelineTranscriptNodeOutputs> {
    const seq = await loadTimelineSequence(this.timeline, context);
    const lines = (seq.transcript ?? []).map((line) => line.text);
    return { text: lines.join("\n"), lines };
  }
}

/** Content types AddClips falls back to when the bytes say nothing. */
const CLIP_CONTENT_TYPE_FALLBACK: Record<string, string> = {
  image: "image/png",
  audio: "audio/wav",
  video: "video/mp4"
};

const CLIP_CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  flac: "audio/x-flac",
  m4a: "audio/x-m4a",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime"
};

const startsWithBytes = (bytes: Uint8Array, ascii: string, at = 0): boolean => {
  if (bytes.length < at + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[at + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
};

/** The content type the bytes themselves declare, or null when unrecognized. */
function sniffContentType(
  mediaType: string,
  bytes: Uint8Array
): string | null {
  if (startsWithBytes(bytes, "RIFF") && startsWithBytes(bytes, "WAVE", 8)) {
    return "audio/wav";
  }
  if (startsWithBytes(bytes, "RIFF") && startsWithBytes(bytes, "WEBP", 8)) {
    return "image/webp";
  }
  if (startsWithBytes(bytes, "ID3")) return "audio/mpeg";
  // MPEG audio frame sync: 11 set bits. Two bytes is weak evidence, so trust
  // it only where the clip is already known to be audio.
  if (
    mediaType === "audio" &&
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0
  ) {
    return "audio/mpeg";
  }
  if (startsWithBytes(bytes, "OggS")) return "audio/ogg";
  if (startsWithBytes(bytes, "fLaC")) return "audio/x-flac";
  if (startsWithBytes(bytes, "\x89PNG")) return "image/png";
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "image/jpeg";
  }
  if (startsWithBytes(bytes, "GIF8")) return "image/gif";
  // Matroska/WebM EBML header.
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return "video/webm";
  }
  if (startsWithBytes(bytes, "ftyp", 4)) {
    if (startsWithBytes(bytes, "qt", 8)) return "video/quicktime";
    if (startsWithBytes(bytes, "M4A", 8)) return "audio/x-m4a";
    return "video/mp4";
  }
  return null;
}

/**
 * The content type to store a clip's bytes under.
 *
 * The stored asset's file extension and the `Content-Type` the browser is
 * served both come from this, so guessing by media kind alone mislabels
 * anything that is not the kind's default container: a WAV voiceover saved as
 * `audio/mpeg` reaches the player as a `.mp3` it cannot decode. Read the bytes
 * first, then the source URI's extension, and only then fall back to the kind.
 */
export function clipContentType(
  mediaType: string,
  bytes: Uint8Array,
  uri: string | undefined
): string {
  const sniffed = sniffContentType(mediaType, bytes);
  if (sniffed) return sniffed;
  const extension = (uri ?? "").toLowerCase().split(/[?#]/)[0]!.split(".").pop();
  const byExtension = extension
    ? CLIP_CONTENT_TYPE_BY_EXTENSION[extension]
    : undefined;
  if (byExtension) return byExtension;
  return CLIP_CONTENT_TYPE_FALLBACK[mediaType] ?? "application/octet-stream";
}

/** Output handles AddClipsToTimelineNode.process() emits. */
type AddClipsToTimelineNodeOutputs = {
  output: { type: string; id: string };
};

export class AddClipsToTimelineNode extends BaseNode {
  static readonly nodeType = "nodetool.timeline.AddClips";
  static readonly title = "Add Clips To Timeline";
  static readonly description =
    "Append media to a timeline sequence as clips (videos and images on the video track, audio on the audio track). Creates a new timeline when none is given.\n    timeline, clips, append, assemble, storyboard\n\n    Use cases:\n    - Assemble generated shots into an editable rough cut\n    - Turn a storyboard's images into an animatic\n    - Add a generated voiceover or soundtrack under an edit";
  static readonly metadataOutputTypes = {
    output: "timeline"
  };
  static readonly inlineFields = ["name"];
  static readonly inputFields = ["timeline", "clips"];

  @prop({
    type: "timeline",
    default: { type: "timeline", id: null, data: null },
    title: "Timeline",
    description:
      "Timeline to append to. Leave empty to create a new timeline."
  })
  declare timeline: TimelineRef;

  @prop({
    type: "list",
    default: [],
    title: "Clips",
    description: "Media to append: image, video, and audio references."
  })
  declare clips: unknown[];

  @prop({
    type: "str",
    default: "Untitled video",
    title: "Name",
    description: "Name for the timeline when a new one is created."
  })
  declare name: string;

  @prop({
    type: "int",
    default: 3000,
    title: "Image duration (ms)",
    description: "Clip duration for still images, in milliseconds.",
    min: 100,
    max: 600000
  })
  declare image_duration_ms: number;

  async process(
    context?: ProcessingContext
  ): Promise<AddClipsToTimelineNodeOutputs> {
    if (!context) {
      throw new Error("AddClipsToTimeline requires a processing context");
    }
    const items = (Array.isArray(this.clips) ? this.clips : [])
      .filter(
        (item): item is Record<string, unknown> =>
          !!item && typeof item === "object"
      )
      .filter((item) =>
        ["image", "video", "audio"].includes(String(item.type))
      );
    if (items.length === 0) {
      throw new Error("AddClipsToTimeline: no image/video/audio clips given");
    }

    const timelineRef = (this.timeline ?? {}) as TimelineRefLike;
    const seq: TimelineSequence = timelineRef.id
      ? await loadTimelineSequence(timelineRef, context)
      : makeSequence({
          name: String(this.name ?? "Untitled video"),
          projectId: "default"
        });

    const ensureTrack = (type: "video" | "audio"): TimelineTrack => {
      const existing = seq.tracks.find((t) => t.type === type);
      if (existing) return existing;
      const track = makeTrack({
        type,
        name: type === "video" ? "Video" : "Audio",
        index: seq.tracks.length
      });
      seq.tracks.push(track);
      return track;
    };
    const trackEnd = (trackId: string): number =>
      seq.clips
        .filter((c) => c.trackId === trackId)
        .reduce((end, c) => Math.max(end, c.startMs + c.durationMs), 0);

    const runDir = `nodetool-timeline-add-${createTimeOrderedUuid()}`;
    let scratch: Workspace | undefined;
    try {
      const cursor: Record<string, number> = {};
      for (const [i, item] of items.entries()) {
        const mediaType = String(item.type) as "image" | "video" | "audio";
        const bytes = await loadMediaRefBytes(
          item as { uri?: string; data?: unknown; asset_id?: string | null },
          context
        );

        let assetId =
          isNonEmptyString(item.asset_id)
            ? item.asset_id
            : null;
        if (!assetId) {
          if (!bytes) {
            console.warn(
              `AddClipsToTimeline: skipping clip ${i} — media has no resolvable bytes`
            );
            continue;
          }
          const contentType = clipContentType(
            mediaType,
            bytes,
            isString(item.uri) ? item.uri : undefined
          );
          const created = (await context.createAsset({
            name: `clip-${i + 1}`,
            contentType,
            content: bytes
          })) as { id: string };
          assetId = created.id;
        }

        let durationMs = Number(this.image_duration_ms ?? 3000);
        if (mediaType !== "image") {
          if (!bytes) {
            console.warn(
              `AddClipsToTimeline: skipping clip ${i} — cannot probe duration without media bytes`
            );
            continue;
          }
          scratch ??= context.host.io.files("scratch");
          const probeKey = `${runDir}/probe_${i}`;
          await scratch.write(probeKey, bytes);
          const probePath = await scratch.materialize(probeKey);
          const seconds = (await probeDurationSec(probePath)) ?? 0;
          if (seconds <= 0) {
            console.warn(
              `AddClipsToTimeline: skipping clip ${i} — could not determine duration`
            );
            continue;
          }
          durationMs = Math.round(seconds * 1000);
        }

        const track = ensureTrack(mediaType === "audio" ? "audio" : "video");
        const startMs = cursor[track.id] ?? trackEnd(track.id);
        seq.clips.push(
          makeClip({
            trackId: track.id,
            name: `Clip ${seq.clips.length + 1}`,
            startMs,
            durationMs,
            mediaType,
            sourceType: "imported",
            status: "generated",
            currentAssetId: assetId
          })
        );
        cursor[track.id] = startMs + durationMs;
      }
    } finally {
      await scratch?.deleteAll(runDir).catch(() => undefined);
    }

    seq.durationMs = seq.clips.reduce(
      (end, c) => Math.max(end, c.startMs + c.durationMs),
      0
    );

    let saved: { id: string } | null;
    try {
      saved = timelineRef.id
        ? await context.host.db.timelineSequences.update(seq.id, {
            name: seq.name,
            fps: seq.fps,
            width: seq.width,
            height: seq.height,
            durationMs: Math.round(seq.durationMs),
            document: toTimelineDocument(seq)
          })
        : await context.host.db.timelineSequences.create({
            id: seq.id,
            name: seq.name,
            fps: seq.fps,
            width: seq.width,
            height: seq.height,
            document: toTimelineDocument(seq)
          });
    } catch (err) {
      if (
        isHostError(err) &&
        (err.code === "conflict" || err.code === "not_found")
      ) {
        throw new Error("AddClipsToTimeline: failed to save timeline sequence", {
          cause: err
        });
      }
      throw err;
    }
    if (!saved) {
      throw new Error("AddClipsToTimeline: failed to save timeline sequence");
    }
    return { output: { type: "timeline", id: saved.id } };
  }
}

// ── Template derivations (design docs/graph-resources/design.md § 4.4) ──

const timelineRefDefault = {
  type: "timeline",
  id: null,
  data: null
} as const;

/** Output handles FillTimelineTextNode.process() emits. */
type FillTimelineTextNodeOutputs = {
  timeline: { type: string; id: string };
  filled: string[];
  unresolved: string[];
};

export class FillTimelineTextNode extends BaseNode {
  static readonly nodeType = "nodetool.timeline.FillTimelineText";
  static readonly title = "Fill Timeline Text";
  static readonly description =
    "Fill a template cut's {{key}} placeholders — in text clips and in captions — from a value bag, and save the result as a new timeline. The template is never written. A key with no value stays in the frame and is reported.\n    timeline, template, text, fill, batch\n\n    Use cases:\n    - Stamp a per-SKU name and price onto an approved cut\n    - Localize an overlay without re-editing the timeline\n    - Produce one variant per row of a feed";
  static readonly metadataOutputTypes = {
    timeline: "timeline",
    filled: "list[str]",
    unresolved: "list[str]"
  };
  static readonly inlineFields = ["timeline"];
  static readonly inputFields = ["values"];

  @prop({
    type: "timeline",
    default: timelineRefDefault,
    title: "Timeline",
    description: "The template cut to fill."
  })
  declare timeline: TimelineRef;

  @prop({
    type: "dict",
    default: {},
    title: "Values",
    description: "Value per placeholder key, e.g. {name: \"Aero 9\"}."
  })
  declare values: Record<string, unknown>;

  @prop({
    type: "str",
    default: "",
    title: "Name",
    description: "Name for the new timeline. Defaults to the template's name."
  })
  declare name: string;

  async process(
    context?: ProcessingContext
  ): Promise<FillTimelineTextNodeOutputs> {
    if (!context) {
      throw new Error("FillTimelineText requires a processing context");
    }
    const source = await loadTimelineSequence(this.timeline, context);
    const result = fillTimelineText(source, stringValues(this.values));

    // `fillTimelineText` is a text edit, so it leaves identity alone — an
    // editor may run it on the sequence it has open. This node derives a row
    // instead, so it mints the id and the lineage here.
    const derived: TimelineSequence = {
      ...result.sequence,
      templateId: source.id
    };
    const saved = await context.host.db.timelineSequences.create({
      id: createTimeOrderedUuid(),
      name: this.name?.trim() || source.name,
      fps: derived.fps,
      width: derived.width,
      height: derived.height,
      templateId: source.id,
      document: toTimelineDocument(derived)
    });
    if (!saved) {
      throw new Error("FillTimelineText: failed to create the timeline");
    }
    return {
      timeline: { type: "timeline", id: saved.id },
      filled: result.filled,
      unresolved: result.unresolved
    };
  }
}

/** Output handles RetargetTimelineNode.process() emits. */
type RetargetTimelineNodeOutputs = {
  timeline: { type: string; id: string };
  cropped: string[];
};

export class RetargetTimelineNode extends BaseNode {
  static readonly nodeType = "nodetool.timeline.RetargetTimeline";
  static readonly title = "Retarget Timeline";
  static readonly description =
    "Derive a new timeline from an approved cut on another aspect ratio, keeping every trim, placement and edit. Cover scales each shot to fill the new frame and reports the clips it crops; contain letterboxes instead. Text sizes follow the short edge. The source cut is never written.\n    timeline, aspect ratio, resize, reframe, variant\n\n    Use cases:\n    - Turn a 16:9 film into 9:16 and 1:1 cuts\n    - Produce every placement's ratio from one approved edit\n    - See which shots lose their sides before rendering";
  static readonly metadataOutputTypes = {
    timeline: "timeline",
    cropped: "list[str]"
  };
  static readonly inlineFields = ["aspect_ratio", "fit", "name"];
  static readonly inputFields = ["timeline"];

  @prop({
    type: "timeline",
    default: timelineRefDefault,
    title: "Timeline",
    description: "The approved cut to retarget."
  })
  declare timeline: TimelineRef;

  @prop({
    type: "str",
    default: "9:16",
    title: "Aspect Ratio",
    description: "Target ratio, e.g. 9:16, 1:1, 4:5. The short edge is 1080px."
  })
  declare aspect_ratio: string;

  @prop({
    type: "enum",
    default: "cover",
    title: "Fit",
    description:
      "cover fills the new frame and crops; contain fits it and letterboxes.",
    values: ["cover", "contain"]
  })
  declare fit: "cover" | "contain";

  @prop({
    type: "str",
    default: "",
    title: "Name",
    description:
      "Name for the new timeline. Defaults to the source's name plus the ratio."
  })
  declare name: string;

  async process(
    context?: ProcessingContext
  ): Promise<RetargetTimelineNodeOutputs> {
    if (!context) {
      throw new Error("RetargetTimeline requires a processing context");
    }
    const source = await loadTimelineSequence(this.timeline, context);
    const ratio = this.aspect_ratio?.trim() || "9:16";
    const { sequence, croppedClipIds } = retargetSequence(
      source,
      ratio,
      this.fit === "contain" ? "contain" : "cover"
    );

    const createInput: TimelineSequenceCreate = {
      id: sequence.id,
      name: this.name?.trim() || `${source.name} ${ratio}`,
      fps: sequence.fps,
      width: sequence.width,
      height: sequence.height,
      document: toTimelineDocument(sequence)
    };
    if (sequence.templateId) {
      createInput.templateId = sequence.templateId;
    }
    const saved = await context.host.db.timelineSequences.create(createInput);
    if (!saved) {
      throw new Error("RetargetTimeline: failed to create the timeline");
    }
    return {
      timeline: { type: "timeline", id: saved.id },
      cropped: croppedClipIds
    };
  }
}

export const TIMELINE_NODES = tagAsNode([
  RenderTimelineNode,
  TimelineTranscriptNode,
  AddClipsToTimelineNode,
  // Tagged first, so `tagAsNode` leaves them alone: neither derivation loads
  // libav or writes a temp file, and both need the model interfaces.
  ...tagAsServer([FillTimelineTextNode, RetargetTimelineNode])
]);
