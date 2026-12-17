// Runs the C1-C5 Code-node benchmarks against native nodetool-graph-runner.
//
//   node native/graph-runner/benchmarks/run-code.mjs \
//     --runner native/graph-runner/build/nodetool-graph-runner \
//     --bundle native/graph-runner/build/guest.js \
//     [--repeat 6] [--only c1,c2]
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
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

const runner = resolve(flag("runner", join(rootDir, "build", "nodetool-graph-runner")));
const bundle = resolve(flag("bundle", join(rootDir, "build", "guest.js")));
const repeat = Math.max(2, Number(flag("repeat", "6")));
const onlyRaw = flag("only", "");
const onlySet = onlyRaw ? new Set(onlyRaw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) : null;

if (!existsSync(runner)) {
  console.error(`Runner binary not found: ${runner}`);
  process.exit(1);
}
if (!existsSync(bundle)) {
  console.error(`Guest bundle not found: ${bundle}`);
  process.exit(1);
}

const BENCHMARKS = [
  {
    id: "C1",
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
    name: "Async host-bridge chatter (200 seq + 200 Promise.all + 100 ws)",
    file: "c5-bridge-chatter.json",
    units: 500,
    unitLabel: "calls/s",
    validate(out) {
      if (!out || out.seqCount !== 200 || out.parCount !== 200 || out.wsOps !== 100) {
        throw new Error(`Unexpected C5 output: ${JSON.stringify(out)}`);
      }
    }
  }
];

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
  // macOS `/usr/bin/time -l`: "<bytes>  maximum resident set size"
  const mac = /(\d+)\s+maximum resident set size/.exec(stderr);
  if (mac) return Number(mac[1]) / (1024 * 1024);
  // Linux `/usr/bin/time -v`: "Maximum resident set size (kbytes): <kb>"
  const linux = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(stderr);
  if (linux) return Number(linux[1]) / 1024;
  return null;
}

const results = [];

for (const bench of BENCHMARKS) {
  if (onlySet && !onlySet.has(bench.id.toLowerCase())) continue;

  const graphPath = join(graphsDir, bench.file);
  if (!existsSync(graphPath)) {
    console.error(`Graph file not found: ${graphPath}. Run generate-code-graphs.mjs first.`);
    process.exit(1);
  }

  const wsDir = mkdtempSync(join(tmpdir(), `nt-bench-${bench.id.toLowerCase()}-`));
  const runnerArgs = [
    "run",
    "--no-daemon",
    "--bundle", bundle,
    "--graph", graphPath,
    "--workspace", wsDir,
    "--repeat", String(repeat),
    "--no-gpu"
  ];

  const isMac = process.platform === "darwin";
  const cmd = isMac ? "/usr/bin/time" : runner;
  const cmdArgs = isMac ? ["-l", runner, ...runnerArgs] : runnerArgs;

  const proc = spawnSync(cmd, cmdArgs, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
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
    console.error(`\n[${bench.id}] FAILED (exit=${proc.status}, status=${jobStatus}, runs=${runTimes.length})`);
    if (errorMsg) console.error(`  error: ${errorMsg}`);
    console.error(proc.stderr);
    process.exit(1);
  }

  bench.validate(outputValue);

  const coldMs = runTimes[0].ms;
  const warmMs = runTimes.slice(1).map((r) => r.ms).sort((a, b) => a - b);
  const warmMedianMs = median(warmMs);
  const warmP95Ms = percentile(warmMs, 95);
  const throughput = warmMedianMs > 0 ? (bench.units / (warmMedianMs / 1000)) : 0;
  const peakRssMb = parsePeakRssMb(proc.stderr || "");

  results.push({
    id: bench.id,
    name: bench.name,
    runs: runTimes.map((r) => r.ms),
    coldMs,
    warmMedianMs,
    warmP95Ms,
    throughput,
    unitLabel: bench.unitLabel,
    peakRssMb,
    output: outputValue
  });

  console.error(
    `[${bench.id}] cold=${coldMs.toFixed(1)} ms | warm median=${warmMedianMs.toFixed(1)} ms | p95=${warmP95Ms.toFixed(1)} ms | ${throughput.toFixed(1)} ${bench.unitLabel} | peak RSS=${peakRssMb !== null ? peakRssMb.toFixed(1) + " MB" : "n/a"}`
  );
}

console.log("\n| Benchmark | Cold (ms) | Warm Median (ms) | Warm p95 (ms) | Throughput | Peak RSS (MB) |");
console.log("|---|---:|---:|---:|---:|---:|");
for (const r of results) {
  console.log(
    `| **${r.id}** ${r.name} | ${r.coldMs.toFixed(1)} | ${r.warmMedianMs.toFixed(1)} | ${r.warmP95Ms.toFixed(1)} | ${r.throughput.toFixed(1)} ${r.unitLabel} | ${r.peakRssMb !== null ? r.peakRssMb.toFixed(1) : "n/a"} |`
  );
}

console.log("\nJSON:");
console.log(JSON.stringify(results, null, 2));
