import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { compileRealtimeGraph } from "@nodetool-ai/realtime-compiler";
import { realtimeBinary, runRealtimeOffline } from "@nodetool-ai/realtime-compiler/native";
import { pcmFixture, PCM_FIXTURE_HASH } from "./fixtures/PcmGraph.ts";

function preparedPcm(frames, channels) {
  const patterns = [[0.25, -0.5, 0.75, -1], [-0.125, 0.375, -0.625, 0.875]];
  const bytes = Buffer.alloc(frames * channels * 4);
  for (let channel = 0; channel < channels; channel++) {
    for (let frame = 0; frame < frames; frame++) { bytes.writeFloatLE(patterns[channel][frame % 4], (channel * frames + frame) * 4); }
  }
  return bytes;
}
export async function checkPcmBoundaries(executable, root) {
  const binaryPath = realtimeBinary(executable);
  assert.ok(binaryPath, "Cannot resolve nodetool-realtime binary");
  const run = (planPath, outputDir, slot, raw, fps = 60) =>
    runRealtimeOffline({
      binaryPath,
      planPath,
      outputDir,
      duration: "0.01",
      fps: String(fps),
      slots: slot ? { [slot]: raw } : undefined,
      nullAudio: true,
      timeoutMs: 60_000
    });
  function checkWave(pcm, rate, channels, frames, source, gain) {
    const samples = rate / 100;
    assert.equal(pcm.length, 58 + samples * channels * 4);
    assert.equal(pcm.readUInt32LE(24), rate); assert.equal(pcm.readUInt16LE(22), channels);
    for (let frame = 0; frame < samples; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        const expected = frame < frames ? source.readFloatLE((channel * frames + frame) * 4) * gain : 0;
        const actual = pcm.readFloatLE(58 + (frame * channels + channel) * 4);
        assert.equal(actual, expected, "Sample player differs from planar input/gain/silence reference");
      }
    }
  }
  for (const sampleRate of [44100, 48000]) {
    for (const channels of ["mono", "stereo"]) {
      for (const frames of [3, 193]) {
        for (const multiple of [false, true]) {
          const input = pcmFixture(multiple), count = channels === "mono" ? 1 : 2;
          const bytes = preparedPcm(frames, count), contentHash = createHash("sha256").update(bytes).digest("hex");
          if (frames === 193 && channels === "stereo") { assert.equal(contentHash, PCM_FIXTURE_HASH); }
          const metadata = input.batchPcm[0];
          const compiled = compileRealtimeGraph({ ...input, session: { ...input.session, sampleRate, channels },
            batchPcm: [{ ...metadata, sampleRate, channels, frames, contentHash }] });
          assert.equal(compiled.status, "ok", JSON.stringify(compiled));
          const name = `pcm-${sampleRate}-${channels}-${frames}-${multiple}`, file = join(root, `${name}.json`), raw = join(root, `${name}.f32`);
          const slot = compiled.plan.slots[0].id;
          writeFileSync(file, JSON.stringify(compiled.plan)); writeFileSync(raw, bytes);
          const baseline = [];
          for (const fps of [60, 120, 2]) {
            const output = join(root, `${name}-${fps}`);
            const result = await run(file, output, slot, raw, fps);
            assert.equal(result.ok, true, result.stderr);
            const names = compiled.plan.audio.sinks.map((sink, index) => index === 0 ? "audio.wav" : `audio-${index}.wav`);
            assert.deepEqual(readdirSync(output).sort(), ["manifest.json", ...names].sort());
            assert.deepEqual(result.manifest.audioFiles, names);
            assert.equal(result.manifest.sanitizedSamples, 0);
            for (const [index, sink] of compiled.plan.audio.sinks.entries()) {
              const pcm = readFileSync(result.audioFilePaths[index]);
              if (fps !== 60) { assert.deepEqual(pcm, baseline[index], "PCM output changed with render frame rate"); continue; }
              const gain = sink.node === "out-source" ? 1 : sink.node === "out-b" ? 0.25 : 0.5;
              checkWave(pcm, sampleRate, count, frames, bytes, gain); baseline.push(pcm);
              const corrupt = Buffer.from(pcm); corrupt.writeFloatLE(10, 58);
              assert.throws(() => checkWave(corrupt, sampleRate, count, frames, bytes, gain));
            }
          }
          if (sampleRate !== 48000 || channels !== "stereo" || frames !== 193 || !multiple) { continue; }
          const badPlanFile = join(root, "pcm-missing-slot.json"), badPlanOut = join(root, "pcm-missing-slot");
          writeFileSync(badPlanFile, JSON.stringify({ ...compiled.plan, audio: { ...compiled.plan.audio, nodes: compiled.plan.audio.nodes.map((node) =>
            node.kernel === "sample-player" ? { ...node, bufferSlot: "missing" } : node) } }));
          const rejected = await run(badPlanFile, badPlanOut);
          assert.equal(rejected.ok, false);
          assert.equal(rejected.exitCode, 1);
          assert.match(rejected.stderr, /^player\/buffer_slot:/m);
          assert.equal(existsSync(badPlanOut), false);
          for (const [label, content] of [["partial", bytes.subarray(0, bytes.length - 1)], ["nonfinite", Buffer.from(bytes)]]) {
            if (label === "nonfinite") { content.writeFloatLE(NaN, 0); }
            const invalidRaw = join(root, `${label}.f32`), invalidOut = join(root, `pcm-${label}`); writeFileSync(invalidRaw, content);
            const invalid = await run(file, invalidOut, slot, invalidRaw);
            assert.equal(invalid.ok, false);
            assert.equal(invalid.exitCode, 1);
            assert.match(invalid.stderr, label === "partial" ? /expected planar float32 little-endian PCM/ : /non-finite PCM sample/);
            assert.equal(existsSync(invalidOut), false);
          }
        }
      }
    }
  }
  const bytes = preparedPcm(193, 2), raw = join(root, "snapshot-pcm.f32"); writeFileSync(raw, bytes);
  for (const name of ["pcm-plan", "pcm-multisink-plan"]) {
    const file = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url)); const plan = JSON.parse(readFileSync(file, "utf8"));
    const output = join(root, `${name}-snapshot`);
    const result = await run(file, output, plan.slots[0].id, raw);
    assert.equal(result.ok, true, result.stderr);
    checkWave(readFileSync(result.audioFilePaths[0]), 48000, 2, 193, bytes, 0.5);
  }
}
