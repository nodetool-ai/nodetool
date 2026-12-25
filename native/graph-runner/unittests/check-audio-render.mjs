import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const [runner, bundle] = process.argv.slice(2);
const graph = fileURLToPath(
  new URL("../tests/graphs/audio-render.json", import.meta.url)
);
const expected = JSON.parse(
  readFileSync(
    new URL("../tests/graphs/audio-render.expected.json", import.meta.url),
    "utf8"
  )
);
const result = spawnSync(runner, [bundle, graph], {
  encoding: "utf8",
  timeout: 60000,
  maxBuffer: 8 * 1024 * 1024
});
assert.equal(result.status, 0, result.stderr);
const messages = result.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map(JSON.parse);
const output = messages.find(
  (message) => message.type === "output_update" && message.node_id === "out"
);
assert.ok(output?.value?.data, "recorder must emit an inline WAV");
const wav = Buffer.from(output.value.data, "base64");
assert.equal(wav.readUInt32LE(24), 44100);
assert.equal(wav.readUInt16LE(22), 1);
assert.equal((wav.length - 44) / 2, expected.frames);
assert.equal(
  createHash("sha256").update(wav.subarray(44)).digest("hex"),
  expected.pcm_sha256
);
console.log("Native render matches the TypeScript frame count and PCM hash");

const effectGraph = fileURLToPath(
  new URL("../tests/graphs/audio-effects.json", import.meta.url)
);
const effects = JSON.parse(
  readFileSync(
    new URL("../tests/graphs/audio-effects.expected.json", import.meta.url),
    "utf8"
  )
);
assert.deepEqual(Object.keys(effects).sort(), [
  "Bitcrush", "Compress", "Distortion", "Limiter", "NoiseGate", "Reverb", "Phaser", "Delay",
  "Gain", "HighShelfFilter", "LowShelfFilter", "PeakFilter", "LowPassFilter", "HighPassFilter"
].sort(), "qualify every signal effect in the fixture");

const rendered = spawnSync(runner, [bundle, effectGraph], {
  encoding: "utf8",
  timeout: 60000,
  maxBuffer: 16 * 1024 * 1024
});
assert.equal(rendered.status, 0, rendered.stderr);
const effectMessages = rendered.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map(JSON.parse);
for (const [name, reference] of Object.entries(effects)) {
  const output = effectMessages.find(
    (message) =>
      message.type === "output_update" && message.node_id === "out" + name
  );
  assert.ok(output?.value?.data, name + " emits a clip");
  const wav = Buffer.from(output.value.data, "base64");
  assert.equal((wav.length - 44) / 2, reference.frames, name + " frame count");
  assert.equal(
    createHash("sha256").update(wav.subarray(44)).digest("hex"),
    reference.pcm_sha256,
    name + " PCM hash"
  );
}
console.log("Native signal effects match TypeScript clip PCM hashes");

const lfoGraph = fileURLToPath(
  new URL("../tests/graphs/audio-lfo-render.json", import.meta.url)
);
const lfoExpected = JSON.parse(
  readFileSync(
    new URL("../tests/graphs/audio-lfo-render.expected.json", import.meta.url),
    "utf8"
  )
);
const lfoRun = spawnSync(runner, [bundle, lfoGraph], {
  encoding: "utf8",
  timeout: 60000
});
assert.equal(lfoRun.status, 0, lfoRun.stderr);
const lfoMessages = lfoRun.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map(JSON.parse);
const lfoOutput = lfoMessages.find(
  (message) => message.type === "output_update" && message.node_id === "out"
);
assert.ok(lfoOutput?.value?.data, "LFO-driven oscillator emits a clip");
const lfoWav = Buffer.from(lfoOutput.value.data, "base64");
assert.equal((lfoWav.length - 44) / 2, lfoExpected.frames);
assert.equal(
  createHash("sha256").update(lfoWav.subarray(44)).digest("hex"),
  lfoExpected.pcm_sha256
);

console.log("Native LFO render matches the TypeScript PCM hash");

const innerGraph = fileURLToPath(new URL("../tests/graphs/audio-subgraph-render.json", import.meta.url));
const innerRun = spawnSync(runner, [bundle, innerGraph], { encoding: "utf8", timeout: 60000 });
assert.equal(innerRun.status, 0, innerRun.stderr);
const innerOutput = innerRun.stdout.split("\n").filter(line => line.startsWith("{")).map(JSON.parse)
  .find(message => message.type === "output_update" && message.node_id === "out");
assert.ok(innerOutput?.value?.data, "a sink fed by an inner graph emits audio");
const innerWav = Buffer.from(innerOutput.value.data, "base64");
assert.equal(innerWav.readUInt32LE(24), 44100, "inner graph preserves the root render rate");
assert.equal((innerWav.length - 44) / 2, 2205, "inner graph preserves the root render bound");
console.log("Inner graph preserves the top-level audio transport");

const samplerGraph = fileURLToPath(
  new URL("../tests/graphs/audio-sampler-render.json", import.meta.url)
);
const samplerExpected = JSON.parse(
  readFileSync(
    new URL(
      "../tests/graphs/audio-sampler-render.expected.json",
      import.meta.url
    ),
    "utf8"
  )
);
const samplerRun = spawnSync(runner, [bundle, samplerGraph], {
  encoding: "utf8",
  timeout: 60000,
  maxBuffer: 8 * 1024 * 1024
});
assert.equal(samplerRun.status, 0, samplerRun.stderr);
const samplerOutput = samplerRun.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map(JSON.parse)
  .find(
    (message) => message.type === "output_update" && message.node_id === "out"
  );
assert.ok(samplerOutput?.value?.data, "Sampler voices emit a clip");
const samplerWav = Buffer.from(samplerOutput.value.data, "base64");
assert.equal((samplerWav.length - 44) / 2, samplerExpected.frames);
assert.equal(
  createHash("sha256").update(samplerWav.subarray(44)).digest("hex"),
  samplerExpected.pcm_sha256
);

console.log("Native Sampler render matches the TypeScript PCM hash");

// Verify OfflineAudioContext.decodeAudioData preserves non-44.1kHz native sample
// rates instead of resampling to the OfflineAudioContext constructor rate (44100).
const { loadOfflineAudioContext } = await import("../guest/host/offline-audio.mjs");
const OfflineAudioContext = await loadOfflineAudioContext();
const savedHost = globalThis.__host;
try {
  for (const { nativeRate, nativeChannels, interleaved } of [
    { nativeRate: 16000, nativeChannels: 1, interleaved: new Float32Array([0.25, -0.5, 0.75, 0.125]) },
    { nativeRate: 48000, nativeChannels: 2, interleaved: new Float32Array([0.1, -0.1, 0.2, -0.2, 0.3, -0.3]) }
  ]) {
    let observedGraph = "";
    let delivered = false;
    let releasedDir = "";
    globalThis.__host = {
      files: {
        cwd: () => "/virtual-workspace",
        writeFile: () => {}
      },
      media: {
        tempDir: () => "/virtual-workspace/.stage",
        releaseTempDir: (dir) => { releasedDir = dir; },
        probe: async () => ({
          durationSec: (interleaved.length / nativeChannels) / nativeRate,
          audio: { sampleRate: nativeRate, channels: nativeChannels }
        }),
        openFilter: async (opts) => {
          observedGraph = opts.graph;
          return 1;
        },
        next: async () => {
          if (delivered) return null;
          delivered = true;
          return {
            pcm: new Uint8Array(interleaved.buffer.slice(0)),
            channels: nativeChannels
          };
        },
        close: () => {}
      }
    };
    const ctx = new OfflineAudioContext(1, 1, 44100);
    const decoded = await ctx.decodeAudioData(new Uint8Array([1, 2, 3, 4]).buffer);
    assert.ok(
      observedGraph.includes(`aresample=${nativeRate}`),
      `expected filter to preserve native ${nativeRate}Hz rate (got ${observedGraph})`
    );
    assert.ok(
      !observedGraph.includes("aresample=44100"),
      `filter must not resample to context rate 44100Hz (got ${observedGraph})`
    );
    assert.equal(decoded.sampleRate, nativeRate, "decoded AudioBuffer keeps native sample rate");
    assert.equal(decoded.numberOfChannels, nativeChannels, "decoded AudioBuffer keeps channel count");
    const frames = interleaved.length / nativeChannels;
    assert.equal(decoded.length, frames, "decoded AudioBuffer frame count");
    assert.equal(decoded.duration, frames / nativeRate, "decoded AudioBuffer duration");
    for (let ch = 0; ch < nativeChannels; ch++) {
      const plane = decoded.getChannelData(ch);
      for (let i = 0; i < frames; i++) {
        assert.equal(plane[i], interleaved[i * nativeChannels + ch], `ch ${ch} frame ${i}`);
      }
    }
    assert.equal(releasedDir, "/virtual-workspace/.stage", "staged temp dir released");
  }
} finally {
  if (savedHost === undefined) delete globalThis.__host;
  else globalThis.__host = savedHost;
}
console.log("OfflineAudioContext preserves non-44.1kHz native sample rates");
