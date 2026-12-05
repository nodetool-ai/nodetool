/**
 * Synthesizes the Vibe Race soundtrack: a relaxed groove at the cut's BPM on
 * the same bar grid as the picture. Soft drums, a round bass, a plucked arp
 * and pads, with no risers or impacts. Deterministic, no samples, no provider
 * calls.
 *
 *   npx tsx scripts/vibe-track.ts   → public/vibe/track.wav
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BPM, FPS, MUSIC_OFFSET_S, SECTION } from "../src/vibe/theme";

const SR = 44100;
const BEAT_S = 60 / BPM;
const BAR_S = BEAT_S * 4;
const S16 = BEAT_S / 4;
const LENGTH_S = SECTION.end * BAR_S + 1;
const N = Math.ceil(LENGTH_S * SR);

const L = new Float32Array(N);
const R = new Float32Array(N);
const send = new Float32Array(N); // reverb bus
const duck = new Float32Array(N).fill(1); // kick sidechain for bass and pads

let seed = 1234567;
const rand = (): number => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const noise = (): number => rand() * 2 - 1;
const at = (bar: number, beat = 0, sixteenth = 0): number =>
  bar * BAR_S + beat * BEAT_S + sixteenth * S16;
const midi = (n: number): number => 440 * 2 ** ((n - 69) / 12);

function add(t: number, len: number, gain: number, pan: number, fx: number, fn: (s: number, i: number) => number): void {
  const start = Math.floor(t * SR);
  const n = Math.floor(len * SR);
  const gl = gain * Math.min(1, 1 - pan);
  const gr = gain * Math.min(1, 1 + pan);
  for (let i = 0; i < n; i++) {
    const k = start + i;
    if (k < 0 || k >= N) continue;
    const v = fn(i / SR, i);
    L[k] += v * gl;
    R[k] += v * gr;
    send[k] += v * gain * fx;
  }
}

// ---------- instruments ----------

/** A round, short kick with no click. */
function kick(t: number, gain = 0.8): void {
  let phase = 0;
  add(t, 0.5, gain, 0, 0.02, (s) => {
    const f = 46 + 70 * Math.exp(-s * 30);
    phase += (2 * Math.PI * f) / SR;
    return Math.sin(phase) * Math.exp(-s * 6) * Math.min(1, s / 0.003);
  });
  const start = Math.floor(t * SR);
  for (let i = 0; i < 0.3 * SR; i++) {
    const k = start + i;
    if (k < N) duck[k] = Math.min(duck[k], 0.6 + 0.4 * (i / (0.3 * SR)));
  }
}

/** A quiet rim click on the backbeat. */
function rim(t: number, gain = 0.18): void {
  let hp = 0;
  let prev = 0;
  add(t, 0.12, gain, 0.1, 0.35, (s) => {
    const n = noise();
    hp = 0.7 * (hp + n - prev);
    prev = n;
    const tone = Math.sin(2 * Math.PI * 820 * s) * Math.exp(-s * 60);
    return (hp * 0.35 * Math.exp(-s * 45) + tone * 0.6) * 0.8;
  });
}

function hat(t: number, gain = 0.06, pan = 0.25): void {
  let prev = 0;
  let hp = 0;
  add(t, 0.06, gain, pan, 0.08, (s) => {
    const n = noise();
    hp = 0.55 * (hp + n - prev);
    prev = n;
    return hp * Math.exp(-s * 60);
  });
}

/** Sine bass with a touch of second harmonic, ducked by the kick. */
function bass(t: number, len: number, note: number, gain = 0.32): void {
  const f = midi(note);
  const start = Math.floor(t * SR);
  add(t, len, gain, 0, 0, (s, i) => {
    const v = Math.sin(2 * Math.PI * f * s) + 0.2 * Math.sin(2 * Math.PI * f * 2 * s);
    const env = Math.min(1, s / 0.03) * Math.min(1, (len - s) / 0.15);
    return v * env * duck[start + i];
  });
}

/** Soft plucked note: triangle-ish with a slow decay. */
function pluck(t: number, note: number, gain = 0.06, pan = 0): void {
  const f = midi(note);
  add(t, 0.9, gain, pan, 0.5, (s) => {
    const v = Math.sin(2 * Math.PI * f * s) + 0.25 * Math.sin(2 * Math.PI * f * 2 * s) + 0.08 * Math.sin(2 * Math.PI * f * 3 * s);
    return v * Math.exp(-s * 4.5) * Math.min(1, s / 0.004);
  });
}

/** Warm pad chord, slow attack and release. */
function pad(t: number, len: number, notes: number[], gain = 0.06): void {
  add(t, len, gain, 0, 0.6, (s) => {
    let v = 0;
    for (const n of notes) {
      const f = midi(n);
      v += Math.sin(2 * Math.PI * f * s) + 0.3 * Math.sin(2 * Math.PI * f * 1.003 * s + 1);
    }
    const env = Math.min(1, s / 1.2) * Math.min(1, (len - s) / 1.2);
    return (v / notes.length) * env;
  });
}

// ---------- arrangement ----------

/** One chord per bar: Emaj7, C#m7, Amaj7, B6, as bass root and pad voicing. */
const CHORDS: Array<{ root: number; pad: number[]; arp: number[] }> = [
  { root: 40, pad: [56, 59, 63, 66], arp: [64, 68, 71, 75] },
  { root: 37, pad: [56, 59, 61, 64], arp: [61, 64, 68, 71] },
  { root: 45, pad: [56, 61, 64, 68], arp: [64, 69, 73, 76] },
  { root: 47, pad: [56, 59, 63, 66], arp: [63, 66, 68, 71] },
];
const chord = (bar: number): (typeof CHORDS)[number] => CHORDS[bar % CHORDS.length];

function drumBar(bar: number, light = false): void {
  kick(at(bar, 0));
  kick(at(bar, 2, 2), 0.55);
  rim(at(bar, 1), light ? 0.1 : 0.16);
  rim(at(bar, 3), light ? 0.1 : 0.16);
  for (let i = 0; i < 8; i++) hat(at(bar, 0, i * 2), i % 2 ? 0.035 : 0.06, i % 2 ? -0.25 : 0.25);
}

function bassBar(bar: number): void {
  const { root } = chord(bar);
  bass(at(bar, 0), BEAT_S * 2.5, root);
  bass(at(bar, 2, 2), BEAT_S * 1.4, root, 0.24);
}

function arpBar(bar: number, gain = 0.05): void {
  const { arp } = chord(bar);
  for (let i = 0; i < 8; i++) pluck(at(bar, 0, i * 2), arp[[0, 1, 2, 3, 2, 1, 2, 3][i]], gain, i % 2 ? 0.3 : -0.3);
}

// Every bar has a pad, so sections join without gaps.
for (let bar = 0; bar < SECTION.end; bar++) {
  const quiet = bar >= SECTION.music && bar < SECTION.sfx;
  pad(at(bar), BAR_S + 0.6, chord(bar).pad, quiet ? 0.025 : 0.05);
}

// Intro: pad and a slow arp.
for (let bar = SECTION.lights; bar < SECTION.sprites; bar++) arpBar(bar, 0.035);

// Generation: the groove comes in.
for (let bar = SECTION.sprites; bar < SECTION.music; bar++) {
  drumBar(bar, bar < SECTION.props);
  bassBar(bar);
  if (bar >= SECTION.props) arpBar(bar);
}

// Music: the game's own track plays, so only a quiet pad here.

// Sound effects: hats and bass only, so each effect is heard.
for (let bar = SECTION.sfx; bar < SECTION.build; bar++) {
  for (let i = 0; i < 8; i++) hat(at(bar, 0, i * 2), 0.03);
  bass(at(bar, 0), BAR_S * 0.9, chord(bar).root, 0.22);
}

// Build, play and the real capture.
for (let bar = SECTION.build; bar < SECTION.endCard; bar++) {
  drumBar(bar, bar >= SECTION.capture);
  bassBar(bar);
  arpBar(bar, 0.055);
}

// End card: pad and arp settle.
for (let bar = SECTION.endCard; bar < SECTION.end; bar++) arpBar(bar, 0.035 * (1 - (bar - SECTION.endCard) * 0.25));

// ---------- reverb (Schroeder) ----------

function reverb(input: Float32Array, spread: number): Float32Array {
  const out = new Float32Array(N);
  const combs = [1557, 1617, 1491, 1422].map((d) => d + spread);
  for (const d of combs) {
    const buf = new Float32Array(d);
    let idx = 0;
    let lp = 0;
    for (let i = 0; i < N; i++) {
      const y = buf[idx];
      lp = y * 0.7 + lp * 0.3;
      buf[idx] = input[i] + lp * 0.8;
      idx = (idx + 1) % d;
      out[i] += y * 0.25;
    }
  }
  for (const d of [225 + spread, 556 + spread]) {
    const buf = new Float32Array(d);
    let idx = 0;
    for (let i = 0; i < N; i++) {
      const b = buf[idx];
      const y = -out[i] + b;
      buf[idx] = out[i] + b * 0.5;
      out[i] = y;
      idx = (idx + 1) % d;
    }
  }
  return out;
}

const wetL = reverb(send, 0);
const wetR = reverb(send, 23);

// ---------- master ----------

const fadeStart = (SECTION.end - 1) * BAR_S;
let peak = 0;
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const fade = t > fadeStart ? Math.max(0, 1 - (t - fadeStart) / (LENGTH_S - 1 - fadeStart)) : 1;
  L[i] = Math.tanh((L[i] + wetL[i] * 0.35) * 1.1) * fade;
  R[i] = Math.tanh((R[i] + wetR[i] * 0.35) * 1.1) * fade;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const norm = 0.7 / peak;

const data = Buffer.alloc(44 + N * 4);
data.write("RIFF", 0);
data.writeUInt32LE(36 + N * 4, 4);
data.write("WAVE", 8);
data.write("fmt ", 12);
data.writeUInt32LE(16, 16);
data.writeUInt16LE(1, 20);
data.writeUInt16LE(2, 22);
data.writeUInt32LE(SR, 24);
data.writeUInt32LE(SR * 4, 28);
data.writeUInt16LE(4, 32);
data.writeUInt16LE(16, 34);
data.write("data", 36);
data.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * norm)) * 32767), 44 + i * 4);
  data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * norm)) * 32767), 46 + i * 4);
}
const outPath = fileURLToPath(new URL("../public/vibe/track.wav", import.meta.url));
writeFileSync(outPath, data);
console.log(`wrote ${outPath} (${LENGTH_S.toFixed(1)} s)`);

// ---------- spectrum of the game's own music, for the visualizer ----------


const MUSIC_FRAMES = 300;
const BANDS = 48;
const musicPath = fileURLToPath(new URL("../public/vibe/kindle-music.mp3", import.meta.url));
const pcm = spawnSync("ffmpeg", ["-v", "error", "-ss", String(MUSIC_OFFSET_S), "-i", musicPath, "-t", String(MUSIC_FRAMES / FPS + 0.2), "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], {
  maxBuffer: 1 << 28,
});
if (pcm.status !== 0) throw new Error(`ffmpeg failed: ${pcm.stderr.toString()}`);
const samples = new Float32Array(pcm.stdout.buffer, pcm.stdout.byteOffset, pcm.stdout.byteLength / 4);
const win = 2048;
const edges = Array.from({ length: BANDS + 1 }, (_, i) => 40 * (10000 / 40) ** (i / BANDS));

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
        const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
      }
    }
  }
}

const bands: number[][] = [];
for (let f = 0; f < MUSIC_FRAMES; f++) {
  const start = Math.floor((f / FPS) * SR);
  const re = new Float64Array(win);
  const im = new Float64Array(win);
  for (let i = 0; i < win; i++) {
    re[i] = (samples[start + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1)));
  }
  fft(re, im);
  const row: number[] = [];
  for (let b = 0; b < BANDS; b++) {
    const lo = Math.max(1, Math.floor((edges[b] * win) / SR));
    const hi = Math.max(lo + 1, Math.ceil((edges[b + 1] * win) / SR));
    let power = 0;
    for (let k = lo; k < hi; k++) power += re[k] * re[k] + im[k] * im[k];
    // Tilt up the highs so the ring does not collapse to the bass.
    row.push(Math.sqrt(power / (hi - lo)) * (1 + b / 12));
  }
  bands.push(row);
}
// Normalize each band to its own 98th percentile over time, then map
// -30 dB..0 dB to 0..1, so every band moves with the music.
const bandPeak = Array.from({ length: BANDS }, (_, b) => {
  const sorted = bands.map((row) => row[b]).sort((x, y) => x - y);
  return Math.max(1e-9, sorted[Math.floor(sorted.length * 0.98)]);
});
const normalized = bands.map((row) =>
  row.map((v, b) => Number(Math.min(1, Math.max(0, 1 + (20 * Math.log10(Math.max(v, 1e-9) / bandPeak[b])) / 30)).toFixed(3))),
);
const bandsPath = fileURLToPath(new URL("../public/vibe/music-bands.json", import.meta.url));
writeFileSync(bandsPath, JSON.stringify(normalized));
console.log(`wrote ${bandsPath} (${MUSIC_FRAMES} frames × ${BANDS} bands)`);
