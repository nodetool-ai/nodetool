/**
 * The master limiter of an exported mix: a port of native's
 * `MasterLimiter::process` (timeline-player/src/audio/MasterLimiter.cpp), a
 * stereo-linked true-peak look-ahead limiter with a -1 dBTP ceiling, 1.5 ms
 * attack and 60 ms release. The export runs it on the rendered buffer and
 * removes its look-ahead delay, so a mix under the ceiling passes unchanged,
 * as on native.
 *
 * The live preview does not limit: a DynamicsCompressorNode would delay the
 * mix by its 6 ms pre-delay and raise it by its makeup gain.
 */

import type { TimelineMasterChannel } from "@nodetool-ai/timeline";

/** `master.limiter`: on unless the document sets it to false, as native reads it. */
export function masterLimiterOn(
  master: TimelineMasterChannel | undefined
): boolean {
  return master?.limiter !== false;
}

const EFFECTIVE_CEILING_DB = -1.02;
const FIR_TAPS = 32;
const FIR_HALF = FIR_TAPS / 2;
const ATTACK_SEC = 0.0015;
const RELEASE_SEC = 0.06;
const HOLD_PAD_FRAMES = 8;

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 50; ++k) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) {
      break;
    }
  }
  return sum;
}

function oversampleFactorFor(sampleRate: number): number {
  let factor = 1;
  while (sampleRate * factor < 176400 && factor < 16) {
    factor *= 2;
  }
  return factor;
}

/** Polyphase FIR coefficients of the 4x (or more) true-peak detector. */
function firCoefficients(factor: number): Float32Array {
  const length = factor * FIR_TAPS;
  const prototype = new Float64Array(length);
  const centre = length / 2;
  const i0b = besselI0(8);
  for (let m = 0; m < length; ++m) {
    const t = (m - centre) / factor;
    const r = (m - centre) / (centre + 1);
    const sinc =
      Math.abs(t) < 1e-12 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    prototype[m] =
      (sinc * besselI0(8 * Math.sqrt(Math.max(0, 1 - r * r)))) / i0b;
  }
  const coeffs = new Float32Array(length);
  for (let p = 0; p < factor; ++p) {
    let sum = 0;
    for (let j = 0; j < FIR_TAPS; ++j) {
      sum += prototype[p + factor * j];
    }
    for (let j = 0; j < FIR_TAPS; ++j) {
      coeffs[p * FIR_TAPS + j] = prototype[p + factor * j] / sum;
    }
  }
  return coeffs;
}

/**
 * Limits two channels in place and returns them aligned with the input: the
 * look-ahead delay is fed with silence at the end and dropped at the start.
 */
export function limitStereo(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): void {
  const rate =
    Number.isFinite(sampleRate) && sampleRate >= 1000 ? sampleRate : 48000;
  const ceiling = Math.pow(10, EFFECTIVE_CEILING_DB / 20);
  const factor = oversampleFactorFor(rate);
  const firDelay = factor > 1 ? FIR_HALF : 0;
  const attackFrames = Math.max(1, Math.round(rate * ATTACK_SEC));
  const windowLen = attackFrames + HOLD_PAD_FRAMES;
  const audioDelay = firDelay + attackFrames;
  const releaseCoeff = Math.exp(-1 / (RELEASE_SEC * rate));
  const coeffs = firCoefficients(factor);

  // Per channel FIR history, doubled so a window is always contiguous.
  const histories = [
    new Float32Array(2 * FIR_TAPS),
    new Float32Array(2 * FIR_TAPS)
  ];
  const positions = [0, 0];
  const detect = (channel: number, x: number): number => {
    if (factor === 1) {
      return Math.abs(x);
    }
    const history = histories[channel];
    const position =
      positions[channel] === 0 ? FIR_TAPS - 1 : positions[channel] - 1;
    positions[channel] = position;
    history[position] = x;
    history[position + FIR_TAPS] = x;
    let peak = Math.abs(history[position + FIR_HALF]);
    for (let p = 0; p < factor; ++p) {
      let value = 0;
      for (let j = 0; j < FIR_TAPS; ++j) {
        value += coeffs[p * FIR_TAPS + j] * history[position + j];
      }
      peak = Math.max(peak, Math.abs(value));
    }
    return peak;
  };

  // Sliding window maximum of the true peak (monotonic deque).
  const dequeIdx: number[] = [];
  const dequeVal: number[] = [];
  let dequeHead = 0;
  let envGain = 1;
  const boxcar = new Float64Array(attackFrames).fill(1);
  let boxcarPos = 0;
  let boxcarSum = attackFrames;
  let boxcarNonUnity = 0;

  const advance = (index: number, inL: number, inR: number): number => {
    const tp = Math.max(detect(0, inL), detect(1, inR));
    while (
      dequeHead < dequeIdx.length &&
      index - dequeIdx[dequeHead] >= windowLen
    ) {
      ++dequeHead;
    }
    while (dequeIdx.length > dequeHead && dequeVal[dequeVal.length - 1] <= tp) {
      dequeIdx.pop();
      dequeVal.pop();
    }
    dequeIdx.push(index);
    dequeVal.push(tp);
    if (dequeHead > 4096) {
      dequeIdx.splice(0, dequeHead);
      dequeVal.splice(0, dequeHead);
      dequeHead = 0;
    }
    const windowPeak = dequeHead < dequeVal.length ? dequeVal[dequeHead] : 0;
    const rawGain = windowPeak > ceiling ? ceiling / windowPeak : 1;
    if (rawGain < envGain) {
      envGain = rawGain;
    } else {
      envGain = rawGain + releaseCoeff * (envGain - rawGain);
      if (rawGain === 1 && 1 - envGain < 1e-7) {
        envGain = 1;
      }
    }
    const outgoing = boxcar[boxcarPos];
    if (outgoing !== 1) {
      --boxcarNonUnity;
    }
    boxcar[boxcarPos] = envGain;
    if (envGain !== 1) {
      ++boxcarNonUnity;
    }
    boxcarPos = boxcarPos + 1 === attackFrames ? 0 : boxcarPos + 1;
    boxcarSum += envGain - outgoing;
    if (boxcarNonUnity === 0) {
      boxcarSum = attackFrames;
      return 1;
    }
    return Math.min(1, Math.max(0, boxcarSum / attackFrames));
  };

  const frames = left.length;
  const delayL = new Float32Array(audioDelay + 1);
  const delayR = new Float32Array(audioDelay + 1);
  let delayPos = 0;
  for (let index = 0; index < frames + audioDelay; ++index) {
    const raw = index < frames ? [left[index], right[index]] : [0, 0];
    const inL = Number.isFinite(raw[0]) ? raw[0] : 0;
    const inR = Number.isFinite(raw[1]) ? raw[1] : 0;
    const gain = advance(index, inL, inR);
    delayL[delayPos] = inL;
    delayR[delayPos] = inR;
    // The frame `audioDelay` behind the one just written.
    const read = (delayPos + 1) % (audioDelay + 1);
    const out = index - audioDelay;
    if (out >= 0) {
      left[out] = delayL[read] * gain;
      right[out] = delayR[read] * gain;
    }
    delayPos = read;
  }
}

/** Limits a rendered mix in place: mono or the first two channels. */
export function limitAudioBuffer(buffer: AudioBuffer): AudioBuffer {
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  if (right === left) {
    const copy = Float32Array.from(left);
    limitStereo(left, copy, buffer.sampleRate);
  } else {
    limitStereo(left, right, buffer.sampleRate);
  }
  return buffer;
}
