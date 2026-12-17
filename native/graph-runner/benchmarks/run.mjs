// Unified multi-domain benchmark runner for native nodetool-graph-runner.
//
//   node native/graph-runner/benchmarks/run.mjs \
//     [--runner native/graph-runner/build/nodetool-graph-runner] \
//     [--bundle native/graph-runner/build/guest.js] \
//     [--repeat 5] [--only code,image | c1,g2,i2] [--host-threads <n>] \
//     [--json <path>] [--list]
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const graphsDir = join(here, "graphs");
const rootDir = resolve(here, "..");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const hasFlag = (name) => args.includes(`--${name}`);

const runner = resolve(flag("runner", join(rootDir, "build", "nodetool-graph-runner")));
const bundle = resolve(flag("bundle", join(rootDir, "build", "guest.js")));
const repeat = Math.max(2, Number(flag("repeat", "5")));
const onlyRaw = flag("only", "");
const onlySet = onlyRaw
  ? new Set(onlyRaw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))
  : null;
const hostThreads = flag("host-threads", "");
const jsonOutPath = flag("json", "");

const BENCHMARKS = [
  // ── Code node & Native Sandbox ─────────────────────────────────────────────
  {
    id: "C1",
    category: "code",
    name: "Session startup storm (50 chained Code nodes)",
    file: "c1-session-storm.json",
    units: 50,
    unitLabel: "nodes/s",
    validate(out) {
      if (out !== 50) throw new Error(`Expected 50, got ${JSON.stringify(out)}`);
    }
  },
  {
    id: "C2",
    category: "code",
    name: "Pure QuickJS compute (250k math + 15k sort/group)",
    file: "c2-pure-compute.json",
    units: 15000,
    unitLabel: "rows/s",
    validate(out) {
      if (!out || out.count !== 15000 || out.groups !== 32) {
        throw new Error(`Unexpected C2 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C3",
    category: "code",
    name: "Binary buffer ping-pong (5 MB x 5 stages = 45 MB bridge)",
    file: "c3-binary-pingpong.json",
    units: 45,
    unitLabel: "MB/s",
    validate(out) {
      if (!out || out.bytes !== 5 * 1024 * 1024 || out.stages !== 5) {
        throw new Error(`Unexpected C3 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C4",
    category: "code",
    name: "Structured object graph (400 nested rows x 5 hops = 2k rows)",
    file: "c4-structured-rows.json",
    units: 2000,
    unitLabel: "rows/s",
    validate(out) {
      if (!out || out.count !== 400 || out.active !== 200) {
        throw new Error(`Unexpected C4 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C5",
    category: "code",
    name: "Async host-bridge chatter (200 seq + 200 Promise.all + 100 ws)",
    file: "c5-bridge-chatter.json",
    units: 500,
    unitLabel: "calls/s",
    validate(out) {
      if (!out || out.seqCount !== 200 || out.parCount !== 200 || out.wsOps !== 100) {
        throw new Error(`Unexpected C5 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C6",
    category: "code",
    name: "Native C++ sandbox builtins (TextEnc, URL/IDNA, Clone, Base64/Hex, Crypto, Canvas)",
    file: "c6-native-builtins.json",
    units: 1250,
    unitLabel: "ops/s",
    validate(out) {
      if (
        !out ||
        out.urlsParsed !== 500 ||
        out.cloned !== 250 ||
        out.codecOps !== 100 ||
        out.hashes !== 200 ||
        !(out.pngBytes > 500)
      ) {
        throw new Error(`Unexpected C6 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C7",
    category: "code",
    name: "Code streaming pipeline (emit 500 items -> stream() consumer)",
    file: "c7-code-streaming.json",
    units: 500,
    unitLabel: "items/s",
    validate(out) {
      if (!out || out.count !== 500 || out.tagCount !== 8) {
        throw new Error(`Unexpected C7 output: ${JSON.stringify(out)}`);
      }
    }
  },

  // ── Graph Kernel, Control Flow & Subgraphs ─────────────────────────────────
  {
    id: "G1",
    category: "graph",
    name: "Wide DAG scheduling (100-node layered diamond graph)",
    file: "g1-wide-dag.json",
    units: 100,
    unitLabel: "nodes/s",
    validate(out) {
      if (typeof out !== "string" || !out.includes("L9C0") || !out.includes("L9C9")) {
        throw new Error(`Unexpected G1 output: ${JSON.stringify(out).slice(0, 120)}`);
      }
    }
  },
  {
    id: "G2",
    category: "graph",
    name: "Control-flow streaming (RepeatCount 2000 -> FilterCode -> Chunk 20 -> Count)",
    file: "g2-stream-control.json",
    units: 2000,
    unitLabel: "items/s",
    validate(out) {
      if (out !== 40) throw new Error(`Expected 40 chunks, got ${JSON.stringify(out)}`);
    }
  },
  {
    id: "G3",
    category: "graph",
    name: "Nested Subgraph execution (15 invocations x 4-node inner graph)",
    file: "g3-subgraph-loop.json",
    units: 15,
    unitLabel: "subgraphs/s",
    validate(out) {
      if (!Array.isArray(out) || out.length !== 15 || out[0] !== "sub-0" || out[14] !== "sub-14") {
        throw new Error(`Unexpected G3 output: ${JSON.stringify(out)}`);
      }
    }
  },

  // ── Image Processing, WebGPU & Cairo/SVG ───────────────────────────────────
  {
    id: "I1",
    category: "image",
    name: "Image transform pipeline (1024x1024 Levels->Rotate->Crop->Resize->Fit->PNG)",
    file: "i1-image-cpu-pipeline.json",
    gpu: true,
    units: 5,
    unitLabel: "MP/s",
    validate(out) {
      if (!out || out.mimeType !== "image/png" || out.width !== 384 || !(out.data?.length > 1000)) {
        throw new Error(`Unexpected I1 PNG output: width=${out?.width} mime=${out?.mimeType} len=${out?.data?.length}`);
      }
    }
  },
  {
    id: "I2",
    category: "image",
    name: "Image WebGPU shader pipeline (1024x1024 x 7 GPU shader passes -> PNG)",
    file: "i2-image-gpu-shaders.json",
    gpu: true,
    units: 7.34,
    unitLabel: "MP/s",
    validate(out) {
      if (!out || out.mimeType !== "image/png" || out.width !== 1024 || !(out.data?.length > 1000)) {
        throw new Error(`Unexpected I2 PNG output: width=${out?.width} mime=${out?.mimeType} len=${out?.data?.length}`);
      }
    }
  },
  {
    id: "I3",
    category: "image",
    name: "Parallel image fan-out (8 concurrent 1024x1024 image transform branches -> PNGs)",
    file: "i3-image-parallel-fanout.json",
    gpu: true,
    units: 8,
    unitLabel: "imgs/s",
    validate(out) {
      if (
        !Array.isArray(out) ||
        out.length !== 8 ||
        !out.every((img) => img?.mimeType === "image/png" && img?.data?.length > 1000)
      ) {
        throw new Error(`Unexpected I3 output: length=${out?.length}`);
      }
    }
  },
  {
    id: "I4",
    category: "image",
    name: "Native Cairo chart/vector (1024x768) + SVG Document (120 shapes) + Resize -> PNG",
    file: "i4-svg-chart-cairo.json",
    gpu: true,
    units: 2,
    unitLabel: "renders/s",
    validate(out) {
      if (!out || out.mimeType !== "image/png" || out.width !== 512 || !(out.data?.length > 1000)) {
        throw new Error(`Unexpected I4 PNG output: width=${out?.width} mime=${out?.mimeType} len=${out?.data?.length}`);
      }
    }
  },

  // ── Audio Synthesis & DSP ──────────────────────────────────────────────────
  {
    id: "A1",
    category: "audio",
    name: "Audio synth + DSP effects chain (4s @ 44.1kHz: Osc->LP->Dist->Comp->Rev->Fade->Norm)",
    file: "a1-audio-dsp-chain.json",
    media: true,
    units: 4,
    unitLabel: "xRT",
    validate(out) {
      if (typeof out !== "number" || out < 44100) {
        throw new Error(`Unexpected A1 sample_rate: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "A2",
    category: "audio",
    name: "Audio streaming chunk DSP (4s @ 44.1kHz: Osc->StreamGain->StreamLP->StreamHP)",
    file: "a2-audio-streaming-chunks.json",
    media: true,
    units: 4,
    unitLabel: "xRT",
    validate(out) {
      if (typeof out !== "number" || out < 44100) {
        throw new Error(`Unexpected A2 sample_rate: ${JSON.stringify(out)}`);
      }
    }
  },

  // ── Video / FFmpeg Media Pipeline ──────────────────────────────────────────
  {
    id: "V1",
    category: "video",
    name: "Video FFmpeg encode & probe (30f 640x360 @ 30fps libx264 -> GetVideoInfo)",
    file: "v1-video-ffmpeg-pipeline.json",
    media: true,
    units: 30,
    unitLabel: "fps",
    validate(out) {
      if (out !== 640) throw new Error(`Expected video width 640, got ${JSON.stringify(out)}`);
    }
  },

  // ── DataFrame & Text Streaming ─────────────────────────────────────────────
  {
    id: "T1",
    category: "data",
    name: "DataFrame + Text streaming (500 rows -> ForEachRow -> Template -> Regex -> Collect)",
    file: "t1-text-dataframe-stream.json",
    units: 500,
    unitLabel: "rows/s",
    validate(out) {
      if (typeof out !== "string") throw new Error(`Expected string, got ${typeof out}`);
      const lines = out.split("\n").filter(Boolean);
      if (lines.length !== 250) {
        throw new Error(`Expected 250 filtered lines, got ${lines.length}`);
      }
    }
  },

  // ── 3D Mesh Geometry Operations ────────────────────────────────────────────
  {
    id: "M1",
    category: "model3d",
    name: "3D GLB mesh ops (2048-tri sphere: Load->Center->Normalize->Transform->Normals->Meta)",
    file: "m1-model3d-mesh-ops.json",
    units: 2048,
    unitLabel: "tris/s",
    validate(out) {
      if (!out || out.vertex_count !== 1089 || out.face_count !== 2048) {
        throw new Error(`Unexpected M1 metadata: ${JSON.stringify(out)}`);
      }
    }
  }
];

if (hasFlag("list")) {
  for (const b of BENCHMARKS) {
    console.log(`${b.id.padEnd(4)} [${b.category.padEnd(7)}] ${b.name}`);
  }
  process.exit(0);
}

if (!existsSync(runner)) {
  console.error(`Runner binary not found: ${runner}`);
  process.exit(1);
}
if (!existsSync(bundle)) {
  console.error(`Guest bundle not found: ${bundle}`);
  process.exit(1);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function median(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function parseOutputResult(stdout) {
  const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  let outputValue;
  let jobStatus = null;
  let errorMsg = null;
  for (const line of lines) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.type === "output_update" && msg.output_name === "result") {
      outputValue = msg.value;
    } else if (msg.type === "job_update") {
      jobStatus = msg.status;
      if (msg.error) errorMsg = msg.error;
    } else if (msg.type === "node_update" && msg.status === "error" && !errorMsg) {
      errorMsg = `${msg.node_id}: ${msg.error}`;
    }
  }
  return { outputValue, jobStatus, errorMsg };
}

function parsePeakRssMb(stderr) {
  const mac = /(\d+)\s+maximum resident set size/.exec(stderr);
  if (mac) return Number(mac[1]) / (1024 * 1024);
  const linux = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(stderr);
  if (linux) return Number(linux[1]) / 1024;
  return null;
}

const selected = BENCHMARKS.filter((b) => {
  if (!onlySet) return true;
  return onlySet.has(b.id.toLowerCase()) || onlySet.has(b.category.toLowerCase());
});

if (selected.length === 0) {
  console.error(`No benchmarks matched --only ${onlyRaw}`);
  process.exit(1);
}

const results = [];
const failures = [];

for (const bench of selected) {
  const graphPath = join(graphsDir, bench.file);
  if (!existsSync(graphPath)) {
    console.error(`Graph file not found: ${graphPath}. Run generate-graphs.mjs first.`);
    process.exit(1);
  }

  const wsDir = mkdtempSync(join(tmpdir(), `nt-bench-${bench.id.toLowerCase()}-`));
  const runnerArgs = [
    "run",
    "--no-daemon",
    "--bundle", bundle,
    "--graph", graphPath,
    "--workspace", wsDir,
    "--repeat", String(repeat)
  ];
  if (!bench.gpu) runnerArgs.push("--no-gpu");
  else if (hasFlag("gpu-readback-intermediate")) runnerArgs.push("--gpu-readback-intermediate");
  if (bench.media) {
    runnerArgs.push("--allow-media", "--media-encoder", "libx264", "--media-encoder", "aac");
  }
  if (hostThreads) runnerArgs.push("--host-threads", hostThreads);

  const isMac = process.platform === "darwin";
  const cmd = isMac ? "/usr/bin/time" : runner;
  const cmdArgs = isMac ? ["-l", runner, ...runnerArgs] : runnerArgs;

  const proc = spawnSync(cmd, cmdArgs, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024
  });

  rmSync(wsDir, { recursive: true, force: true });

  const { outputValue, jobStatus, errorMsg } = parseOutputResult(proc.stdout || "");
  const runMatches = [...(proc.stderr || "").matchAll(/run (\d+) (\w+) in ([0-9.]+) ms/g)];
  const runTimes = runMatches.map((m) => ({
    run: Number(m[1]),
    status: m[2],
    ms: Number(m[3])
  }));

  if (proc.status !== 0 || jobStatus !== "completed" || runTimes.length !== repeat) {
    const reason = errorMsg || `exit=${proc.status}, status=${jobStatus}, runs=${runTimes.length}`;
    console.error(`[${bench.id}] FAILED: ${reason}`);
    if (proc.stderr) {
      const tail = proc.stderr.split("\n").slice(-20).join("\n");
      console.error(tail);
    }
    failures.push({ id: bench.id, reason });
    continue;
  }

  try {
    bench.validate(outputValue);
  } catch (err) {
    console.error(`[${bench.id}] VALIDATION FAILED: ${err.message}`);
    failures.push({ id: bench.id, reason: err.message });
    continue;
  }

  const coldMs = runTimes[0].ms;
  const warmMs = runTimes.slice(1).map((r) => r.ms).sort((a, b) => a - b);
  const warmMedianMs = median(warmMs);
  const warmP95Ms = percentile(warmMs, 95);
  const throughput = warmMedianMs > 0 ? bench.units / (warmMedianMs / 1000) : 0;
  const peakRssMb = parsePeakRssMb(proc.stderr || "");

  results.push({
    id: bench.id,
    category: bench.category,
    name: bench.name,
    runs: runTimes.map((r) => r.ms),
    coldMs,
    warmMedianMs,
    warmP95Ms,
    throughput,
    unitLabel: bench.unitLabel,
    peakRssMb
  });

  console.error(
    `[${bench.id}] (${bench.category}) cold=${coldMs.toFixed(1)} ms | warm=${warmMedianMs.toFixed(1)} ms | p95=${warmP95Ms.toFixed(1)} ms | ${throughput.toFixed(1)} ${bench.unitLabel} | RSS=${peakRssMb !== null ? peakRssMb.toFixed(1) + " MB" : "n/a"}`
  );
}

console.log("\n| ID | Category | Benchmark | Cold (ms) | Warm Median (ms) | Warm p95 (ms) | Throughput | Peak RSS (MB) |");
console.log("|---|---|---|---:|---:|---:|---:|---:|");
for (const r of results) {
  console.log(
    `| **${r.id}** | ${r.category} | ${r.name} | ${r.coldMs.toFixed(1)} | ${r.warmMedianMs.toFixed(1)} | ${r.warmP95Ms.toFixed(1)} | ${r.throughput.toFixed(1)} ${r.unitLabel} | ${r.peakRssMb !== null ? r.peakRssMb.toFixed(1) : "n/a"} |`
  );
}

if (jsonOutPath) {
  writeFileSync(resolve(jsonOutPath), JSON.stringify({ repeat, results, failures }, null, 2) + "\n", "utf8");
  console.error(`Wrote JSON report to ${resolve(jsonOutPath)}`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} benchmark(s) failed:`);
  for (const f of failures) console.error(`  - ${f.id}: ${f.reason}`);
  process.exit(1);
}
