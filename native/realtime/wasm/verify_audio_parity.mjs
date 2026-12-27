import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { compileRealtimeGraph } from "../../../packages/realtime-compiler/dist/index.js";

const wasmDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(wasmDir, "../../..");
const [buildDirArg, nativeExecutableArg, reportOutArg] = process.argv.slice(2);
if (!buildDirArg || !nativeExecutableArg) {
  throw new Error(
    "Usage: node verify_audio_parity.mjs WASM_BUILD_DIR NATIVE_EXECUTABLE [REPORT_JSON]",
  );
}

const buildDir = resolve(buildDirArg);
const nativeExecutable = resolve(nativeExecutableArg);
const qualifiedDoc = JSON.parse(readFileSync(join(wasmDir, "audio-parity-qualified.json"), "utf8"));
const qualifiedByKernel = new Map(qualifiedDoc.kernels.map((entry) => [entry.name, entry]));
const level2Limit = Math.pow(10, qualifiedDoc.level2PeakDiffDbfs / 20);

const SAMPLE_RATE = 48000;
const QUANTUM = 128;
const QUANTA = 16;
const TOTAL_FRAMES = QUANTA * QUANTUM; // 2048 frames = 16/375 s at 48 kHz
const CHANNELS = 2;
const DURATION_FRACTION = `${TOTAL_FRAMES}/${SAMPLE_RATE}`;

function parseFloat32Wav(wavBytes) {
  assert.equal(wavBytes.subarray(0, 4).toString("ascii"), "RIFF", "Expected RIFF header");
  assert.equal(wavBytes.subarray(8, 12).toString("ascii"), "WAVE", "Expected WAVE header");
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataChunk = null;
  while (offset + 8 <= wavBytes.length) {
    const id = wavBytes.subarray(offset, offset + 4).toString("ascii");
    const size = wavBytes.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = bodyStart + size;
    if (id === "fmt ") {
      audioFormat = wavBytes.readUInt16LE(bodyStart);
      channels = wavBytes.readUInt16LE(bodyStart + 2);
      sampleRate = wavBytes.readUInt32LE(bodyStart + 4);
      bitsPerSample = wavBytes.readUInt16LE(bodyStart + 14);
    } else if (id === "data") {
      dataChunk = wavBytes.subarray(bodyStart, bodyEnd);
    }
    offset = bodyEnd + (size & 1);
  }
  assert.equal(audioFormat, 3, "Expected IEEE float32 WAV format (3)");
  assert.equal(bitsPerSample, 32, "Expected 32-bit float WAV");
  assert.equal(channels, CHANNELS, "Unexpected WAV channel count");
  assert.equal(sampleRate, SAMPLE_RATE, "Unexpected WAV sample rate");
  assert.ok(dataChunk !== null, "Missing data chunk in WAV");
  assert.equal(dataChunk.length, TOTAL_FRAMES * CHANNELS * 4, "Unexpected WAV PCM byte length");
  return Buffer.from(dataChunk);
}

function compareParity(nativeBytes, browserBytes, level, label) {
  assert.equal(browserBytes.length, nativeBytes.length, `${label}: byte length mismatch`);
  assert.ok(browserBytes.length > 0, `${label}: empty PCM output`);
  const nativeF32 = new Float32Array(
    nativeBytes.buffer,
    nativeBytes.byteOffset,
    nativeBytes.byteLength / 4,
  );
  const browserF32 = new Float32Array(
    browserBytes.buffer,
    browserBytes.byteOffset,
    browserBytes.byteLength / 4,
  );
  let maxDiff = 0;
  let differingBytes = 0;
  let firstDiffByte = -1;
  for (let i = 0; i < nativeBytes.length; ++i) {
    if (nativeBytes[i] !== browserBytes[i]) {
      if (firstDiffByte === -1) {
        firstDiffByte = i;
      }
      ++differingBytes;
    }
  }
  for (let i = 0; i < nativeF32.length; ++i) {
    assert.ok(Number.isFinite(nativeF32[i]), `${label}: non-finite native sample at ${i}`);
    assert.ok(Number.isFinite(browserF32[i]), `${label}: non-finite browser sample at ${i}`);
    const diff = Math.abs(nativeF32[i] - browserF32[i]);
    if (diff > maxDiff) {
      maxDiff = diff;
    }
  }
  if (level === 3) {
    assert.equal(
      differingBytes,
      0,
      `${label}: expected level-3 bit-identical PCM, got ${differingBytes} differing bytes (first at ${firstDiffByte}, maxDiff=${maxDiff})`,
    );
  } else {
    assert.ok(
      maxDiff <= level2Limit,
      `${label}: level-2 maxDiff=${maxDiff} exceeds limit ${level2Limit} (${qualifiedDoc.level2PeakDiffDbfs} dBFS)`,
    );
  }
  return { differingBytes, maxDiff };
}

// Negative controls for compareParity (section 15 check proof).
{
  const ref = Buffer.alloc(64);
  ref.writeFloatLE(0.5, 0);
  const bitFlipped = Buffer.from(ref);
  bitFlipped[0] ^= 1;
  assert.throws(() => compareParity(ref, bitFlipped, 3, "negative-level3-corrupt"));
  assert.throws(() => compareParity(ref, Buffer.alloc(0), 3, "negative-empty"));

  const noisy = Buffer.from(ref);
  noisy.writeFloatLE(0.5 + 1e-4, 0); // -80 dBFS > -90 dBFS
  assert.throws(() => compareParity(ref, noisy, 2, "negative-level2-over-limit"));
}

// Deterministic planar stereo sample-player test asset.
function buildSamplePlayerPcm() {
  const frames = 1024;
  const planar = new Float32Array(CHANNELS * frames);
  for (let f = 0; f < frames; ++f) {
    planar[f] = Math.fround(0.6 * Math.sin((2 * Math.PI * 330 * f) / SAMPLE_RATE));
    planar[frames + f] = Math.fround(0.4 * Math.cos((2 * Math.PI * 550 * f) / SAMPLE_RATE));
  }
  return planar;
}

const samplePlayerPcm = buildSamplePlayerPcm();
const samplePlayerHash = createHash("sha256")
  .update(Buffer.from(samplePlayerPcm.buffer))
  .digest("hex");

function makeSession() {
  return {
    sampleRate: SAMPLE_RATE,
    quantum: QUANTUM,
    channels: "stereo",
    width: 64,
    height: 64,
    seed: 42,
  };
}

// Build WP16 compiler fixtures covering every single one of the 15 built-in DSP kernels,
// plus a WP06 control-modulated filter fixture (analytic + stateful control + onePole smoothing).
function buildKernelFixtures() {
  const outDesc = { kind: "audio-output", input: "audio", sink: "device" };
  const oscDesc = {
    kind: "dsp",
    kernel: "oscillator",
    stateVersion: 1,
    inputs: [],
    output: "audio",
    params: [
      { property: "frequency", default: 440, smoothing: { kind: "ramp" } },
      { property: "amplitude", default: 0.6, smoothing: { kind: "none" } },
    ],
  };
  const noiseDesc = {
    kind: "dsp",
    kernel: "noise",
    stateVersion: 1,
    inputs: [],
    output: "audio",
    params: [{ property: "amplitude", default: 0.5, smoothing: { kind: "none" } }],
  };

  const fixtures = [];

  const compileFixture = (name, kernelName, graph, descriptors, extras = {}) => {
    const compiled = compileRealtimeGraph({
      graph,
      descriptors,
      outputs: ["out"],
      session: makeSession(),
      revision: 1,
      batchPcm: extras.batchPcm,
    });
    assert.equal(
      compiled.status,
      "ok",
      `WP16 compiler failed for ${name}: ${compiled.status === "error" ? JSON.stringify(compiled.diagnostics) : ""}`,
    );
    const qualified = qualifiedByKernel.get(kernelName);
    assert.ok(qualified, `Kernel ${kernelName} missing from audio-parity-qualified.json`);
    fixtures.push({
      name,
      kernel: kernelName,
      level: qualified.level,
      plan: compiled.plan,
      slots: extras.slots ?? [],
      expectNonZero: true,
      checkMeterNode: extras.checkMeterNode ?? null,
    });
  };

  // 1. oscillator
  compileFixture(
    "oscillator",
    "oscillator",
    {
      nodes: [
        { id: "src", type: "t.Osc", properties: { frequency: 440, amplitude: 0.6 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [{ id: "e1", source: "src", sourceHandle: "audio", target: "out", targetHandle: "audio" }],
    },
    new Map([["t.Osc", oscDesc], ["t.Out", outDesc]]),
  );

  // 2. noise
  compileFixture(
    "noise",
    "noise",
    {
      nodes: [
        { id: "src", type: "t.Noise", properties: { amplitude: 0.5 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [{ id: "e1", source: "src", sourceHandle: "audio", target: "out", targetHandle: "audio" }],
    },
    new Map([["t.Noise", noiseDesc], ["t.Out", outDesc]]),
  );

  // 3. gain
  compileFixture(
    "gain",
    "gain",
    {
      nodes: [
        { id: "src", type: "t.Osc", properties: { frequency: 330, amplitude: 0.8 } },
        { id: "fx", type: "t.Gain", properties: { gain: 0.35 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [
        { id: "e1", source: "src", sourceHandle: "audio", target: "fx", targetHandle: "in" },
        { id: "e2", source: "fx", sourceHandle: "audio", target: "out", targetHandle: "audio" },
      ],
    },
    new Map([
      ["t.Osc", oscDesc],
      [
        "t.Gain",
        {
          kind: "dsp",
          kernel: "gain",
          stateVersion: 1,
          inputs: ["in"],
          output: "audio",
          params: [{ property: "gain", default: 0.35, smoothing: { kind: "ramp" } }],
        },
      ],
      ["t.Out", outDesc],
    ]),
  );

  // 4. mix
  compileFixture(
    "mix",
    "mix",
    {
      nodes: [
        { id: "a", type: "t.Osc", properties: { frequency: 220, amplitude: 0.6 } },
        { id: "b", type: "t.Noise", properties: { amplitude: 0.4 } },
        { id: "fx", type: "t.Mix", properties: { gain_a: 0.7, gain_b: 0.3 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [
        { id: "e1", source: "a", sourceHandle: "audio", target: "fx", targetHandle: "a" },
        { id: "e2", source: "b", sourceHandle: "audio", target: "fx", targetHandle: "b" },
        { id: "e3", source: "fx", sourceHandle: "audio", target: "out", targetHandle: "audio" },
      ],
    },
    new Map([
      ["t.Osc", oscDesc],
      ["t.Noise", noiseDesc],
      [
        "t.Mix",
        {
          kind: "dsp",
          kernel: "mix",
          stateVersion: 1,
          inputs: ["a", "b"],
          output: "audio",
          params: [
            { property: "gain_a", default: 0.7 },
            { property: "gain_b", default: 0.3 },
          ],
        },
      ],
      ["t.Out", outDesc],
    ]),
  );

  // 5..12. All 8 biquad filters fed by noise (broadband signal exercises full filter response)
  const biquadKernels = [
    ["biquad.lowpass", 1200, 1.4, 0],
    ["biquad.highpass", 1800, 0.9, 0],
    ["biquad.bandpass", 1500, 2.5, 0],
    ["biquad.notch", 1000, 3.0, 0],
    ["biquad.allpass", 900, 1.2, 0],
    ["biquad.peaking", 1400, 1.8, 6.0],
    ["biquad.lowshelf", 600, 0.8, 5.5],
    ["biquad.highshelf", 3200, 0.9, -4.5],
  ];
  for (const [kernel, freq, q, gainDb] of biquadKernels) {
    compileFixture(
      kernel,
      kernel,
      {
        nodes: [
          { id: "src", type: "t.Noise", properties: { amplitude: 0.7 } },
          { id: "fx", type: "t.Biquad", properties: { frequency: freq, q, gain_db: gainDb } },
          { id: "out", type: "t.Out", properties: {} },
        ],
        edges: [
          { id: "e1", source: "src", sourceHandle: "audio", target: "fx", targetHandle: "in" },
          { id: "e2", source: "fx", sourceHandle: "audio", target: "out", targetHandle: "audio" },
        ],
      },
      new Map([
        ["t.Noise", noiseDesc],
        [
          "t.Biquad",
          {
            kind: "dsp",
            kernel,
            stateVersion: 1,
            inputs: ["in"],
            output: "audio",
            params: [
              { property: "frequency", default: freq, smoothing: { kind: "onePole", timeConstant: 0.01 } },
              { property: "q", default: q },
              { property: "gain_db", default: gainDb },
            ],
          },
        ],
        ["t.Out", outDesc],
      ]),
    );
  }

  // 13. delay
  compileFixture(
    "delay",
    "delay",
    {
      nodes: [
        { id: "src", type: "t.Osc", properties: { frequency: 523.25, amplitude: 0.7 } },
        { id: "fx", type: "t.Delay", properties: { feedback: 0.45, wet: 0.6, delay_frames: 240 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [
        { id: "e1", source: "src", sourceHandle: "audio", target: "fx", targetHandle: "in" },
        { id: "e2", source: "fx", sourceHandle: "audio", target: "out", targetHandle: "audio" },
      ],
    },
    new Map([
      ["t.Osc", oscDesc],
      [
        "t.Delay",
        {
          kind: "dsp",
          kernel: "delay",
          stateVersion: 1,
          inputs: ["in"],
          output: "audio",
          params: [
            { property: "feedback", default: 0.45 },
            { property: "wet", default: 0.6 },
          ],
          delayFrames: { property: "delay_frames", default: 240 },
        },
      ],
      ["t.Out", outDesc],
    ]),
  );

  // 14. sample-player
  compileFixture(
    "sample-player",
    "sample-player",
    {
      nodes: [
        { id: "batch_src", type: "t.BatchAudio", properties: {} },
        { id: "player", type: "t.Player", properties: { gain: 0.85 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [
        { id: "e1", source: "batch_src", sourceHandle: "audio", target: "player", targetHandle: "buffer" },
        { id: "e2", source: "player", sourceHandle: "audio", target: "out", targetHandle: "audio" },
      ],
    },
    new Map([
      [
        "t.Player",
        {
          kind: "dsp",
          kernel: "sample-player",
          stateVersion: 1,
          inputs: [],
          output: "audio",
          params: [{ property: "gain", default: 0.85 }],
          bufferInput: "buffer",
        },
      ],
      ["t.Out", outDesc],
    ]),
    {
      batchPcm: [
        {
          node: "batch_src",
          output: "audio",
          sampleRate: SAMPLE_RATE,
          channels: "stereo",
          frames: 1024,
          contentHash: samplePlayerHash,
        },
      ],
      slots: [
        {
          id: "slot_batch_src_audio",
          sampleRate: SAMPLE_RATE,
          channels: CHANNELS,
          samples: samplePlayerPcm,
        },
      ],
    },
  );

  // 15. level-meter
  compileFixture(
    "level-meter",
    "level-meter",
    {
      nodes: [
        { id: "src", type: "t.Osc", properties: { frequency: 660, amplitude: 0.5 } },
        { id: "meter", type: "t.Meter", properties: {} },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [
        { id: "e1", source: "src", sourceHandle: "audio", target: "meter", targetHandle: "in" },
        { id: "e2", source: "meter", sourceHandle: "audio", target: "out", targetHandle: "audio" },
      ],
    },
    new Map([
      ["t.Osc", oscDesc],
      [
        "t.Meter",
        {
          kind: "dsp",
          kernel: "level-meter",
          stateVersion: 1,
          inputs: ["in"],
          output: "audio",
          params: [],
        },
      ],
      ["t.Out", outDesc],
    ]),
    { checkMeterNode: 1 },
  );

  // 16. WP06 control-modulated filter (stateful oscillator + damp + remap -> biquad.lowpass with onePole smoothing)
  compileFixture(
    "control-modulated-lowpass",
    "biquad.lowpass",
    {
      nodes: [
        { id: "lfo", type: "t.CtrlOsc", properties: { frequency: 6.0 } },
        { id: "smooth", type: "t.CtrlDamp", properties: { time_constant: 0.02 } },
        {
          id: "cutoff",
          type: "t.CtrlRemap",
          properties: { in_min: -1, in_max: 1, out_min: 300, out_max: 3200 },
        },
        { id: "src", type: "t.Noise", properties: { amplitude: 0.65 } },
        { id: "fx", type: "t.Biquad", properties: { frequency: 1000, q: 1.5, gain_db: 0 } },
        { id: "out", type: "t.Out", properties: {} },
      ],
      edges: [
        { id: "c1", source: "lfo", sourceHandle: "value", target: "smooth", targetHandle: "target" },
        { id: "c2", source: "smooth", sourceHandle: "value", target: "cutoff", targetHandle: "value" },
        { id: "c3", source: "cutoff", sourceHandle: "value", target: "fx", targetHandle: "frequency" },
        { id: "a1", source: "src", sourceHandle: "audio", target: "fx", targetHandle: "in" },
        { id: "a2", source: "fx", sourceHandle: "audio", target: "out", targetHandle: "audio" },
      ],
    },
    new Map([
      [
        "t.CtrlOsc",
        {
          kind: "control",
          op: "oscillator",
          output: "value",
          inputs: [{ property: "frequency", default: 6.0 }],
          stateVersion: 1,
        },
      ],
      [
        "t.CtrlDamp",
        {
          kind: "control",
          op: "damp",
          output: "value",
          inputs: [
            { property: "target", default: 0 },
            { property: "time_constant", default: 0.02 },
          ],
          stateVersion: 1,
        },
      ],
      [
        "t.CtrlRemap",
        {
          kind: "control",
          op: "remap",
          output: "value",
          inputs: [
            { property: "value", default: 0 },
            { property: "in_min", default: -1 },
            { property: "in_max", default: 1 },
            { property: "out_min", default: 300 },
            { property: "out_max", default: 3200 },
          ],
        },
      ],
      ["t.Noise", noiseDesc],
      [
        "t.Biquad",
        {
          kind: "dsp",
          kernel: "biquad.lowpass",
          stateVersion: 1,
          inputs: ["in"],
          output: "audio",
          params: [
            { property: "frequency", default: 1000, smoothing: { kind: "onePole", timeConstant: 0.005 } },
            { property: "q", default: 1.5 },
            { property: "gain_db", default: 0 },
          ],
        },
      ],
      ["t.Out", outDesc],
    ]),
  );

  // Verify every kernel in audio-parity-qualified.json is exercised.
  const covered = new Set(fixtures.map((f) => f.kernel));
  for (const entry of qualifiedDoc.kernels) {
    assert.ok(covered.has(entry.name), `Qualified kernel ${entry.name} has no parity fixture`);
  }
  return fixtures;
}

const fixtures = buildKernelFixtures();
const workDir = mkdtempSync(join(tmpdir(), "realtime-wp24-parity-"));

const pageHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>WP24 AudioWorklet Parity</title>
<script type="importmap">
{
  "imports": {
    "@nodetool-ai/protocol/sha256": "/protocol/sha256.js"
  }
}
</script>
</head>
<body></body>
</html>`;

const wasmJs = readFileSync(join(buildDir, "realtime-audio.mjs"));
const wasmBin = readFileSync(join(buildDir, "realtime-audio.wasm"));
const workletEntry = readFileSync(join(wasmDir, "worklet-entry.mjs"));
const compilerDistDir = join(repoRoot, "packages/realtime-compiler/dist");
const protocolSha256 = readFileSync(join(repoRoot, "packages/protocol/dist/sha256.js"));

const mimeFor = (filePath) => {
  const ext = extname(filePath);
  if (ext === ".js" || ext === ".mjs") { return "text/javascript; charset=utf-8"; }
  if (ext === ".wasm") { return "application/wasm"; }
  if (ext === ".json") { return "application/json; charset=utf-8"; }
  return "application/octet-stream";
};

const server = createServer((req, res) => {
  const url = (req.url ?? "/").split("?")[0];
  const isolated = url === "/isolated";
  const headers = {
    "Cache-Control": "no-store",
    ...(isolated
      ? {
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
        }
      : {}),
    "Cross-Origin-Resource-Policy": "same-origin",
  };

  if (url === "/isolated" || url === "/non-isolated" || url === "/") {
    res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" }).end(pageHtml);
    return;
  }
  if (url === "/realtime-audio.mjs") {
    res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" }).end(wasmJs);
    return;
  }
  if (url === "/realtime-audio.wasm") {
    res.writeHead(200, { ...headers, "Content-Type": "application/wasm" }).end(wasmBin);
    return;
  }
  if (url === "/worklet-entry.mjs") {
    res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" }).end(workletEntry);
    return;
  }
  if (url === "/protocol/sha256.js") {
    res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" }).end(protocolSha256);
    return;
  }
  if (url.startsWith("/dist/")) {
    const rel = url.slice("/dist/".length);
    if (rel.includes("..")) {
      res.writeHead(403).end();
      return;
    }
    const target = join(compilerDistDir, rel);
    if (existsSync(target)) {
      res.writeHead(200, { ...headers, "Content-Type": mimeFor(target) }).end(readFileSync(target));
      return;
    }
  }
  res.writeHead(404).end();
});

let browser;
try {
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  const endpoint = server.address();
  assert.ok(endpoint && typeof endpoint !== "string");
  const baseUrl = `http://127.0.0.1:${endpoint.port}`;

  // 1. Render every fixture natively with nodetool-realtime offline driver.
  const nativeOutputs = new Map();
  for (const fixture of fixtures) {
    const planPath = join(workDir, `${fixture.name}.json`);
    const outDir = join(workDir, `native-${fixture.name}`);
    writeFileSync(planPath, JSON.stringify(fixture.plan));
    const args = ["live", planPath, "--duration", DURATION_FRACTION, "--fps", "60", "--out", outDir];
    if (fixture.slots.length > 0) {
      const slotId = fixture.plan.slots[0].id;
      const slotFile = join(workDir, `${fixture.name}-${slotId}.pcm`);
      const samples = fixture.slots[0].samples;
      const raw = Buffer.alloc(samples.length * 4);
      for (let i = 0; i < samples.length; ++i) {
        raw.writeFloatLE(samples[i], i * 4);
      }
      writeFileSync(slotFile, raw);
      args.push("--slot", `${slotId}=${slotFile}`);
    }
    const run = spawnSync(nativeExecutable, args, { encoding: "utf8", timeout: 60000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, `Native offline failed for ${fixture.name}: ${run.stderr}`);
    const wavBytes = readFileSync(join(outDir, "audio.wav"));
    nativeOutputs.set(fixture.name, parseFloat32Wav(wavBytes));
  }

  // 2. Launch headless Chromium and run all fixtures through BrowserAudioSession + AudioWorklet.
  browser = await chromium.launch({
    channel: process.env.SPIKE_BROWSER ?? "chrome",
    headless: true,
  });

  const isolatedPage = await browser.newPage();
  const pageErrors = [];
  isolatedPage.on("pageerror", (err) => pageErrors.push(err.message));
  await isolatedPage.goto(`${baseUrl}/isolated`);

  const fixturePayload = fixtures.map((f) => ({
    name: f.name,
    plan: f.plan,
    slots: f.slots.map((s) => ({
      id: f.plan.slots[0]?.id ?? s.id,
      sampleRate: s.sampleRate,
      channels: s.channels,
      samples: Array.from(s.samples),
    })),
    checkMeterNode: f.checkMeterNode,
  }));

  const browserResults = await isolatedPage.evaluate(
    async ({ fixtures: list, totalFrames, sampleRate, channels }) => {
      const { BrowserAudioSession } = await import("/dist/browser/BrowserAudioSession.js");
      const { RealtimeAudioWorkletCore } = await import("/dist/browser/RealtimeAudioWorkletCore.js");
      const { default: createWasm } = await import("/realtime-audio.mjs");

      const wasmBytes = await (await fetch("/realtime-audio.wasm")).arrayBuffer();
      const wasmModule = await WebAssembly.compile(wasmBytes);

      const renders = {};
      for (const item of list) {
        const ctx = new OfflineAudioContext(channels, totalFrames, sampleRate);
        const session = await BrowserAudioSession.create(ctx, {
          workletModuleUrl: "/worklet-entry.mjs",
          wasmModule,
          outputChannels: channels,
        });
        const slots = item.slots.map((s) => ({
          id: s.id,
          sampleRate: s.sampleRate,
          channels: s.channels,
          samples: new Float32Array(s.samples),
        }));
        const report = await session.loadPlan(item.plan, slots);
        session.node.connect(ctx.destination);
        const audioBuffer = await ctx.startRendering();
        const stats = await session.getStats();
        session.dispose();

        const interleaved = new Float32Array(totalFrames * channels);
        const ch0 = audioBuffer.getChannelData(0);
        const ch1 = audioBuffer.getChannelData(1);
        for (let f = 0; f < totalFrames; ++f) {
          interleaved[f * 2] = ch0[f];
          interleaved[f * 2 + 1] = ch1[f];
        }
        renders[item.name] = {
          paramTransport: session.paramTransport,
          report,
          stats,
          bytes: Array.from(new Uint8Array(interleaved.buffer)),
        };
      }

      // Variable render quantum FIFO proof inside Chromium against real wasm32 module.
      const fifoFixture = list.find((item) => item.name === "biquad.lowpass");
      const variableQuantumRenders = {};
      for (const [label, sizes] of [
        ["q64", [64]],
        ["q96", [96]],
        ["q100", [100]],
        ["q192", [192]],
        ["q256", [256]],
        ["qMixed", [37, 219, 128, 64, 512]],
      ]) {
        const replies = [];
        const core = new RealtimeAudioWorkletCore(
          { postMessage: (msg) => replies.push(msg) },
          createWasm,
          { wasmModule },
        );
        await new Promise((resolveReady) => {
          const check = () => {
            if (replies.some((m) => m.type === "ready")) { resolveReady(); return; }
            setTimeout(check, 5);
          };
          check();
        });
        core.handleMessage({
          type: "load-plan",
          requestId: 1,
          planJson: JSON.stringify(fifoFixture.plan),
          slots: [],
        });
        const outCh = [new Float32Array(totalFrames), new Float32Array(totalFrames)];
        let cursor = 0;
        let idx = 0;
        while (cursor < totalFrames) {
          const len = Math.min(sizes[idx % sizes.length], totalFrames - cursor);
          ++idx;
          const block = [new Float32Array(len), new Float32Array(len)];
          if (!core.processBlock(block)) {
            throw new Error(`processBlock returned false for ${label}`);
          }
          outCh[0].set(block[0], cursor);
          outCh[1].set(block[1], cursor);
          cursor += len;
        }
        core.dispose();
        const interleaved = new Float32Array(totalFrames * channels);
        for (let f = 0; f < totalFrames; ++f) {
          interleaved[f * 2] = outCh[0][f];
          interleaved[f * 2 + 1] = outCh[1][f];
        }
        variableQuantumRenders[label] = Array.from(new Uint8Array(interleaved.buffer));
      }

      // SharedArrayBuffer param transport + invalid plan rejection proof on isolated page.
      const gainFixture = list.find((item) => item.name === "gain");
      const gainSlot = gainFixture.plan.params.find((p) => p.field === "gain").slot;
      const ctxShared = new OfflineAudioContext(channels, 512, sampleRate);
      const sharedSession = await BrowserAudioSession.create(ctxShared, {
        workletModuleUrl: "/worklet-entry.mjs",
        wasmModule,
        outputChannels: channels,
      });
      await sharedSession.loadPlan(gainFixture.plan);
      let rejectedError = null;
      try {
        await sharedSession.loadPlan({ schemaVersion: 999 });
      } catch (err) {
        rejectedError = err instanceof Error ? err.message : String(err);
      }
      // Active plan must still be usable after invalid reload; raise gain from 0.35 to 0.9 via SharedArrayBuffer.
      sharedSession.setParam(gainSlot, 0.9);
      sharedSession.node.connect(ctxShared.destination);
      const sharedBuf = await ctxShared.startRendering();
      const sharedTail = sharedBuf.getChannelData(0).subarray(256);
      let sharedPeak = 0;
      for (let i = 0; i < sharedTail.length; ++i) {
        sharedPeak = Math.max(sharedPeak, Math.abs(sharedTail[i]));
      }
      const sharedTransport = sharedSession.paramTransport;
      sharedSession.dispose();

      return {
        crossOriginIsolated: window.crossOriginIsolated,
        renders,
        variableQuantumRenders,
        sharedTransport,
        sharedPeak,
        rejectedError,
      };
    },
    {
      fixtures: fixturePayload,
      totalFrames: TOTAL_FRAMES,
      sampleRate: SAMPLE_RATE,
      channels: CHANNELS,
    },
  );

  assert.deepEqual(pageErrors, [], `Page errors on isolated origin: ${pageErrors.join("; ")}`);
  assert.equal(browserResults.crossOriginIsolated, true, "Isolated page must be crossOriginIsolated");
  assert.equal(browserResults.sharedTransport, "shared-memory", "Isolated page must use shared-memory params");
  assert.ok(
    browserResults.sharedPeak > 0.65,
    `Shared-memory param update should raise peak near 0.72 (0.8 * 0.9), got ${browserResults.sharedPeak}`,
  );
  assert.ok(browserResults.rejectedError, "Invalid plan reload must reject with diagnostic");

  // 3. Verify non-isolated page falls back to MessagePort parameter delivery.
  const nonIsolatedPage = await browser.newPage();
  const nonIsolatedErrors = [];
  nonIsolatedPage.on("pageerror", (err) => nonIsolatedErrors.push(err.message));
  await nonIsolatedPage.goto(`${baseUrl}/non-isolated`);

  const gainFixture = fixturePayload.find((item) => item.name === "gain");
  const messageResult = await nonIsolatedPage.evaluate(
    async ({ plan, sampleRate, channels }) => {
      const { BrowserAudioSession } = await import("/dist/browser/BrowserAudioSession.js");
      const wasmBytes = await (await fetch("/realtime-audio.wasm")).arrayBuffer();
      const wasmModule = await WebAssembly.compile(wasmBytes);
      const ctx = new OfflineAudioContext(channels, 512, sampleRate);
      const session = await BrowserAudioSession.create(ctx, {
        workletModuleUrl: "/worklet-entry.mjs",
        wasmModule,
        outputChannels: channels,
      });
      await session.loadPlan(plan);
      const gainSlot = plan.params.find((p) => p.field === "gain").slot;
      session.setParam(gainSlot, 0.9);
      // The param travels over the MessagePort. Port messages arrive in order,
      // so a stats round trip proves the worklet applied it before rendering.
      // Without it a fast render can finish before the message lands.
      await session.getStats();
      session.node.connect(ctx.destination);
      const rendered = await ctx.startRendering();
      const tail = rendered.getChannelData(0).subarray(256);
      let peak = 0;
      for (let i = 0; i < tail.length; ++i) {
        peak = Math.max(peak, Math.abs(tail[i]));
      }
      const transport = session.paramTransport;
      session.dispose();
      return { crossOriginIsolated: window.crossOriginIsolated, transport, peak };
    },
    { plan: gainFixture.plan, sampleRate: SAMPLE_RATE, channels: CHANNELS },
  );

  assert.deepEqual(nonIsolatedErrors, [], `Page errors on non-isolated origin: ${nonIsolatedErrors.join("; ")}`);
  assert.equal(messageResult.crossOriginIsolated, false, "Non-isolated page must not be crossOriginIsolated");
  assert.equal(messageResult.transport, "message", "Non-isolated page must use message param transport");
  assert.ok(
    messageResult.peak > 0.65,
    `Message param update should raise peak near 0.72 (0.8 * 0.9), got ${messageResult.peak}`,
  );

  // 4. Assert parity for every single kernel fixture + control-modulated fixture.
  const summary = [];
  for (const fixture of fixtures) {
    const nativeBytes = nativeOutputs.get(fixture.name);
    const rendered = browserResults.renders[fixture.name];
    assert.ok(rendered, `Missing browser result for ${fixture.name}`);
    const browserBytes = Buffer.from(rendered.bytes);
    const cmp = compareParity(nativeBytes, browserBytes, fixture.level, fixture.name);
    if (fixture.expectNonZero) {
      assert.ok(browserBytes.some((b) => b !== 0), `${fixture.name}: expected non-zero audio output`);
    }
    if (fixture.checkMeterNode !== null) {
      const meter = rendered.stats.meters[fixture.checkMeterNode];
      assert.ok(meter && meter.peak[0] > 0.1 && meter.rms[0] > 0.1, `level-meter stats missing: ${JSON.stringify(meter)}`);
    }
    summary.push({
      fixture: fixture.name,
      kernel: fixture.kernel,
      level: fixture.level,
      differingBytes: cmp.differingBytes,
      maxDiff: cmp.maxDiff,
      bytesCompared: nativeBytes.length,
      sha256: createHash("sha256").update(nativeBytes).digest("hex"),
    });
  }

  // 5. Assert bit-identical variable render quantum FIFO outputs in Chromium.
  const lowpassNative = nativeOutputs.get("biquad.lowpass");
  for (const [label, bytes] of Object.entries(browserResults.variableQuantumRenders)) {
    compareParity(lowpassNative, Buffer.from(bytes), 3, `variable-quantum-${label}`);
  }

  const report = {
    browser: browser.version(),
    platform: process.platform,
    architecture: process.arch,
    sampleRate: SAMPLE_RATE,
    quantum: QUANTUM,
    framesPerFixture: TOTAL_FRAMES,
    fixturesVerified: summary.length,
    qualifiedKernelsCount: qualifiedDoc.kernels.length,
    paramTransportsVerified: {
      isolated: { transport: browserResults.sharedTransport, peak: browserResults.sharedPeak },
      nonIsolated: { transport: messageResult.transport, peak: messageResult.peak },
    },
    variableQuantumSizesVerified: Object.keys(browserResults.variableQuantumRenders),
    negativeControlsPassed: [
      "level3-bit-flip-rejection",
      "empty-output-rejection",
      "level2-over-limit-rejection",
      "invalid-plan-reload-preserves-active-plan",
    ],
    results: summary,
  };

  if (reportOutArg) {
    writeFileSync(resolve(reportOutArg), JSON.stringify(report, null, 2) + "\n");
  }
  console.log(
    `WP24 audio parity PASSED: ${summary.length} fixtures (${qualifiedDoc.kernels.length}/15 kernels level-3 bit-identical), shared-memory & message params, and ${Object.keys(browserResults.variableQuantumRenders).length} variable quantum profiles verified in ${browser.version()}.`,
  );
} finally {
  await browser?.close();
  await new Promise((resolveClose) => server.close(() => resolveClose()));
  rmSync(workDir, { recursive: true, force: true });
}
