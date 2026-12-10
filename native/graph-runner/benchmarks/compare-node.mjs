// Head-to-head benchmark comparing Native C++ (nodetool-graph-runner) vs Node.js
// (nodetool CLI + ExecutionSession) across cold CLI startup and warm steady-state execution.
//
// Usage:
//   node native/graph-runner/benchmarks/compare-node.mjs \
//     [--runner native/graph-runner/build/nodetool-graph-runner] \
//     [--bundle native/graph-runner/build/guest.bin] \
//     [--only g1,g2,c1,c2,t1] [--repeat 4] [--skip-cold] [--json <path>]
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const graphsDir = join(here, "graphs");
const rootDir = resolve(here, "..");
const repoRoot = resolve(here, "../../..");
const nodeCliPath = join(repoRoot, "packages/cli-workflow/dist/nodetool.js");
const TEST_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const hasFlag = (name) => args.includes(`--${name}`);

// ── Node.js in-process warm worker mode ──────────────────────────────────────
// Spawned by this script with `--node-warm-worker <graphPath> <workspaceDir> <repeat>`
// so Peak RSS and load time are measured in a clean single-benchmark Node process.
if (hasFlag("node-warm-worker")) {
  const graphPath = flag("graph", "");
  const workspaceDir = flag("workspace", "");
  const assetsDir = flag("assets", "");
  const resultFile = flag("result-file", "");
  const repeat = Math.max(2, Number(flag("repeat", "4")));
  const tLoadStart = performance.now();

  const { ExecutionSession } = await import("@nodetool-ai/execution");
  const { NodeRegistry, createGraphNodeTypeResolver } = await import("@nodetool-ai/node-sdk");
  const { ProcessingContext, createLocalWorkspace } = await import("@nodetool-ai/runtime");
  const { FileStorageAdapter } = await import("@nodetool-ai/storage");
  const { ALL_BASE_NODES } = await import("@nodetool-ai/base-nodes");
  const { registerCodeNodes } = await import("@nodetool-ai/code-nodes");

  const registry = new NodeRegistry();
  for (const nodeClass of ALL_BASE_NODES) {
    registry.register(nodeClass);
  }
  registerCodeNodes(registry);
  const resolveNodeType = createGraphNodeTypeResolver(registry).resolveNodeType;
  const loadMs = performance.now() - tLoadStart;

  const rawGraph = JSON.parse(readFileSync(graphPath, "utf8"));
  const workspace = createLocalWorkspace(workspaceDir);
  const storage = assetsDir ? new FileStorageAdapter(assetsDir) : undefined;

  const runTimes = [];
  let lastOutput;
  let lastStatus = "unknown";
  let lastError = null;

  for (let i = 0; i < repeat; i++) {
    const context = new ProcessingContext({
      jobId: `bench-${i}`,
      workflowId: "bench",
      userId: "1",
      workspace,
      storage,
      assetOutputMode: "raw"
    });
    const t0 = performance.now();
    const session = await ExecutionSession.create({
      graph: rawGraph,
      registry,
      resolveNodeType,
      jobId: `bench-${i}`,
      workflowId: "bench",
      params: {},
      context
    });
    const result = await session.result;
    const elapsed = performance.now() - t0;
    runTimes.push(elapsed);
    lastStatus = result.status;
    lastError = result.error ?? null;
    if (result.outputs && Array.isArray(result.outputs["result"])) {
      lastOutput = result.outputs["result"].at(-1);
    }
    if (result.status !== "completed") break;
  }

  const payload = JSON.stringify({
    loadMs,
    runTimes,
    status: lastStatus,
    error: lastError,
    output: lastOutput
  });
  if (resultFile) {
    writeFileSync(resultFile, payload, "utf8");
  } else {
    process.stdout.write(payload + "\n");
  }
  process.exit(lastStatus === "completed" ? 0 : 1);
}

// ── Benchmark definitions ────────────────────────────────────────────────────

const BENCHMARKS = [
  {
    id: "G1",
    category: "graph",
    cold: true,
    name: "Wide DAG (100-node layered diamond)",
    file: "g1-wide-dag.json",
    validate(out) {
      if (typeof out !== "string" || !out.includes("L9C0") || !out.includes("L9C9")) {
        throw new Error(`Unexpected G1 output: ${JSON.stringify(out).slice(0, 100)}`);
      }
    }
  },
  {
    id: "G2",
    category: "graph",
    cold: true,
    name: "Control stream (Repeat 2000 -> Filter -> Chunk 20)",
    file: "g2-stream-control.json",
    validate(out) {
      if (out !== 40) throw new Error(`Expected 40, got ${JSON.stringify(out)}`);
    }
  },
  {
    id: "G3",
    category: "graph",
    cold: false,
    name: "Nested Subgraph (15x 4-node inner graph)",
    file: "g3-subgraph-loop.json",
    validate(out) {
      if (!Array.isArray(out) || out.length !== 15 || out[0] !== "sub-0" || out[14] !== "sub-14") {
        throw new Error(`Unexpected G3 output: ${JSON.stringify(out).slice(0, 100)}`);
      }
    }
  },
  {
    id: "T1",
    category: "data",
    cold: true,
    name: "DataFrame + Text stream (500 rows -> Template -> Regex)",
    file: "t1-text-dataframe-stream.json",
    validate(out) {
      const lines = typeof out === "string" ? out.split("\n").filter(Boolean) : [];
      if (lines.length !== 250) throw new Error(`Expected 250 lines, got ${lines.length}`);
    }
  },
  {
    id: "C1",
    category: "code",
    cold: false,
    name: "Code session storm (50 chained Code nodes)",
    file: "c1-session-storm.json",
    validate(out) {
      if (out !== 50) throw new Error(`Expected 50, got ${JSON.stringify(out)}`);
    }
  },
  {
    id: "C2",
    category: "code",
    cold: true,
    name: "Pure JS compute (250k math + 15k sort/group)",
    file: "c2-pure-compute.json",
    validate(out) {
      if (!out || out.count !== 15000 || out.groups !== 32) {
        throw new Error(`Unexpected C2 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C3",
    category: "code",
    cold: false,
    name: "Binary workspace ping-pong (5 MB x 5 stages)",
    file: "c3-binary-pingpong.json",
    validate(out) {
      if (!out || out.bytes !== 5 * 1024 * 1024 || out.stages !== 5) {
        throw new Error(`Unexpected C3 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C4",
    category: "code",
    cold: false,
    name: "Structured rows (400 nested rows x 5 hops)",
    file: "c4-structured-rows.json",
    validate(out) {
      if (!out || out.count !== 400 || out.active !== 200) {
        throw new Error(`Unexpected C4 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "C5",
    category: "code",
    cold: false,
    name: "Async bridge chatter (400 crypto + 100 ws I/O)",
    file: "c5-bridge-chatter.json",
    validate(out) {
      if (!out || out.seqCount !== 200 || out.parCount !== 200 || out.wsOps !== 100) {
        throw new Error(`Unexpected C5 output: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "I1",
    category: "image",
    cold: true,
    gpu: true,
    name: "Image pipeline (1024x1024 5-op chain -> PNG)",
    file: "i1-image-cpu-pipeline.json",
    validate(out) {
      if (!out || out.mimeType !== "image/png" || out.width !== 384) {
        throw new Error(`Unexpected I1 output: ${JSON.stringify(out).slice(0, 120)}`);
      }
    }
  },
  {
    id: "I3",
    category: "image",
    cold: false,
    gpu: true,
    name: "Parallel image fan-out (8x 1024x1024 -> PNGs)",
    file: "i3-image-parallel-fanout.json",
    validate(out) {
      if (!Array.isArray(out) || out.length !== 8) {
        throw new Error(`Unexpected I3 length: ${out?.length}`);
      }
    }
  },
  {
    id: "A1",
    category: "audio",
    cold: false,
    media: true,
    name: "Audio synth + DSP chain (4s @ 44.1kHz)",
    file: "a1-audio-dsp-chain.json",
    validate(out) {
      if (typeof out !== "number" || out < 44100) {
        throw new Error(`Unexpected A1 sample_rate: ${JSON.stringify(out)}`);
      }
    }
  },
  {
    id: "M1",
    category: "model3d",
    cold: false,
    name: "3D GLB mesh ops (2048-tri sphere)",
    file: "m1-model3d-mesh-ops.json",
    validate(out) {
      if (!out || out.vertex_count !== 1089 || out.face_count !== 2048) {
        throw new Error(`Unexpected M1 output: ${JSON.stringify(out)}`);
      }
    }
  }
];

const defaultBundle = existsSync(join(rootDir, "build", "guest.bin"))
  ? join(rootDir, "build", "guest.bin")
  : join(rootDir, "build", "guest.js");

const runner = resolve(flag("runner", join(rootDir, "build", "nodetool-graph-runner")));
const bundle = resolve(flag("bundle", defaultBundle));
const repeat = Math.max(2, Number(flag("repeat", "4")));
const skipCold = hasFlag("skip-cold");
const jsonOutPath = flag("json", "");
const onlyRaw = flag("only", "");
const onlySet = onlyRaw
  ? new Set(onlyRaw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))
  : null;

if (!existsSync(runner)) {
  console.error(`Native runner not found: ${runner}`);
  process.exit(1);
}
if (!existsSync(bundle)) {
  console.error(`Guest bundle not found: ${bundle}`);
  process.exit(1);
}
if (!existsSync(nodeCliPath)) {
  console.error(`Node CLI not found: ${nodeCliPath}`);
  process.exit(1);
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function parsePeakRssMb(stderr) {
  const mac = /(\d+)\s+maximum resident set size/.exec(stderr);
  if (mac) return Number(mac[1]) / (1024 * 1024);
  const linux = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(stderr);
  if (linux) return Number(linux[1]) / 1024;
  return null;
}

function makeIsolatedEnv(baseDir) {
  return {
    ...process.env,
    HOME: baseDir,
    USERPROFILE: baseDir,
    XDG_DATA_HOME: join(baseDir, "xdg-data"),
    APPDATA: join(baseDir, "appdata"),
    NODETOOL_DATA_DIR: join(baseDir, "data"),
    DB_PATH: join(baseDir, "data", "nodetool.sqlite3"),
    DATABASE_URL: "",
    NODETOOL_API_URL: "",
    SECRETS_MASTER_KEY: TEST_MASTER_KEY,
    NODETOOL_DAEMON_TEST_KEY_STORE: "none",
    LOG_LEVEL: "ERROR",
    NODETOOL_TRACE_FILE: "",
    NODETOOL_TRACE_STDOUT: "",
    OTEL_EXPORTER_OTLP_ENDPOINT: ""
  };
}

function timedSpawn(command, cmdArgs, env, stdoutFile = null) {
  const isMac = process.platform === "darwin";
  const isLinux = process.platform === "linux" && existsSync("/usr/bin/time");
  const actualCmd = isMac || isLinux ? "/usr/bin/time" : command;
  const actualArgs = isMac
    ? ["-l", command, ...cmdArgs]
    : isLinux
      ? ["-v", command, ...cmdArgs]
      : cmdArgs;

  const outFd = stdoutFile ? openSync(stdoutFile, "w") : null;
  try {
    const t0 = performance.now();
    const proc = spawnSync(actualCmd, actualArgs, {
      env,
      encoding: "utf8",
      stdio: outFd !== null ? ["ignore", outFd, "pipe"] : "pipe",
      maxBuffer: 128 * 1024 * 1024,
      timeout: 180_000
    });
    const wallMs = performance.now() - t0;
    const stdout = stdoutFile ? readFileSync(stdoutFile, "utf8") : (proc.stdout ?? "");
    return {
      status: proc.status,
      stdout,
      stderr: proc.stderr ?? "",
      wallMs,
      rssMb: parsePeakRssMb(proc.stderr ?? "")
    };
  } finally {
    if (outFd !== null) closeSync(outFd);
  }
}

function parseNativeOutput(stdout) {
  let output;
  let status = null;
  let error = null;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.type === "output_update" && msg.output_name === "result") {
        output = msg.value;
      } else if (msg.type === "job_update") {
        status = msg.status;
        if (msg.error) error = msg.error;
      } else if (msg.type === "node_update" && msg.status === "error" && !error) {
        error = `${msg.node_id}: ${msg.error}`;
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return { output, status, error };
}

function runNative(bench, repeatCount) {
  const dir = mkdtempSync(join(tmpdir(), `nt-cmp-cpp-${bench.id.toLowerCase()}-`));
  try {
    const ws = join(dir, "workspace");
    const graphPath = join(graphsDir, bench.file);
    const runnerArgs = [
      "run",
      "--no-daemon",
      "--bundle", bundle,
      "--graph", graphPath,
      "--workspace", ws,
      "--repeat", String(repeatCount)
    ];
    if (!bench.gpu) runnerArgs.push("--no-gpu");
    if (bench.media) {
      runnerArgs.push("--allow-media", "--media-encoder", "libx264", "--media-encoder", "aac");
    }
    const res = timedSpawn(runner, runnerArgs, makeIsolatedEnv(dir));
    const parsed = parseNativeOutput(res.stdout);
    const loadMatch = /bundle loaded \([^)]+\) in ([0-9.]+) ms/.exec(res.stderr);
    const runMatches = [...res.stderr.matchAll(/run (\d+) (\w+) in ([0-9.]+) ms/g)];
    const runTimes = runMatches.map((m) => Number(m[3]));
    if (res.status !== 0 || parsed.status !== "completed" || runTimes.length !== repeatCount) {
      return {
        ok: false,
        error: parsed.error || `exit ${res.status}`,
        wallMs: res.wallMs,
        rssMb: res.rssMb
      };
    }
    bench.validate(parsed.output);
    const warm = runTimes.slice(1);
    return {
      ok: true,
      wallMs: res.wallMs,
      loadMs: loadMatch ? Number(loadMatch[1]) : null,
      coldRunMs: runTimes[0],
      warmMedianMs: warm.length > 0 ? median(warm) : runTimes[0],
      rssMb: res.rssMb
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runNodeColdCli(bench) {
  const dir = mkdtempSync(join(tmpdir(), `nt-cmp-nodecli-${bench.id.toLowerCase()}-`));
  try {
    const ws = join(dir, "workspace");
    const outFile = join(dir, "stdout.json");
    const graphPath = join(graphsDir, bench.file);
    const res = timedSpawn(
      process.execPath,
      [nodeCliPath, "workflows", "run", graphPath, "--workspace", ws, "--asset-output-mode", "raw", "--json"],
      makeIsolatedEnv(dir),
      outFile
    );
    if (res.status !== 0) {
      return { ok: false, error: `exit ${res.status}: ${res.stderr.trim().slice(-200)}`, wallMs: res.wallMs, rssMb: res.rssMb };
    }
    const parsed = JSON.parse(res.stdout);
    if (parsed.status !== "completed") {
      return { ok: false, error: parsed.error || parsed.status, wallMs: res.wallMs, rssMb: res.rssMb };
    }
    const outVal = Array.isArray(parsed.outputs?.result) ? parsed.outputs.result.at(-1) : undefined;
    bench.validate(outVal);
    return { ok: true, wallMs: res.wallMs, rssMb: res.rssMb };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runNodeWarm(bench, repeatCount) {
  const dir = mkdtempSync(join(tmpdir(), `nt-cmp-nodewarm-${bench.id.toLowerCase()}-`));
  try {
    const ws = join(dir, "workspace");
    const assetsDir = join(dir, "assets");
    const resultFile = join(dir, "result.json");
    const graphPath = join(graphsDir, bench.file);
    const res = timedSpawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "--node-warm-worker",
        "--graph", graphPath,
        "--workspace", ws,
        "--assets", assetsDir,
        "--result-file", resultFile,
        "--repeat", String(repeatCount)
      ],
      makeIsolatedEnv(dir)
    );
    if (!existsSync(resultFile)) {
      return { ok: false, error: `exit ${res.status}: ${res.stderr.trim().slice(-200)}`, wallMs: res.wallMs, rssMb: res.rssMb };
    }
    const parsed = JSON.parse(readFileSync(resultFile, "utf8"));
    if (res.status !== 0 || parsed.status !== "completed") {
      return { ok: false, error: parsed.error || `exit ${res.status}`, wallMs: res.wallMs, rssMb: res.rssMb };
    }
    bench.validate(parsed.output);
    const warm = parsed.runTimes.slice(1);
    return {
      ok: true,
      wallMs: res.wallMs,
      loadMs: parsed.loadMs,
      coldRunMs: parsed.runTimes[0],
      warmMedianMs: warm.length > 0 ? median(warm) : parsed.runTimes[0],
      rssMb: res.rssMb
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const selected = BENCHMARKS.filter((b) => {
  if (!onlySet) return true;
  return onlySet.has(b.id.toLowerCase()) || onlySet.has(b.category.toLowerCase());
});

const fmtMs = (n) => (typeof n === "number" ? `${n.toFixed(1)} ms` : "n/a");
const fmtMb = (n) => (typeof n === "number" ? `${n.toFixed(0)} MB` : "n/a");
const fmtRatio = (nodeVal, nativeVal) => {
  if (typeof nodeVal !== "number" || typeof nativeVal !== "number" || nativeVal <= 0) return "n/a";
  const r = nodeVal / nativeVal;
  return r >= 1 ? `${r.toFixed(2)}x native` : `${(1 / r).toFixed(2)}x node`;
};

console.log(`=== Native C++ vs Node.js Benchmark ===`);
console.log(`Native runner : ${runner}`);
console.log(`Guest bundle  : ${bundle}`);
console.log(`Node.js       : ${process.version}`);
console.log(`Warm repeats  : ${repeat} (1 warmup + ${repeat - 1} measured)\n`);

const coldResults = [];
if (!skipCold) {
  console.log(`--- Part 1: Cold CLI End-to-End (startup + load + 1 run) ---`);
  for (const bench of selected.filter((b) => b.cold)) {
    const nat = runNative(bench, 1);
    const nod = runNodeColdCli(bench);
    coldResults.push({ id: bench.id, name: bench.name, native: nat, node: nod });
    if (nat.ok && nod.ok) {
      console.log(
        `${bench.id.padEnd(4)} ${bench.name.padEnd(48)} | Native ${fmtMs(nat.wallMs).padStart(10)} (${fmtMb(nat.rssMb).padStart(6)}) | Node ${fmtMs(nod.wallMs).padStart(10)} (${fmtMb(nod.rssMb).padStart(6)}) | ${fmtRatio(nod.wallMs, nat.wallMs)}`
      );
    } else {
      console.log(`${bench.id.padEnd(4)} ${bench.name.padEnd(48)} | ERR native=${nat.ok ? "ok" : nat.error} node=${nod.ok ? "ok" : nod.error}`);
    }
  }
  console.log();
}

const warmResults = [];
console.log(`--- Part 2: Warm Steady-State Execution (median of ${repeat - 1} warm runs) ---`);
for (const bench of selected) {
  const nat = runNative(bench, repeat);
  const nod = runNodeWarm(bench, repeat);
  warmResults.push({ id: bench.id, category: bench.category, name: bench.name, native: nat, node: nod });
  if (nat.ok && nod.ok) {
    console.log(
      `${bench.id.padEnd(4)} ${bench.name.padEnd(48)} | Native ${fmtMs(nat.warmMedianMs).padStart(10)} (${fmtMb(nat.rssMb).padStart(6)}) | Node ${fmtMs(nod.warmMedianMs).padStart(10)} (${fmtMb(nod.rssMb).padStart(6)}) | ${fmtRatio(nod.warmMedianMs, nat.warmMedianMs)}`
    );
  } else {
    console.log(
      `${bench.id.padEnd(4)} ${bench.name.padEnd(48)} | native=${nat.ok ? fmtMs(nat.warmMedianMs) : `FAIL(${nat.error})`} | node=${nod.ok ? fmtMs(nod.warmMedianMs) : `FAIL(${nod.error})`}`
    );
  }
}

if (jsonOutPath) {
  writeFileSync(
    resolve(jsonOutPath),
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        bundle,
        repeat,
        cold: coldResults,
        warm: warmResults
      },
      null,
      2
    )
  );
  console.log(`\nWrote JSON report to ${resolve(jsonOutPath)}`);
}
