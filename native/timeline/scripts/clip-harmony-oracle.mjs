#!/usr/bin/env node
// Writes src/midi/fixtures/clip-harmony-oracle.json: clip harmony cases and the
// notes packages/timeline's expandClipHarmony gives for each. tst_clipharmony
// checks the native port against it. Run after `npm run build:packages`.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expandClipHarmony } from "@nodetool-ai/timeline";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "src", "midi", "fixtures", "clip-harmony-oracle.json");

const chords = [
  { id: "c1", startTick: 0, durationTick: 3840, root: 9, quality: "min", inversion: 0 },
  { id: "c2", startTick: 3840, durationTick: 3840, root: 5, quality: "maj7", inversion: 1 },
  { id: "c3", startTick: 7680, durationTick: 1920, root: 0, quality: "dom9", inversion: 2 },
  { id: "c4", startTick: 9600, durationTick: 1920, root: 7, quality: "sus4", inversion: 0 }
];
const tracks = [
  { id: "chords", type: "chord", chords },
  { id: "other", type: "chord", chords: [{ id: "x", startTick: 0, durationTick: 15360, root: 2, quality: "m7", inversion: 0 }] },
  { id: "keys", type: "midi" }
];
const written = [
  { id: "n1", pitch: 61, velocity: 100, startTick: 0, durationTick: 1920 },
  { id: "n2", pitch: 66, velocity: 90, startTick: 480, durationTick: 2400 },
  { id: "n3", pitch: 70, velocity: 80, startTick: 3840, durationTick: 960 },
  { id: "n4", pitch: 56, velocity: 70, startTick: 5000, durationTick: 3000 },
  { id: "n5", pitch: 75, velocity: 60, startTick: 8000, durationTick: 1000 }
];
const clip = (id, harmony, extra = {}) => ({
  id, trackId: "keys", mediaType: "midi", startMs: 0, durationMs: 6000, notes: written, harmony, ...extra
});
const tempo = { bpm: 120, offsetMs: 0 };
const cases = [
  ["arpUp", clip("a", { style: "arp", input: "chords" }), tempo],
  ["arpDownTwoOctaves", clip("b", { style: "arp", input: "chords", order: "down", octaves: 2, rate: 0.5, gate: 0.4 }), tempo],
  ["arpUpdownTrimmed", clip("c", { style: "arp", input: "chords", order: "updown", octaves: 2 }, { startMs: 1000, inPointMs: 750, durationMs: 3000 }), tempo],
  ["arpRandom", clip("d", { style: "arp", input: "chords", order: "random", seed: 7, hits: [true, false, true, true, false, true, true, true, true, true, false, true, true, true, true, false] }), tempo],
  ["arpPlayedNotes", clip("e", { style: "arp", input: "notes", order: "played", rate: 1 / 6 }), tempo],
  ["arpOffsetGrid", clip("f", { style: "arp", input: "chords", rate: 0.75, chordTrackId: "other" }, { startMs: 333 }), { bpm: 97, offsetMs: 120 }],
  ["compDefault", clip("g", { style: "comp", input: "chords" }), tempo],
  ["compTiesStrum", clip("h", {
    style: "comp", input: "chords", voicing: "drop2", strumMs: 30, strumDirection: "alt",
    comp: [15, 0, 4, 0, 14, 0, 8, 2, 14, 0, 0, 12, 3, 0, 14, 0],
    ties: [false, true, false, true, false, false, false, false, false, true, true, false, false, true, false, false],
    accents: [true, false, false, true, false, false, true, false, true, false, false, false, true, false, false, false]
  }), tempo],
  ["compOpenNotesInput", clip("i", { style: "comp", input: "notes", voicing: "open", strumDirection: "down", strumMs: 15 }), tempo],
  ["compDrop24Trimmed", clip("j", { style: "comp", input: "chords", voicing: "drop24", comp: [15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], ties: [false, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true] }, { inPointMs: 1300, durationMs: 2500 }), tempo],
  ["scaleKeyAuto", clip("k", { style: "off", input: "chords", scale: "key" }), tempo],
  ["scaleKeyBlues", clip("l", { style: "off", input: "chords", scale: "key", scaleType: "blues", scaleKey: 4 }), tempo],
  ["scaleChords", clip("m", { style: "off", input: "chords", scale: "chords" }), tempo],
  ["scaleChordsArpNotes", clip("n", { style: "arp", input: "notes", scale: "chords", order: "up" }), tempo],
  ["off", clip("o", { style: "off", input: "chords" }), tempo]
];
const result = cases.map(([name, c, t]) => ({
  name,
  document: { tempo: t, tracks },
  clip: c,
  expected: expandClipHarmony(c, { tracks, tempo: t })
}));
writeFileSync(out, `[\n${result.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
console.log(`wrote ${result.length} cases to ${out}`);
