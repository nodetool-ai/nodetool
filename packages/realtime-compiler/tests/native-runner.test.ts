import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileRealtimeGraph } from "../src/index.js";

const fakeCmdScripts = new Map<string, string>();
const recordedKillSignals: Array<NodeJS.Signals | number | undefined> = [];
const recordedCloseSignals: Array<NodeJS.Signals | null> = [];
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn(command: string, args: readonly string[], options?: Parameters<typeof actual.spawn>[2]) {
      const script =
        fakeCmdScripts.get(command) ?? fakeCmdScripts.get(command.replaceAll("\\", "/"));
      const child =
        script !== undefined
          ? actual.spawn(process.execPath, [script, ...args], options ?? {})
          : actual.spawn(command, args, options ?? {});
      const origKill = child.kill.bind(child);
      child.kill = ((sig?: NodeJS.Signals | number) => {
        recordedKillSignals.push(sig);
        return origKill(sig);
      }) as typeof child.kill;
      child.once("close", (_code, termSignal) => {
        recordedCloseSignals.push(termSignal);
      });
      return child;
    }
  };
});
import {
  REALTIME_EXECUTABLE_NAME,
  RealtimeBinaryInvalidError,
  buildRealtimeBenchArgs,
  buildRealtimeOfflineArgs,
  checkRealtimePlan,
  encodePlanarFloat32Pcm,
  parseRealtimeDiagnostic,
  parseRealtimeWav,
  realtimePlatformPackageName,
  requireRealtimeBinary,
  runRealtimeBench,
  runRealtimeOffline
} from "../src/native.js";
import { audioFixture } from "./fixtures/AudioGraph.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  fakeCmdScripts.clear();
  recordedKillSignals.length = 0;
  recordedCloseSignals.length = 0;
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFloat32Wav(
  samples: readonly number[],
  sampleRate: number,
  channels: number,
  extraOddChunk = false
): Uint8Array {
  const dataBytes = samples.length * 4;
  const junkChunkBytes = extraOddChunk ? 8 + 3 + 1 : 0; // "JUNK" + 3-byte payload + 1 pad byte
  const totalBytes = 12 + (8 + 18) + junkChunkBytes + (8 + 4) + (8 + dataBytes);
  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < 4; i++) {
      buf[offset + i] = tag.charCodeAt(i);
    }
  };
  let off = 0;
  writeTag(off, "RIFF");
  view.setUint32(off + 4, totalBytes - 8, true);
  writeTag(off + 8, "WAVE");
  off += 12;

  writeTag(off, "fmt ");
  view.setUint32(off + 4, 18, true);
  view.setUint16(off + 8, 3, true); // IEEE float
  view.setUint16(off + 10, channels, true);
  view.setUint32(off + 12, sampleRate, true);
  view.setUint32(off + 16, sampleRate * channels * 4, true);
  view.setUint16(off + 20, channels * 4, true);
  view.setUint16(off + 22, 32, true);
  view.setUint16(off + 24, 0, true);
  off += 26;

  if (extraOddChunk) {
    writeTag(off, "JUNK");
    view.setUint32(off + 4, 3, true);
    buf[off + 8] = 1;
    buf[off + 9] = 2;
    buf[off + 10] = 3;
    buf[off + 11] = 0; // pad
    off += 12;
  }

  writeTag(off, "fact");
  view.setUint32(off + 4, 4, true);
  view.setUint32(off + 8, samples.length / channels, true);
  off += 12;

  writeTag(off, "data");
  view.setUint32(off + 4, dataBytes, true);
  off += 8;
  for (let i = 0; i < samples.length; i++) {
    view.setFloat32(off + i * 4, samples[i]!, true);
  }
  return buf;
}

describe("CLI argument builders and parsers", () => {
  it("builds offline arguments matching native/realtime/src/offline_cli.cpp", () => {
    expect(
      buildRealtimeOfflineArgs("/tmp/plan.json", {
        outputDir: "/tmp/out"
      })
    ).toEqual([
      "live",
      "/tmp/plan.json",
      "--duration",
      "1",
      "--fps",
      "60",
      "--out",
      "/tmp/out",
      "--null-audio"
    ]);

    expect(
      buildRealtimeOfflineArgs("/tmp/plan.json", {
        outputDir: "/tmp/out",
        duration: "1/2",
        fps: 24,
        nullAudio: false,
        catalogPath: "/tmp/gpu-catalog.json",
        slots: {
          "slot.a": "/tmp/a.f32",
          "slot.b": "/tmp/b.rgba"
        }
      })
    ).toEqual([
      "live",
      "/tmp/plan.json",
      "--duration",
      "1/2",
      "--fps",
      "24",
      "--out",
      "/tmp/out",
      "--catalog",
      "/tmp/gpu-catalog.json",
      "--slot",
      "slot.a=/tmp/a.f32",
      "--slot",
      "slot.b=/tmp/b.rgba"
    ]);

    // Literal "bench" plan filename is resolved so offline_main.cpp does not dispatch liveBenchMain.
    const resolvedBench = buildRealtimeOfflineArgs("bench", { outputDir: "/tmp/out" });
    expect(resolvedBench[1]).toBe(resolve("bench"));
    expect(resolvedBench[1]).not.toBe("bench");
  });

  it("formats numeric duration and fps without scientific notation and capped at 6 decimals (OP23)", () => {
    const ntscArgs = buildRealtimeOfflineArgs("/tmp/plan.json", {
      outputDir: "/tmp/out",
      fps: 30000 / 1001,
      duration: 1 / 3
    });
    expect(ntscArgs[ntscArgs.indexOf("--fps") + 1]).toBe("29.97003");
    expect(ntscArgs[ntscArgs.indexOf("--duration") + 1]).toBe("0.333333");

    const rationalArgs = buildRealtimeOfflineArgs("/tmp/plan.json", {
      outputDir: "/tmp/out",
      fps: "30000/1001",
      duration: "1/3"
    });
    expect(rationalArgs[rationalArgs.indexOf("--fps") + 1]).toBe("30000/1001");
    expect(rationalArgs[rationalArgs.indexOf("--duration") + 1]).toBe("1/3");

    expect(() =>
      buildRealtimeOfflineArgs("/tmp/plan.json", { outputDir: "/tmp/out", duration: 1e-7 })
    ).toThrow(RangeError);
    expect(() =>
      buildRealtimeOfflineArgs("/tmp/plan.json", { outputDir: "/tmp/out", fps: 1e-7 })
    ).toThrow(RangeError);
  });

  it("rejects invalid offline arguments", () => {
    expect(() => buildRealtimeOfflineArgs("", { outputDir: "/tmp/out" })).toThrow(/planPath/);
    expect(() => buildRealtimeOfflineArgs("/tmp/plan.json", { outputDir: "  " })).toThrow(/outputDir/);
    expect(() =>
      buildRealtimeOfflineArgs("/tmp/plan.json", { outputDir: "/tmp/out", duration: 0 })
    ).toThrow(RangeError);
    expect(() =>
      buildRealtimeOfflineArgs("/tmp/plan.json", { outputDir: "/tmp/out", duration: 601 })
    ).toThrow(RangeError);
    expect(() =>
      buildRealtimeOfflineArgs("/tmp/plan.json", { outputDir: "/tmp/out", fps: Number.NaN })
    ).toThrow(RangeError);
    expect(() =>
      buildRealtimeOfflineArgs("/tmp/plan.json", {
        outputDir: "/tmp/out",
        slots: { "bad=id": "/tmp/a.f32" }
      })
    ).toThrow(/Invalid slot id/);
  });

  it("builds live bench arguments matching native/realtime/src/live_bench.cpp", () => {
    expect(
      buildRealtimeBenchArgs("/tmp/plan.json", {
        profile: "stall",
        seconds: 6,
        fps: 60,
        nullAudio: true,
        nullGpu: true,
        budgetPath: "/tmp/budget.json",
        jsonOutputPath: "/tmp/report.json"
      })
    ).toEqual([
      "live",
      "bench",
      "/tmp/plan.json",
      "--profile",
      "stall",
      "--seconds",
      "6",
      "--fps",
      "60",
      "--null-audio",
      "--null-gpu",
      "--budget",
      "/tmp/budget.json",
      "--json",
      "/tmp/report.json"
    ]);

    expect(() =>
      buildRealtimeBenchArgs("/tmp/plan.json", {
        profile: "invalid" as never,
        seconds: 1
      })
    ).toThrow(/Unknown bench profile/);
    expect(() =>
      buildRealtimeBenchArgs("/tmp/plan.json", { profile: "idle", seconds: 0 })
    ).toThrow(RangeError);
    expect(() =>
      buildRealtimeBenchArgs("/tmp/plan.json", { profile: "idle", seconds: 1, fps: 500 })
    ).toThrow(RangeError);
  });

  it("parses native diagnostics from stderr", () => {
    expect(
      parseRealtimeDiagnostic("$offline/unsupported: Render export requires NT_REALTIME_OFFLINE_GPU=ON\n")
    ).toEqual({
      node: "$offline",
      reason: "unsupported",
      detail: "Render export requires NT_REALTIME_OFFLINE_GPU=ON"
    });
    expect(parseRealtimeDiagnostic("gain/buffer_liveness: overlap on buffer 0\n")).toEqual({
      node: "gain",
      reason: "buffer_liveness",
      detail: "overlap on buffer 0"
    });
    expect(parseRealtimeDiagnostic("Usage: <runner> live plan.json ...\n")).toBeNull();
  });

  it("parses float32 WAV chunks honoring RIFF word-alignment padding", () => {
    const samples = [0.25, -0.5, 0.75, -1, 0.125, 0.5];
    const wav = makeFloat32Wav(samples, 48000, 2, true);
    const parsed = parseRealtimeWav(wav);
    expect(parsed.audioFormat).toBe(3);
    expect(parsed.bitsPerSample).toBe(32);
    expect(parsed.sampleRate).toBe(48000);
    expect(parsed.channels).toBe(2);
    expect(parsed.frames).toBe(3);
    expect(Array.from(parsed.samples)).toEqual(samples);

    expect(() => parseRealtimeWav(new Uint8Array(4))).toThrow(/shorter than 12/);
    const badMagic = new Uint8Array(wav);
    badMagic[0] = 0;
    expect(() => parseRealtimeWav(badMagic)).toThrow(/RIFF\/WAVE/);
  });

  it("rejects WAV chunks truncated on or between frame boundaries (CA21)", () => {
    const twoFrameMono = makeFloat32Wav([0.25, 0.5], 48000, 1);
    const frameBoundaryTruncated = twoFrameMono.slice(0, twoFrameMono.byteLength - 4);
    expect(() => parseRealtimeWav(frameBoundaryTruncated)).toThrow(/truncated/i);

    const midFrameTruncated = twoFrameMono.slice(0, twoFrameMono.byteLength - 2);
    expect(() => parseRealtimeWav(midFrameTruncated)).toThrow(/truncated/i);

    const truncatedFmt = twoFrameMono.slice(0, 12 + 8 + 16);
    expect(() => parseRealtimeWav(truncatedFmt)).toThrow(/truncated/i);
  });

  it("encodes planar float32 little-endian PCM and validates bounds", () => {
    const left = new Float32Array([0.25, -0.5, 0.75]);
    const right = new Float32Array([-0.125, 0.375, -0.625]);
    const bytes = encodePlanarFloat32Pcm([left, right]);
    expect(bytes.byteLength).toBe(2 * 3 * 4);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getFloat32(0, true)).toBe(0.25);
    expect(view.getFloat32(4, true)).toBe(-0.5);
    expect(view.getFloat32(8, true)).toBe(0.75);
    expect(view.getFloat32(12, true)).toBe(-0.125);
    expect(view.getFloat32(16, true)).toBe(0.375);
    expect(view.getFloat32(20, true)).toBe(-0.625);

    expect(() => encodePlanarFloat32Pcm([])).toThrow(RangeError);
    expect(() => encodePlanarFloat32Pcm([new Float32Array(0)])).toThrow(RangeError);
    expect(() => encodePlanarFloat32Pcm([new Float32Array(2), new Float32Array(3)])).toThrow(RangeError);
    expect(() => encodePlanarFloat32Pcm([new Float32Array([Number.NaN])])).toThrow(/Non-finite/);
  });
});

function createFakeRealtimePackage(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { pkgDir: string; binaryPath: string } {
  const pkgDir = makeTempDir("nodetool-rt-pkg-");
  const binDir = join(pkgDir, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({
      name: realtimePlatformPackageName(platform, arch),
      version: "0.8.21"
    }),
    "utf8"
  );
  const scriptPath = join(binDir, "fake-realtime.mjs");
  const binaryPath = join(
    binDir,
    platform === "win32" ? "nodetool-realtime.exe" : "nodetool-realtime"
  );
  const script = `import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.env.FAKE_RT_LEAK_GRANDCHILD_MS) {
  const leakMs = Number(process.env.FAKE_RT_LEAK_GRANDCHILD_MS);
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, " + leakMs + ")"], {
    stdio: ["ignore", 1, 2],
    detached: process.platform !== "win32",
    windowsHide: true
  });
  if (process.env.FAKE_RT_GRANDCHILD_PID_FILE && sleeper.pid !== undefined) {
    writeFileSync(process.env.FAKE_RT_GRANDCHILD_PID_FILE, String(sleeper.pid), "utf8");
  }
  sleeper.unref();
}

const args = process.argv.slice(2);
if (process.env.FAKE_RT_MODE === "ignore-sigterm") {
  process.on("SIGTERM", () => {
    // Intentionally ignore SIGTERM to verify SIGKILL escalation.
    if (process.env.FAKE_RT_SIGTERM_FILE) {
      writeFileSync(process.env.FAKE_RT_SIGTERM_FILE, "SIGTERM", "utf8");
    }
  });
  const planPath = args[1];
  if (process.env.FAKE_RT_PLAN_PATH_FILE && planPath) {
    writeFileSync(process.env.FAKE_RT_PLAN_PATH_FILE, planPath, "utf8");
  }
  if (process.env.FAKE_RT_PID_FILE) {
    writeFileSync(process.env.FAKE_RT_PID_FILE, String(process.pid), "utf8");
  }
  if (process.env.FAKE_RT_READY_FILE) {
    writeFileSync(process.env.FAKE_RT_READY_FILE, String(process.pid), "utf8");
  }
  setTimeout(() => {}, 60_000);
} else if (process.env.FAKE_RT_MODE === "hang") {
  if (process.env.FAKE_RT_PID_FILE) {
    writeFileSync(process.env.FAKE_RT_PID_FILE, String(process.pid), "utf8");
  }
  if (process.env.FAKE_RT_READY_FILE) {
    writeFileSync(process.env.FAKE_RT_READY_FILE, String(process.pid), "utf8");
  }
  setTimeout(() => {}, 60_000);
} else if (process.env.FAKE_RT_MODE === "flood-output") {
  const outRepeat = Number(process.env.FAKE_RT_OUT_REPEAT ?? "1200");
  const errRepeat = Number(process.env.FAKE_RT_ERR_REPEAT ?? "1200");
  process.stdout.end("HEAD-OUT-" + "😀".repeat(outRepeat) + "-TAIL-OUT", () => {
    process.stderr.end("HEAD-ERR-" + "é".repeat(errRepeat) + "-TAIL-ERR", () => {
      process.exit(2);
    });
  });
} else if (args[0] === "live" && args[1] === "bench") {
  const planPath = args[2];
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  const getFlag = (flag) => {
    const idx = args.indexOf(flag);
    return idx === -1 ? undefined : args[idx + 1];
  };
  const profile = getFlag("--profile");
  const seconds = Number(getFlag("--seconds"));
  const budgetPath = getFlag("--budget");
  const jsonPath = getFlag("--json");
  if (process.env.FAKE_RT_MODE === "bench-error") {
    process.stderr.write("The gpu profile needs a GPU-enabled build\\n");
    process.exit(2);
  }
  const report = {
    profile,
    seconds,
    audio: {
      quanta: 10,
      renderedQuanta: 10,
      meanRenderMs: 0.1,
      maxRenderMs: 0.2,
      p999RenderMs: 0.2,
      quantaOverBudget: 0,
      longestOverBudgetRun: 0,
      underruns: 0,
      missingFrames: 0,
      minRingFillFrames: 512,
      devicePeriodFrames: 256,
      nonFiniteSamples: 0,
      planSwaps: plan.revision ?? 1
    },
    frames: {
      adapter: "null",
      targetFps: Number(getFlag("--fps") ?? 60),
      framesRendered: 6,
      missedRefreshes: 0,
      visualClockCorrections: 0,
      meanIntervalMs: 16.6,
      p999IntervalMs: 17.0,
      maxIntervalMs: 17.0,
      measuredRefreshPeriodMs: 16.67,
      batchUnitsSubmitted: 0,
      batchUnitsCompleted: 0,
      maxBatchesAheadOfFrame: 0,
      renderScale: 1,
      scaleStepDowns: 0,
      scaleStepUps: 0,
      pollCycles: 20,
      deviceLost: false
    },
    worker: { stalls: 0, planUpdates: 0 }
  };
  let misses = [];
  if (budgetPath) {
    const budget = JSON.parse(readFileSync(budgetPath, "utf8"));
    if (budget.audio?.meanRenderMs !== undefined && report.audio.meanRenderMs > budget.audio.meanRenderMs) {
      misses.push("mean render time 0.1 ms > " + budget.audio.meanRenderMs + " ms");
    }
    report.budget = { file: budgetPath, misses };
  }
  const serialized = JSON.stringify(report, null, 2) + "\\n";
  if (jsonPath) {
    writeFileSync(jsonPath, serialized, "utf8");
  }
  process.stdout.write(serialized);
  for (const miss of misses) {
    process.stderr.write("budget miss: " + miss + "\\n");
  }
  process.exit(misses.length === 0 ? 0 : 1);
} else if (args[0] === "live") {
  const planPath = args[1];
  const getFlag = (flag) => {
    const idx = args.indexOf(flag);
    return idx === -1 ? undefined : args[idx + 1];
  };
  const catalog = getFlag("--catalog");
  const outDir = getFlag("--out");
  const duration = getFlag("--duration") ?? "1";
  const fps = getFlag("--fps") ?? "60";
  const slots = [];
  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--slot") {
      const [id, file] = args[++i].split("=");
      slots.push(
        process.env.FAKE_RT_ARGS_FILE
          ? { id, file, bytes: readFileSync(file).byteLength }
          : { id, bytes: readFileSync(file).byteLength }
      );
    }
  }
  if (process.env.FAKE_RT_ARGS_FILE) {
    writeFileSync(
      process.env.FAKE_RT_ARGS_FILE,
      JSON.stringify({ cwd: process.cwd(), args, planPath, outDir, catalog, slots }),
      "utf8"
    );
  }
  if (process.env.FAKE_RT_MODE === "diag") {
    process.stderr.write("gain/register: audio control register missing\\n");
    process.exit(1);
  }
  if (process.env.FAKE_RT_MODE === "cli-error") {
    process.stderr.write("Unknown argument: --bogus\\n");
    process.exit(2);
  }
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  mkdirSync(outDir);
  const sampleRate = plan.session.sampleRate;
  const channels = plan.session.channels === "mono" ? 1 : 2;
  const imageFrames = process.env.FAKE_RT_IMAGE_FRAMES ? Number(process.env.FAKE_RT_IMAGE_FRAMES) : 0;
  const wav = Buffer.alloc(58 + 4 * channels * 4);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(18, 16);
  wav.writeUInt16LE(3, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * 4, 28);
  wav.writeUInt16LE(channels * 4, 32);
  wav.writeUInt16LE(32, 34);
  wav.writeUInt16LE(0, 36);
  wav.write("fact", 38);
  wav.writeUInt32LE(4, 42);
  wav.writeUInt32LE(4, 46);
  wav.write("data", 50);
  wav.writeUInt32LE(4 * channels * 4, 54);
  wav.writeFloatLE(0.5, 58);
  writeFileSync(join(outDir, "audio.wav"), wav);
  for (let i = 0; i < imageFrames; i++) {
    writeFileSync(join(outDir, "frame-" + String(i).padStart(6, "0") + ".png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }
  const manifest = {
    schemaVersion: 1,
    mode: imageFrames > 0 ? "offline-render" : "offline-audio",
    duration,
    fps,
    sampleRate,
    channels,
    samples: 4,
    controlFrames: 1,
    imageFrames,
    quanta: 1,
    sanitizedSamples: 0,
    audioFiles: ["audio.wav"]
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\\n");
  process.stdout.write("Exported 4 samples per channel and evaluated 1 control frames; slots=" + JSON.stringify(slots) + "\\n");
  process.exit(0);
} else {
  process.stderr.write("Usage: <runner> live plan.json ...\\n");
  process.exit(2);
}
`;
  writeFileSync(scriptPath, script, "utf8");
  if (process.platform === "win32") {
    // Create bin/nodetool-realtime.exe so requireRealtimeBinary() finds the Windows executable;
    // the test-only spawn mock redirects this path to `node fake-realtime.mjs`.
    writeFileSync(binaryPath, "", "utf8");
    fakeCmdScripts.set(binaryPath, scriptPath);
  } else {
    writeFileSync(binaryPath, `#!/usr/bin/env node\n${script}`, "utf8");
    chmodSync(binaryPath, 0o755);
  }
  return { pkgDir, binaryPath };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitForFile(path: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const content = readFileSync(path, "utf8").trim();
      if (content) {
        return content;
      }
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for file: ${path}`);
}

const FAKE_RT_TEST_ENV_KEYS: readonly string[] = [
  "FAKE_RT_MODE",
  "FAKE_RT_IMAGE_FRAMES",
  "FAKE_RT_ARGS_FILE",
  "FAKE_RT_PID_FILE",
  "FAKE_RT_READY_FILE",
  "FAKE_RT_SIGTERM_FILE",
  "FAKE_RT_PLAN_PATH_FILE",
  "FAKE_RT_OUT_REPEAT",
  "FAKE_RT_ERR_REPEAT",
  "FAKE_RT_LEAK_GRANDCHILD_MS",
  "FAKE_RT_GRANDCHILD_PID_FILE"
];

describe("nodetool-realtime execution helpers", () => {
  it("resolves via @nodetool-ai/daemon-<target>, stages plan + byte slots, and reads manifest/WAV/frames", async () => {
    const { pkgDir, binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-out-");
    const outputDir = join(work, "render");
    const pcmBytes = encodePlanarFloat32Pcm([
      new Float32Array([0.25, -0.25]),
      new Float32Array([0.5, -0.5])
    ]);

    const result = await runRealtimeOffline({
      plan: compiled.plan,
      outputDir,
      duration: "0.01",
      fps: "60",
      slots: { "sample.in": pcmBytes },
      env: { ...process.env, FAKE_RT_IMAGE_FRAMES: "2" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS,
      binaryOptions: {
        env: {},
        execPath: "/nonexistent/node",
        resolvePackageDir: () => pkgDir
      }
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.binaryPath).toBe(binaryPath);
    expect(result.manifest.mode).toBe("offline-render");
    expect(result.manifest.samples).toBe(4);
    expect(result.audioFilePaths).toEqual([join(outputDir, "audio.wav")]);
    expect(result.frameFilePaths).toEqual([
      join(outputDir, "frame-000000.png"),
      join(outputDir, "frame-000001.png")
    ]);
    expect(result.stdout).toContain(`"id":"sample.in","bytes":${pcmBytes.byteLength}`);

    const wav = parseRealtimeWav(readFileSync(result.audioFilePaths[0]!));
    expect(wav.sampleRate).toBe(48000);
    expect(wav.channels).toBe(2);
    expect(wav.frames).toBe(4);
    expect(wav.samples[0]).toBe(0.5);
  });

  it("returns structured diagnostics on exit 1 and null diagnostic on exit 2", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-fail-");

    const diagResult = await runRealtimeOffline({
      binaryPath,
      plan: compiled.plan,
      outputDir: join(work, "diag"),
      env: { ...process.env, FAKE_RT_MODE: "diag" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(diagResult.ok).toBe(false);
    if (!diagResult.ok) {
      expect(diagResult.exitCode).toBe(1);
      expect(diagResult.diagnostic).toEqual({
        node: "gain",
        reason: "register",
        detail: "audio control register missing"
      });
    }

    const cliResult = await runRealtimeOffline({
      binaryPath,
      plan: compiled.plan,
      outputDir: join(work, "cli"),
      env: { ...process.env, FAKE_RT_MODE: "cli-error" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(cliResult.ok).toBe(false);
    if (!cliResult.ok) {
      expect(cliResult.exitCode).toBe(2);
      expect(cliResult.diagnostic).toBeNull();
      expect(cliResult.stderr).toContain("Unknown argument");
    }
  });

  it("checkRealtimePlan validates a plan in an auto-cleaned temp directory", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }

    const ok = await checkRealtimePlan({ binaryPath, plan: compiled.plan });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.manifest.mode).toBe("offline-audio");
    }

    const bad = await checkRealtimePlan({
      binaryPath,
      plan: compiled.plan,
      env: { ...process.env, FAKE_RT_MODE: "diag" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.diagnostic?.reason).toBe("register");
    }
  });

  it("runRealtimeBench handles pass (0), budget miss with report (1), and runtime error (2)", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-bench-");
    const jsonOut = join(work, "bench.json");

    const passed = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "idle",
      seconds: 0.5,
      nullAudio: true,
      nullGpu: true,
      budget: { audio: { meanRenderMs: 1.5 } },
      jsonOutputPath: jsonOut
    });
    expect(passed.ok).toBe(true);
    if (passed.ok) {
      expect(passed.budgetPassed).toBe(true);
      expect(passed.budgetMisses).toEqual([]);
      expect(passed.report.profile).toBe("idle");
      expect(passed.report.audio.underruns).toBe(0);
      expect(existsSync(jsonOut)).toBe(true);
    }

    const missed = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "idle",
      seconds: 0.5,
      nullAudio: true,
      nullGpu: true,
      budget: { audio: { meanRenderMs: 0.01 } }
    });
    expect(missed.ok).toBe(false);
    if (!missed.ok) {
      expect(missed.exitCode).toBe(1);
      expect(missed.budgetPassed).toBe(false);
      expect(missed.report?.profile).toBe("idle");
      expect(missed.budgetMisses).toEqual(["mean render time 0.1 ms > 0.01 ms"]);
    }

    const errored = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "gpu",
      seconds: 0.5,
      env: { ...process.env, FAKE_RT_MODE: "bench-error" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(errored.ok).toBe(false);
    if (!errored.ok) {
      expect(errored.exitCode).toBe(2);
      expect(errored.report).toBeNull();
      expect(errored.stderr).toContain("GPU-enabled build");
    }
  });

  it("resolves relative paths against options.cwd before spawning and reading output (CA15/OP8)", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const childCwd = makeTempDir("nodetool-rt-cwd-");
    const planFile = join(childCwd, "bench");
    const catalogFile = join(childCwd, "catalog.json");
    const slotFile = join(childCwd, "slot.bin");
    const argsFile = join(childCwd, "args.json");
    writeFileSync(planFile, JSON.stringify(compiled.plan), "utf8");
    writeFileSync(catalogFile, "{}", "utf8");
    writeFileSync(slotFile, encodePlanarFloat32Pcm([new Float32Array([0.1]), new Float32Array([0.2])]));

    const result = await runRealtimeOffline({
      binaryPath,
      cwd: childCwd,
      planPath: "bench",
      outputDir: "render",
      catalogPath: "catalog.json",
      slots: { "sample.in": "slot.bin" },
      env: { ...process.env, FAKE_RT_ARGS_FILE: argsFile },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const expectedOut = resolve(childCwd, "render");
    expect(result.outputDir).toBe(expectedOut);
    expect(result.audioFilePaths).toEqual([join(expectedOut, "audio.wav")]);
    expect(existsSync(join(expectedOut, "manifest.json"))).toBe(true);

    const captured = JSON.parse(readFileSync(argsFile, "utf8")) as {
      planPath: string;
      outDir: string;
      catalog: string;
      slots: { file: string }[];
    };
    expect(captured.planPath).toBe(resolve(childCwd, "bench"));
    expect(captured.outDir).toBe(expectedOut);
    expect(captured.catalog).toBe(resolve(childCwd, "catalog.json"));
    expect(captured.slots[0]?.file).toBe(resolve(childCwd, "slot.bin"));
  });

  it("scales default offline timeout with duration and fps while honoring explicit timeoutMs (OP26)", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-timeout-");
    const observedDelays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (typeof ms === "number") {
        observedDelays.push(ms);
      }
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    await runRealtimeOffline({
      binaryPath,
      plan: compiled.plan,
      outputDir: join(work, "long-60"),
      duration: 600,
      fps: 60
    });
    const delayAt60Fps = Math.max(...observedDelays);
    expect(delayAt60Fps).toBeGreaterThan(60_000);

    observedDelays.length = 0;
    await runRealtimeOffline({
      binaryPath,
      plan: compiled.plan,
      outputDir: join(work, "long-240"),
      duration: 600,
      fps: 240
    });
    const delayAt240Fps = Math.max(...observedDelays);
    expect(delayAt240Fps).toBeGreaterThan(delayAt60Fps);

    observedDelays.length = 0;
    await runRealtimeOffline({
      binaryPath,
      plan: compiled.plan,
      outputDir: join(work, "explicit"),
      duration: 600,
      fps: 240,
      timeoutMs: 5_000
    });
    expect(observedDelays).toContain(5_000);
    expect(Math.max(...observedDelays)).toBe(5_000);
    spy.mockRestore();
  });

  it("clamps oversized finite timeouts to 2^31-1 ms and disables timer on Infinity (OP2-11/CB2-15)", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-timeout-clamp-");
    const observedDelays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (typeof ms === "number") {
        observedDelays.push(ms);
      }
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    try {
      const largeClockResult = await runRealtimeOffline({
        binaryPath,
        plan: compiled.plan,
        outputDir: join(work, "large-clock"),
        duration: "3000000",
        fps: "100"
      });
      expect(largeClockResult.ok).toBe(true);
      expect(observedDelays).toContain(2_147_483_647);
      expect(Math.max(...observedDelays)).toBeLessThanOrEqual(2_147_483_647);

      observedDelays.length = 0;
      const infiniteTimeoutResult = await checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        timeoutMs: Number.POSITIVE_INFINITY,
        pipeCloseGraceMs: 2_345
      });
      expect(infiniteTimeoutResult.ok).toBe(true);
      expect(observedDelays.filter((ms) => ms !== 2_345)).toEqual([]);

      observedDelays.length = 0;
      const explicitOverflowResult = await checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        timeoutMs: 3_000_000_000
      });
      expect(explicitOverflowResult.ok).toBe(true);
      expect(observedDelays).toContain(2_147_483_647);
      expect(Math.max(...observedDelays)).toBeLessThanOrEqual(2_147_483_647);
    } finally {
      spy.mockRestore();
    }
  });

  it("creates a resolvable bin/nodetool-realtime.exe fixture on win32 (CB2-4)", () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    try {
      const { pkgDir, binaryPath } = createFakeRealtimePackage("win32", "x64");
      expect(binaryPath).toMatch(/nodetool-realtime\.exe$/);
      const resolved = requireRealtimeBinary(undefined, {
        platform: "win32",
        arch: "x64",
        env: {},
        execPath: "C:\\nonexistent\\node.exe",
        exists: (p) => existsSync(p.replaceAll("\\", "/")),
        readFile: (p) => readFileSync(p.replaceAll("\\", "/"), "utf8"),
        resolvePackageDir: () => pkgDir
      });
      expect(resolved.replaceAll("\\", "/")).toBe(binaryPath.replaceAll("\\", "/"));
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("F3/ASTRA-2/SOL-3: rejects relative and bare NODETOOL_REALTIME_PATH before spawning even when a CWD/PATH decoy executable exists", async () => {
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const decoyDir = makeTempDir("nodetool-rt-runner-decoy-");
    const markerFile = join(decoyDir, "decoy-ran.marker");
    const exeName = REALTIME_EXECUTABLE_NAME;
    const decoyExe = join(decoyDir, exeName);
    const bareName = "custom-realtime";
    const bareDecoy = join(decoyDir, bareName);
    const payload = `#!/bin/sh\ntouch "${markerFile}"\nexit 0\n`;
    writeFileSync(decoyExe, payload, "utf8");
    writeFileSync(bareDecoy, payload, "utf8");
    if (process.platform !== "win32") {
      chmodSync(decoyExe, 0o755);
      chmodSync(bareDecoy, 0o755);
    }

    const prevCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      await expect(
        runRealtimeOffline({
          plan: compiled.plan,
          outputDir: join(decoyDir, "out-rel"),
          cwd: decoyDir,
          env: {
            ...process.env,
            PATH: decoyDir,
            NODETOOL_REALTIME_PATH: `./${exeName}`
          }
        })
      ).rejects.toBeInstanceOf(RealtimeBinaryInvalidError);

      await expect(
        runRealtimeBench({
          plan: compiled.plan,
          profile: "idle",
          seconds: 0.1,
          cwd: decoyDir,
          env: {
            ...process.env,
            PATH: decoyDir,
            NODETOOL_REALTIME_PATH: bareName
          }
        })
      ).rejects.toBeInstanceOf(RealtimeBinaryInvalidError);

      await expect(
        checkRealtimePlan({
          binaryPath: `./${exeName}`,
          plan: compiled.plan,
          cwd: decoyDir,
          env: { ...process.env, PATH: decoyDir }
        })
      ).rejects.toBeInstanceOf(RealtimeBinaryInvalidError);

      expect(existsSync(markerFile)).toBe(false);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("supports AbortSignal cancellation and timeout enforcement with PID exit and temp cleanup (CA1/OP1/OP27/CA2-15)", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      checkRealtimePlan({ binaryPath, plan: compiled.plan, signal: preAborted.signal })
    ).rejects.toMatchObject({ name: "AbortError" });

    const beforeDirs = new Set(
      readdirSync(tmpdir()).filter((name) => name.startsWith("nodetool-realtime-"))
    );

    const pidDir = makeTempDir("nodetool-rt-pids-");
    const abortPidFile = join(pidDir, "abort.pid");
    const abortReadyFile = join(pidDir, "abort.ready");
    const active = new AbortController();
    const abortPromise = checkRealtimePlan({
      binaryPath,
      plan: compiled.plan,
      signal: active.signal,
      env: {
        ...process.env,
        FAKE_RT_MODE: "hang",
        FAKE_RT_PID_FILE: abortPidFile,
        FAKE_RT_READY_FILE: abortReadyFile
      },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    void abortPromise.catch(() => {});
    const abortPid = Number(await waitForFile(abortReadyFile));
    active.abort();
    await expect(abortPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(isPidAlive(abortPid)).toBe(false);

    // Wait for child readiness before triggering timeout so slow CI startup never races PID creation.
    const timeoutPidFile = join(pidDir, "timeout.pid");
    const timeoutReadyFile = join(pidDir, "timeout.ready");
    const realSetTimeout = globalThis.setTimeout;
    let triggerTimeout: (() => void) | undefined;
    let capturedHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      const handle = realSetTimeout(fn, ms, ...args);
      if (ms === 10_000) {
        triggerTimeout = () => fn(...args);
        capturedHandle = handle;
      }
      return handle;
    }) as typeof setTimeout);
    try {
      const timeoutPromise = checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        timeoutMs: 10_000,
        env: {
          ...process.env,
          FAKE_RT_MODE: "hang",
          FAKE_RT_PID_FILE: timeoutPidFile,
          FAKE_RT_READY_FILE: timeoutReadyFile
        },
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      });
      void timeoutPromise.catch(() => {});
      const timeoutPid = Number(await waitForFile(timeoutReadyFile));
      expect(triggerTimeout).toBeDefined();
      clearTimeout(capturedHandle);
      triggerTimeout!();
      await expect(timeoutPromise).rejects.toMatchObject({ code: "ETIMEDOUT" });
      expect(Number(readFileSync(timeoutPidFile, "utf8").trim())).toBe(timeoutPid);
      expect(isPidAlive(timeoutPid)).toBe(false);
    } finally {
      timeoutSpy.mockRestore();
    }

    // Also verify real wall-clock timeout expiry without assuming child startup completes before deadline.
    await expect(
      checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        timeoutMs: 150,
        env: { ...process.env, FAKE_RT_MODE: "hang" },
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      })
    ).rejects.toMatchObject({ code: "ETIMEDOUT" });

    const afterDirs = readdirSync(tmpdir()).filter(
      (name) => name.startsWith("nodetool-realtime-") && !beforeDirs.has(name)
    );
    expect(afterDirs).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "escalates to SIGKILL when child ignores SIGTERM and removes staging dir only after exit (CA1/OP1/CA2-15)",
    async () => {
      const { binaryPath } = createFakeRealtimePackage();
      const compiled = compileRealtimeGraph(audioFixture());
      expect(compiled.status).toBe("ok");
      if (compiled.status !== "ok") {
        return;
      }

      const work = makeTempDir("nodetool-rt-sigkill-");
      const abortPidFile = join(work, "abort.pid");
      const abortReadyFile = join(work, "abort.ready");
      const abortSigtermFile = join(work, "abort.sigterm");
      const planPathFile = join(work, "plan-path.txt");
      const controller = new AbortController();
      recordedKillSignals.length = 0;
      recordedCloseSignals.length = 0;

      const abortPromise = runRealtimeOffline({
        binaryPath,
        plan: compiled.plan,
        outputDir: join(work, "out-abort"),
        signal: controller.signal,
        env: {
          ...process.env,
          FAKE_RT_MODE: "ignore-sigterm",
          FAKE_RT_PID_FILE: abortPidFile,
          FAKE_RT_READY_FILE: abortReadyFile,
          FAKE_RT_SIGTERM_FILE: abortSigtermFile,
          FAKE_RT_PLAN_PATH_FILE: planPathFile
        },
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      });
      void abortPromise.catch(() => {});

      // Wait until the SIGTERM trap is installed and readiness is published before aborting.
      const abortPid = Number(await waitForFile(abortReadyFile));
      const stagedPlanPath = readFileSync(planPathFile, "utf8").trim();
      expect(Number(readFileSync(abortPidFile, "utf8").trim())).toBe(abortPid);
      controller.abort();
      await expect(abortPromise).rejects.toMatchObject({ name: "AbortError" });
      expect(existsSync(abortSigtermFile)).toBe(true);
      expect(recordedKillSignals).toEqual(["SIGTERM", "SIGKILL"]);
      expect(recordedCloseSignals).toContain("SIGKILL");
      expect(isPidAlive(abortPid)).toBe(false);
      expect(existsSync(stagedPlanPath)).toBe(false);

      // Timeout escalation: wait for child readiness, then trigger the captured timeout timer
      // while allowing the real 1s SIGTERM -> SIGKILL escalation timer to fire unmodified.
      const timeoutPidFile = join(work, "timeout.pid");
      const timeoutReadyFile = join(work, "timeout.ready");
      const timeoutSigtermFile = join(work, "timeout.sigterm");
      const timeoutPlanFile = join(work, "timeout-plan.txt");
      const realSetTimeout = globalThis.setTimeout;
      let triggerTimeout: (() => void) | undefined;
      let capturedHandle: ReturnType<typeof setTimeout> | undefined;
      const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        fn: (...args: unknown[]) => void,
        ms?: number,
        ...args: unknown[]
      ) => {
        const handle = realSetTimeout(fn, ms, ...args);
        if (ms === 10_000) {
          triggerTimeout = () => fn(...args);
          capturedHandle = handle;
        }
        return handle;
      }) as typeof setTimeout);
      recordedKillSignals.length = 0;
      recordedCloseSignals.length = 0;
      try {
        const timeoutPromise = checkRealtimePlan({
          binaryPath,
          plan: compiled.plan,
          timeoutMs: 10_000,
          env: {
            ...process.env,
            FAKE_RT_MODE: "ignore-sigterm",
            FAKE_RT_PID_FILE: timeoutPidFile,
            FAKE_RT_READY_FILE: timeoutReadyFile,
            FAKE_RT_SIGTERM_FILE: timeoutSigtermFile,
            FAKE_RT_PLAN_PATH_FILE: timeoutPlanFile
          },
          allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
        });
        void timeoutPromise.catch(() => {});
        const timeoutPid = Number(await waitForFile(timeoutReadyFile));
        const timeoutPlanPath = readFileSync(timeoutPlanFile, "utf8").trim();
        expect(triggerTimeout).toBeDefined();
        clearTimeout(capturedHandle);
        triggerTimeout!();
        await expect(timeoutPromise).rejects.toMatchObject({ code: "ETIMEDOUT" });
        expect(existsSync(timeoutSigtermFile)).toBe(true);
        expect(recordedKillSignals).toEqual(["SIGTERM", "SIGKILL"]);
        expect(recordedCloseSignals).toContain("SIGKILL");
        expect(isPidAlive(timeoutPid)).toBe(false);
        expect(existsSync(timeoutPlanPath)).toBe(false);
      } finally {
        timeoutSpy.mockRestore();
      }
    }
  );

  it("OP56-21: bounds retained stdout and stderr to UTF-8 tail caps and validates cap options", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-cap-");

    // 1. Custom small caps keep clean UTF-8 tails on multi-byte output
    const capped = await runRealtimeOffline({
      binaryPath,
      plan: compiled.plan,
      outputDir: join(work, "capped"),
      maxStdoutBytes: 63,
      maxStderrBytes: 47,
      env: { ...process.env, FAKE_RT_MODE: "flood-output" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(capped.ok).toBe(false);
    expect(Buffer.byteLength(capped.stdout, "utf8")).toBeLessThanOrEqual(63);
    expect(capped.stdout.endsWith("-TAIL-OUT")).toBe(true);
    expect(capped.stdout).not.toContain("HEAD-OUT-");
    expect(capped.stdout).not.toContain("\uFFFD");
    expect(Buffer.byteLength(capped.stderr, "utf8")).toBeLessThanOrEqual(47);
    expect(capped.stderr.endsWith("-TAIL-ERR")).toBe(true);
    expect(capped.stderr).not.toContain("HEAD-ERR-");
    expect(capped.stderr).not.toContain("\uFFFD");

    // 2. checkRealtimePlan forwards maxStdoutBytes and maxStderrBytes including zero
    const zeroCapped = await checkRealtimePlan({
      binaryPath,
      plan: compiled.plan,
      maxStdoutBytes: 0,
      maxStderrBytes: 0,
      env: { ...process.env, FAKE_RT_MODE: "flood-output" },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(zeroCapped.ok).toBe(false);
    expect(zeroCapped.stdout).toBe("");
    expect(zeroCapped.stderr).toBe("");

    // 3. Default caps bound >1 MiB stdout to 1 MiB and >256 KiB stderr to 256 KiB
    const defaultCapped = await checkRealtimePlan({
      binaryPath,
      plan: compiled.plan,
      env: {
        ...process.env,
        FAKE_RT_MODE: "flood-output",
        FAKE_RT_OUT_REPEAT: String(300_000),
        FAKE_RT_ERR_REPEAT: String(150_000)
      },
      allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
    });
    expect(defaultCapped.ok).toBe(false);
    expect(Buffer.byteLength(defaultCapped.stdout, "utf8")).toBeLessThanOrEqual(1024 * 1024);
    expect(defaultCapped.stdout.endsWith("-TAIL-OUT")).toBe(true);
    expect(defaultCapped.stdout).not.toContain("HEAD-OUT-");
    expect(defaultCapped.stdout).not.toContain("\uFFFD");
    expect(Buffer.byteLength(defaultCapped.stderr, "utf8")).toBeLessThanOrEqual(256 * 1024);
    expect(defaultCapped.stderr.endsWith("-TAIL-ERR")).toBe(true);
    expect(defaultCapped.stderr).not.toContain("HEAD-ERR-");
    expect(defaultCapped.stderr).not.toContain("\uFFFD");

    // 4. Negative or non-integer byte limits fail fast with RangeError
    await expect(
      checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        maxStdoutBytes: -1
      })
    ).rejects.toThrow(RangeError);
    await expect(
      checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        maxStderrBytes: 1.5
      })
    ).rejects.toThrow(RangeError);
  });

  it("F13/SOL-10: runRealtimeBench parses exit 0 and exit 1 JSON reports even when maxStdoutBytes is 0 or smaller than the report", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }

    // 1. Exit 0 with maxStdoutBytes: 0 parses full report while returning empty diagnostic stdout
    const zeroPass = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "idle",
      seconds: 0.5,
      nullAudio: true,
      nullGpu: true,
      budget: { audio: { meanRenderMs: 1.5 } },
      maxStdoutBytes: 0
    });
    expect(zeroPass.ok).toBe(true);
    if (zeroPass.ok) {
      expect(zeroPass.exitCode).toBe(0);
      expect(zeroPass.budgetPassed).toBe(true);
      expect(zeroPass.report.profile).toBe("idle");
      expect(zeroPass.report.audio.renderedQuanta).toBe(10);
      expect(zeroPass.stdout).toBe("");
    }

    // 2. Exit 0 with small maxStdoutBytes (smaller than JSON report) parses full report while capping stdout
    const smallPass = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "idle",
      seconds: 0.5,
      nullAudio: true,
      nullGpu: true,
      budget: { audio: { meanRenderMs: 1.5 } },
      maxStdoutBytes: 32
    });
    expect(smallPass.ok).toBe(true);
    if (smallPass.ok) {
      expect(smallPass.exitCode).toBe(0);
      expect(smallPass.report.profile).toBe("idle");
      expect(smallPass.report.frames.framesRendered).toBe(6);
      expect(Buffer.byteLength(smallPass.stdout, "utf8")).toBeLessThanOrEqual(32);
      expect(smallPass.stdout.length).toBeGreaterThan(0);
    }

    // 3. Exit 1 (budget miss) with maxStdoutBytes: 0 and maxStderrBytes: 0 preserves report and budgetMisses
    const zeroMiss = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "idle",
      seconds: 0.5,
      nullAudio: true,
      nullGpu: true,
      budget: { audio: { meanRenderMs: 0.01 } },
      maxStdoutBytes: 0,
      maxStderrBytes: 0
    });
    expect(zeroMiss.ok).toBe(false);
    if (!zeroMiss.ok) {
      expect(zeroMiss.exitCode).toBe(1);
      expect(zeroMiss.budgetPassed).toBe(false);
      expect(zeroMiss.report?.profile).toBe("idle");
      expect(zeroMiss.budgetMisses).toEqual(["mean render time 0.1 ms > 0.01 ms"]);
      expect(zeroMiss.stdout).toBe("");
      expect(zeroMiss.stderr).toBe("");
    }

    // 4. Exit 1 (budget miss) with small maxStdoutBytes preserves full report while capping diagnostic stdout
    const smallMiss = await runRealtimeBench({
      binaryPath,
      plan: compiled.plan,
      profile: "idle",
      seconds: 0.5,
      nullAudio: true,
      nullGpu: true,
      budget: { audio: { meanRenderMs: 0.01 } },
      maxStdoutBytes: 32
    });
    expect(smallMiss.ok).toBe(false);
    if (!smallMiss.ok) {
      expect(smallMiss.exitCode).toBe(1);
      expect(smallMiss.budgetPassed).toBe(false);
      expect(smallMiss.report?.profile).toBe("idle");
      expect(smallMiss.budgetMisses).toEqual(["mean render time 0.1 ms > 0.01 ms"]);
      expect(Buffer.byteLength(smallMiss.stdout, "utf8")).toBeLessThanOrEqual(32);
      expect(smallMiss.stdout.length).toBeGreaterThan(0);
    }
  });

  it("OP-ARCH-12: settles within pipeCloseGraceMs when a grandchild holds stdout/stderr open and preserves bench 0/1/2 and diagnostic parsing", async () => {
    const { binaryPath } = createFakeRealtimePackage();
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }
    const work = makeTempDir("nodetool-rt-pipe-cap-");
    const grandchildPids: number[] = [];
    const leakEnv = (name: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
      ...process.env,
      ...extra,
      FAKE_RT_LEAK_GRANDCHILD_MS: "3000",
      FAKE_RT_GRANDCHILD_PID_FILE: join(work, `${name}.pid`)
    });
    const recordGrandchildPid = (name: string): void => {
      const pidPath = join(work, `${name}.pid`);
      if (existsSync(pidPath)) {
        const pid = Number(readFileSync(pidPath, "utf8").trim());
        if (Number.isInteger(pid) && pid > 0) {
          grandchildPids.push(pid);
        }
      }
    };

    try {
      // 1. live bench exit 0 (budget pass)
      const passStart = Date.now();
      const passRes = await runRealtimeBench({
        binaryPath,
        plan: compiled.plan,
        profile: "idle",
        seconds: 0.5,
        nullAudio: true,
        nullGpu: true,
        budget: { audio: { meanRenderMs: 1.5 } },
        pipeCloseGraceMs: 150,
        env: leakEnv("bench-pass"),
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      });
      const passElapsed = Date.now() - passStart;
      recordGrandchildPid("bench-pass");
      expect(passRes.ok).toBe(true);
      if (passRes.ok) {
        expect(passRes.exitCode).toBe(0);
        expect(passRes.budgetPassed).toBe(true);
        expect(passRes.report.profile).toBe("idle");
      }
      expect(passElapsed).toBeLessThan(1_500);

      // 2. live bench exit 1 (budget miss with valid JSON report)
      const missStart = Date.now();
      const missRes = await runRealtimeBench({
        binaryPath,
        plan: compiled.plan,
        profile: "idle",
        seconds: 0.5,
        nullAudio: true,
        nullGpu: true,
        budget: { audio: { meanRenderMs: 0.01 } },
        pipeCloseGraceMs: 150,
        env: leakEnv("bench-miss"),
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      });
      const missElapsed = Date.now() - missStart;
      recordGrandchildPid("bench-miss");
      expect(missRes.ok).toBe(false);
      if (!missRes.ok) {
        expect(missRes.exitCode).toBe(1);
        expect(missRes.budgetPassed).toBe(false);
        expect(missRes.report?.profile).toBe("idle");
        expect(missRes.budgetMisses).toEqual(["mean render time 0.1 ms > 0.01 ms"]);
      }
      expect(missElapsed).toBeLessThan(1_500);

      // 3. live bench exit 2 (CLI/runtime error)
      const errStart = Date.now();
      const errRes = await runRealtimeBench({
        binaryPath,
        plan: compiled.plan,
        profile: "gpu",
        seconds: 0.5,
        pipeCloseGraceMs: 150,
        env: leakEnv("bench-err", { FAKE_RT_MODE: "bench-error" }),
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      });
      const errElapsed = Date.now() - errStart;
      recordGrandchildPid("bench-err");
      expect(errRes.ok).toBe(false);
      if (!errRes.ok) {
        expect(errRes.exitCode).toBe(2);
        expect(errRes.report).toBeNull();
        expect(errRes.stderr).toContain("GPU-enabled build");
      }
      expect(errElapsed).toBeLessThan(1_500);

      // 4. offline diagnostic parsing preserved when grandchild holds stderr open
      const diagStart = Date.now();
      const diagRes = await checkRealtimePlan({
        binaryPath,
        plan: compiled.plan,
        pipeCloseGraceMs: 150,
        env: leakEnv("offline-diag", { FAKE_RT_MODE: "diag" }),
        allowEnvKeys: FAKE_RT_TEST_ENV_KEYS
      });
      const diagElapsed = Date.now() - diagStart;
      recordGrandchildPid("offline-diag");
      expect(diagRes.ok).toBe(false);
      if (!diagRes.ok) {
        expect(diagRes.exitCode).toBe(1);
        expect(diagRes.diagnostic).toEqual({
          node: "gain",
          reason: "register",
          detail: "audio control register missing"
        });
      }
      expect(diagElapsed).toBeLessThan(1_500);

      // 5. Invalid pipeCloseGraceMs rejects with RangeError
      await expect(
        checkRealtimePlan({
          binaryPath,
          plan: compiled.plan,
          pipeCloseGraceMs: -1
        })
      ).rejects.toThrow(RangeError);
      await expect(
        runRealtimeBench({
          binaryPath,
          plan: compiled.plan,
          profile: "idle",
          seconds: 0.5,
          pipeCloseGraceMs: Number.POSITIVE_INFINITY
        })
      ).rejects.toThrow(RangeError);
    } finally {
      for (const pid of grandchildPids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Ignore if already exited.
        }
      }
    }
  });

  it("PR3: isolates nodetool-realtime child env from provider keys, master key, and sidecar credentials", async () => {
    const compiled = compileRealtimeGraph(audioFixture());
    expect(compiled.status).toBe("ok");
    if (compiled.status !== "ok") {
      return;
    }

    const work = makeTempDir("nodetool-rt-env-iso-");
    const envDumpFile = join(work, "child-env.json");
    const binDir = join(work, "bin");
    mkdirSync(binDir, { recursive: true });
    const scriptPath = join(binDir, "env-probe.mjs");
    const probeBinary = join(
      binDir,
      process.platform === "win32" ? "nodetool-realtime.exe" : "nodetool-realtime"
    );
    const probeScript = `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
writeFileSync(${JSON.stringify(envDumpFile)}, JSON.stringify(process.env), "utf8");
const args = process.argv.slice(2);
if (args[0] === "live" && args[1] === "bench") {
  process.stdout.write(JSON.stringify({
    profile: "idle",
    seconds: 0.5,
    audio: {
      quanta: 1, renderedQuanta: 1, meanRenderMs: 0.1, maxRenderMs: 0.1, p999RenderMs: 0.1,
      quantaOverBudget: 0, longestOverBudgetRun: 0, underruns: 0, missingFrames: 0,
      minRingFillFrames: 256, devicePeriodFrames: 256, nonFiniteSamples: 0, planSwaps: 1
    },
    frames: {
      adapter: "null", targetFps: 60, framesRendered: 1, missedRefreshes: 0,
      visualClockCorrections: 0, meanIntervalMs: 16.6, p999IntervalMs: 16.6, maxIntervalMs: 16.6,
      measuredRefreshPeriodMs: 16.6, batchUnitsSubmitted: 0, batchUnitsCompleted: 0,
      maxBatchesAheadOfFrame: 0, renderScale: 1, scaleStepDowns: 0, scaleStepUps: 0,
      pollCycles: 1, deviceLost: false
    },
    worker: { stalls: 0, planUpdates: 0 }
  }) + "\\n");
  process.exit(0);
}
const outIdx = args.indexOf("--out");
const outDir = args[outIdx + 1];
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "audio.wav"), Buffer.alloc(58));
writeFileSync(join(outDir, "manifest.json"), JSON.stringify({
  schemaVersion: 1, mode: "offline-audio", duration: "0.01", fps: "60",
  sampleRate: 48000, channels: 2, samples: 0, controlFrames: 1,
  imageFrames: 0, quanta: 1, sanitizedSamples: 0, audioFiles: ["audio.wav"]
}));
process.exit(0);
`;
    writeFileSync(scriptPath, probeScript, "utf8");
    if (process.platform === "win32") {
      writeFileSync(probeBinary, "", "utf8");
      fakeCmdScripts.set(probeBinary, scriptPath);
    } else {
      writeFileSync(probeBinary, `#!/usr/bin/env node\n${probeScript}`, "utf8");
      chmodSync(probeBinary, 0o755);
    }

    const pollutedParentVars: Record<string, string> = {
      OPENAI_API_KEY: "sk-rt-openai-secret",
      ANTHROPIC_API_KEY: "sk-rt-anthropic-secret",
      FAL_KEY: "fal-rt-secret",
      SECRETS_MASTER_KEY: "master-rt-secret",
      DATABASE_URL: "postgres://user:pass@localhost/nodetool",
      NODETOOL_SIDECAR_TOKEN: "sidecar-rt-token-secret",
      NODETOOL_SIDECAR_URL: "http://127.0.0.1:41234",
      WGPU_BACKEND: "vulkan",
      VK_ICD_FILENAMES: "/usr/share/vulkan/icd.d/lvp_icd.json",
      RUST_LOG: "warn",
      NODETOOL_LOG_LEVEL: "info"
    };
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(pollutedParentVars)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }

    const assertIsolatedEnv = (captured: Record<string, string>): void => {
      expect(captured["WGPU_BACKEND"]).toBe("vulkan");
      expect(captured["VK_ICD_FILENAMES"]).toBe("/usr/share/vulkan/icd.d/lvp_icd.json");
      expect(captured["RUST_LOG"]).toBe("warn");
      expect(captured["NODETOOL_LOG_LEVEL"]).toBe("info");
      expect(captured["OPENAI_API_KEY"]).toBeUndefined();
      expect(captured["ANTHROPIC_API_KEY"]).toBeUndefined();
      expect(captured["FAL_KEY"]).toBeUndefined();
      expect(captured["SECRETS_MASTER_KEY"]).toBeUndefined();
      expect(captured["DATABASE_URL"]).toBeUndefined();
      expect(captured["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
      expect(captured["NODETOOL_SIDECAR_URL"]).toBeUndefined();
    };

    try {
      // 1. Default ambient process.env on runRealtimeOffline
      const offline = await runRealtimeOffline({
        binaryPath: probeBinary,
        plan: compiled.plan,
        outputDir: join(work, "offline-out")
      });
      expect(offline.ok).toBe(true);
      assertIsolatedEnv(JSON.parse(readFileSync(envDumpFile, "utf8")) as Record<string, string>);

      // 2. Default ambient process.env on checkRealtimePlan
      const checked = await checkRealtimePlan({
        binaryPath: probeBinary,
        plan: compiled.plan
      });
      expect(checked.ok).toBe(true);
      assertIsolatedEnv(JSON.parse(readFileSync(envDumpFile, "utf8")) as Record<string, string>);

      // 3. Explicit caller-supplied polluted env + attempted sidecar allowEnvKeys bypass on runRealtimeBench
      const benched = await runRealtimeBench({
        binaryPath: probeBinary,
        plan: compiled.plan,
        profile: "idle",
        seconds: 0.5,
        env: {
          ...process.env,
          OPENAI_API_KEY: "sk-override-secret",
          ANTHROPIC_API_KEY: "sk-ant-override-secret",
          NODETOOL_SIDECAR_TOKEN: "override-sidecar-secret",
          CUSTOM_ALLOWED_VAR: "allowed-value"
        },
        allowEnvKeys: ["CUSTOM_ALLOWED_VAR", "NODETOOL_SIDECAR_TOKEN", "NODETOOL_SIDECAR_URL"]
      });
      expect(benched.ok).toBe(true);
      const benchEnv = JSON.parse(readFileSync(envDumpFile, "utf8")) as Record<string, string>;
      assertIsolatedEnv(benchEnv);
      expect(benchEnv["CUSTOM_ALLOWED_VAR"]).toBe("allowed-value");
    } finally {
      for (const [key, prev] of saved) {
        if (prev === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prev;
        }
      }
    }
  });
});
