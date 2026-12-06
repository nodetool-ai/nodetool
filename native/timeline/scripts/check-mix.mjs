#!/usr/bin/env node
// Mixer reference check (PLAN M3 exit 1, DESIGN.md D25 and D26): diffs the
// native offline mix (`nodetool-timeline <fixture> --render-audio`) against a
// reference mix built here from the web rules, sample by sample.
//
// The reference decodes each source with the ffmpeg CLI (not the native
// AudioSource), and takes every rule from the TypeScript where it lives:
//   - which clips sound: `videoClipsWithOwnAudio`, `soundTrackSoloed` and
//     `effectiveAssetId` from @nodetool-ai/timeline, plus the audio-clip and
//     solo-group rule of web/src/components/timeline/render/renderAudio.ts
//     (`isPlayableAudioClip`, `audibleTrackIds`), copied below;
//   - fades: `resolveClipFades` and `clipFadeGain`;
//   - the source rate: `sourceRate`;
//   - the gain chain of preview/AudioGraph.ts: clip volumeDb, then the
//     track fader and StereoPannerNode for audio and midi tracks only, then
//     master.volumeDb (`dbToGain`, copied below). The native master limiter
//     is turned off in every variant because the web chain has none;
//   - the resampler: native SincResampler.h, ported below. Varispeed clips and
//     clips that read between source frames use its Kaiser-windowed sinc.
// `mediaPath` stands in for `currentAssetId`, as in the native model.
//
// Each fixture runs as is and in variants: a soloed track, a muted track,
// and a master fader change. A variant is written to fixtures/generated/.
//
// Usage: node native/timeline/scripts/check-mix.mjs [fixture.json ...] [--bin PATH] [--json]
// Default fixtures: native/timeline/fixtures/audio-mix.json and audio-proxy.json
// (a video proxy with no audio track whose sound comes from `audioPath`). Needs
// scripts/make-fixtures.sh and `npm run build:packages`.
// Exit 0 only when every variant matches within 1e-6, no native or
// reference sample is NaN or infinite, and at least one non-silent sample
// was compared.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  clipFadeGain,
  effectiveAssetId,
  resolveClipFades,
  soundTrackSoloed,
  sourceRate,
  videoClipsWithOwnAudio
} from "@nodetool-ai/timeline";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RATE = 48000;
const TOLERANCE = 1e-6;

const args = { fixtures: [], bin: path.join(root, "build-m3", "nodetool-timeline"), json: false };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === "--bin") args.bin = path.resolve(process.argv[++i]);
  else if (a === "--json") args.json = true;
  else args.fixtures.push(path.resolve(a));
}
// The mix rules, and a proxy picture whose sound comes from `audioPath`.
if (args.fixtures.length === 0) {
  args.fixtures = ["audio-mix.json", "audio-proxy.json"].map((f) => path.join(root, "fixtures", f));
}
if (!fs.existsSync(args.bin)) args.bin = path.join(root, "build", "nodetool-timeline");

// AudioGraph.ts `dbToGain`.
const dbToGain = (db) => (db === undefined || db === 0 ? 1 : Math.pow(10, db / 20));

// renderAudio.ts: the clips the export (and the preview) sound.
function soundingClips(doc) {
  // The sound reads `audioPath` when set, else `mediaPath` (Mixer.cpp).
  const clips = doc.clips.map((c) => ({ ...c, currentAssetId: c.audioPath || c.mediaPath }));
  const tracks = doc.tracks;
  const audioTracks = tracks.filter((t) => t.type === "audio" || t.type === "midi");
  const hasSolo = audioTracks.some((t) => t.solo);
  const audible = new Set(audioTracks.filter((t) => !t.muted && (!hasSolo || t.solo)).map((t) => t.id));
  const isPlayableAudioClip = (clip) =>
    !clip.muted && clip.startMs + clip.durationMs > 0 && clip.mediaType === "audio" && effectiveAssetId(clip) !== undefined;
  if (soundTrackSoloed(tracks) !== hasSolo) throw new Error("solo group disagrees with soundTrackSoloed");
  return [
    ...videoClipsWithOwnAudio(clips, tracks).filter((c) => c.startMs + c.durationMs > 0).map((c) => ({ clip: c, own: true })),
    ...clips.filter((c) => isPlayableAudioClip(c) && audible.has(c.trackId)).map((c) => ({ clip: c, own: false }))
  ];
}

const pcmCache = new Map();
// Interleaved stereo Float32Array of a source at 48 kHz, decoded by ffmpeg.
function decode(file) {
  if (pcmCache.has(file)) return pcmCache.get(file);
  const channels = Number(
    execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels", "-of", "csv=p=0", file])
      .toString()
      .trim()
  );
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ar", String(RATE), "-f", "f32le", "-"], {
    maxBuffer: 1 << 30
  });
  const src = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  let stereo;
  if (channels === 1) {
    stereo = new Float32Array(src.length * 2);
    for (let i = 0; i < src.length; i++) stereo[2 * i] = stereo[2 * i + 1] = src[i];
  } else if (channels === 2) {
    stereo = src;
  } else {
    throw new Error(`${file}: ${channels} channels; the reference handles mono and stereo`);
  }
  pcmCache.set(file, stereo);
  return stereo;
}

// Port of native/timeline-player/src/audio/SincResampler.h. The kernel tables
// are float32 there, so they are rounded with Math.fround here.
const SINC_HALF_ZERO_CROSSINGS = 24;
const SINC_PHASES = 512;
const SINC_TABLE_SIZE = SINC_HALF_ZERO_CROSSINGS * SINC_PHASES + 1;
const SINC_BETA = 9.5;
const SINC_CUTOFF = 0.9;
const SINC_MAX_RADIUS = 128;
const KAISER_TABLE_SIZE = 1025;
function besselI0(x) {
  let sum = 1;
  let term = 1;
  const half = 0.5 * x;
  for (let k = 1; k <= 32; k++) {
    const r = half / k;
    term *= r * r;
    sum += term;
    if (term < 1e-16 * sum) break;
  }
  return sum;
}
const SINC_TABLE = (() => {
  const t = new Float64Array(SINC_TABLE_SIZE);
  const invI0 = 1 / besselI0(SINC_BETA);
  t[0] = 1;
  for (let i = 1; i < SINC_TABLE_SIZE - 1; i++) {
    const u = i / SINC_PHASES;
    const piU = Math.PI * u;
    const ratio = u / SINC_HALF_ZERO_CROSSINGS;
    const window = besselI0(SINC_BETA * Math.sqrt(Math.max(0, 1 - ratio * ratio))) * invI0;
    t[i] = Math.fround((Math.sin(piU) / piU) * window);
  }
  return t;
})();
const KAISER_TABLE = (() => {
  const t = new Float64Array(KAISER_TABLE_SIZE);
  const invI0 = 1 / besselI0(SINC_BETA);
  t[0] = 1;
  for (let i = 1; i < KAISER_TABLE_SIZE - 1; i++) {
    const r = i / (KAISER_TABLE_SIZE - 1);
    t[i] = Math.fround(besselI0(SINC_BETA * Math.sqrt(Math.max(0, 1 - r * r))) * invI0);
  }
  return t;
})();
function lookup(table, pos) {
  const idx = Math.floor(pos);
  if (idx >= table.length - 1) return 0;
  return table[idx] + (table[idx + 1] - table[idx]) * (pos - idx);
}
// sampleSinc(s, sourceRate, fetchTap): `tap(k)` returns [l, r] or null.
function sampleSinc(s, rate, tap) {
  const absRate = Number.isFinite(rate) && Math.abs(rate) > 0 ? Math.abs(rate) : 1;
  const fc = SINC_CUTOFF / Math.max(1, absRate);
  const rawHalfSpan = SINC_HALF_ZERO_CROSSINGS / fc;
  const capped = rawHalfSpan > SINC_MAX_RADIUS;
  const halfSpan = capped ? SINC_MAX_RADIUS : rawHalfSpan;
  const first = Math.ceil(s - halfSpan);
  const last = Math.floor(s + halfSpan);
  let accL = 0, accR = 0, weightSum = 0;
  for (let k = first; k <= last; k++) {
    const d = Math.abs(s - k);
    const u = d * fc;
    let w;
    if (!capped) {
      w = u >= SINC_HALF_ZERO_CROSSINGS ? 0 : lookup(SINC_TABLE, u * SINC_PHASES);
    } else {
      const r = d / halfSpan;
      const win = r >= 1 ? 0 : r <= 0 ? 1 : lookup(KAISER_TABLE, r * (KAISER_TABLE_SIZE - 1));
      w = (u < 1e-9 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * win;
    }
    if (w === 0) continue;
    weightSum += w;
    const v = tap(k);
    if (!v) continue;
    accL += w * v[0];
    accR += w * v[1];
  }
  return Math.abs(weightSum) > 1e-12 ? [accL / weightSum, accR / weightSum] : [0, 0];
}
// Mixer.cpp positions within 1e-6 of a whole frame snap to it.
const snap = (x) => (Math.abs(x - Math.round(x)) < 1e-6 ? Math.round(x) : x);

function referenceMix(doc, baseDir) {
  const frames = Math.round((doc.durationMs * RATE) / 1000);
  const out = new Float64Array(frames * 2);
  const master = dbToGain(doc.master?.volumeDb);
  for (const { clip, own } of soundingClips(doc)) {
    const track = doc.tracks.find((t) => t.id === clip.trackId);
    const pcm = decode(path.resolve(baseDir, clip.audioPath || clip.mediaPath));
    const count = pcm.length / 2;
    const rate = sourceRate(clip);
    const fades = resolveClipFades(clip, clip.durationMs);
    const clipGain = clip.volumeDb ? Math.pow(10, clip.volumeDb / 20) : 1;
    // A video track's chain is never set by AudioGraph.updateTracks.
    const trackGain = own ? 1 : dbToGain(track.volumeDb);
    const pan = own ? 0 : Math.min(1, Math.max(-1, track.pan ?? 0));
    let lToL = 1, rToL = 0, lToR = 0, rToR = 1;
    if (pan < 0) {
      const x = ((pan + 1) * Math.PI) / 2;
      rToL = Math.cos(x);
      rToR = Math.sin(x);
    } else if (pan > 0) {
      const x = (pan * Math.PI) / 2;
      lToL = Math.cos(x);
      lToR = Math.sin(x);
    }
    const first = Math.max(0, Math.ceil((clip.startMs * RATE) / 1000 - 1e-6));
    const last = Math.min(frames, Math.ceil(((clip.startMs + clip.durationMs) * RATE) / 1000 - 1e-6));
    const at = (f) => (f >= 0 && f < count ? [pcm[2 * f], pcm[2 * f + 1]] : [0, 0]);
    // Mixer.cpp fetchTap: past a source edge, reflect about the edge sample.
    const tap = (k) => {
      if (k >= 0 && k < count) return at(k);
      if (count <= 0) return null;
      const edge = k < 0 ? 0 : count - 1;
      const reflected = Math.min(count - 1, Math.max(0, edge - (k - edge)));
      const [el, er] = at(edge);
      const [rl, rr] = at(reflected);
      return [Math.fround(2 * el - rl), Math.fround(2 * er - rr)];
    };
    const varispeed = Math.abs(Math.abs(rate) - 1) > 1e-9;
    for (let f = first; f < last; f++) {
      const into = (f * 1000) / RATE - clip.startMs;
      const s = snap(((clip.inPointMs ?? 0) + into * rate) * (RATE / 1000));
      if (s < 0 || s >= count) continue;
      const frac = s - Math.floor(s);
      const [inL, inR] =
        (!varispeed && frac === 0) || s === 0 || s === count - 1 ? at(Math.floor(s)) : sampleSinc(s, rate, tap);
      const g = clipGain * clipFadeGain(clip, clip.durationMs, into) * trackGain * master;
      out[2 * f] += (inL * lToL + inR * rToL) * g;
      out[2 * f + 1] += (inL * lToR + inR * rToR) * g;
    }
  }
  return out;
}

function variants(doc) {
  const list = [{ name: "as-is", doc }];
  const audio = doc.tracks.filter((t) => t.type === "audio");
  const unmuted = audio.filter((t) => !t.muted);
  if (unmuted.length > 0) {
    const solo = structuredClone(doc);
    solo.tracks.find((t) => t.id === unmuted[unmuted.length - 1].id).solo = true;
    list.push({ name: `solo ${unmuted[unmuted.length - 1].id}`, doc: solo });
    const muted = structuredClone(doc);
    muted.tracks.find((t) => t.id === unmuted[0].id).muted = true;
    list.push({ name: `mute ${unmuted[0].id}`, doc: muted });
  }
  const louder = structuredClone(doc);
  louder.master = { ...(louder.master ?? { effects: [] }), volumeDb: 4 };
  list.push({ name: "master +4 dB", doc: louder });
  return list;
}

const genDir = path.join(root, "fixtures", "generated");
fs.mkdirSync(genDir, { recursive: true });
const results = [];
let compared = 0;
for (const fixture of args.fixtures) {
const base = JSON.parse(fs.readFileSync(fixture, "utf8"));
const baseDir = path.dirname(fixture);
for (const v of variants(base)) {
  // Variants keep media paths relative to the original fixture.
  const doc = structuredClone(v.doc);
  // The reference follows the web gain chain, which has no master limiter.
  doc.master = { ...(doc.master ?? { effects: [] }), limiter: false };
  for (const c of doc.clips) {
    if (c.mediaPath) c.mediaPath = path.resolve(baseDir, c.mediaPath);
    if (c.audioPath) c.audioPath = path.resolve(baseDir, c.audioPath);
  }
  const file = path.join(genDir, `mix-${path.basename(fixture, ".json")}-${v.name.replace(/[^a-z0-9]+/gi, "_")}.json`);
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  const outFile = path.join(genDir, `${path.basename(file, ".json")}.f32`);
  const report = JSON.parse(execFileSync(args.bin, [file, "--render-audio", outFile]).toString());
  const raw = fs.readFileSync(outFile);
  const native = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  const ref = referenceMix(doc, baseDir);
  let maxError = 0;
  let worstAt = -1;
  let energy = 0;
  if (native.length !== ref.length) {
    results.push({ variant: v.name, pass: false, reason: `length ${native.length} vs ${ref.length}` });
    continue;
  }
  let nonFinite = 0;
  for (let i = 0; i < ref.length; i++) {
    // A NaN or infinite sample fails outright: `NaN > maxError` is false, so
    // it would never raise the error.
    if (!Number.isFinite(native[i]) || !Number.isFinite(ref[i])) {
      nonFinite++;
      if (worstAt < 0) worstAt = i;
      continue;
    }
    const e = Math.abs(native[i] - ref[i]);
    if (e > maxError) {
      maxError = e;
      worstAt = i;
    }
    energy += ref[i] * ref[i];
  }
  compared += ref.length;
  const pass = nonFinite === 0 && Number.isFinite(maxError) && maxError <= TOLERANCE && energy > 0;
  results.push({
    fixture: path.basename(fixture),
    variant: v.name,
    pass,
    voices: report.voices,
    samples: ref.length,
    maxError,
    nonFinite,
    worstFrame: worstAt >= 0 ? Math.floor(worstAt / 2) : null,
    worstChannel: worstAt >= 0 ? (worstAt % 2 ? "R" : "L") : null,
    worstNative: worstAt >= 0 ? native[worstAt] : null,
    worstReference: worstAt >= 0 ? ref[worstAt] : null,
    rms: Math.sqrt(energy / ref.length)
  });
}
}
const pass = results.length > 0 && results.every((r) => r.pass) && compared > 0;
const summary = { pass, tolerance: TOLERANCE, fixtures: args.fixtures.map((f) => path.relative(root, f)), compared, results };
if (args.json) console.log(JSON.stringify(summary));
else {
  for (const r of results) {
    const worst = r.worstFrame === null || r.worstFrame === undefined ? "" :
      ` at frame ${r.worstFrame} ${r.worstChannel} (native ${r.worstNative}, reference ${r.worstReference})`;
    console.log(`${r.pass ? "ok  " : "FAIL"} ${r.fixture ?? ""} ${r.variant}: max error ${r.maxError ?? r.reason}${worst}${r.nonFinite ? `, ${r.nonFinite} non-finite samples` : ""}, voices ${r.voices?.join(",")}`);
  }
  console.log(pass ? "mix matches the reference" : "mix differs from the reference");
}
process.exit(pass ? 0 : 1);
