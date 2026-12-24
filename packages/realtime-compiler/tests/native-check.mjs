import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import sharp from "sharp";
import { compileRealtimeGraph } from "@nodetool-ai/realtime-compiler";
import {
  realtimeBinary,
  realtimePlatformPackageName,
  runRealtimeOffline
} from "@nodetool-ai/realtime-compiler/native";
import { fixture, expressionFixture, alphaFixture, floatAlphaFixture } from "./fixtures/RenderGraph.ts";
import { checkAudio } from "./native-audio-check.mjs";
import { checkAudioControls } from "./native-control-check.mjs";
import { checkPcmBoundaries } from "./native-pcm-check.mjs";
import { checkMixedPlans } from "./native-mixed-check.mjs";

const rawArgs = process.argv.slice(2);
const audioOnly = rawArgs.includes("--audio-only");
const positional = rawArgs.filter((arg) => arg !== "--audio-only");
assert.ok(
  positional.length <= 1,
  "Usage: native-check.mjs [--audio-only] [executable]"
);

const executable = realtimeBinary(positional[0] ? resolve(positional[0]) : undefined);
assert.ok(
  executable,
  `Cannot locate nodetool-realtime. Pass an executable path, set NODETOOL_REALTIME_PATH, or install ${realtimePlatformPackageName()}.`
);

const root = mkdtempSync(join(tmpdir(), "realtime-compiler-"));
try {
  if (!audioOnly) {
    for (const [name, graph, scale] of [["direct", fixture(), 1], ["expression", expressionFixture(), 0.5]]) {
      const compiled = compileRealtimeGraph(graph);
      assert.equal(compiled.status, "ok", JSON.stringify(compiled));
      const file = join(root, `${name}.json`), output = join(root, name);
      writeFileSync(file, JSON.stringify(compiled.plan));
      const run = (planPath, outputDir) =>
        runRealtimeOffline({
          binaryPath: executable,
          planPath,
          outputDir,
          duration: "0.05",
          fps: "60",
          nullAudio: true,
          timeoutMs: 60_000
        });
      const result = await run(file, output);
      if (!result.ok && result.diagnostic?.node === "$offline" && result.diagnostic.reason === "unsupported") {
        assert.fail(
          `${result.stderr.trim()}\nPass a GPU-enabled nodetool-realtime binary or pass --audio-only to run audio/control/PCM checks.`
        );
      }
      assert.equal(result.ok, true, result.stderr);
      for (let frame = 0; frame < 3; frame++) {
        const { data, info } = await sharp(readFileSync(join(output, `frame-${String(frame).padStart(6, "0")}.png`))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.deepEqual([info.width, info.height, info.channels], [4, 4, 4]);
        const quanta = Math.floor(frame * 48000 / (60 * 128));
        const red = 255 - Math.round(255 * scale * 0.75 * (1 - Math.exp(-quanta * 128 / (48000 * 0.2))));
        for (let byte = 0; byte < 64; byte++) {
          assert.ok(Math.abs(data[byte] - (byte % 4 === 0 ? red : 255)) <= 1, "Compiled graph differs from native pixel reference");
        }
      }
      const invalid = join(root, `${name}-invalid.json`), invalidOutput = join(root, `${name}-invalid-output`);
      writeFileSync(invalid, JSON.stringify({ ...compiled.plan, control: { ...compiled.plan.control, registers: 0 } }));
      const rejected = await run(invalid, invalidOutput);
      assert.equal(rejected.ok, false);
      assert.equal(rejected.exitCode, 1);
      assert.match(rejected.stderr, /register/);
      assert.equal(existsSync(invalidOutput), false);
    }

    const alpha = compileRealtimeGraph(alphaFixture());
    assert.equal(alpha.status, "ok", JSON.stringify(alpha));
    const raw = join(root, "straight.rgba"), alphaFile = join(root, "alpha.json"), alphaOutput = join(root, "alpha");
    const pixels = Buffer.alloc(64);
    for (let pixel = 0; pixel < 16; pixel++) {
      pixels.set(pixel % 2 === 0 ? [204, 102, 51, 128] : [255, 127, 63, 0], pixel * 4);
    }
    writeFileSync(raw, pixels); writeFileSync(alphaFile, JSON.stringify(alpha.plan));
    const alphaRun = (planPath, outputDir) =>
      runRealtimeOffline({
        binaryPath: executable,
        planPath,
        outputDir,
        duration: "0.01",
        fps: "60",
        slots: { [alpha.plan.slots[0].id]: raw },
        nullAudio: true,
        timeoutMs: 60_000
      });
    const converted = await alphaRun(alphaFile, alphaOutput);
    assert.equal(converted.ok, true, converted.stderr);
    const { data, info } = await sharp(join(alphaOutput, "frame-000000.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [4, 4, 4]);
    for (let byte = 0; byte < 64; byte++) {
      const start = byte - byte % 4, coverage = pixels[start + 3];
      const expected = byte % 4 === 3 ? coverage : coverage === 0 ? 0 :
        Math.round((coverage - Math.round(pixels[byte] * coverage / 255)) * 255 / coverage);
      assert.ok(Math.abs(data[byte] - expected) <= 2, "Converted alpha differs from independent quantized pixel reference");
    }
    const bypass = join(root, "alpha-bypass.json"), bypassOutput = join(root, "alpha-bypass");
    writeFileSync(bypass, JSON.stringify({ ...alpha.plan, render: { ...alpha.plan.render, passes: alpha.plan.render.passes.slice(1).map((pass) =>
      ({ ...pass, inputs: { ...pass.inputs, source: alpha.plan.slots[0].id } })) } }));
    const bypassed = await alphaRun(bypass, bypassOutput);
    assert.equal(bypassed.ok, false);
    assert.equal(bypassed.exitCode, 1);
    assert.match(bypassed.stderr, /^invert\/alpha:/m);
    assert.equal(existsSync(bypassOutput), false);

    // Bidirectional rgba16float alpha conversion: load stored IR snapshot directly and verify GPU pixels + negative controls.
    const floatAlpha = compileRealtimeGraph(floatAlphaFixture());
    assert.equal(floatAlpha.status, "ok", JSON.stringify(floatAlpha));
    const floatSnapshotPath = fileURLToPath(new URL("./fixtures/render-float-alpha-plan.json", import.meta.url));
    assert.deepEqual(JSON.parse(readFileSync(floatSnapshotPath, "utf8")), floatAlpha.plan);
    const rawFloat = join(root, "straight-f16.rgba"), floatOutput = join(root, "float-alpha");
    const floatBytes = Buffer.alloc(4 * 4 * 4 * 2);
    const floatView = new DataView(floatBytes.buffer, floatBytes.byteOffset, floatBytes.byteLength);
    const floatSamples = [
      [0.8, 0.4, 0.2, 0.5],
      [1.0, 0.0, 1.0, 1.0],
      [1.0, 0.5, 0.25, 0.0]
    ];
    for (let pixel = 0; pixel < 16; pixel++) {
      const rgba = floatSamples[pixel % 3];
      for (let channel = 0; channel < 4; channel++) {
        floatView.setFloat16((pixel * 4 + channel) * 2, rgba[channel], true);
      }
    }
    writeFileSync(rawFloat, floatBytes);
    const floatRun = (planPath, outputDir) =>
      runRealtimeOffline({
        binaryPath: executable,
        planPath,
        outputDir,
        duration: "0.01",
        fps: "60",
        slots: { [floatAlpha.plan.slots[0].id]: rawFloat },
        nullAudio: true,
        timeoutMs: 60_000
      });
    const floatResult = await floatRun(floatSnapshotPath, floatOutput);
    assert.equal(floatResult.ok, true, floatResult.stderr);
    const floatPng = await sharp(join(floatOutput, "frame-000000.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([floatPng.info.width, floatPng.info.height, floatPng.info.channels], [4, 4, 4]);
    for (let pixel = 0; pixel < 16; pixel++) {
      const expected = pixel % 3 === 0 ? [51, 153, 204, 128] : [0, 0, 0, 0];
      for (let channel = 0; channel < 4; channel++) {
        const actual = floatPng.data[pixel * 4 + channel];
        assert.ok(Math.abs(actual - expected[channel]) <= 2,
          `Float alpha pixel ${pixel} channel ${channel}: got ${actual}, expected ${expected[channel]}`);
      }
    }
    // Negative control 1: bypass float straight->premul conversion.
    const floatBypassIn = join(root, "float-bypass-in.json"), floatBypassInOut = join(root, "float-bypass-in");
    writeFileSync(floatBypassIn, JSON.stringify({
      ...floatAlpha.plan,
      render: {
        ...floatAlpha.plan.render,
        passes: floatAlpha.plan.render.passes.filter((pass) => pass.module !== "alpha.straightToPremul@1")
          .map((pass) => pass.node === "invert" ? { ...pass, inputs: { ...pass.inputs, source: floatAlpha.plan.slots[0].id } } : pass)
      }
    }));
    const floatRejectIn = await floatRun(floatBypassIn, floatBypassInOut);
    assert.equal(floatRejectIn.ok, false);
    assert.equal(floatRejectIn.exitCode, 1);
    assert.match(floatRejectIn.stderr, /^invert\/alpha:/m);
    assert.equal(existsSync(floatBypassInOut), false);
    // Negative control 2: bypass float premul->straight conversion.
    const floatBypassOut = join(root, "float-bypass-out.json"), floatBypassOutDir = join(root, "float-bypass-out");
    writeFileSync(floatBypassOut, JSON.stringify({
      ...floatAlpha.plan,
      render: {
        ...floatAlpha.plan.render,
        passes: floatAlpha.plan.render.passes.filter((pass) => pass.module !== "alpha.premulToStraight@1")
          .map((pass) => pass.node === "key" ? { ...pass, inputs: { ...pass.inputs, source: "invert" } } : pass)
      }
    }));
    const floatRejectOut = await floatRun(floatBypassOut, floatBypassOutDir);
    assert.equal(floatRejectOut.ok, false);
    assert.equal(floatRejectOut.exitCode, 1);
    assert.match(floatRejectOut.stderr, /^key\/alpha:/m);
    assert.equal(existsSync(floatBypassOutDir), false);
  }

  await checkAudio(executable, root);
  await checkAudioControls(executable, root);
  await checkPcmBoundaries(executable, root);
  if (!audioOnly) {
    await checkMixedPlans(executable, root);
    console.log("Compiled render/audio/control/PCM/mixed/float-alpha fixtures match native references; invalid bindings, slots and buffer reuse reject before output.");
  } else {
    console.log("Compiled audio/control/PCM fixtures match native references; invalid bindings, slots and buffer reuse reject before output.");
  }
} finally { rmSync(root, { recursive: true, force: true }); }
