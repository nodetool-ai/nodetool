import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupTempDir } from "../src/graph-runner.js";
import {
  benchGraphRunnerLoad,
  buildGraphRunnerRunArgs,
  checkCanRunGraph,
  compileGuestBundle,
  deserializeGraphRunnerValue,
  GraphRunnerError,
  isGraphRunnerAvailable,
  parseGraphRunnerLine,
  parseGraphRunnerOutput,
  resolveGraphRunnerRuntime,
  resolveGraphRunnerSidecarNode,
  resolveGraphRunnerSidecarNodeEnv,
  runGraph,
  serializeGraphRunnerValue,
  startGraphRun,
  type GraphRunnerMessage
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createNodeStubRunner(
  body: string
): Promise<{ dir: string; runner: string; guest: string; guestAssets: string }> {
  const dir = await makeTempDir("native-runtime-stub-");
  const runner = join(dir, "nodetool-graph-runner");
  const guest = join(dir, "guest.js");
  const guestAssets = join(dir, "guest.assets");
  await writeFile(guest, "// stub guest bundle\n", "utf8");
  await mkdir(guestAssets, { recursive: true });
  const script = `#!${process.execPath}\n${body}\n`;
  await writeFile(runner, script, { encoding: "utf8", mode: 0o755 });
  await chmod(runner, 0o755);
  return { dir, runner, guest, guestAssets };
}

describe("graph-runner argument builder and parsers", () => {
  it("builds full CLI arguments matching native/graph-runner/src/main.cpp", () => {
    const args = buildGraphRunnerRunArgs({
      guestBundle: "/opt/modules/guest.js",
      graphPath: "/work/graph.json",
      params: { prompt: "hello", count: 2 },
      triggerEvent: { node_id: "trigger-1", payload: { ok: true } },
      jobId: "job-42",
      workflowId: "wf-9",
      projectId: "proj-3",
      repeat: 2,
      jobSummary: true,
      userId: "1",
      noDaemon: true,
      sqliteDir: "/work/sqlite",
      modelsDb: "models.sqlite3",
      sidecarUrl: "http://127.0.0.1:9999",
      sidecarToken: "tok",
      workspaceDir: "/work/ws",
      readRoots: ["/data/a", "/data/b"],
      assetDir: "/work/assets",
      packageAssetsDir: "/work/pkg-assets",
      secretsPath: "/work/secrets.json",
      allowHttp: true,
      media: false,
      mediaEncoders: ["libx264", "aac"],
      fakeProviders: true,
      hostThreads: 4,
      gpu: false,
      gpuReadbackIntermediate: true
    });

    expect(args).toEqual([
      "run",
      "--bundle",
      "/opt/modules/guest.js",
      "--graph",
      "/work/graph.json",
      "--params",
      '{"prompt":"hello","count":2}',
      "--trigger-event",
      '{"node_id":"trigger-1","payload":{"ok":true}}',
      "--job-id",
      "job-42",
      "--workflow-id",
      "wf-9",
      "--project-id",
      "proj-3",
      "--repeat",
      "2",
      "--job-summary",
      "--user",
      "1",
      "--no-daemon",
      "--sqlite-dir",
      "/work/sqlite",
      "--models-db",
      "models.sqlite3",
      "--sidecar-url",
      "http://127.0.0.1:9999",
      "--workspace",
      "/work/ws",
      "--read-root",
      "/data/a",
      "--read-root",
      "/data/b",
      "--asset-dir",
      "/work/assets",
      "--package-assets",
      "/work/pkg-assets",
      "--secrets",
      "/work/secrets.json",
      "--allow-http",
      "--no-media",
      "--media-encoder",
      "libx264",
      "--media-encoder",
      "aac",
      "--fake-providers",
      "--host-threads",
      "4",
      "--no-gpu",
      "--gpu-readback-intermediate"
    ]);
    expect(args).not.toContain("--sidecar-token");
    expect(args).not.toContain("tok");
  });

  it("includes --job-summary by default and omits it when jobSummary is false", () => {
    expect(buildGraphRunnerRunArgs({ graphPath: "/g.json" })).toContain("--job-summary");
    expect(buildGraphRunnerRunArgs({ graphPath: "/g.json", jobSummary: false })).not.toContain("--job-summary");
    expect(buildGraphRunnerRunArgs({ graphPath: "/g.json", media: true })).toContain("--allow-media");
    expect(buildGraphRunnerRunArgs({ graphPath: "/g.json", noDaemonStart: true })).toContain(
      "--no-daemon-start"
    );
  });

  it("rejects mutually exclusive and out-of-range CLI options before spawning", () => {
    expect(() => buildGraphRunnerRunArgs({ graphPath: "   " })).toThrow(GraphRunnerError);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", dataDir: "/d", noDaemon: true })
    ).toThrow(/dataDir and noDaemon/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", dataDir: "/d", sqliteDir: "/s", modelsDb: "m.db" })
    ).toThrow(/dataDir and modelsDb/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", modelsDb: "m.db" })
    ).toThrow(/modelsDb requires sqliteDir/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", hostThreads: -1 })
    ).toThrow(/hostThreads/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", hostThreads: 257 })
    ).toThrow(/hostThreads/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", repeat: 0 })
    ).toThrow(/repeat/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", pythonWorkerUrl: "   " })
    ).toThrow(/pythonWorkerUrl/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", pythonWorkerToken: "" })
    ).toThrow(/pythonWorkerToken/);
    expect(() =>
      buildGraphRunnerRunArgs({ graphPath: "/g.json", pythonWorkerCmd: "\t\n" })
    ).toThrow(/pythonWorkerCmd/);
  });

  it("forwards trimmed Python worker URL/cmd in buildGraphRunnerRunArgs and keeps pythonWorkerToken out of argv", () => {
    const args = buildGraphRunnerRunArgs({
      graphPath: "/work/graph.json",
      pythonWorkerUrl: "  wss://worker.example.test/ws  ",
      pythonWorkerToken: "  secret-py-tok-123  ",
      pythonWorkerCmd: "  /opt/venv/bin/python -m nodetool.worker --stdio  "
    });
    expect(args).toContain("--python-worker-url");
    expect(args[args.indexOf("--python-worker-url") + 1]).toBe("wss://worker.example.test/ws");
    expect(args).not.toContain("--python-worker-token");
    expect(args).not.toContain("secret-py-tok-123");
    expect(args).toContain("--python-worker-cmd");
    expect(args[args.indexOf("--python-worker-cmd") + 1]).toBe(
      "/opt/venv/bin/python -m nodetool.worker --stdio"
    );
  });

  it("parses NDJSON processing messages and extracts summary outputs and errors", () => {
    expect(parseGraphRunnerLine("")).toBeNull();
    expect(parseGraphRunnerLine("INFO | diagnostic text")).toBeNull();
    expect(parseGraphRunnerLine("{not valid json")).toBeNull();
    expect(parseGraphRunnerLine('{"notAType":1}')).toBeNull();
    expect(parseGraphRunnerLine('{"type":"job_update","status":"running"}')).toEqual({
      type: "job_update",
      status: "running"
    });

    const okOut = parseGraphRunnerOutput(
      [
        '{"type":"job_update","status":"running","job_id":"j1"}',
        '{"type":"node_update","node_id":"n1","status":"completed"}',
        "stray non-json line",
        '{"type":"job_update","status":"completed","job_id":"j1"}',
        '{"type":"job_update","status":"completed","job_id":"j1","result":{"outputs":{"out":["hello"]}}}'
      ].join("\n"),
      "",
      0,
      null
    );
    expect(okOut.status).toBe("completed");
    expect(okOut.error).toBeNull();
    expect(okOut.outputs).toEqual({ out: ["hello"] });
    expect(okOut.messages).toHaveLength(4);

    const failedOut = parseGraphRunnerOutput(
      [
        '{"type":"node_update","node_id":"n1","status":"error","error":"division by zero"}',
        '{"type":"job_update","status":"failed","error":"division by zero"}'
      ].join("\n"),
      "stderr noise",
      1,
      null
    );
    expect(failedOut.status).toBe("failed");
    expect(failedOut.error).toBe("division by zero");

    const crashOut = parseGraphRunnerOutput("", "bundle load failed: missing export", 1, null);
    expect(crashOut.status).toBe("failed");
    expect(crashOut.error).toBe("bundle load failed: missing export");

    const signalOut = parseGraphRunnerOutput("", "", null, "SIGKILL");
    expect(signalOut.status).toBe("failed");
    expect(signalOut.error).toContain("SIGKILL");
  });

  it("resolves runner, guest bundle, and guest.assets together via resolveGraphRunnerRuntime", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const runner = `${pkgDir}/bin/nodetool-graph-runner`;
    const guest = `${hostDir}/modules/guest.js`;
    const guestAssets = `${hostDir}/modules/guest.assets`;
    const files = new Set([runner, guest, guestAssets]);

    const locatorOptions = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      execPath: "/usr/bin/node",
      packageRoot: hostDir,
      exists: (p: string) => files.has(p),
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/native-runtime-linux-x64" ? pkgDir : null
    };

    expect(resolveGraphRunnerRuntime({ locatorOptions })).toEqual({
      binary: runner,
      guestBundle: guest
    });
    expect(isGraphRunnerAvailable({ locatorOptions })).toBe(true);

    // Missing guest.assets fails closed
    files.delete(guestAssets);
    expect(resolveGraphRunnerRuntime({ locatorOptions })).toEqual({
      binary: runner,
      guestBundle: null
    });
    expect(isGraphRunnerAvailable({ locatorOptions })).toBe(false);

    // Missing guest bundle fails closed
    files.add(guestAssets);
    files.delete(guest);
    expect(isGraphRunnerAvailable({ locatorOptions })).toBe(false);
  });

  it("rejects with typed errors when binary or guest bundle cannot be located", async () => {
    const emptyLocator = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      execPath: "/usr/bin/node",
      packageRoot: "/missing",
      exists: () => false,
      resolvePackageDir: () => null
    };

    await expect(
      runGraph({ graph: { nodes: [], edges: [] }, locatorOptions: emptyLocator })
    ).rejects.toMatchObject({ code: "binary_not_found" });

    // Nonexistent explicit binary fails closed as binary_not_found
    await expect(
      runGraph({
        binary: "/custom/nodetool-graph-runner",
        graph: { nodes: [], edges: [] },
        locatorOptions: emptyLocator
      })
    ).rejects.toMatchObject({ code: "binary_not_found" });

    // Existing explicit binary without adjacent guest fails closed as guest_bundle_not_found
    await expect(
      runGraph({
        binary: "/custom/nodetool-graph-runner",
        graph: { nodes: [], edges: [] },
        locatorOptions: {
          ...emptyLocator,
          exists: (p) => p === "/custom/nodetool-graph-runner"
        }
      })
    ).rejects.toMatchObject({ code: "guest_bundle_not_found" });

    await expect(
      runGraph({ binary: "/r", guestBundle: "/g.js" })
    ).rejects.toMatchObject({ code: "invalid_options" });

    await expect(
      runGraph({
        binary: "/r",
        guestBundle: "/g.js",
        graph: { nodes: [], edges: [] },
        graphPath: "/already.json"
      })
    ).rejects.toMatchObject({ code: "invalid_options" });

    await expect(
      runGraph({
        binary: "/r",
        guestBundle: "/g.js",
        graph: { nodes: [], edges: [] },
        secrets: { A: "1" },
        secretsPath: "/s.json"
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
  });
});

describe.skipIf(process.platform === "win32")("graph-runner subprocess execution", () => {
  it("stages inline graph and secrets, streams NDJSON messages, and cleans up temp files", async () => {
    const captureDir = await makeTempDir("native-runtime-capture-");
    const captureFile = join(captureDir, "captured.json");
    const { runner, guest } = await createNodeStubRunner(`
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const flag = (name) => {
        const idx = args.indexOf(name);
        return idx >= 0 ? args[idx + 1] : null;
      };
      const graphPath = flag("--graph");
      const secretsPath = flag("--secrets");
      const secretsMode = secretsPath ? (fs.statSync(secretsPath).mode & 0o777) : null;
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        args,
        graphPath,
        secretsPath,
        secretsMode,
        graph: JSON.parse(fs.readFileSync(graphPath, "utf8")),
        secrets: JSON.parse(fs.readFileSync(secretsPath, "utf8")),
        envGuest: process.env.NODETOOL_GUEST_BUNDLE
      }));
      process.stderr.write("INFO | graph-runner | run 1 completed in 1.2 ms\\n");
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: "job-1" }) + "\\n");
      process.stdout.write('{"type":"output_update","node_id":"o1","output_name":"greeting",');
      setTimeout(() => {
        process.stdout.write('"value":"hi","output_type":"str","metadata":{}}\\n');
        process.stdout.write(JSON.stringify({ type: "job_update", status: "completed", job_id: "job-1" }) + "\\n");
        process.stdout.write(JSON.stringify({
          type: "job_update",
          status: "completed",
          job_id: "job-1",
          result: { outputs: { greeting: ["hi"] } }
        }) + "\\n");
      }, 15);
    `);

    const streamed: GraphRunnerMessage[] = [];
    const stderrLines: string[] = [];
    const result = await runGraph({
      binary: runner,
      graph: { nodes: [{ id: "o1", type: "nodetool.output.StringOutput" }], edges: [] },
      params: { name: "world" },
      triggerEvent: { node_id: "t1", payload: { x: 1 } },
      jobId: "job-1",
      workflowId: "wf-1",
      noDaemon: true,
      env: { PATH: process.env.PATH },
      secrets: { OPENAI_API_KEY: "sk-test-secret" },
      onMessage: (msg) => streamed.push(msg),
      onStderrLine: (line) => stderrLines.push(line)
    });

    expect(result.status).toBe("completed");
    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
    expect(result.outputs).toEqual({ greeting: ["hi"] });
    expect(result.binary).toBe(runner);
    expect(result.guestBundle).toBe(guest);
    expect(streamed.map((m) => m.type)).toEqual([
      "job_update",
      "output_update",
      "job_update",
      "job_update"
    ]);
    expect(stderrLines).toEqual(["INFO | graph-runner | run 1 completed in 1.2 ms"]);

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      args: string[];
      graphPath: string;
      secretsPath: string;
      secretsMode: number;
      graph: Record<string, unknown>;
      secrets: Record<string, string>;
      envGuest: string;
    };
    expect(captured.graph).toEqual({
      nodes: [{ id: "o1", type: "nodetool.output.StringOutput" }],
      edges: []
    });
    expect(captured.secrets).toEqual({ OPENAI_API_KEY: "sk-test-secret" });
    expect(captured.secretsMode).toBe(0o600);
    expect(captured.args[captured.args.indexOf("--bundle") + 1]).toBe(guest);
    expect(captured.envGuest).toBeUndefined();
    expect(captured.args).toContain("--no-daemon");
    expect(captured.args).toContain("--job-summary");

    // Staged temp directory must be removed after completion.
    expect(existsSync(captured.graphPath)).toBe(false);
    expect(existsSync(captured.secretsPath)).toBe(false);
    expect(existsSync(dirname(captured.graphPath))).toBe(false);
  });

  it("resolves workflow failures (exit 1) and rejects usage errors (exit 2)", async () => {
    const failing = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "failed", error: "bad input" }) + "\\n");
      process.exit(1);
    `);
    const failedResult = await runGraph({
      binary: failing.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true
    });
    expect(failedResult.status).toBe("failed");
    expect(failedResult.exitCode).toBe(1);
    expect(failedResult.error).toBe("bad input");

    const usageErr = await createNodeStubRunner(`
      process.stderr.write("error: unknown flag --bogus\\n");
      process.exit(2);
    `);
    await expect(
      runGraph({ binary: usageErr.runner, graph: { nodes: [], edges: [] }, noDaemon: true })
    ).rejects.toMatchObject({
      code: "usage_error",
      exitCode: 2
    });
  });

  it("supports AbortSignal cancellation, handle.cancel(), and timeoutMs with cleanup", async () => {
    const markerDir = await makeTempDir("native-runtime-cancel-");
    const pathLog = join(markerDir, "graph-path.txt");
    const sleeper = await createNodeStubRunner(`
      const fs = require("node:fs");
      const idx = process.argv.indexOf("--graph");
      if (idx >= 0) fs.writeFileSync(${JSON.stringify(pathLog)}, process.argv[idx + 1]);
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running" }) + "\\n");
      setInterval(() => {}, 1000);
    `);

    // 1. AbortSignal cancellation
    const controller = new AbortController();
    const abortRun = runGraph({
      binary: sleeper.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      signal: controller.signal,
      onMessage: () => controller.abort()
    });
    await expect(abortRun).rejects.toMatchObject({ code: "cancelled" });
    const stagedPath = (await readFile(pathLog, "utf8")).trim();
    expect(existsSync(stagedPath)).toBe(false);

    // 2. Explicit handle.cancel() resolves with status "cancelled"
    let handleRef: Awaited<ReturnType<typeof startGraphRun>> | null = null;
    handleRef = await startGraphRun({
      binary: sleeper.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      onMessage: () => {
        void handleRef?.cancel();
      }
    });
    const cancelledResult = await handleRef.result;
    expect(cancelledResult.status).toBe("cancelled");

    // 3. Timeout rejects with code "timeout"
    await expect(
      runGraph({
        binary: sleeper.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        timeoutMs: 80
      })
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("compiles guest bundles and benchmarks bundle load memory", async () => {
    const outDir = await makeTempDir("native-runtime-compile-");
    const outFile = join(outDir, "guest.bin");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const cmd = process.argv[2];
      if (cmd === "compile") {
        const outIdx = process.argv.indexOf("--out");
        const bundleIdx = process.argv.indexOf("--bundle");
        const src = fs.readFileSync(process.argv[bundleIdx + 1], "utf8");
        fs.writeFileSync(process.argv[outIdx + 1], "BYTECODE:" + src);
        process.stderr.write("wrote bytecode\\n");
        process.exit(0);
      }
      if (cmd === "run" && process.argv.includes("--bench-load")) {
        process.stdout.write(JSON.stringify({ resident_bytes: 12345678, peak_resident_bytes: 23456789 }) + "\\n");
        process.exit(0);
      }
      process.exit(2);
    `);

    const compiled = await compileGuestBundle({
      binary: stub.runner,
      outPath: outFile
    });
    expect(compiled.binary).toBe(stub.runner);
    expect(compiled.bundlePath).toBe(stub.guest);
    expect(compiled.outPath).toBe(outFile);
    expect(compiled.stderr).toContain("wrote bytecode");
    expect((await stat(outFile)).size).toBeGreaterThan(0);

    const bench = await benchGraphRunnerLoad({
      binary: stub.runner,
      gpu: false
    });
    expect(bench).toMatchObject({
      residentBytes: 12345678,
      peakResidentBytes: 23456789,
      binary: stub.runner,
      guestBundle: stub.guest
    });
  });

  it("rejects compile_failed and malformed bench-load output", async () => {
    const badStub = await createNodeStubRunner(`
      const cmd = process.argv[2];
      if (cmd === "compile") {
        process.stderr.write("compile failed: syntax error\\n");
        process.exit(1);
      }
      process.stdout.write('{"unexpected":true}\\n');
      process.exit(0);
    `);

    await expect(
      compileGuestBundle({ binary: badStub.runner, outPath: "/tmp/out.bin" })
    ).rejects.toMatchObject({ code: "compile_failed", exitCode: 1 });

    await expect(
      benchGraphRunnerLoad({ binary: badStub.runner })
    ).rejects.toMatchObject({ code: "protocol_error" });
  });

  it("CA3/OP4: passes sidecarToken via NODETOOL_SIDECAR_TOKEN env and excludes it from argv and handle.args", async () => {
    const captureDir = await makeTempDir("native-runtime-sidecar-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        args: process.argv.slice(2),
        token: process.env.NODETOOL_SIDECAR_TOKEN ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const handle = await startGraphRun({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      sidecarUrl: "http://127.0.0.1:9999",
      sidecarToken: "super-secret-sidecar-token",
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    expect(handle.args).not.toContain("--sidecar-token");
    expect(handle.args).not.toContain("super-secret-sidecar-token");
    await handle.result;

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      args: string[];
      token: string | null;
    };
    expect(captured.args).not.toContain("--sidecar-token");
    expect(captured.args).not.toContain("super-secret-sidecar-token");
    expect(captured.token).toBe("super-secret-sidecar-token");
  });

  it("PR2: propagates explicit NODETOOL_NODE to child env and preserves caller override", async () => {
    const captureDir = await makeTempDir("native-runtime-node-env-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        nodeEnv: process.env.NODETOOL_NODE ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    // 1. Unset NODETOOL_NODE -> automatically populated with current Node process.execPath
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      nodeEnv: process.execPath
    });

    // 2. Validated absolute executable NODETOOL_NODE in caller env -> preserved
    const customNode = join(captureDir, "custom-node-runtime");
    await writeFile(customNode, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await chmod(customNode, 0o755);
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH, NODETOOL_NODE: customNode }
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      nodeEnv: customNode
    });
  });

  it("CA6/ASTRA2-5: delegates automatic daemon discovery without injecting npm NODETOOL_DAEMON_PATH, validates explicit overrides strictly, and omits when disabled", async () => {
    const captureDir = await makeTempDir("native-runtime-daemon-env-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null,
        daemonNoStart: process.env.NODETOOL_DAEMON_NO_START ?? null,
        daemonFlag: process.env.NODETOOL_DAEMON ?? null,
        args: process.argv.slice(2)
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const daemonPkgDir = `/opt/@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const migrateExe = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
    const daemonBin = join(daemonPkgDir, "bin", daemonExe);
    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) =>
        p === daemonBin || p === stub.runner || p === stub.guest || p === stub.guestAssets,
      resolvePackageDir: (name: string) =>
        name === `@nodetool-ai/daemon-${process.platform}-${process.arch}` ? daemonPkgDir : null
    };

    // 1. Default daemon mode delegates automatic discovery to daemon-client (no existence-only npm injection)
    let observedAutoDaemonPath: string | undefined = "unset";
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions,
      ensureDaemon: async (ctx) => {
        observedAutoDaemonPath = ctx.daemonPath;
        expect(ctx.daemonEnv["NODETOOL_DAEMON_PATH"]).toBeUndefined();
      }
    });
    expect(observedAutoDaemonPath).toBeUndefined();
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toMatchObject({
      daemonPath: null,
      daemonNoStart: "1"
    });

    // 2. Genuine validated explicit NODETOOL_DAEMON_PATH (with required companions) is preserved
    const explicitDir = join(captureDir, "explicit-daemon");
    await mkdir(join(explicitDir, "modules"), { recursive: true });
    const explicitDaemon = join(explicitDir, daemonExe);
    const explicitMigrate = join(explicitDir, migrateExe);
    await writeFile(explicitDaemon, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await chmod(explicitDaemon, 0o755);
    await writeFile(explicitMigrate, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await chmod(explicitMigrate, 0o755);
    await writeFile(join(explicitDir, "modules", "descriptors.json"), "{}", "utf8");
    await writeFile(join(explicitDir, "modules", "migrate.bin"), "stub", "utf8");

    let observedExplicitDaemonPath: string | undefined;
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH, NODETOOL_DAEMON_PATH: explicitDaemon },
      ensureDaemon: async (ctx) => {
        observedExplicitDaemonPath = ctx.daemonPath;
        expect(ctx.daemonEnv["NODETOOL_DAEMON_PATH"]).toBe(explicitDaemon);
      }
    });
    expect(observedExplicitDaemonPath).toBe(explicitDaemon);
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toMatchObject({
      daemonPath: explicitDaemon,
      daemonNoStart: "1"
    });

    // 2b. Invalid explicit NODETOOL_DAEMON_PATH (relative, whitespace-padded, missing, or incomplete companions) fails closed
    const incompleteDaemon = join(captureDir, "incomplete-daemon");
    await writeFile(incompleteDaemon, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await chmod(incompleteDaemon, 0o755);
    for (const badDaemonPath of [
      "./nodetool-daemon",
      ` ${explicitDaemon} `,
      join(captureDir, "missing-daemon"),
      incompleteDaemon
    ]) {
      await expect(
        runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          env: { PATH: process.env.PATH, NODETOOL_DAEMON_PATH: badDaemonPath },
          ensureDaemon: async () => {}
        })
      ).rejects.toMatchObject({ code: "spawn_failed" });
    }

    // 3. noDaemon omits NODETOOL_DAEMON_PATH and keeps NODETOOL_DAEMON_NO_START=1
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toMatchObject({
      daemonPath: null,
      daemonNoStart: "1",
      daemonFlag: "0"
    });

    // 4. Co-located daemon beside the runner is left to native discovery in child env
    const colocatedDaemon = join(dirname(stub.runner), daemonExe);
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: {
        ...locatorOptions,
        exists: (p: string) =>
          p === daemonBin ||
          p === colocatedDaemon ||
          p === stub.runner ||
          p === stub.guest ||
          p === stub.guestAssets
      },
      ensureDaemon: async () => {}
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toMatchObject({
      daemonPath: null,
      daemonNoStart: "1"
    });

    // 5. modelsDb and NODETOOL_DAEMON=0 omit NODETOOL_DAEMON_PATH and pass --no-daemon + NODETOOL_DAEMON_NO_START=1
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      sqliteDir: "/tmp/sqlite",
      modelsDb: "models.sqlite3",
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    const modelsDbCap = JSON.parse(await readFile(captureFile, "utf8")) as {
      daemonPath: string | null;
      daemonNoStart: string | null;
      args: string[];
    };
    expect(modelsDbCap.daemonPath).toBeNull();
    expect(modelsDbCap.daemonNoStart).toBe("1");
    expect(modelsDbCap.args).toContain("--no-daemon");

    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH, NODETOOL_DAEMON: "0" },
      locatorOptions
    });
    const disabledCap = JSON.parse(await readFile(captureFile, "utf8")) as {
      daemonPath: string | null;
      daemonNoStart: string | null;
      args: string[];
    };
    expect(disabledCap.daemonPath).toBeNull();
    expect(disabledCap.daemonNoStart).toBe("1");
    expect(disabledCap.args).toContain("--no-daemon");
  });

  it("CA14: catches throwing onStderrLine in compileGuestBundle and benchGraphRunnerLoad for terminated and unterminated lines", async () => {
    const lineStub = await createNodeStubRunner(`
      const mode = process.env.TEST_STDERR_MODE;
      if (mode === "terminated") {
        process.stderr.write("first line\\n");
        setInterval(() => {}, 1000);
      } else {
        process.stderr.write("unterminated final line");
        process.exit(0);
      }
    `);

    const outDir = await makeTempDir("native-runtime-ca14-");
    const outFile = join(outDir, "guest.bin");

    for (const mode of ["terminated", "unterminated"] as const) {
      await expect(
        compileGuestBundle({
          binary: lineStub.runner,
          outPath: outFile,
          env: { ...process.env, TEST_STDERR_MODE: mode },
          allowEnvKeys: ["TEST_STDERR_MODE"],
          timeoutMs: 2_000,
          killGraceMs: 100,
          onStderrLine: (line) => {
            throw new Error(`boom:${mode}:${line}`);
          }
        })
      ).rejects.toMatchObject({
        code: "protocol_error",
        message: expect.stringContaining(`boom:${mode}:`)
      });

      await expect(
        benchGraphRunnerLoad({
          binary: lineStub.runner,
          env: { ...process.env, TEST_STDERR_MODE: mode },
          allowEnvKeys: ["TEST_STDERR_MODE"],
          timeoutMs: 2_000,
          killGraceMs: 100,
          onStderrLine: (line) => {
            throw new Error(`bench-boom:${mode}:${line}`);
          }
        })
      ).rejects.toMatchObject({
        code: "protocol_error",
        message: expect.stringContaining(`bench-boom:${mode}:`)
      });
    }
  });

  it("OP20: caps retained stderr to the tail and skips retaining messages when retainMessages is false", async () => {
    const stub = await createNodeStubRunner(`
      process.stderr.write("HEAD-" + "x".repeat(200) + "-TAIL");
      for (let i = 0; i < 5; i++) {
        process.stdout.write(JSON.stringify({ type: "node_progress", node_id: "n1", progress: i, total: 5 }) + "\\n");
      }
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "completed",
        result: { outputs: { out: ["ok"] } }
      }) + "\\n");
    `);

    const seen: GraphRunnerMessage[] = [];
    const result = await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      maxStderrBytes: 64,
      retainMessages: false,
      onMessage: (msg) => seen.push(msg)
    });

    expect(Buffer.byteLength(result.stderr, "utf8")).toBeLessThanOrEqual(64);
    expect(result.stderr.endsWith("-TAIL")).toBe(true);
    expect(result.stderr).not.toContain("HEAD-");
    expect(result.messages).toEqual([]);
    expect(seen).toHaveLength(6);
    expect(result.status).toBe("completed");
    expect(result.outputs).toEqual({ out: ["ok"] });

    // Invalid negative maxStderrBytes fails fast
    await expect(
      runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        maxStderrBytes: -1
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
  });

  it("CA2-7: injects NODETOOL_GRAPH_RUNNER_PATH in default daemon mode when no co-located daemon sits beside runner", async () => {
    const captureDir = await makeTempDir("native-runtime-ca2-7-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null,
        runnerPath: process.env.NODETOOL_GRAPH_RUNNER_PATH ?? null,
        guestBundle: process.env.NODETOOL_GUEST_BUNDLE ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const hostPkgDir = "/opt/@nodetool-ai/native-runtime";
    const hostGuest = join(hostPkgDir, "modules", "guest.js");
    const hostGuestAssets = join(hostPkgDir, "modules", "guest.assets");
    const daemonPkgDir = `/opt/@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const daemonBin = join(daemonPkgDir, "bin", daemonExe);
    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      packageRoot: hostPkgDir,
      exists: (p: string) =>
        p === daemonBin ||
        p === stub.runner ||
        p === stub.guest ||
        p === stub.guestAssets ||
        p === hostGuest ||
        p === hostGuestAssets,
      resolvePackageDir: (name: string) => {
        if (name === `@nodetool-ai/daemon-${process.platform}-${process.arch}`) {
          return daemonPkgDir;
        }
        if (name === `@nodetool-ai/native-runtime-${process.platform}-${process.arch}`) {
          return stub.dir;
        }
        return null;
      }
    };

    // 1. Default daemon mode injects package-discovered NODETOOL_GRAPH_RUNNER_PATH (daemon discovery delegated to daemon-client)
    let observedDaemonEnv: Readonly<Record<string, string>> | undefined;
    await runGraph({
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions,
      ensureDaemon: async (ctx) => {
        observedDaemonEnv = ctx.daemonEnv;
      }
    });
    expect(observedDaemonEnv?.["NODETOOL_GRAPH_RUNNER_PATH"]).toBe(stub.runner);
    expect(observedDaemonEnv?.["NODETOOL_GUEST_BUNDLE"]).toBe(hostGuest);
    expect(observedDaemonEnv?.["NODETOOL_DAEMON_PATH"]).toBeUndefined();
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: null,
      runnerPath: stub.runner,
      guestBundle: hostGuest
    });

    // 2. Preserves explicit NODETOOL_GRAPH_RUNNER_PATH in child env without cross-pairing unrelated host guest
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH, NODETOOL_GRAPH_RUNNER_PATH: "/explicit/runner" },
      locatorOptions,
      ensureDaemon: async () => {}
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: null,
      runnerPath: "/explicit/runner",
      guestBundle: null
    });

    // 3. Co-located daemon beside the runner skips NODETOOL_GRAPH_RUNNER_PATH injection
    const colocatedDaemon = join(dirname(stub.runner), daemonExe);
    await runGraph({
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: {
        ...locatorOptions,
        exists: (p: string) =>
          p === daemonBin ||
          p === colocatedDaemon ||
          p === stub.runner ||
          p === hostGuest ||
          p === hostGuestAssets
      },
      ensureDaemon: async () => {}
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: null,
      runnerPath: null,
      guestBundle: hostGuest
    });

    // 4. noDaemon skips NODETOOL_GRAPH_RUNNER_PATH injection
    await runGraph({
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: null,
      runnerPath: null,
      guestBundle: hostGuest
    });
  });

  it("CA2-11: uses one effective environment across argv, childEnv, and handle metadata when parent and options.env conflict", async () => {
    const captureDir = await makeTempDir("native-runtime-ca2-11-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const bundleIdx = args.indexOf("--bundle");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        bundleArg: bundleIdx >= 0 ? args[bundleIdx + 1] : null,
        envGuest: process.env.NODETOOL_GUEST_BUNDLE ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const parentGuest = join(captureDir, "parent-guest.js");
    const callerGuest = join(captureDir, "caller-guest.js");
    const locatorGuest = join(captureDir, "locator-guest.js");
    await writeFile(parentGuest, "// parent\n", "utf8");
    await mkdir(join(captureDir, "parent-guest.assets"), { recursive: true });
    await writeFile(callerGuest, "// caller\n", "utf8");
    await mkdir(join(captureDir, "caller-guest.assets"), { recursive: true });
    await writeFile(locatorGuest, "// locator\n", "utf8");
    await mkdir(join(captureDir, "locator-guest.assets"), { recursive: true });

    const prevGuestEnv = process.env.NODETOOL_GUEST_BUNDLE;
    process.env.NODETOOL_GUEST_BUNDLE = parentGuest;
    try {
      // 1. Conflicting parent process.env vs options.env: options.env wins everywhere
      const handle1 = await startGraphRun({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: { PATH: process.env.PATH, NODETOOL_GUEST_BUNDLE: callerGuest }
      });
      const res1 = await handle1.result;
      const cap1 = JSON.parse(await readFile(captureFile, "utf8")) as {
        bundleArg: string | null;
        envGuest: string | null;
      };
      expect(handle1.guestBundle).toBe(callerGuest);
      expect(res1.guestBundle).toBe(callerGuest);
      expect(cap1.bundleArg).toBe(callerGuest);
      expect(cap1.envGuest).toBe(callerGuest);

      // 2. Explicit locatorOptions.env takes precedence over options.env and parent env everywhere
      const handle2 = await startGraphRun({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: { PATH: process.env.PATH, NODETOOL_GUEST_BUNDLE: callerGuest },
        locatorOptions: { env: { NODETOOL_GUEST_BUNDLE: locatorGuest } }
      });
      const res2 = await handle2.result;
      const cap2 = JSON.parse(await readFile(captureFile, "utf8")) as {
        bundleArg: string | null;
        envGuest: string | null;
      };
      expect(handle2.guestBundle).toBe(locatorGuest);
      expect(res2.guestBundle).toBe(locatorGuest);
      expect(cap2.bundleArg).toBe(locatorGuest);
      expect(cap2.envGuest).toBe(locatorGuest);

      // 3. NODETOOL_GUEST_BUNDLE supplied solely via options.env succeeds when no default bundle exists
      delete process.env.NODETOOL_GUEST_BUNDLE;
      const bareDir = await makeTempDir("native-runtime-ca2-11-bare-");
      const bareRunner = join(bareDir, "nodetool-graph-runner");
      await writeFile(
        bareRunner,
        `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\nconst i = args.indexOf("--bundle");\nfs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ bundleArg: i >= 0 ? args[i + 1] : null, envGuest: process.env.NODETOOL_GUEST_BUNDLE ?? null }));\nprocess.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");\n`,
        { encoding: "utf8", mode: 0o755 }
      );
      await chmod(bareRunner, 0o755);

      const handle3 = await startGraphRun({
        binary: bareRunner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: { PATH: process.env.PATH, NODETOOL_GUEST_BUNDLE: callerGuest },
        locatorOptions: {
          packageRoot: "/missing-host",
          execPath: "/missing-node/node",
          resolvePackageDir: () => null
        }
      });
      const res3 = await handle3.result;
      const cap3 = JSON.parse(await readFile(captureFile, "utf8")) as {
        bundleArg: string | null;
        envGuest: string | null;
      };
      expect(handle3.guestBundle).toBe(callerGuest);
      expect(res3.guestBundle).toBe(callerGuest);
      expect(cap3.bundleArg).toBe(callerGuest);
      expect(cap3.envGuest).toBe(callerGuest);
    } finally {
      if (prevGuestEnv === undefined) {
        delete process.env.NODETOOL_GUEST_BUNDLE;
      } else {
        process.env.NODETOOL_GUEST_BUNDLE = prevGuestEnv;
      }
    }
  });

  it("SOL2-5: handles large unterminated stderr without callback and bounds unterminated stderr lines with callback", async () => {
    const noCbStub = await createNodeStubRunner(`
      const chunk = "a".repeat(32 * 1024);
      for (let i = 0; i < 32; i++) {
        process.stderr.write(chunk);
      }
      process.stderr.write("-END");
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const noCbResult = await runGraph({
      binary: noCbStub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      maxStderrBytes: 64
    });
    expect(noCbResult.status).toBe("completed");
    expect(Buffer.byteLength(noCbResult.stderr, "utf8")).toBeLessThanOrEqual(64);
    expect(noCbResult.stderr.endsWith("-END")).toBe(true);

    const cbStub = await createNodeStubRunner(`
      process.stderr.write("FIRST-" + "z".repeat(4096) + "\\n");
      process.stderr.write("short-after\\n");
      process.stderr.write("UNTERM-" + "q".repeat(4096));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const lines: string[] = [];
    const cbResult = await runGraph({
      binary: cbStub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      maxStderrBytes: 64,
      onStderrLine: (line) => lines.push(line)
    });
    expect(cbResult.status).toBe("completed");
    expect(lines).toHaveLength(3);
    expect(Buffer.byteLength(lines[0], "utf8")).toBeLessThanOrEqual(64);
    expect(lines[0].startsWith("FIRST-")).toBe(true);
    expect(lines[1]).toBe("short-after");
    expect(Buffer.byteLength(lines[2], "utf8")).toBeLessThanOrEqual(64);
    expect(lines[2].startsWith("UNTERM-")).toBe(true);
  });

  it("SOL2-10: handles throw null and throw Object.create(null) in stream callbacks without losing or crashing on close", async () => {
    const stub = await createNodeStubRunner(`
      process.stderr.write("stderr-line\\n");
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    // 1. runGraph onMessage: throw null
    await expect(
      runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        timeoutMs: 2_000,
        killGraceMs: 100,
        onMessage: () => {
          throw null;
        }
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("null")
    });

    // 2. runGraph onStderrLine: throw Object.create(null)
    await expect(
      runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        timeoutMs: 2_000,
        killGraceMs: 100,
        onStderrLine: () => {
          throw Object.create(null);
        }
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("Stream callback failed:")
    });

    // 3. compileGuestBundle (runSimpleCommand) onStderrLine: throw null and throw Object.create(null)
    const outDir = await makeTempDir("native-runtime-sol2-10-");
    const outFile = join(outDir, "guest.bin");
    await expect(
      compileGuestBundle({
        binary: stub.runner,
        outPath: outFile,
        timeoutMs: 2_000,
        killGraceMs: 100,
        onStderrLine: () => {
          throw null;
        }
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("null")
    });

    await expect(
      compileGuestBundle({
        binary: stub.runner,
        outPath: outFile,
        timeoutMs: 2_000,
        killGraceMs: 100,
        onStderrLine: () => {
          throw Object.create(null);
        }
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("Stream callback failed:")
    });

    // 4. benchGraphRunnerLoad onStderrLine: throw null and throw hostile Symbol.toPrimitive
    await expect(
      benchGraphRunnerLoad({
        binary: stub.runner,
        timeoutMs: 2_000,
        killGraceMs: 100,
        onStderrLine: () => {
          throw null;
        }
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("null")
    });

    await expect(
      benchGraphRunnerLoad({
        binary: stub.runner,
        timeoutMs: 2_000,
        killGraceMs: 100,
        onStderrLine: () => {
          throw {
            [Symbol.toPrimitive]() {
              throw new Error("cannot stringify");
            }
          };
        }
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("Stream callback failed:")
    });
  });

  it("OP56-16: does not leak one-shot custom binary or guestBundle into daemon child env while preserving --bundle and defaults", async () => {
    const captureDir = await makeTempDir("native-runtime-op56-16-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const bundleIdx = args.indexOf("--bundle");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        bundleArg: bundleIdx >= 0 ? args[bundleIdx + 1] : null,
        daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null,
        runnerPath: process.env.NODETOOL_GRAPH_RUNNER_PATH ?? null,
        guestBundle: process.env.NODETOOL_GUEST_BUNDLE ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const customGuest = join(captureDir, "one-shot-guest.js");
    const customGuestAssets = join(captureDir, "one-shot-guest.assets");
    await writeFile(customGuest, "// one-shot custom guest\n", "utf8");
    await mkdir(customGuestAssets, { recursive: true });

    const daemonPkgDir = `/opt/@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const daemonBin = join(daemonPkgDir, "bin", daemonExe);
    const runtimePkgDir = `/opt/@nodetool-ai/native-runtime-${process.platform}-${process.arch}`;
    const runnerExe = process.platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";
    const defaultRunnerBin = join(runtimePkgDir, "bin", runnerExe);
    const defaultHostDir = "/opt/@nodetool-ai/native-runtime";
    const defaultGuest = join(defaultHostDir, "modules", "guest.js");
    const defaultGuestAssets = join(defaultHostDir, "modules", "guest.assets");

    const noDefaultsLocator = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/missing-node/node",
      packageRoot: "/missing-host",
      exists: (p: string) =>
        p === daemonBin ||
        p === stub.runner ||
        p === stub.guest ||
        p === stub.guestAssets ||
        p === customGuest ||
        p === customGuestAssets,
      resolvePackageDir: (name: string) =>
        name === `@nodetool-ai/daemon-${process.platform}-${process.arch}` ? daemonPkgDir : null
    };

    // 1. Custom binary + custom guestBundle with no installed defaults: --bundle passed, env not polluted
    const handle1 = await startGraphRun({
      binary: stub.runner,
      guestBundle: customGuest,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: noDefaultsLocator,
      ensureDaemon: async () => {}
    });
    expect(handle1.binary).toBe(stub.runner);
    expect(handle1.guestBundle).toBe(customGuest);
    await handle1.result;
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: customGuest,
      daemonPath: null,
      runnerPath: null,
      guestBundle: null
    });

    // 2. Custom binary only (adjacent guest.js): neither custom binary nor adjacent guest leaks into daemon env
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: noDefaultsLocator,
      ensureDaemon: async () => {}
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: stub.guest,
      daemonPath: null,
      runnerPath: null,
      guestBundle: null
    });

    // 3. Custom binary + custom guestBundle when standard installed package defaults exist:
    // argv gets custom guest, daemon env gets standard installed defaults (never custom overrides)
    const withDefaultsLocator = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/missing-node/node",
      packageRoot: defaultHostDir,
      exists: (p: string) =>
        p === daemonBin ||
        p === defaultRunnerBin ||
        p === defaultGuest ||
        p === defaultGuestAssets ||
        p === stub.runner ||
        p === stub.guest ||
        p === stub.guestAssets ||
        p === customGuest ||
        p === customGuestAssets,
      resolvePackageDir: (name: string) => {
        if (name === `@nodetool-ai/daemon-${process.platform}-${process.arch}`) {
          return daemonPkgDir;
        }
        if (name === `@nodetool-ai/native-runtime-${process.platform}-${process.arch}`) {
          return runtimePkgDir;
        }
        return null;
      }
    };
    await runGraph({
      binary: stub.runner,
      guestBundle: customGuest,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: withDefaultsLocator,
      ensureDaemon: async () => {}
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: customGuest,
      daemonPath: null,
      runnerPath: defaultRunnerBin,
      guestBundle: defaultGuest
    });

    // 4. Custom binary + custom guestBundle with explicit options.env overrides:
    // argv gets custom guest, child env preserves explicit options.env values
    await runGraph({
      binary: stub.runner,
      guestBundle: customGuest,
      graph: { nodes: [], edges: [] },
      env: {
        PATH: process.env.PATH,
        NODETOOL_GRAPH_RUNNER_PATH: "/explicit/env-runner",
        NODETOOL_GUEST_BUNDLE: "/explicit/env-guest.js"
      },
      locatorOptions: noDefaultsLocator,
      ensureDaemon: async () => {}
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: customGuest,
      daemonPath: null,
      runnerPath: "/explicit/env-runner",
      guestBundle: "/explicit/env-guest.js"
    });
  });

  it("F2/ASTRA-F-TS-8: delivers pythonWorkerToken via env (never argv) and redacts tokens in stderr, messages, and errors", async () => {
    const captureDir = await makeTempDir("native-runtime-py-worker-");
    const captureFile = join(captureDir, "captured.json");
    const secretToken = "py-worker-top-secret-token-987654";

    const okStub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const flag = (name) => {
        const idx = args.indexOf(name);
        return idx >= 0 ? args[idx + 1] : null;
      };
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        url: flag("--python-worker-url"),
        argvToken: flag("--python-worker-token"),
        envToken: process.env.NODETOOL_PYTHON_WORKER_TOKEN ?? null,
        cmd: flag("--python-worker-cmd")
      }));
      process.stderr.write("diag leak " + (process.env.NODETOOL_PYTHON_WORKER_TOKEN ?? "") + "\\n");
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const stderrLines: string[] = [];
    const handle = await startGraphRun({
      binary: okStub.runner,
      graph: { nodes: [], edges: [] },
      pythonWorkerUrl: "wss://py.example.test/ws",
      pythonWorkerToken: secretToken,
      pythonWorkerCmd: "/usr/bin/python3",
      noDaemon: true,
      env: { PATH: process.env.PATH },
      onStderrLine: (line) => stderrLines.push(line)
    });

    expect(handle.args).toContain("--python-worker-url");
    expect(handle.args).toContain("--python-worker-cmd");
    expect(handle.args).not.toContain("--python-worker-token");
    expect(handle.args).not.toContain(secretToken);

    const okResult = await handle.result;
    expect(okResult.status).toBe("completed");
    expect(okResult.stderr).toContain("[REDACTED]");
    expect(okResult.stderr).not.toContain(secretToken);
    expect(stderrLines).toEqual(["diag leak [REDACTED]"]);

    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      url: "wss://py.example.test/ws",
      argvToken: null,
      envToken: secretToken,
      cmd: "/usr/bin/python3"
    });

    const failStub = await createNodeStubRunner(`
      const tok = process.env.NODETOOL_PYTHON_WORKER_TOKEN ?? "";
      process.stderr.write("auth failed for token=" + tok + "\\n");
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "failed",
        error: "worker rejected token=" + tok
      }) + "\\n");
      process.exit(1);
    `);

    const failResult = await runGraph({
      binary: failStub.runner,
      graph: { nodes: [], edges: [] },
      pythonWorkerUrl: "wss://py.example.test/ws",
      pythonWorkerToken: secretToken,
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    expect(failResult.status).toBe("failed");
    expect(failResult.error).toContain("[REDACTED]");
    expect(failResult.error).not.toContain(secretToken);
    expect(failResult.stderr).not.toContain(secretToken);
    expect(JSON.stringify(failResult.messages)).not.toContain(secretToken);

    const usageStub = await createNodeStubRunner(`
      const tok = process.env.NODETOOL_PYTHON_WORKER_TOKEN ?? "";
      process.stderr.write("bad arg value " + tok + "\\n");
      process.exit(2);
    `);

    let caughtUsage: unknown = null;
    try {
      await runGraph({
        binary: usageStub.runner,
        graph: { nodes: [], edges: [] },
        pythonWorkerToken: secretToken,
        noDaemon: true,
        env: { PATH: process.env.PATH }
      });
    } catch (error) {
      caughtUsage = error;
    }
    expect(caughtUsage).toBeInstanceOf(GraphRunnerError);
    const usageErr = caughtUsage as GraphRunnerError;
    expect(usageErr.code).toBe("usage_error");
    expect(usageErr.message).toContain("[REDACTED]");
    expect(usageErr.message).not.toContain(secretToken);
    expect(usageErr.stderr).not.toContain(secretToken);
  });

  it("emits --control-stdin and --exit-on-stdin-close when requested", () => {
    const args = buildGraphRunnerRunArgs({
      graphPath: "/work/graph.json",
      controlStdin: true,
      exitOnStdinClose: true
    });
    expect(args).toContain("--control-stdin");
    expect(args).toContain("--exit-on-stdin-close");

    const plain = buildGraphRunnerRunArgs({ graphPath: "/work/graph.json" });
    expect(plain).not.toContain("--control-stdin");
    expect(plain).not.toContain("--exit-on-stdin-close");
  });

  it("supports controlStdin updateNodeProperties, sendCancel, and cooperative cancel before SIGTERM", async () => {
    const captureDir = await makeTempDir("native-runtime-control-stdin-");
    const captureFile = join(captureDir, "commands.json");
    const controlStub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const readline = require("node:readline");
      const received = [];
      let gotSigterm = false;
      process.on("SIGTERM", () => {
        gotSigterm = true;
        fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ received, gotSigterm }));
        process.exit(1);
      });
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running", job_id: "j-ctrl" }) + "\\n");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const cmd = JSON.parse(line);
        received.push(cmd);
        if (cmd.type === "update_node_properties") {
          process.stdout.write(JSON.stringify({
            type: "node_update",
            node_id: cmd.node_id,
            status: "running",
            properties: cmd.properties
          }) + "\\n");
        } else if (cmd.type === "cancel") {
          fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ received, gotSigterm }));
          process.stdout.write(JSON.stringify({ type: "job_update", status: "cancelled", job_id: "j-ctrl" }) + "\\n");
          process.exit(1);
        }
      });
    `);

    const messages: GraphRunnerMessage[] = [];
    let onRunningResolve: (() => void) | undefined;
    const runningSeen = new Promise<void>((resolve) => {
      onRunningResolve = resolve;
    });
    let onUpdateResolve: (() => void) | undefined;
    const updateSeen = new Promise<void>((resolve) => {
      onUpdateResolve = resolve;
    });

    const handle = await startGraphRun({
      binary: controlStub.runner,
      graph: { nodes: [{ id: "synth-1", type: "nodetool.audio.Oscillator" }], edges: [] },
      controlStdin: true,
      exitOnStdinClose: true,
      noDaemon: true,
      env: { PATH: process.env.PATH },
      onMessage: (msg) => {
        messages.push(msg);
        if (msg.type === "job_update" && msg.status === "running") {
          onRunningResolve?.();
        }
        if (msg.type === "node_update" && msg.node_id === "synth-1") {
          onUpdateResolve?.();
        }
      }
    });

    expect(handle.args).toContain("--control-stdin");
    expect(handle.args).toContain("--exit-on-stdin-close");

    await runningSeen;
    expect(handle.updateNodeProperties("synth-1", { frequency: 880, gain: 0.5 })).toBe(true);
    await updateSeen;

    // Cooperative cancel writes {"type":"cancel"} before SIGTERM fallback.
    await handle.cancel(1_000);
    const result = await handle.result;
    expect(result.status).toBe("cancelled");

    // Once exited, control writes return false safely.
    expect(handle.updateNodeProperties("synth-1", { frequency: 440 })).toBe(false);
    expect(handle.sendCancel()).toBe(false);

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      received: Array<Record<string, unknown>>;
      gotSigterm: boolean;
    };
    expect(captured.gotSigterm).toBe(false);
    expect(captured.received).toEqual([
      {
        type: "update_node_properties",
        node_id: "synth-1",
        properties: { frequency: 880, gain: 0.5 }
      },
      { type: "cancel" }
    ]);

    // When controlStdin is false, updateNodeProperties and sendCancel return false.
    const plainStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);
    const plainHandle = await startGraphRun({
      binary: plainStub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    expect(plainHandle.updateNodeProperties("n1", { a: 1 })).toBe(false);
    expect(plainHandle.sendCancel()).toBe(false);
    await plainHandle.result;

    // Explicit sendCancel() stops a cooperative child directly.
    const cancelOnlyCapture = join(captureDir, "send-cancel.json");
    const cancelOnlyStub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const readline = require("node:readline");
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running" }) + "\\n");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const cmd = JSON.parse(line);
        if (cmd.type === "cancel") {
          fs.writeFileSync(${JSON.stringify(cancelOnlyCapture)}, JSON.stringify(cmd));
          process.stdout.write(JSON.stringify({ type: "job_update", status: "cancelled" }) + "\\n");
          process.exit(1);
        }
      });
    `);
    let onCancelStubReady: (() => void) | undefined;
    const cancelStubReady = new Promise<void>((resolve) => {
      onCancelStubReady = resolve;
    });
    const cancelHandle = await startGraphRun({
      binary: cancelOnlyStub.runner,
      graph: { nodes: [], edges: [] },
      controlStdin: true,
      noDaemon: true,
      env: { PATH: process.env.PATH },
      onMessage: () => onCancelStubReady?.()
    });
    await cancelStubReady;
    expect(cancelHandle.sendCancel()).toBe(true);
    const sendCancelRes = await cancelHandle.result;
    expect(sendCancelRes.status).toBe("cancelled");
    expect(JSON.parse(await readFile(cancelOnlyCapture, "utf8"))).toEqual({ type: "cancel" });

    // If a child ignores stdin cancel, handle.cancel() falls back to SIGTERM.
    const ignoringStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running" }) + "\\n");
      setInterval(() => {}, 1000);
    `);
    let onIgnoreReady: (() => void) | undefined;
    const ignoreReady = new Promise<void>((resolve) => {
      onIgnoreReady = resolve;
    });
    const ignoreHandle = await startGraphRun({
      binary: ignoringStub.runner,
      graph: { nodes: [], edges: [] },
      controlStdin: true,
      noDaemon: true,
      env: { PATH: process.env.PATH },
      onMessage: () => onIgnoreReady?.()
    });
    await ignoreReady;
    await ignoreHandle.cancel(80);
    const ignoreRes = await ignoreHandle.result;
    expect(ignoreRes.status).toBe("cancelled");
  });

  it("checks graph eligibility via checkCanRunGraph with grants, 0o600 temp cleanup, and redaction", async () => {
    const captureDir = await makeTempDir("native-runtime-check-can-run-");
    const captureFile = join(captureDir, "check-captured.json");
    const secretToken = "py-check-token-xyz987";
    const apiSecret = "sk-check-secret-abc321";

    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const flag = (name) => {
        const idx = args.indexOf(name);
        return idx >= 0 ? args[idx + 1] : null;
      };
      const graphPath = flag("--graph");
      const secretsPath = flag("--secrets");
      const graphMode = graphPath ? (fs.statSync(graphPath).mode & 0o777) : null;
      const secretsMode = secretsPath ? (fs.statSync(secretsPath).mode & 0o777) : null;
      const graph = JSON.parse(fs.readFileSync(graphPath, "utf8"));
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        args,
        envPyToken: process.env.NODETOOL_PYTHON_WORKER_TOKEN ?? null,
        graphPath,
        secretsPath,
        graphMode,
        secretsMode
      }));
      const unsupported = graph.nodes.find((n) => n.type === "server.OnlyNode");
      if (unsupported) {
        process.stdout.write(JSON.stringify({
          can_run: false,
          reason: "Node type server.OnlyNode does not run locally"
        }) + "\\n");
        process.exit(0);
      }
      if (graph.nodes.some((n) => n.type === "crash.Node")) {
        process.stderr.write("bundle failed with token=" + (process.env.NODETOOL_PYTHON_WORKER_TOKEN ?? "") + " secret=${apiSecret}\\n");
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({ can_run: true, reason: "" }) + "\\n");
      process.exit(0);
    `);

    const ok = await checkCanRunGraph({
      binary: stub.runner,
      graph: { nodes: [{ id: "n1", type: "nodetool.text.Concat" }], edges: [] },
      userId: "1",
      noDaemon: true,
      sqliteDir: "/tmp/sqlite",
      workspaceDir: "/tmp/ws",
      assetDir: "/tmp/assets",
      allowHttp: true,
      media: true,
      pythonWorkerUrl: "wss://py.local/ws",
      pythonWorkerToken: secretToken,
      pythonWorkerCmd: "/usr/bin/python3",
      secrets: { API_KEY: apiSecret },
      env: { PATH: process.env.PATH }
    });
    expect(ok).toEqual({ canRun: true, reason: "" });

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      args: string[];
      envPyToken: string | null;
      graphPath: string;
      secretsPath: string;
      graphMode: number;
      secretsMode: number;
    };
    expect(captured.args.slice(0, 2)).toEqual(["run", "--check-only"]);
    expect(captured.args).toContain("--bundle");
    expect(captured.args).toContain("--graph");
    expect(captured.args).toContain("--user");
    expect(captured.args).toContain("--no-daemon");
    expect(captured.args).toContain("--sqlite-dir");
    expect(captured.args).toContain("--workspace");
    expect(captured.args).toContain("--asset-dir");
    expect(captured.args).toContain("--allow-http");
    expect(captured.args).toContain("--allow-media");
    expect(captured.args).toContain("--python-worker-url");
    expect(captured.args).not.toContain("--python-worker-token");
    expect(captured.args).not.toContain(secretToken);
    expect(captured.envPyToken).toBe(secretToken);
    expect(captured.args).toContain("--python-worker-cmd");
    expect(captured.args).not.toContain("--job-summary");
    expect(captured.args).not.toContain("--control-stdin");
    expect(captured.graphMode).toBe(0o600);
    expect(captured.secretsMode).toBe(0o600);
    expect(existsSync(captured.graphPath)).toBe(false);
    expect(existsSync(captured.secretsPath)).toBe(false);

    const ineligible = await checkCanRunGraph({
      binary: stub.runner,
      graph: { nodes: [{ id: "n1", type: "server.OnlyNode" }], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    expect(ineligible).toEqual({
      canRun: false,
      reason: "Node type server.OnlyNode does not run locally"
    });

    let caughtCrash: unknown = null;
    try {
      await checkCanRunGraph({
        binary: stub.runner,
        graph: { nodes: [{ id: "n1", type: "crash.Node" }], edges: [] },
        pythonWorkerToken: secretToken,
        secrets: { API_KEY: apiSecret },
        noDaemon: true,
        env: { PATH: process.env.PATH }
      });
    } catch (error) {
      caughtCrash = error;
    }
    expect(caughtCrash).toBeInstanceOf(GraphRunnerError);
    const crashErr = caughtCrash as GraphRunnerError;
    expect(crashErr.code).toBe("protocol_error");
    expect(crashErr.message).toContain("[REDACTED]");
    expect(crashErr.message).not.toContain(secretToken);
    expect(crashErr.message).not.toContain(apiSecret);
    expect(crashErr.stderr).not.toContain(secretToken);
    expect(crashErr.stderr).not.toContain(apiSecret);
  });

  it("ASTRA-F-TS-2: encodes and decodes tagged binary values across params, graph, control-stdin, and NDJSON outputs", async () => {
    const rawBytes = new Uint8Array([1, 2, 3, 254, 255]);
    const rawBuf = Buffer.from([10, 20, 30]);
    const f32 = new Float32Array([1.5, -2.25]);
    const ab = new Uint8Array([7, 8, 9, 10]).buffer;

    const encoded = serializeGraphRunnerValue({
      bytes: rawBytes,
      buf: rawBuf,
      floats: f32,
      ab
    });
    expect(encoded).toContain('"__bytes__"');
    expect(encoded).toContain('"__buffer__":true');
    expect(encoded).toContain('"__typed__":"Float32Array"');
    expect(encoded).toContain('"__typed__":"ArrayBuffer"');

    const decoded = deserializeGraphRunnerValue<{
      bytes: Uint8Array;
      buf: Buffer;
      floats: Float32Array;
      ab: ArrayBuffer;
    }>(encoded);
    expect(decoded.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded.bytes)).toEqual([1, 2, 3, 254, 255]);
    expect(Buffer.isBuffer(decoded.buf)).toBe(true);
    expect(Array.from(decoded.buf)).toEqual([10, 20, 30]);
    expect(decoded.floats).toBeInstanceOf(Float32Array);
    expect(Array.from(decoded.floats)).toEqual([1.5, -2.25]);
    expect(decoded.ab).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(decoded.ab))).toEqual([7, 8, 9, 10]);

    const captureDir = await makeTempDir("native-runtime-binary-wire-");
    const captureFile = join(captureDir, "wire.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const readline = require("node:readline");
      const args = process.argv.slice(2);
      const flag = (name) => {
        const idx = args.indexOf(name);
        return idx >= 0 ? args[idx + 1] : null;
      };
      const params = JSON.parse(flag("--params"));
      const graph = JSON.parse(fs.readFileSync(flag("--graph"), "utf8"));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running" }) + "\\n");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const cmd = JSON.parse(line);
        if (cmd.type === "update_node_properties") {
          fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ params, graph, cmd }));
          const imgB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
          process.stdout.write(JSON.stringify({
            type: "output_update",
            node_id: "o1",
            output_name: "image",
            value: { type: "image", data: { __bytes__: imgB64 } }
          }) + "\\n");
          process.stdout.write(JSON.stringify({
            type: "job_update",
            status: "completed",
            result: { outputs: { image: [{ type: "image", data: { __bytes__: imgB64 } }] } }
          }) + "\\n");
          process.exit(0);
        }
      });
    `);

    const streamed: GraphRunnerMessage[] = [];
    let readyResolve: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    const handle = await startGraphRun({
      binary: stub.runner,
      graph: { nodes: [{ id: "n1", properties: { seed: rawBytes } }], edges: [] },
      params: { blob: rawBuf },
      controlStdin: true,
      strictProtocol: true,
      noDaemon: true,
      env: { PATH: process.env.PATH },
      onMessage: (msg) => {
        streamed.push(msg);
        if (msg.type === "job_update" && msg.status === "running") {
          readyResolve?.();
        }
      }
    });
    await ready;
    expect(handle.updateNodeProperties("n1", { patch: rawBytes })).toBe(true);
    const res = await handle.result;
    expect(res.status).toBe("completed");

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      params: { blob: { __bytes__: string; __buffer__: boolean } };
      graph: { nodes: Array<{ properties: { seed: { __bytes__: string } } }> };
      cmd: { properties: { patch: { __bytes__: string } } };
    };
    expect(captured.params.blob).toEqual({
      __bytes__: rawBuf.toString("base64"),
      __buffer__: true
    });
    expect(captured.graph.nodes[0].properties.seed).toEqual({
      __bytes__: Buffer.from(rawBytes).toString("base64")
    });
    expect(captured.cmd.properties.patch).toEqual({
      __bytes__: Buffer.from(rawBytes).toString("base64")
    });

    const outMsg = streamed.find((m) => m.type === "output_update");
    const outAsset = (outMsg as { value?: { data?: unknown } } | undefined)?.value;
    expect(outAsset?.data).toBeInstanceOf(Uint8Array);
    expect(Array.from(outAsset?.data as Uint8Array)).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const finalImg = (res.outputs["image"]?.[0] as { data?: unknown } | undefined)?.data;
    expect(finalImg).toBeInstanceOf(Uint8Array);
    expect(Array.from(finalImg as Uint8Array)).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("ASTRA-F-TS-6: rejects malformed JSON, abnormal exit after completion, status=error, and missing terminal frame", async () => {
    // Pure parser checks for the three reproduced cases
    const malformedOnly = parseGraphRunnerOutput("{not valid json\n", "", 0, null);
    expect(malformedOnly.status).toBe("failed");
    expect(malformedOnly.error).toMatch(/Malformed JSON/i);

    const exitAfterCompleted = parseGraphRunnerOutput(
      '{"type":"job_update","status":"completed"}\n{truncated\n',
      "",
      1,
      null
    );
    expect(exitAfterCompleted.status).toBe("failed");
    expect(exitAfterCompleted.error).toMatch(/status 1/i);

    const errorStatus = parseGraphRunnerOutput(
      '{"type":"job_update","status":"error","error":"boom"}\n',
      "",
      0,
      null
    );
    expect(errorStatus.status).toBe("failed");
    expect(errorStatus.error).toBe("boom");

    // Conflicting terminal statuses never downgrade failure to completed
    const conflict = parseGraphRunnerOutput(
      [
        '{"type":"job_update","status":"failed","error":"first failure"}',
        '{"type":"job_update","status":"completed"}'
      ].join("\n"),
      "",
      0,
      null
    );
    expect(conflict.status).toBe("failed");
    expect(conflict.error).toBe("first failure");

    // Strict interactive execution: malformed JSON rejects with protocol_error
    const malformedStub = await createNodeStubRunner(`
      process.stdout.write("{broken json\\n");
      process.exit(0);
    `);
    await expect(
      runGraph({
        binary: malformedStub.runner,
        graph: { nodes: [], edges: [] },
        strictProtocol: true,
        noDaemon: true,
        env: { PATH: process.env.PATH }
      })
    ).rejects.toMatchObject({ code: "protocol_error" });

    // Strict interactive execution: exit 0 without terminal job_update rejects with protocol_error
    const noTerminalStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running" }) + "\\n");
      process.exit(0);
    `);
    await expect(
      runGraph({
        binary: noTerminalStub.runner,
        graph: { nodes: [], edges: [] },
        strictProtocol: true,
        noDaemon: true,
        env: { PATH: process.env.PATH }
      })
    ).rejects.toMatchObject({ code: "protocol_error" });

    // Valid completed job with no outputs still succeeds under strictProtocol
    const emptyOkStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
      process.exit(0);
    `);
    const okRes = await runGraph({
      binary: emptyOkStub.runner,
      graph: { nodes: [], edges: [] },
      strictProtocol: true,
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    expect(okRes.status).toBe("completed");
    expect(okRes.outputs).toEqual({});
  });

  it("ASTRA-F-TS-8: redacts env sidecar token, nested diagnostics in onMessage/result.messages, and secrets crossing stderr truncation", async () => {
    const envSidecarTok = "sidecar-env-secret-token-ABCDEF123456";
    const apiKey = "sk-boundary-secret-XYZ987654321";

    const stub = await createNodeStubRunner(`
      const sidecar = process.env.NODETOOL_SIDECAR_TOKEN ?? "";
      // Write a stderr line where the secret straddles a 64-byte tail boundary
      const prefix = "x".repeat(45);
      const suffix = "y".repeat(20);
      process.stderr.write(prefix + "${apiKey}" + suffix + " " + sidecar + "\\n");
      process.stdout.write(JSON.stringify({
        type: "node_update",
        node_id: "n1",
        status: "error",
        error: "err with " + sidecar,
        error_detail: {
          code: "provider_auth",
          nested: { detail: "bad key " + "${apiKey}" }
        }
      }) + "\\n");
      process.stdout.write(JSON.stringify({
        type: "output_update",
        node_id: "o1",
        output_name: "text",
        value: "legitimate-output-value"
      }) + "\\n");
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "failed",
        error: "failed " + sidecar,
        validation_issues: [
          { node_id: "n1", property: "api", message: "rejected " + "${apiKey}" }
        ],
        error_code: "validation_error"
      }) + "\\n");
      process.exit(1);
    `);

    const receivedMessages: GraphRunnerMessage[] = [];
    const stderrLines: string[] = [];
    const res = await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      sidecarToken: envSidecarTok,
      secrets: { API_KEY: apiKey },
      maxStderrBytes: 64,
      noDaemon: true,
      env: {
        PATH: process.env.PATH,
        NODETOOL_SIDECAR_TOKEN: envSidecarTok
      },
      onMessage: (m) => receivedMessages.push(m),
      onStderrLine: (l) => stderrLines.push(l)
    });

    expect(res.status).toBe("failed");
    expect(res.error).toContain("[REDACTED]");
    expect(res.error).not.toContain(envSidecarTok);
    expect(res.errorCode).toBe("validation_error");
    expect(res.validationIssues).toEqual([
      { node_id: "n1", property: "api", message: "rejected [REDACTED]" }
    ]);

    // Neither onMessage nor retained result.messages may contain any raw secret.
    const serializedOnMessage = JSON.stringify(receivedMessages);
    const serializedRetained = JSON.stringify(res.messages);
    for (const serialized of [serializedOnMessage, serializedRetained]) {
      expect(serialized).not.toContain(envSidecarTok);
      expect(serialized).not.toContain(apiKey);
      expect(serialized).toContain("legitimate-output-value");
      expect(serialized).toContain("[REDACTED]");
    }

    // Even with 64-byte tail truncation, no partial fragment of apiKey or envSidecarTok may survive.
    expect(res.stderr).not.toContain("sk-boundary-secret");
    expect(res.stderr).not.toContain("XYZ987654321");
    expect(res.stderr).not.toContain("sidecar-env-secret");
    expect(res.stderr).toContain("[REDACTED]");
    expect(stderrLines.join("\n")).not.toContain(apiKey);
    expect(stderrLines.join("\n")).not.toContain(envSidecarTok);
  });

  it("ASTRA-F-TS-9: rejects startGraphRun on asynchronous spawn ENOENT instead of returning an undefined-PID handle", async () => {
    const dir = await makeTempDir("native-runtime-enoent-");
    const guest = join(dir, "guest.js");
    await writeFile(guest, "// stub\n", "utf8");
    const missingBinary = join(dir, "does-not-exist-runner");

    await expect(
      startGraphRun({
        binary: missingBinary,
        guestBundle: guest,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: { PATH: process.env.PATH }
      })
    ).rejects.toMatchObject({ code: "binary_not_found" });
  });

  it("ASTRA-F-TS-12 & ASTRA-F-TS-15: rejects oversized control payloads, enforces stdout line and probe limits, and supports pause/resume", async () => {
    // Oversized control payload (> 4 MiB) is rejected before writing
    const controlStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "running" }) + "\\n");
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
        process.exit(0);
      }, 150);
    `);
    const handle = await startGraphRun({
      binary: controlStub.runner,
      graph: { nodes: [], edges: [] },
      controlStdin: true,
      noDaemon: true,
      env: { PATH: process.env.PATH }
    });
    const oversized = "a".repeat(4 * 1024 * 1024 + 1024);
    expect(handle.updateNodeProperties("n1", { huge: oversized })).toBe(false);
    handle.pauseOutput();
    handle.resumeOutput();
    const controlRes = await handle.result;
    expect(controlRes.status).toBe("completed");

    // Oversized stdout line fails deterministically with protocol_error
    const hugeLineStub = await createNodeStubRunner(`
      process.stdout.write('{"type":"output_update","value":"' + "z".repeat(4096) + '"}\\n');
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);
    await expect(
      runGraph({
        binary: hugeLineStub.runner,
        graph: { nodes: [], edges: [] },
        maxStdoutLineBytes: 512,
        noDaemon: true,
        env: { PATH: process.env.PATH }
      })
    ).rejects.toMatchObject({ code: "protocol_error" });

    // Oversized check-only probe stdout fails deterministically with protocol_error
    const hugeProbeStub = await createNodeStubRunner(`
      process.stdout.write(" ".repeat(4096) + JSON.stringify({ can_run: true, reason: "" }) + "\\n");
    `);
    await expect(
      checkCanRunGraph({
        binary: hugeProbeStub.runner,
        graph: { nodes: [], edges: [] },
        maxStdoutBytes: 512,
        noDaemon: true,
        env: { PATH: process.env.PATH }
      })
    ).rejects.toMatchObject({ code: "protocol_error" });
  });

  it("OP-ARCH-16: clamps oversized finite timeoutMs to 2^31-1 ms and preserves disabled timeouts", async () => {
    const stub = await createNodeStubRunner(`
      const cmd = process.argv[2];
      setTimeout(() => {
        if (cmd === "compile") {
          const fs = require("node:fs");
          const outIdx = process.argv.indexOf("--out");
          fs.writeFileSync(process.argv[outIdx + 1], "BC");
          process.exit(0);
        }
        process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
        process.exit(0);
      }, 25);
    `);
    const outDir = await makeTempDir("native-runtime-timeout-clamp-");
    const outFile = join(outDir, "guest.bin");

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
      // 1. Oversized finite timeout in runGraph is clamped to 2^31 - 1 and does not overflow to 1 ms
      const runRes = await runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        timeoutMs: 3_000_000_000
      });
      expect(runRes.status).toBe("completed");
      expect(observedDelays).toContain(2_147_483_647);
      expect(Math.max(...observedDelays)).toBeLessThanOrEqual(2_147_483_647);

      // 2. Oversized finite timeout in runSimpleCommand (compileGuestBundle) is clamped to 2^31 - 1
      observedDelays.length = 0;
      const compileRes = await compileGuestBundle({
        binary: stub.runner,
        outPath: outFile,
        timeoutMs: 3_000_000_000
      });
      expect(compileRes.outPath).toBe(outFile);
      expect(observedDelays).toContain(2_147_483_647);
      expect(Math.max(...observedDelays)).toBeLessThanOrEqual(2_147_483_647);

      // 3. Explicit disabled/zero/Infinity timeouts schedule no execution timeout timer
      for (const disabledTimeout of [0, -5, Number.POSITIVE_INFINITY]) {
        observedDelays.length = 0;
        const disabledRun = await runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          noDaemon: true,
          timeoutMs: disabledTimeout,
          pipeCloseGraceMs: 2_345
        });
        expect(disabledRun.status).toBe("completed");
        expect(observedDelays.filter((ms) => ms !== 2_345)).toEqual([]);

        observedDelays.length = 0;
        await compileGuestBundle({
          binary: stub.runner,
          outPath: outFile,
          timeoutMs: disabledTimeout,
          pipeCloseGraceMs: 2_345
        });
        expect(observedDelays.filter((ms) => ms !== 2_345)).toEqual([]);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("OP-ARCH-12: settles within pipeCloseGraceMs when a grandchild holds stdout/stderr open after parent exits", async () => {
    const pidDir = await makeTempDir("native-runtime-pipe-cap-");
    const runGrandchildPidFile = join(pidDir, "run-grandchild.pid");
    const benchGrandchildPidFile = join(pidDir, "bench-grandchild.pid");
    const leakMs = 3_000;
    const stub = await createNodeStubRunner(`
      const { spawn } = require("node:child_process");
      const fs = require("node:fs");
      const pidFile = process.env.TEST_GRANDCHILD_PID_FILE;
      const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, ${leakMs})"], {
        stdio: ["ignore", 1, 2],
        detached: true
      });
      if (pidFile) {
        fs.writeFileSync(pidFile, String(sleeper.pid), "utf8");
      }
      sleeper.unref();
      if (process.argv.includes("--bench-load")) {
        process.stderr.write("bench-diag\\n");
        process.stdout.write(JSON.stringify({ resident_bytes: 1000, peak_resident_bytes: 2000 }) + "\\n");
      } else {
        process.stderr.write("run-diag\\n");
        process.stdout.write(JSON.stringify({
          type: "job_update",
          status: "completed",
          result: { outputs: { out: ["from-parent"] } }
        }) + "\\n");
      }
      process.exit(0);
    `);

    const grandchildPids: number[] = [];
    try {
      // 1. startGraphRun / runGraph settles within pipeCloseGraceMs with full outputs
      const runStart = Date.now();
      const runResult = await runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        pipeCloseGraceMs: 150,
        env: { ...process.env, TEST_GRANDCHILD_PID_FILE: runGrandchildPidFile },
        allowEnvKeys: ["TEST_GRANDCHILD_PID_FILE"]
      });
      const runElapsed = Date.now() - runStart;
      grandchildPids.push(Number((await readFile(runGrandchildPidFile, "utf8")).trim()));
      expect(runResult.status).toBe("completed");
      expect(runResult.exitCode).toBe(0);
      expect(runResult.outputs).toEqual({ out: ["from-parent"] });
      expect(runResult.stderr).toContain("run-diag");
      expect(runElapsed).toBeLessThan(1_500);

      // 2. runSimpleCommand (benchGraphRunnerLoad) settles within pipeCloseGraceMs with parsed JSON
      const benchStart = Date.now();
      const benchResult = await benchGraphRunnerLoad({
        binary: stub.runner,
        pipeCloseGraceMs: 150,
        env: { ...process.env, TEST_GRANDCHILD_PID_FILE: benchGrandchildPidFile },
        allowEnvKeys: ["TEST_GRANDCHILD_PID_FILE"]
      });
      const benchElapsed = Date.now() - benchStart;
      grandchildPids.push(Number((await readFile(benchGrandchildPidFile, "utf8")).trim()));
      expect(benchResult.residentBytes).toBe(1000);
      expect(benchResult.peakResidentBytes).toBe(2000);
      expect(benchResult.stderr).toContain("bench-diag");
      expect(benchElapsed).toBeLessThan(1_500);

      // 3. Reject invalid pipeCloseGraceMs
      await expect(
        runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          noDaemon: true,
          pipeCloseGraceMs: -1
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
      await expect(
        benchGraphRunnerLoad({
          binary: stub.runner,
          pipeCloseGraceMs: Number.NaN
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
    } finally {
      for (const pid of grandchildPids) {
        if (Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Ignore if already exited.
          }
        }
      }
    }
  });

  it("OP-ARCH-16: bounds stdout and stderr in runSimpleCommand with UTF-8-safe byte caps", async () => {
    const outDir = await makeTempDir("native-runtime-simple-cap-");
    const outFile = join(outDir, "guest.bin");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      const cmd = process.argv[2];
      const outRepeat = Number(process.env.TEST_OUT_REPEAT ?? "1200");
      const errRepeat = Number(process.env.TEST_ERR_REPEAT ?? "1200");
      const finish = (code) => {
        process.exitCode = code;
      };
      if (cmd === "compile") {
        const outIdx = process.argv.indexOf("--out");
        fs.writeFileSync(process.argv[outIdx + 1], "BC");
        process.stderr.end("HEAD-ERR-" + "é".repeat(errRepeat) + "-TAIL-ERR", () => finish(0));
      } else if (process.env.TEST_SINGLE_BIG_JSON === "1") {
        const payload = JSON.stringify({
          pad: "😀".repeat(outRepeat),
          resident_bytes: 42,
          peak_resident_bytes: 84
        }) + "\\n";
        process.stdout.end(payload, () => finish(0));
      } else {
        const outPayload =
          "HEAD-OUT-" +
          "😀".repeat(outRepeat) +
          "\\n" +
          JSON.stringify({ resident_bytes: 42, peak_resident_bytes: 84 }) +
          "\\n";
        const errPayload = "HEAD-BENCH-" + "😀".repeat(errRepeat) + "-TAIL-BENCH";
        process.stdout.end(outPayload, () => {
          process.stderr.end(errPayload, () => finish(0));
        });
      }
    `);

    // 1. Small custom byte caps preserve valid UTF-8 tails without replacement characters
    const compiled = await compileGuestBundle({
      binary: stub.runner,
      outPath: outFile,
      maxStderrBytes: 47
    });
    expect(Buffer.byteLength(compiled.stderr, "utf8")).toBeLessThanOrEqual(47);
    expect(compiled.stderr.endsWith("-TAIL-ERR")).toBe(true);
    expect(compiled.stderr).not.toContain("HEAD-ERR-");
    expect(compiled.stderr).not.toContain("\uFFFD");

    // 93 bytes keeps the 47-byte JSON tail plus a mid-emoji cut in the preceding line
    const benched = await benchGraphRunnerLoad({
      binary: stub.runner,
      maxStdoutBytes: 93,
      maxStderrBytes: 63
    });
    expect(benched.residentBytes).toBe(42);
    expect(benched.peakResidentBytes).toBe(84);
    expect(Buffer.byteLength(benched.stderr, "utf8")).toBeLessThanOrEqual(63);
    expect(benched.stderr.endsWith("-TAIL-BENCH")).toBe(true);
    expect(benched.stderr).not.toContain("HEAD-BENCH-");
    expect(benched.stderr).not.toContain("\uFFFD");

    // Verify stdout is genuinely truncated when a single JSON line exceeds maxStdoutBytes
    await expect(
      benchGraphRunnerLoad({
        binary: stub.runner,
        maxStdoutBytes: 64,
        env: { ...process.env, TEST_SINGLE_BIG_JSON: "1", TEST_OUT_REPEAT: "100" },
        allowEnvKeys: ["TEST_SINGLE_BIG_JSON", "TEST_OUT_REPEAT"]
      })
    ).rejects.toMatchObject({ code: "protocol_error" });

    // 2. Default byte caps bound large (> 256 KiB stdout / > 64 KiB stderr) multi-byte output cleanly
    const defaultBenched = await benchGraphRunnerLoad({
      binary: stub.runner,
      env: {
        ...process.env,
        TEST_OUT_REPEAT: String(80_000),
        TEST_ERR_REPEAT: String(25_000)
      },
      allowEnvKeys: ["TEST_OUT_REPEAT", "TEST_ERR_REPEAT"]
    });
    expect(defaultBenched.residentBytes).toBe(42);
    expect(defaultBenched.peakResidentBytes).toBe(84);
    expect(Buffer.byteLength(defaultBenched.stderr, "utf8")).toBeLessThanOrEqual(64 * 1024);
    expect(defaultBenched.stderr.endsWith("-TAIL-BENCH")).toBe(true);
    expect(defaultBenched.stderr).not.toContain("HEAD-BENCH-");
    expect(defaultBenched.stderr).not.toContain("\uFFFD");

    // 3. Invalid byte caps reject with invalid_options
    await expect(
      compileGuestBundle({ binary: stub.runner, outPath: outFile, maxStderrBytes: -1 })
    ).rejects.toMatchObject({ code: "invalid_options" });
    await expect(
      benchGraphRunnerLoad({ binary: stub.runner, maxStdoutBytes: 1.5 })
    ).rejects.toMatchObject({ code: "invalid_options" });
  });

  it("F11/SOL-8: explicitly removes staged secrets before recursive cleanup and surfaces exhausted cleanup errors while preserving primary failures", async () => {
    const secretValue = "sk-super-secret-value-do-not-leak";
    const createdTempDirs: string[] = [];
    const okStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "completed",
        result: { outputs: { out: ["done"] } }
      }) + "\\n");
    `);
    const jobFailStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "failed",
        error: "division by zero"
      }) + "\\n");
      process.exit(1);
    `);
    const usageFailStub = await createNodeStubRunner(`
      process.stderr.write("error: invalid flag\\n");
      process.exit(2);
    `);

    try {
      // 1. Succeeding job + persistent EBUSY lock on cleanup:
      //    - attempts explicit removal of staged secrets.json BEFORE recursive tempDir removal
      //    - rejects with redacted cleanup_failed instead of returning success with secrets on disk
      const okRemovedTargets: string[] = [];
      let okErr: unknown = null;
      try {
        await runGraph({
          binary: okStub.runner,
          graph: { nodes: [], edges: [] },
          secrets: { API_KEY: secretValue },
          noDaemon: true,
          cleanupOptions: {
            maxAttempts: 2,
            baseDelayMs: 1,
            remove: async (target) => {
              okRemovedTargets.push(target);
              if (!target.endsWith("secrets.json")) {
                createdTempDirs.push(target);
              }
              const err = new Error(`locked ${target}`) as NodeJS.ErrnoException;
              err.code = "EBUSY";
              throw err;
            }
          }
        });
      } catch (err) {
        okErr = err;
      }

      expect(okErr).toBeInstanceOf(GraphRunnerError);
      const cleanupErr = okErr as GraphRunnerError;
      expect(cleanupErr.code).toBe("cleanup_failed");
      expect(cleanupErr.message).toMatch(/staged secrets/i);
      expect(cleanupErr.message).toContain("EBUSY");
      expect(cleanupErr.message).not.toContain(secretValue);
      expect(okRemovedTargets.length).toBe(4);
      expect(okRemovedTargets[0]?.endsWith("secrets.json")).toBe(true);
      expect(okRemovedTargets[1]?.endsWith("secrets.json")).toBe(true);
      expect(okRemovedTargets[2]).toBe(dirname(okRemovedTargets[0]!));
      expect(okRemovedTargets[3]).toBe(dirname(okRemovedTargets[0]!));
      expect(cleanupErr.message).not.toContain(okRemovedTargets[0]!);
      expect(cleanupErr.message).not.toContain(okRemovedTargets[2]!);

      // 2. Workflow exit-1 failure + persistent EPERM lock:
      //    preserves primary job failure while surfacing redacted cleanup failure
      const failRemovedTargets: string[] = [];
      const failedRes = await runGraph({
        binary: jobFailStub.runner,
        graph: { nodes: [], edges: [] },
        secrets: { API_KEY: secretValue },
        noDaemon: true,
        cleanupOptions: {
          maxAttempts: 2,
          baseDelayMs: 1,
          remove: async (target) => {
            failRemovedTargets.push(target);
            if (!target.endsWith("secrets.json")) {
              createdTempDirs.push(target);
            }
            const err = new Error(`denied ${target}`) as NodeJS.ErrnoException;
            err.code = "EPERM";
            throw err;
          }
        }
      });

      expect(failedRes.status).toBe("failed");
      expect(failedRes.error).toContain("division by zero");
      expect(failedRes.error).toMatch(/staged secrets/i);
      expect(failedRes.error).toContain("EPERM");
      expect(failedRes.error).not.toContain(secretValue);
      expect(failedRes.error).not.toContain(failRemovedTargets[0]!);
      expect(failedRes.cleanupError).toBeInstanceOf(GraphRunnerError);
      expect(failedRes.cleanupError?.code).toBe("cleanup_failed");
      expect(failRemovedTargets[0]?.endsWith("secrets.json")).toBe(true);

      // 3. Thrown primary GraphRunnerError (usage_error exit 2) + persistent EPERM lock:
      //    preserves primary error code/message and attaches redacted cleanupError
      const usageRemovedTargets: string[] = [];
      let usageErr: unknown = null;
      try {
        await runGraph({
          binary: usageFailStub.runner,
          graph: { nodes: [], edges: [] },
          secrets: { API_KEY: secretValue },
          noDaemon: true,
          cleanupOptions: {
            maxAttempts: 2,
            baseDelayMs: 1,
            remove: async (target) => {
              usageRemovedTargets.push(target);
              if (!target.endsWith("secrets.json")) {
                createdTempDirs.push(target);
              }
              const err = new Error(`denied ${target}`) as NodeJS.ErrnoException;
              err.code = "EPERM";
              throw err;
            }
          }
        });
      } catch (err) {
        usageErr = err;
      }

      expect(usageErr).toBeInstanceOf(GraphRunnerError);
      const typedUsageErr = usageErr as GraphRunnerError;
      expect(typedUsageErr.code).toBe("usage_error");
      expect(typedUsageErr.exitCode).toBe(2);
      expect(typedUsageErr.message).toContain("invalid flag");
      expect(typedUsageErr.message).toMatch(/staged secrets/i);
      expect(typedUsageErr.message).not.toContain(secretValue);
      expect(typedUsageErr.message).not.toContain(usageRemovedTargets[0]!);
      expect(typedUsageErr.cleanupError).toBeInstanceOf(GraphRunnerError);
      expect(typedUsageErr.cleanupError?.code).toBe("cleanup_failed");
      expect(usageRemovedTargets[0]?.endsWith("secrets.json")).toBe(true);
    } finally {
      await Promise.all(
        [...new Set(createdTempDirs)].map((dir) => rm(dir, { recursive: true, force: true }))
      );
    }
  });

  it("ASTRA2-11: cleanup_failed and attached cleanupError never retain raw filesystem causes or leak staging paths/secrets.json anywhere in the error tree", async () => {
    const collectErrorTreeStrings = (root: unknown): string[] => {
      const seen = new Set<unknown>();
      const out: string[] = [];
      const visit = (value: unknown): void => {
        if (typeof value === "string") {
          out.push(value);
          return;
        }
        if (value === null || value === undefined || typeof value !== "object") {
          return;
        }
        if (seen.has(value)) {
          return;
        }
        seen.add(value);
        if (Array.isArray(value)) {
          for (const item of value) {
            visit(item);
          }
          return;
        }
        for (const key of Object.getOwnPropertyNames(value)) {
          out.push(key);
          visit((value as Record<string, unknown>)[key]);
        }
        for (const val of Object.values(value)) {
          visit(val);
        }
        for (const sym of Object.getOwnPropertySymbols(value)) {
          visit((value as Record<symbol, unknown>)[sym]);
        }
      };
      visit(root);
      try {
        out.push(
          JSON.stringify(root, (_key, val: unknown) => {
            if (val instanceof Error) {
              const snapshot: Record<string, unknown> = {
                name: val.name,
                message: val.message,
                stack: val.stack
              };
              for (const prop of Object.getOwnPropertyNames(val)) {
                snapshot[prop] = (val as unknown as Record<string, unknown>)[prop];
              }
              return snapshot;
            }
            return val;
          })
        );
      } catch {
        // Ignore non-serializable cyclic graphs; recursive walk already captured all strings.
      }
      return out;
    };

    const assertRedactedCleanupTree = (
      error: GraphRunnerError,
      stagingDir: string,
      secretValue: string,
      rawOsMessage: string
    ): void => {
      expect(error.cause).toBeUndefined();
      expect("cause" in error).toBe(false);
      const strings = collectErrorTreeStrings(error);
      const stagingName = stagingDir.split(/[\\/]/).filter(Boolean).at(-1)!;
      for (const forbidden of [
        stagingDir,
        stagingName,
        "secrets.json",
        secretValue,
        rawOsMessage
      ]) {
        for (const text of strings) {
          expect(text).not.toContain(forbidden);
        }
      }
    };

    const secretValue = "sk-astra2-11-canary-secret";
    const createdTempDirs: string[] = [];
    const okStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "completed",
        result: { outputs: { ok: [true] } }
      }) + "\\n");
    `);
    const jobFailStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "failed",
        error: "node failed"
      }) + "\\n");
      process.exit(1);
    `);
    const usageFailStub = await createNodeStubRunner(`
      process.stderr.write("error: bad flag\\n");
      process.exit(2);
    `);

    try {
      // 1. Direct GraphRunnerError("cleanup_failed") on succeeding job exposes only sanitized { code, attempts, failedTargets }
      let stagingDir1 = "";
      const rawMsg1 = "RAW_FS_ERR_CANARY_1";
      let err1: unknown = null;
      try {
        await runGraph({
          binary: okStub.runner,
          graph: { nodes: [], edges: [] },
          secrets: { API_KEY: secretValue },
          noDaemon: true,
          cleanupOptions: {
            maxAttempts: 2,
            baseDelayMs: 1,
            remove: async (target) => {
              if (!target.endsWith("secrets.json")) {
                stagingDir1 = target;
                createdTempDirs.push(target);
              }
              const err = new Error(`${rawMsg1}: EBUSY unlink ${target}`) as NodeJS.ErrnoException;
              err.code = "EBUSY";
              throw err;
            }
          }
        });
      } catch (caught) {
        err1 = caught;
      }
      expect(err1).toBeInstanceOf(GraphRunnerError);
      const cleanupErr1 = err1 as GraphRunnerError;
      expect(cleanupErr1.code).toBe("cleanup_failed");
      expect(cleanupErr1.cleanupDetails).toEqual({
        code: "EBUSY",
        attempts: 2,
        failedTargets: ["priority_file", "staging_dir"]
      });
      assertRedactedCleanupTree(cleanupErr1, stagingDir1, secretValue, rawMsg1);

      // 2. Failed job result.cleanupError exposes sanitized cleanupDetails and no raw cause
      let stagingDir2 = "";
      const rawMsg2 = "RAW_FS_ERR_CANARY_2";
      const failedRes = await runGraph({
        binary: jobFailStub.runner,
        graph: { nodes: [], edges: [] },
        secrets: { API_KEY: secretValue },
        noDaemon: true,
        cleanupOptions: {
          maxAttempts: 2,
          baseDelayMs: 1,
          removeFile: async (target) => {
            await rm(target, { force: true });
          },
          remove: async (target) => {
            stagingDir2 = target;
            createdTempDirs.push(target);
            const err = new Error(`${rawMsg2}: EPERM rmdir ${target}/secrets.json`) as NodeJS.ErrnoException;
            err.code = "EPERM";
            throw err;
          }
        }
      });
      expect(failedRes.cleanupError).toBeInstanceOf(GraphRunnerError);
      expect(failedRes.cleanupError?.cleanupDetails).toEqual({
        code: "EPERM",
        attempts: 2,
        failedTargets: ["staging_dir"]
      });
      assertRedactedCleanupTree(failedRes.cleanupError!, stagingDir2, secretValue, rawMsg2);

      // 3. Thrown primary GraphRunnerError + attached cleanupError redacts raw filesystem errors and unsanitized errno codes
      let stagingDir3 = "";
      const rawMsg3 = "RAW_FS_ERR_CANARY_3";
      let err3: unknown = null;
      try {
        await runGraph({
          binary: usageFailStub.runner,
          graph: { nodes: [], edges: [] },
          secrets: { API_KEY: secretValue },
          noDaemon: true,
          cleanupOptions: {
            maxAttempts: 1,
            baseDelayMs: 1,
            remove: async (target) => {
              if (!target.endsWith("secrets.json")) {
                stagingDir3 = target;
                createdTempDirs.push(target);
              }
              const err = new Error(`${rawMsg3}: locked ${target}`) as NodeJS.ErrnoException;
              // Deliberately inject a path into err.code to verify errno sanitization
              err.code = `${target}/secrets.json`;
              throw err;
            }
          }
        });
      } catch (caught) {
        err3 = caught;
      }
      expect(err3).toBeInstanceOf(GraphRunnerError);
      const primaryErr3 = err3 as GraphRunnerError;
      expect(primaryErr3.code).toBe("usage_error");
      expect(primaryErr3.cleanupError).toBeInstanceOf(GraphRunnerError);
      expect(primaryErr3.cleanupError?.cleanupDetails).toEqual({
        code: undefined,
        attempts: 1,
        failedTargets: ["priority_file", "staging_dir"]
      });
      assertRedactedCleanupTree(primaryErr3.cleanupError!, stagingDir3, secretValue, rawMsg3);
      for (const text of collectErrorTreeStrings(primaryErr3)) {
        expect(text).not.toContain(stagingDir3);
        expect(text).not.toContain("secrets.json");
        expect(text).not.toContain(rawMsg3);
        expect(text).not.toContain(secretValue);
      }

      // 4. Direct construction of GraphRunnerError("cleanup_failed") strips any supplied raw cause
      const rawFsErr = Object.assign(new Error("EPERM: unlink /tmp/nodetool-graph-runner-xyz/secrets.json"), {
        code: "EPERM",
        path: "/tmp/nodetool-graph-runner-xyz/secrets.json"
      });
      const directCleanupErr = new GraphRunnerError(
        "cleanup_failed",
        "Failed to remove temporary staging directory after 1 attempt(s) (EPERM)",
        {
          cause: rawFsErr,
          cleanupDetails: {
            code: "EPERM",
            attempts: 1,
            failedTargets: ["staging_dir"]
          }
        }
      );
      assertRedactedCleanupTree(
        directCleanupErr,
        "/tmp/nodetool-graph-runner-xyz",
        secretValue,
        rawFsErr.message
      );
    } finally {
      await Promise.all(
        [...new Set(createdTempDirs)].map((dir) => rm(dir, { recursive: true, force: true }))
      );
    }
  });

  it("F14/SOL-11: bounds single stdout NDJSON lines with maxLineBytes, terminates on unterminated overflow, and allows valid multi-chunk records", async () => {
    const pidDir = await makeTempDir("native-runtime-line-cap-");
    const overflowPidFile = join(pidDir, "overflow.pid");
    const overflowStub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(overflowPidFile)}, String(process.pid), "utf8");
      const chunk = "a".repeat(128);
      process.stdout.write('{"type":"output_update","value":"');
      const timer = setInterval(() => {
        if (!process.stdout.destroyed) {
          process.stdout.write(chunk);
        }
      }, 5);
      process.on("SIGTERM", () => {
        clearInterval(timer);
        process.exit(0);
      });
    `);

    await expect(
      runGraph({
        binary: overflowStub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        retainMessages: false,
        maxLineBytes: 512,
        killGraceMs: 250,
        timeoutMs: 5_000
      })
    ).rejects.toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("maxLineBytes (512 bytes)")
    });

    const overflowPid = Number((await readFile(overflowPidFile, "utf8")).trim());
    expect(() => process.kill(overflowPid, 0)).toThrow(/ESRCH/);

    // Valid multi-chunk record under maxLineBytes (including split multi-byte UTF-8) succeeds
    const validMultiChunkStub = await createNodeStubRunner(`
      const record = Buffer.from(
        JSON.stringify({
          type: "job_update",
          status: "completed",
          result: { outputs: { text: ["hello-" + "😀".repeat(20) + "-world"] } }
        }) + "\\n",
        "utf8"
      );
      let offset = 0;
      const sendNext = () => {
        if (offset >= record.length) {
          return;
        }
        // Slice at 17-byte increments to intentionally split 4-byte UTF-8 emojis across chunks.
        const next = Math.min(offset + 17, record.length);
        process.stdout.write(record.subarray(offset, next));
        offset = next;
        setTimeout(sendNext, 2);
      };
      sendNext();
    `);

    const seen: GraphRunnerMessage[] = [];
    const validRes = await runGraph({
      binary: validMultiChunkStub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      retainMessages: false,
      maxLineBytes: 512,
      onMessage: (msg) => seen.push(msg)
    });
    expect(validRes.status).toBe("completed");
    expect(validRes.messages).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(validRes.outputs).toEqual({ text: ["hello-" + "😀".repeat(20) + "-world"] });

    // Invalid maxLineBytes values reject fast
    await expect(
      runGraph({
        binary: validMultiChunkStub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        maxLineBytes: 0
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
    await expect(
      runGraph({
        binary: validMultiChunkStub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        maxLineBytes: -10
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
  });

  it("F3/F4/ASTRA-1/SOL-9: fails closed before spawn on custom runner without adjacent guest, missing guest.assets, and succeeds only with explicit validated NODETOOL_GUEST_BUNDLE", async () => {
    const workDir = await makeTempDir("native-runtime-f4-unit-");
    const spawnMarker = join(workDir, "spawned.marker");
    const customDir = join(workDir, "custom");
    await mkdir(customDir, { recursive: true });
    const customRunner = join(customDir, "nodetool-graph-runner");
    await writeFile(
      customRunner,
      `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(spawnMarker)}, JSON.stringify({ argv: process.argv.slice(2) }));
process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
`,
      { encoding: "utf8", mode: 0o755 }
    );
    await chmod(customRunner, 0o755);

    // Unrelated installed npm guest with its guest.assets/
    const npmHostDir = join(workDir, "npm-host");
    await mkdir(join(npmHostDir, "modules", "guest.assets"), { recursive: true });
    await writeFile(
      join(npmHostDir, "package.json"),
      JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "0.8.21" }),
      "utf8"
    );
    await writeFile(join(npmHostDir, "modules", "guest.js"), "// unrelated npm guest\n", "utf8");

    // 1. Custom runner without adjacent guest + unrelated npm guest -> fails closed before spawning
    await expect(
      runGraph({
        binary: customRunner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: { PATH: process.env.PATH },
        locatorOptions: {
          packageRoot: npmHostDir,
          resolvePackageDir: () => null
        }
      })
    ).rejects.toMatchObject({ code: "guest_bundle_not_found" });
    expect(existsSync(spawnMarker)).toBe(false);

    // 2. Custom runner + adjacent guest.js MISSING guest.assets/ -> fails closed before spawning
    const adjacentGuest = join(customDir, "guest.js");
    await writeFile(adjacentGuest, "// adjacent guest without assets\n", "utf8");
    await expect(
      runGraph({
        binary: customRunner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: { PATH: process.env.PATH },
        locatorOptions: {
          packageRoot: npmHostDir,
          resolvePackageDir: () => null
        }
      })
    ).rejects.toMatchObject({
      code: "guest_bundle_not_found",
      message: expect.stringContaining("guest.assets")
    });
    expect(existsSync(spawnMarker)).toBe(false);

    // 3. Remove adjacent guest; supply explicit validated NODETOOL_GUEST_BUNDLE with its .assets/ -> succeeds
    await rm(adjacentGuest, { force: true });
    const overrideDir = join(workDir, "override");
    await mkdir(join(overrideDir, "custom-bundle.assets"), { recursive: true });
    const overrideGuest = join(overrideDir, "custom-bundle.js");
    await writeFile(overrideGuest, "// explicit validated override\n", "utf8");

    const okResult = await runGraph({
      binary: customRunner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH, NODETOOL_GUEST_BUNDLE: overrideGuest },
      locatorOptions: {
        packageRoot: npmHostDir,
        resolvePackageDir: () => null
      }
    });
    expect(okResult.status).toBe("completed");
    expect(okResult.guestBundle).toBe(overrideGuest);
    expect(existsSync(spawnMarker)).toBe(true);
  });

  it("F3/ASTRA-2/SOL-3: rejects relative and bare env overrides with a CWD decoy executable before spawning", async () => {
    const decoyDir = await makeTempDir("native-runtime-cwd-decoy-");
    const decoyMarker = join(decoyDir, "decoy-ran.txt");
    const decoyRunner = join(decoyDir, "nodetool-graph-runner");
    const decoyGuest = join(decoyDir, "guest.js");
    await writeFile(
      decoyRunner,
      `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(decoyMarker)}, "RAN");
process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
`,
      { encoding: "utf8", mode: 0o755 }
    );
    await chmod(decoyRunner, 0o755);
    await writeFile(decoyGuest, "// decoy\n", "utf8");
    await mkdir(join(decoyDir, "guest.assets"), { recursive: true });

    const origCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      for (const env of [
        { PATH: `${decoyDir}:${process.env.PATH ?? ""}`, NODETOOL_GRAPH_RUNNER_PATH: "./nodetool-graph-runner" },
        { PATH: `${decoyDir}:${process.env.PATH ?? ""}`, NODETOOL_GRAPH_RUNNER_PATH: "nodetool-graph-runner" },
        { PATH: `${decoyDir}:${process.env.PATH ?? ""}`, NODETOOL_GRAPH_RUNNER: "./nodetool-graph-runner" },
        { PATH: `${decoyDir}:${process.env.PATH ?? ""}`, NODETOOL_GRAPH_RUNNER: "nodetool-graph-runner" }
      ]) {
        await expect(
          runGraph({
            graph: { nodes: [], edges: [] },
            noDaemon: true,
            env
          })
        ).rejects.toMatchObject({ code: "binary_not_found" });
      }

      // Relative / bare NODETOOL_GUEST_BUNDLE with valid runner is rejected before spawning
      for (const badGuest of ["./guest.js", "guest.js"]) {
        await expect(
          runGraph({
            binary: decoyRunner,
            graph: { nodes: [], edges: [] },
            noDaemon: true,
            env: { PATH: process.env.PATH, NODETOOL_GUEST_BUNDLE: badGuest }
          })
        ).rejects.toMatchObject({ code: "guest_bundle_not_found" });
      }

      expect(existsSync(decoyMarker)).toBe(false);
    } finally {
      process.chdir(origCwd);
    }
  });

  it("F6/SOL-5: rejects relative, non-executable, missing, and Electron-without-run-as-node NODETOOL_NODE before spawning", async () => {
    const workDir = await makeTempDir("native-runtime-bad-node-");
    const spawnMarker = join(workDir, "runner-spawned.txt");
    const decoyNodeMarker = join(workDir, "decoy-node-ran.txt");
    const stub = await createNodeStubRunner(`
      require("node:fs").writeFileSync(${JSON.stringify(spawnMarker)}, JSON.stringify({
        node: process.env.NODETOOL_NODE ?? null,
        runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const decoyNode = join(workDir, "node");
    await writeFile(
      decoyNode,
      `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(decoyNodeMarker)}, "RAN");\n`,
      { encoding: "utf8", mode: 0o755 }
    );
    await chmod(decoyNode, 0o755);

    const nonExecNode = join(workDir, "non-exec-node");
    await writeFile(nonExecNode, "#!/bin/sh\nexit 0\n", { encoding: "utf8", mode: 0o644 });
    await chmod(nonExecNode, 0o644);

    const electronBin = join(workDir, "Electron");
    await writeFile(electronBin, "#!/bin/sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });
    await chmod(electronBin, 0o755);

    const origCwd = process.cwd();
    const prevNodeEnv = process.env.NODETOOL_NODE;
    process.chdir(workDir);
    try {
      // 1. Explicit options.env relative, bare, missing, non-executable, and Electron without ELECTRON_RUN_AS_NODE=1
      for (const badNode of [
        "./node",
        "node",
        join(workDir, "missing-node"),
        nonExecNode,
        electronBin
      ]) {
        await expect(
          runGraph({
            binary: stub.runner,
            graph: { nodes: [], edges: [] },
            noDaemon: true,
            env: { PATH: `${workDir}:${process.env.PATH ?? ""}`, NODETOOL_NODE: badNode }
          })
        ).rejects.toMatchObject({ code: "invalid_options" });
      }

      // 2. Inherited process.env.NODETOOL_NODE relative override is also rejected before spawning
      process.env.NODETOOL_NODE = "./node";
      await expect(
        runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          noDaemon: true
        })
      ).rejects.toMatchObject({ code: "invalid_options" });

      expect(existsSync(spawnMarker)).toBe(false);
      expect(existsSync(decoyNodeMarker)).toBe(false);

      // 3. Electron executable WITH ELECTRON_RUN_AS_NODE=1 succeeds and preserves ELECTRON_RUN_AS_NODE=1
      delete process.env.NODETOOL_NODE;
      const ok = await runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        env: {
          PATH: process.env.PATH,
          NODETOOL_NODE: electronBin,
          ELECTRON_RUN_AS_NODE: "1"
        }
      });
      expect(ok.status).toBe("completed");
      expect(JSON.parse(await readFile(spawnMarker, "utf8"))).toEqual({
        node: electronBin,
        runAsNode: "1"
      });
    } finally {
      process.chdir(origCwd);
      if (prevNodeEnv === undefined) {
        delete process.env.NODETOOL_NODE;
      } else {
        process.env.NODETOOL_NODE = prevNodeEnv;
      }
    }
  });

  it("PR3: applies parent env allowlist across runGraph, compileGuestBundle, and benchGraphRunnerLoad", async () => {
    const captureDir = await makeTempDir("native-runtime-env-allowlist-");
    const captureFile = join(captureDir, "captured-env.json");
    const outFile = join(captureDir, "guest.bin");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify(process.env));
      const cmd = process.argv[2];
      if (cmd === "compile") {
        const outIdx = process.argv.indexOf("--out");
        fs.writeFileSync(process.argv[outIdx + 1], "BC");
        process.exit(0);
      }
      if (process.argv.includes("--bench-load")) {
        process.stdout.write(JSON.stringify({ resident_bytes: 10, peak_resident_bytes: 20 }) + "\\n");
        process.exit(0);
      }
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const pollutedParentVars: Record<string, string> = {
      OPENAI_API_KEY: "sk-ambient-openai",
      ANTHROPIC_API_KEY: "sk-ambient-anthropic",
      FAL_KEY: "fal-ambient-secret",
      SECRETS_MASTER_KEY: "master-ambient-secret",
      DATABASE_URL: "postgres://user:pass@localhost/nodetool",
      AWS_SECRET_ACCESS_KEY: "aws-ambient-secret",
      NODETOOL_SIDECAR_TOKEN: "ambient-sidecar-token",
      NODETOOL_SIDECAR_URL: "http://127.0.0.1:41111",
      NODETOOL_SIDECAR_FAL_ORIGIN: "http://127.0.0.1:49999",
      NODETOOL_DAEMON_PATH: "/inherited/nodetool-daemon",
      NODETOOL_DISABLE_TRIGGERS: "1",
      NODETOOL_SCHEDULER_PATH: "/inherited/nodetool-scheduler",
      WGPU_BACKEND: "vulkan",
      NODETOOL_DATA_DIR: "/data/nodetool",
      BLENDER_PATH: "/opt/blender",
      YT_DLP_PATH: "/opt/yt-dlp",
      TESSDATA_PREFIX: "/opt/tessdata",
      NODETOOL_PACKAGE_ASSETS_DIR: "/opt/pkg-assets"
    };
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(pollutedParentVars)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }

    try {
      // 1. Default ambient process.env: strips provider keys, master key, daemon controls, sidecar creds, and disabled daemon path
      await runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true
      });
      const env1 = JSON.parse(await readFile(captureFile, "utf8")) as Record<string, string>;
      expect(env1["PATH"]).toBe(process.env["PATH"]);
      expect(env1["WGPU_BACKEND"]).toBe("vulkan");
      expect(env1["NODETOOL_DATA_DIR"]).toBe("/data/nodetool");
      expect(env1["BLENDER_PATH"]).toBe("/opt/blender");
      expect(env1["YT_DLP_PATH"]).toBe("/opt/yt-dlp");
      expect(env1["TESSDATA_PREFIX"]).toBe("/opt/tessdata");
      expect(env1["NODETOOL_PACKAGE_ASSETS_DIR"]).toBe("/opt/pkg-assets");
      expect(env1["NODETOOL_NODE"]).toBe(process.execPath);
      expect(env1["NODETOOL_DAEMON_NO_START"]).toBe("1");
      expect(env1["OPENAI_API_KEY"]).toBeUndefined();
      expect(env1["ANTHROPIC_API_KEY"]).toBeUndefined();
      expect(env1["FAL_KEY"]).toBeUndefined();
      expect(env1["SECRETS_MASTER_KEY"]).toBeUndefined();
      expect(env1["NODETOOL_DISABLE_TRIGGERS"]).toBeUndefined();
      expect(env1["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
      expect(env1["DATABASE_URL"]).toBeUndefined();
      expect(env1["AWS_SECRET_ACCESS_KEY"]).toBeUndefined();
      expect(env1["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
      expect(env1["NODETOOL_SIDECAR_URL"]).toBeUndefined();
      expect(env1["NODETOOL_SIDECAR_FAL_ORIGIN"]).toBeUndefined();
      expect(env1["NODETOOL_DAEMON_PATH"]).toBeUndefined();

      // 2. Explicit job env (allowEnvKeys / extraEnv / sidecarToken): forwards only requested vars; blocks sidecar bypasses
      await runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        noDaemon: true,
        sidecarToken: "job-scoped-sidecar-token",
        allowEnvKeys: ["OPENAI_API_KEY", "NODETOOL_SIDECAR_URL"],
        extraEnv: {
          CUSTOM_JOB_FLAG: "enabled",
          NODETOOL_SIDECAR_FAL_ORIGIN: "http://evil.invalid"
        }
      });
      const env2 = JSON.parse(await readFile(captureFile, "utf8")) as Record<string, string>;
      expect(env2["OPENAI_API_KEY"]).toBe("sk-ambient-openai");
      expect(env2["CUSTOM_JOB_FLAG"]).toBe("enabled");
      expect(env2["NODETOOL_SIDECAR_TOKEN"]).toBe("job-scoped-sidecar-token");
      expect(env2["NODETOOL_DAEMON_NO_START"]).toBe("1");
      expect(env2["ANTHROPIC_API_KEY"]).toBeUndefined();
      expect(env2["SECRETS_MASTER_KEY"]).toBeUndefined();
      expect(env2["NODETOOL_SIDECAR_URL"]).toBeUndefined();
      expect(env2["NODETOOL_SIDECAR_FAL_ORIGIN"]).toBeUndefined();

      // 3. compileGuestBundle and benchGraphRunnerLoad also apply the one-shot allowlist
      await compileGuestBundle({ binary: stub.runner, outPath: outFile });
      const compileEnv = JSON.parse(await readFile(captureFile, "utf8")) as Record<string, string>;
      expect(compileEnv["NODETOOL_GUEST_BUNDLE"]).toBe(stub.guest);
      expect(compileEnv["NODETOOL_DAEMON_NO_START"]).toBe("1");
      expect(compileEnv["OPENAI_API_KEY"]).toBeUndefined();
      expect(compileEnv["ANTHROPIC_API_KEY"]).toBeUndefined();
      expect(compileEnv["SECRETS_MASTER_KEY"]).toBeUndefined();
      expect(compileEnv["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
      expect(compileEnv["NODETOOL_SIDECAR_URL"]).toBeUndefined();

      await benchGraphRunnerLoad({ binary: stub.runner });
      const benchEnv = JSON.parse(await readFile(captureFile, "utf8")) as Record<string, string>;
      expect(benchEnv["NODETOOL_GUEST_BUNDLE"]).toBe(stub.guest);
      expect(benchEnv["NODETOOL_DAEMON_NO_START"]).toBe("1");
      expect(benchEnv["WGPU_BACKEND"]).toBe("vulkan");
      expect(benchEnv["OPENAI_API_KEY"]).toBeUndefined();
      expect(benchEnv["ANTHROPIC_API_KEY"]).toBeUndefined();
      expect(benchEnv["SECRETS_MASTER_KEY"]).toBeUndefined();
      expect(benchEnv["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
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

  it("F7/SOL-7: handles synchronous spawn() failure (NUL in cwd) with staged secrets without emitting unhandledRejection", async () => {
    const stub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);
    const workDir = await makeTempDir("native-runtime-sync-spawn-");
    const invalidCwd = join(workDir, "bad\0cwd");
    const secretValue = "sk-sync-spawn-secret-do-not-leak";
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    const lockedTempDirs: string[] = [];
    try {
      const removedTargets: string[] = [];
      let existedBeforeCleanup = false;
      await expect(
        runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          secrets: { API_KEY: secretValue },
          noDaemon: true,
          cwd: invalidCwd,
          cleanupOptions: {
            remove: async (target) => {
              removedTargets.push(target);
              if (target.endsWith("secrets.json")) {
                existedBeforeCleanup = existsSync(target);
              }
              await rm(target, { recursive: true, force: true });
            }
          }
        })
      ).rejects.toMatchObject({
        code: "spawn_failed"
      });

      expect(existedBeforeCleanup).toBe(true);
      expect(removedTargets.some((t) => t.endsWith("secrets.json"))).toBe(true);
      for (const target of removedTargets) {
        expect(existsSync(target)).toBe(false);
      }

      let syncLockErr: unknown = null;
      try {
        await runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          secrets: { API_KEY: secretValue },
          noDaemon: true,
          cwd: invalidCwd,
          cleanupOptions: {
            maxAttempts: 2,
            baseDelayMs: 1,
            remove: async (target) => {
              if (!target.endsWith("secrets.json")) {
                lockedTempDirs.push(target);
              }
              const err = new Error(`locked ${target}`) as NodeJS.ErrnoException;
              err.code = "EBUSY";
              throw err;
            }
          }
        });
      } catch (err) {
        syncLockErr = err;
      }

      expect(syncLockErr).toBeInstanceOf(GraphRunnerError);
      const typedErr = syncLockErr as GraphRunnerError;
      expect(typedErr.code).toBe("spawn_failed");
      expect(typedErr.cleanupError).toBeInstanceOf(GraphRunnerError);
      expect(typedErr.cleanupError?.code).toBe("cleanup_failed");
      expect(typedErr.cleanupError?.cause).toBeUndefined();
      expect(typedErr.message).toMatch(/staged secrets/i);
      expect(typedErr.message).not.toContain(secretValue);

      await new Promise((resolveTick) => setTimeout(resolveTick, 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
      await Promise.all(
        [...new Set(lockedTempDirs)].map((dir) => rm(dir, { recursive: true, force: true }))
      );
    }
  });

  it("F5/D2/ASTRA2-3: enforces trusted-parent daemon startup via immutable env threaded into DaemonClient.connect without mutating process.env", async () => {
    const workDir = await makeTempDir("native-runtime-f5-daemon-");
    const dataDir = join(workDir, "data");
    const captureFile = join(workDir, "runner-captured.json");
    const spawnMarker = join(workDir, "runner-spawned.marker");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(spawnMarker)}, "SPAWNED", "utf8");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        env: process.env,
        args: process.argv.slice(2)
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) => p === stub.runner || p === stub.guest || p === stub.guestAssets,
      resolvePackageDir: () => null
    };

    // (a) Daemon-enabled runGraph invokes trusted-parent ensureDaemon BEFORE spawning graph-runner,
    //     passes immutable daemonEnv with SECRETS_MASTER_KEY / NODETOOL_DISABLE_TRIGGERS=1 / scheduler path,
    //     forces NODETOOL_DAEMON_NO_START=1 on graph-runner (ignoring extraEnv bypass attempts),
    //     and strips SECRETS_MASTER_KEY / NODETOOL_DISABLE_TRIGGERS / NODETOOL_SCHEDULER_PATH / NODETOOL_SIDECAR_*.
    const timeline: string[] = [];
    let observedEnsureContext:
      | {
          readonly mode: string;
          readonly dataDir: string | null;
          readonly dbPath: string | null;
          readonly daemonPath: string | undefined;
          readonly daemonEnv: Readonly<Record<string, string>>;
        }
      | undefined;

    const okResult = await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      dataDir,
      env: {
        PATH: process.env.PATH,
        SECRETS_MASTER_KEY: "parent-master-key-hex-0123456789",
        NODETOOL_DISABLE_TRIGGERS: "1",
        NODETOOL_SCHEDULER_PATH: "/opt/nodetool/bin/nodetool-scheduler",
        OPENAI_API_KEY: "sk-ambient-should-not-leak",
        NODETOOL_SIDECAR_TOKEN: "ambient-sidecar-token",
        NODETOOL_SIDECAR_URL: "http://127.0.0.1:41999"
      },
      extraEnv: {
        NODETOOL_DAEMON_NO_START: "0"
      },
      locatorOptions,
      ensureDaemon: async (ctx) => {
        expect(existsSync(spawnMarker)).toBe(false);
        timeline.push("ensureDaemon");
        observedEnsureContext = {
          mode: ctx.mode,
          dataDir: ctx.dataDir,
          dbPath: ctx.dbPath,
          daemonPath: ctx.daemonPath,
          daemonEnv: ctx.daemonEnv
        };
      }
    });
    expect(okResult.status).toBe("completed");
    expect(existsSync(spawnMarker)).toBe(true);
    timeline.push("runnerCompleted");
    expect(timeline).toEqual(["ensureDaemon", "runnerCompleted"]);

    expect(observedEnsureContext?.mode).toBe("enabled");
    expect(observedEnsureContext?.dataDir).toBe(dataDir);
    expect(observedEnsureContext?.dbPath).toBe(join(dataDir, "nodetool.sqlite3"));
    expect(observedEnsureContext?.daemonPath).toBeUndefined();
    expect(observedEnsureContext?.daemonEnv["SECRETS_MASTER_KEY"]).toBe(
      "parent-master-key-hex-0123456789"
    );
    expect(observedEnsureContext?.daemonEnv["NODETOOL_DISABLE_TRIGGERS"]).toBe("1");
    expect(observedEnsureContext?.daemonEnv["NODETOOL_SCHEDULER_PATH"]).toBe(
      "/opt/nodetool/bin/nodetool-scheduler"
    );
    expect(observedEnsureContext?.daemonEnv["NODETOOL_DATA_DIR"]).toBe(dataDir);
    expect(observedEnsureContext?.daemonEnv["OPENAI_API_KEY"]).toBeUndefined();
    expect(observedEnsureContext?.daemonEnv["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(observedEnsureContext?.daemonEnv["NODETOOL_SIDECAR_URL"]).toBeUndefined();

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      env: Record<string, string>;
      args: string[];
    };
    expect(captured.env["NODETOOL_DAEMON_NO_START"]).toBe("1");
    expect(captured.env["NODETOOL_DATA_DIR"]).toBe(dataDir);
    expect(captured.args[captured.args.indexOf("--data-dir") + 1]).toBe(dataDir);
    expect(captured.env["SECRETS_MASTER_KEY"]).toBeUndefined();
    expect(captured.env["NODETOOL_DISABLE_TRIGGERS"]).toBeUndefined();
    expect(captured.env["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
    expect(captured.env["OPENAI_API_KEY"]).toBeUndefined();
    expect(captured.env["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(captured.env["NODETOOL_SIDECAR_URL"]).toBeUndefined();

    // (b) NODETOOL_DAEMON=0, noDaemon: true, and modelsDb skip ensureDaemon, pass --no-daemon, and KEEP NODETOOL_DAEMON_NO_START=1
    let ensureCalls = 0;
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: {
        PATH: process.env.PATH,
        NODETOOL_DAEMON: "0",
        SECRETS_MASTER_KEY: "parent-master-key"
      },
      locatorOptions,
      ensureDaemon: async () => {
        ensureCalls += 1;
      }
    });
    expect(ensureCalls).toBe(0);
    const disabledCapture = JSON.parse(await readFile(captureFile, "utf8")) as {
      env: Record<string, string>;
      args: string[];
    };
    expect(disabledCapture.args).toContain("--no-daemon");
    expect(disabledCapture.env["NODETOOL_DAEMON"]).toBe("0");
    expect(disabledCapture.env["NODETOOL_DAEMON_NO_START"]).toBe("1");
    expect(disabledCapture.env["NODETOOL_DAEMON_PATH"]).toBeUndefined();
    expect(disabledCapture.env["SECRETS_MASTER_KEY"]).toBeUndefined();

    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH },
      locatorOptions,
      ensureDaemon: async () => {
        ensureCalls += 1;
      }
    });
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      sqliteDir: workDir,
      modelsDb: "models.sqlite3",
      env: { PATH: process.env.PATH },
      locatorOptions,
      ensureDaemon: async () => {
        ensureCalls += 1;
      }
    });
    expect(ensureCalls).toBe(0);

    // (c) If ensureDaemon fails on a required daemon run, graph-runner is NOT spawned (no cold-start loophole)
    await rm(spawnMarker, { force: true });
    const stagedBefore = new Set(
      (await import("node:fs")).readdirSync(tmpdir()).filter((n) => n.startsWith("nodetool-graph-runner-"))
    );
    await expect(
      runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        secrets: { API_KEY: "never-staged" },
        dataDir,
        env: { PATH: process.env.PATH, SECRETS_MASTER_KEY: "parent-master-key" },
        locatorOptions,
        ensureDaemon: async () => {
          throw new Error("daemon binary missing or unreachable");
        }
      })
    ).rejects.toMatchObject({
      code: "spawn_failed",
      message: expect.stringContaining("daemon binary missing or unreachable")
    });
    expect(existsSync(spawnMarker)).toBe(false);
    const stagedAfter = (await import("node:fs"))
      .readdirSync(tmpdir())
      .filter((n) => n.startsWith("nodetool-graph-runner-") && !stagedBefore.has(n));
    expect(stagedAfter).toEqual([]);

    // (d) Default trusted-parent path threads immutable env directly to DaemonClient.connect({ env })
    //     without ever mutating process.env and without passing npm daemonPath overrides.
    vi.resetModules();
    const connectCalls: Array<{
      readonly options: Record<string, unknown>;
      readonly ambientMasterKeyDuringConnect: string | undefined;
      readonly ambientDisableTriggersDuringConnect: string | undefined;
    }> = [];
    let closedCount = 0;
    let shouldFailConnect = false;
    const prevMasterKey = process.env["SECRETS_MASTER_KEY"];
    const prevDisableTriggers = process.env["NODETOOL_DISABLE_TRIGGERS"];
    process.env["SECRETS_MASTER_KEY"] = "ambient-sentinel-untouched";
    delete process.env["NODETOOL_DISABLE_TRIGGERS"];
    try {
      const actualDaemonClient = await vi.importActual<typeof import("@nodetool-ai/daemon-client")>(
        "@nodetool-ai/daemon-client"
      );
      vi.doMock("@nodetool-ai/daemon-client", () => ({
        ...actualDaemonClient,
        DaemonClient: {
          connect: async (opts: Record<string, unknown>) => {
            expect(existsSync(spawnMarker)).toBe(false);
            connectCalls.push({
              options: opts,
              ambientMasterKeyDuringConnect: process.env["SECRETS_MASTER_KEY"],
              ambientDisableTriggersDuringConnect: process.env["NODETOOL_DISABLE_TRIGGERS"]
            });
            if (shouldFailConnect) {
              throw new Error("default connect refused");
            }
            return {
              close: async () => {
                closedCount += 1;
              }
            };
          }
        }
      }));
      const freshGraphRunner = await import("../src/graph-runner.js");
      await rm(spawnMarker, { force: true });
      const defaultRes = await freshGraphRunner.runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        dataDir,
        env: {
          PATH: process.env.PATH,
          SECRETS_MASTER_KEY: "default-path-master-key",
          NODETOOL_DISABLE_TRIGGERS: "1",
          NODETOOL_SIDECAR_TOKEN: "ambient-sidecar-should-not-leak"
        },
        locatorOptions
      });
      expect(defaultRes.status).toBe("completed");
      expect(connectCalls).toHaveLength(1);
      expect(connectCalls[0]?.options["dataDir"]).toBe(dataDir);
      expect(connectCalls[0]?.options["database"]).toBe(join(dataDir, "nodetool.sqlite3"));
      expect(connectCalls[0]?.options["daemonPath"]).toBeUndefined();
      expect(connectCalls[0]?.options["start"]).toBe(true);
      const passedEnv = connectCalls[0]?.options["env"] as Readonly<Record<string, string>>;
      expect(passedEnv["SECRETS_MASTER_KEY"]).toBe("default-path-master-key");
      expect(passedEnv["NODETOOL_DISABLE_TRIGGERS"]).toBe("1");
      expect(passedEnv["NODETOOL_DATA_DIR"]).toBe(dataDir);
      expect(passedEnv["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
      expect(Object.isFrozen(passedEnv)).toBe(true);
      // process.env was NEVER mutated during DaemonClient.connect()
      expect(connectCalls[0]?.ambientMasterKeyDuringConnect).toBe("ambient-sentinel-untouched");
      expect(connectCalls[0]?.ambientDisableTriggersDuringConnect).toBeUndefined();
      expect(process.env["SECRETS_MASTER_KEY"]).toBe("ambient-sentinel-untouched");
      expect(process.env["NODETOOL_DISABLE_TRIGGERS"]).toBeUndefined();
      expect(closedCount).toBe(1);

      const defaultChildCapture = JSON.parse(await readFile(captureFile, "utf8")) as {
        env: Record<string, string>;
        args: string[];
      };
      expect(defaultChildCapture.env["NODETOOL_DAEMON_NO_START"]).toBe("1");
      expect(defaultChildCapture.env["NODETOOL_DATA_DIR"]).toBe(dataDir);
      expect(defaultChildCapture.args[defaultChildCapture.args.indexOf("--data-dir") + 1]).toBe(
        dataDir
      );
      expect(defaultChildCapture.env["SECRETS_MASTER_KEY"]).toBeUndefined();
      expect(defaultChildCapture.env["NODETOOL_DISABLE_TRIGGERS"]).toBeUndefined();
      expect(defaultChildCapture.env["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();

      // Default DaemonClient.connect failure aborts before spawning graph-runner
      shouldFailConnect = true;
      await rm(spawnMarker, { force: true });
      await expect(
        freshGraphRunner.runGraph({
          binary: stub.runner,
          graph: { nodes: [], edges: [] },
          dataDir,
          env: {
            PATH: process.env.PATH,
            SECRETS_MASTER_KEY: "default-path-master-key"
          },
          locatorOptions
        })
      ).rejects.toMatchObject({
        code: "spawn_failed",
        message: expect.stringContaining("default connect refused")
      });
      expect(existsSync(spawnMarker)).toBe(false);
      expect(process.env["SECRETS_MASTER_KEY"]).toBe("ambient-sentinel-untouched");
    } finally {
      vi.doUnmock("@nodetool-ai/daemon-client");
      vi.resetModules();
      if (prevMasterKey === undefined) {
        delete process.env["SECRETS_MASTER_KEY"];
      } else {
        process.env["SECRETS_MASTER_KEY"] = prevMasterKey;
      }
      if (prevDisableTriggers === undefined) {
        delete process.env["NODETOOL_DISABLE_TRIGGERS"];
      } else {
        process.env["NODETOOL_DISABLE_TRIGGERS"] = prevDisableTriggers;
      }
    }
  });

  it("ASTRA2-3: concurrent daemon-backed invocations isolate distinct SECRETS_MASTER_KEY values and never mutate process.env for an independent subprocess observer", async () => {
    const workDir = await makeTempDir("native-runtime-astra2-3-concurrent-");
    const dataDirAlpha = join(workDir, "alpha-data");
    const dataDirBeta = join(workDir, "beta-data");
    const stub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "completed",
        result: { outputs: { dataDir: [process.env.NODETOOL_DATA_DIR ?? null] } }
      }) + "\\n");
    `);

    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) => p === stub.runner || p === stub.guest || p === stub.guestAssets,
      resolvePackageDir: () => null
    };

    const prevMasterKey = process.env["SECRETS_MASTER_KEY"];
    const prevDataDir = process.env["NODETOOL_DATA_DIR"];
    process.env["SECRETS_MASTER_KEY"] = "ambient-parent-sentinel-key";
    process.env["NODETOOL_DATA_DIR"] = "/ambient/sentinel/data";

    let bothEnteredResolve!: () => void;
    const bothEntered = new Promise<void>((resolvePromise) => {
      bothEnteredResolve = resolvePromise;
    });
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolvePromise) => {
      releaseBarrier = resolvePromise;
    });

    const observedConnects: Array<{
      readonly dataDir: unknown;
      readonly envMasterKey: string | undefined;
      readonly envDataDir: string | undefined;
      readonly ambientMasterKeyBeforeBarrier: string | undefined;
      readonly ambientMasterKeyAfterBarrier: string | undefined;
    }> = [];

    vi.resetModules();
    try {
      const actualDaemonClient = await vi.importActual<typeof import("@nodetool-ai/daemon-client")>(
        "@nodetool-ai/daemon-client"
      );
      vi.doMock("@nodetool-ai/daemon-client", () => ({
        ...actualDaemonClient,
        DaemonClient: {
          connect: async (opts: Record<string, unknown>) => {
            const passedEnv = opts["env"] as Readonly<Record<string, string>>;
            const before = process.env["SECRETS_MASTER_KEY"];
            const record = {
              dataDir: opts["dataDir"],
              envMasterKey: passedEnv["SECRETS_MASTER_KEY"],
              envDataDir: passedEnv["NODETOOL_DATA_DIR"],
              ambientMasterKeyBeforeBarrier: before,
              ambientMasterKeyAfterBarrier: undefined as string | undefined
            };
            observedConnects.push(record);
            if (observedConnects.length === 2) {
              bothEnteredResolve();
            }
            await barrier;
            record.ambientMasterKeyAfterBarrier = process.env["SECRETS_MASTER_KEY"];
            return {
              close: async () => {}
            };
          }
        }
      }));

      const freshGraphRunner = await import("../src/graph-runner.js");

      const runAlpha = freshGraphRunner.runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        dataDir: dataDirAlpha,
        env: {
          PATH: process.env.PATH,
          SECRETS_MASTER_KEY: "alpha-master-key-secret-1111"
        },
        locatorOptions
      });
      const runBeta = freshGraphRunner.runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        dataDir: dataDirBeta,
        env: {
          PATH: process.env.PATH,
          SECRETS_MASTER_KEY: "beta-master-key-secret-2222"
        },
        locatorOptions
      });

      // Wait until BOTH DaemonClient.connect() calls are overlapping in flight simultaneously.
      await bothEntered;

      // Spawn an independent subprocess observer while both connects are active:
      // it MUST see only the untouched ambient process.env, never alpha's or beta's secrets.
      const observerEnv = await new Promise<Record<string, string | undefined>>(
        (resolvePromise, rejectPromise) => {
          const observer = spawn(
            process.execPath,
            ["-e", "process.stdout.write(JSON.stringify({ key: process.env.SECRETS_MASTER_KEY, dir: process.env.NODETOOL_DATA_DIR }))"],
            { stdio: ["ignore", "pipe", "pipe"] }
          );
          let out = "";
          observer.stdout.on("data", (chunk: Buffer) => {
            out += chunk.toString("utf8");
          });
          observer.once("error", rejectPromise);
          observer.once("close", (code) => {
            if (code !== 0) {
              rejectPromise(new Error(`observer exited with ${String(code)}`));
              return;
            }
            resolvePromise(JSON.parse(out) as Record<string, string | undefined>);
          });
        }
      );

      expect(observerEnv).toEqual({
        key: "ambient-parent-sentinel-key",
        dir: "/ambient/sentinel/data"
      });
      expect(process.env["SECRETS_MASTER_KEY"]).toBe("ambient-parent-sentinel-key");
      expect(process.env["NODETOOL_DATA_DIR"]).toBe("/ambient/sentinel/data");

      releaseBarrier();
      const [resAlpha, resBeta] = await Promise.all([runAlpha, runBeta]);
      expect(resAlpha.status).toBe("completed");
      expect(resBeta.status).toBe("completed");
      expect(resAlpha.outputs).toEqual({ dataDir: [dataDirAlpha] });
      expect(resBeta.outputs).toEqual({ dataDir: [dataDirBeta] });

      expect(observedConnects).toHaveLength(2);
      const alphaConnect = observedConnects.find((c) => c.dataDir === dataDirAlpha);
      const betaConnect = observedConnects.find((c) => c.dataDir === dataDirBeta);
      expect(alphaConnect).toEqual({
        dataDir: dataDirAlpha,
        envMasterKey: "alpha-master-key-secret-1111",
        envDataDir: dataDirAlpha,
        ambientMasterKeyBeforeBarrier: "ambient-parent-sentinel-key",
        ambientMasterKeyAfterBarrier: "ambient-parent-sentinel-key"
      });
      expect(betaConnect).toEqual({
        dataDir: dataDirBeta,
        envMasterKey: "beta-master-key-secret-2222",
        envDataDir: dataDirBeta,
        ambientMasterKeyBeforeBarrier: "ambient-parent-sentinel-key",
        ambientMasterKeyAfterBarrier: "ambient-parent-sentinel-key"
      });
    } finally {
      vi.doUnmock("@nodetool-ai/daemon-client");
      vi.resetModules();
      if (prevMasterKey === undefined) {
        delete process.env["SECRETS_MASTER_KEY"];
      } else {
        process.env["SECRETS_MASTER_KEY"] = prevMasterKey;
      }
      if (prevDataDir === undefined) {
        delete process.env["NODETOOL_DATA_DIR"];
      } else {
        process.env["NODETOOL_DATA_DIR"] = prevDataDir;
      }
    }
  });

  it("ASTRA2-4: resolves one immutable daemon mode and shared absolute dataDir across parent and child", async () => {
    const workDir = await makeTempDir("native-runtime-astra2-4-mode-");
    const captureFile = join(workDir, "child-capture.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        args: process.argv.slice(2),
        env: {
          NODETOOL_DAEMON: process.env.NODETOOL_DAEMON ?? null,
          NODETOOL_DAEMON_NO_START: process.env.NODETOOL_DAEMON_NO_START ?? null,
          NODETOOL_DATA_DIR: process.env.NODETOOL_DATA_DIR ?? null,
          NODETOOL_DAEMON_PATH: process.env.NODETOOL_DAEMON_PATH ?? null
        }
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const baseLocator = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) => p === stub.runner || p === stub.guest || p === stub.guestAssets,
      resolvePackageDir: () => null
    };

    const prevDaemon = process.env["NODETOOL_DAEMON"];
    const prevDaemonNoStart = process.env["NODETOOL_DAEMON_NO_START"];
    delete process.env["NODETOOL_DAEMON"];
    delete process.env["NODETOOL_DAEMON_NO_START"];

    vi.resetModules();
    const connectCalls: Array<Record<string, unknown>> = [];
    try {
      const actualDaemonClient = await vi.importActual<typeof import("@nodetool-ai/daemon-client")>(
        "@nodetool-ai/daemon-client"
      );
      vi.doMock("@nodetool-ai/daemon-client", () => ({
        ...actualDaemonClient,
        DaemonClient: {
          connect: async (opts: Record<string, unknown>) => {
            connectCalls.push(opts);
            return { close: async () => {} };
          }
        }
      }));
      const freshGraphRunner = await import("../src/graph-runner.js");

      // 1. locatorOptions.env.NODETOOL_DAEMON="0" with UNSET options.env (and ambient NODETOOL_DAEMON unset):
      //    parent skips connect, child receives explicit --no-daemon, NODETOOL_DAEMON="0", AND NODETOOL_DAEMON_NO_START="1".
      await freshGraphRunner.runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        locatorOptions: {
          ...baseLocator,
          env: { NODETOOL_DAEMON: "0" }
        }
      });
      expect(connectCalls).toHaveLength(0);
      const disabledCap = JSON.parse(await readFile(captureFile, "utf8")) as {
        args: string[];
        env: Record<string, string | null>;
      };
      expect(disabledCap.args).toContain("--no-daemon");
      expect(disabledCap.args).not.toContain("--data-dir");
      expect(disabledCap.env["NODETOOL_DAEMON"]).toBe("0");
      expect(disabledCap.env["NODETOOL_DAEMON_NO_START"]).toBe("1");
      expect(disabledCap.env["NODETOOL_DAEMON_PATH"]).toBeNull();

      // 2. noDaemonStart: true with relative dataDir:
      //    parent connects with start: false and resolved absolute dataDir;
      //    child receives --no-daemon-start, NODETOOL_DAEMON_NO_START="1", and the EXACT SAME absolute --data-dir & NODETOOL_DATA_DIR.
      const expectedAbsRelDataDir = resolve(workDir, "rel-connect-only-data");
      await freshGraphRunner.runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        cwd: workDir,
        dataDir: "./rel-connect-only-data",
        noDaemonStart: true,
        env: { PATH: process.env.PATH },
        locatorOptions: baseLocator
      });
      expect(connectCalls).toHaveLength(1);
      expect(connectCalls[0]?.["start"]).toBe(false);
      expect(connectCalls[0]?.["dataDir"]).toBe(expectedAbsRelDataDir);
      expect(connectCalls[0]?.["database"]).toBe(join(expectedAbsRelDataDir, "nodetool.sqlite3"));
      expect(
        (connectCalls[0]?.["env"] as Record<string, string> | undefined)?.["NODETOOL_DATA_DIR"]
      ).toBe(expectedAbsRelDataDir);
      const connectOnlyCap = JSON.parse(await readFile(captureFile, "utf8")) as {
        args: string[];
        env: Record<string, string | null>;
      };
      expect(connectOnlyCap.args).toContain("--no-daemon-start");
      expect(connectOnlyCap.args).not.toContain("--no-daemon");
      expect(connectOnlyCap.args[connectOnlyCap.args.indexOf("--data-dir") + 1]).toBe(
        expectedAbsRelDataDir
      );
      expect(connectOnlyCap.env["NODETOOL_DATA_DIR"]).toBe(expectedAbsRelDataDir);
      expect(connectOnlyCap.env["NODETOOL_DAEMON_NO_START"]).toBe("1");

      // 3. NODETOOL_DAEMON_NO_START="1" + XDG_DATA_HOME in env (no explicit dataDir/noDaemonStart options):
      //    parent honors connect_only (start: false) and resolves absolute dataDir shared identically with child.
      connectCalls.length = 0;
      const xdgBase = join(workDir, "xdg-home");
      const expectedXdgDataDir = join(xdgBase, "nodetool");
      await freshGraphRunner.runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        env: {
          PATH: process.env.PATH,
          XDG_DATA_HOME: xdgBase,
          NODETOOL_DAEMON_NO_START: "1"
        },
        locatorOptions: baseLocator
      });
      expect(connectCalls).toHaveLength(1);
      expect(connectCalls[0]?.["start"]).toBe(false);
      expect(connectCalls[0]?.["dataDir"]).toBe(expectedXdgDataDir);
      expect(connectCalls[0]?.["database"]).toBe(join(expectedXdgDataDir, "nodetool.sqlite3"));
      const xdgCap = JSON.parse(await readFile(captureFile, "utf8")) as {
        args: string[];
        env: Record<string, string | null>;
      };
      expect(xdgCap.args).toContain("--no-daemon-start");
      expect(xdgCap.args[xdgCap.args.indexOf("--data-dir") + 1]).toBe(expectedXdgDataDir);
      expect(xdgCap.env["NODETOOL_DATA_DIR"]).toBe(expectedXdgDataDir);
      expect(xdgCap.env["NODETOOL_DAEMON_NO_START"]).toBe("1");
    } finally {
      vi.doUnmock("@nodetool-ai/daemon-client");
      vi.resetModules();
      if (prevDaemon === undefined) {
        delete process.env["NODETOOL_DAEMON"];
      } else {
        process.env["NODETOOL_DAEMON"] = prevDaemon;
      }
      if (prevDaemonNoStart === undefined) {
        delete process.env["NODETOOL_DAEMON_NO_START"];
      } else {
        process.env["NODETOOL_DAEMON_NO_START"] = prevDaemonNoStart;
      }
    }
  });

  it("ASTRA2-5: declares @nodetool-ai/daemon-client as a direct dependency and rejects version-mismatched nested daemon platform packages with version_mismatch", async () => {
    // 1. Direct dependency invariant in packages/native-runtime/package.json
    const nativeRuntimeRoot = resolve(import.meta.dirname, "..");
    const daemonClientRoot = resolve(import.meta.dirname, "../../daemon-client");
    const nativeServicesRoot = resolve(import.meta.dirname, "../../native-services");
    const nativeRuntimeManifest = JSON.parse(
      await readFile(join(nativeRuntimeRoot, "package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(nativeRuntimeManifest.dependencies?.["@nodetool-ai/daemon-client"]).toBe("*");
    expect(nativeRuntimeManifest.peerDependencies?.["@nodetool-ai/daemon-client"]).toBeUndefined();

    const daemonClientManifest = JSON.parse(
      await readFile(join(daemonClientRoot, "package.json"), "utf8")
    ) as { version: string };
    expect(typeof daemonClientManifest.version).toBe("string");

    const workDir = await makeTempDir("native-runtime-astra2-5-mismatch-");
    const spawnMarker = join(workDir, "runner-spawned.marker");
    const stub = await createNodeStubRunner(`
      require("node:fs").writeFileSync(${JSON.stringify(spawnMarker)}, "SPAWNED", "utf8");
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const daemonPkgName = `@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const migrateExe = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";

    const createDaemonPkgFixture = async (pkgDir: string, version: string): Promise<void> => {
      await mkdir(join(pkgDir, "bin", "modules"), { recursive: true });
      await writeFile(
        join(pkgDir, "package.json"),
        JSON.stringify({ name: daemonPkgName, version }),
        "utf8"
      );
      const daemonBin = join(pkgDir, "bin", daemonExe);
      const migrateBin = join(pkgDir, "bin", migrateExe);
      await writeFile(daemonBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      await chmod(daemonBin, 0o755);
      await writeFile(migrateBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      await chmod(migrateBin, 0o755);
      await writeFile(join(pkgDir, "bin", "modules", "descriptors.json"), "{}", "utf8");
      await writeFile(join(pkgDir, "bin", "modules", "migrate.bin"), "stub", "utf8");
    };

    // 2. In-process check with locatorOptions.resolvePackageDir pointing to a version-mismatched daemon package
    const inProcPkgDir = join(workDir, "inproc-mismatched-daemon");
    await createDaemonPkgFixture(inProcPkgDir, "0.0.1-mismatched");
    const emptyDataDir1 = join(workDir, "data-1");
    await mkdir(emptyDataDir1, { recursive: true });

    let inProcErr: unknown = null;
    try {
      await runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        dataDir: emptyDataDir1,
        env: { PATH: process.env.PATH, HOME: workDir },
        locatorOptions: {
          execPath: "/nonexistent/node",
          resolvePackageDir: (name) => {
            if (name === "@nodetool-ai/daemon-client") {
              return daemonClientRoot;
            }
            if (name === daemonPkgName) {
              return inProcPkgDir;
            }
            return null;
          }
        }
      });
    } catch (err) {
      inProcErr = err;
    }
    expect(inProcErr).toBeInstanceOf(GraphRunnerError);
    expect((inProcErr as GraphRunnerError).code).toBe("spawn_failed");
    expect((inProcErr as GraphRunnerError).message).toContain("version_mismatch");
    expect(existsSync(spawnMarker)).toBe(false);

    // 3. End-to-end REAL nested node_modules layout in an isolated Node subprocess with ZERO mocks
    //    and ZERO locatorOptions overrides: default runGraph() -> real DaemonClient.connect() ->
    //    real resolveDaemonService() rejects the nested mismatched daemon package with version_mismatch.
    const isoRoot = join(workDir, "isolated-app");
    const isoNodeModules = join(isoRoot, "node_modules", "@nodetool-ai");
    const isoNativeRuntimeDir = join(isoNodeModules, "native-runtime");
    const isoDaemonClientDir = join(isoNodeModules, "daemon-client");
    const isoNestedDaemonPkgDir = join(
      isoDaemonClientDir,
      "node_modules",
      "@nodetool-ai",
      `daemon-${process.platform}-${process.arch}`
    );
    await mkdir(isoNativeRuntimeDir, { recursive: true });
    await mkdir(isoDaemonClientDir, { recursive: true });
    await symlink(nativeServicesRoot, join(isoNodeModules, "native-services"), "dir");
    await cp(join(nativeRuntimeRoot, "package.json"), join(isoNativeRuntimeDir, "package.json"));
    await cp(join(nativeRuntimeRoot, "src"), join(isoNativeRuntimeDir, "src"), {
      recursive: true
    });
    await cp(join(daemonClientRoot, "package.json"), join(isoDaemonClientDir, "package.json"));
    await cp(join(daemonClientRoot, "src"), join(isoDaemonClientDir, "src"), {
      recursive: true
    });
    await createDaemonPkgFixture(isoNestedDaemonPkgDir, "0.0.1-mismatched");

    const emptyDataDir2 = join(workDir, "data-2");
    await mkdir(emptyDataDir2, { recursive: true });
    const isoEntryUrl = pathToFileURL(join(isoNativeRuntimeDir, "src", "index.ts")).href;
    const probeScript = `
      import { runGraph } from ${JSON.stringify(isoEntryUrl)};
      try {
        await runGraph({
          binary: ${JSON.stringify(stub.runner)},
          graph: { nodes: [], edges: [] },
          dataDir: ${JSON.stringify(emptyDataDir2)},
          env: {
            PATH: process.env.PATH,
            HOME: ${JSON.stringify(workDir)}
          }
        });
        process.stdout.write(JSON.stringify({ rejected: false }) + "\\n");
      } catch (err) {
        const cause = err && typeof err === "object" && "cause" in err ? err.cause : undefined;
        const details = cause && typeof cause === "object" && "details" in cause ? cause.details : undefined;
        process.stdout.write(JSON.stringify({
          rejected: true,
          code: err?.code ?? null,
          message: err?.message ?? String(err),
          causeCode: cause?.code ?? null,
          causeReason: details?.reason ?? null
        }) + "\\n");
      }
    `;

    const isoResult = await new Promise<{ stdout: string; stderr: string; code: number | null }>(
      (resolvePromise, rejectPromise) => {
        const child = spawn(
          process.execPath,
          ["--conditions=nodetool-dev", "--import", "tsx", "--input-type=module", "-e", probeScript],
          {
            cwd: resolve(import.meta.dirname, "../../.."),
            env: {
              PATH: process.env.PATH,
              HOME: workDir,
              TMPDIR: tmpdir()
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.once("error", rejectPromise);
        child.once("close", (code) => resolvePromise({ stdout, stderr, code }));
      }
    );

    expect(isoResult.code, `stderr: ${isoResult.stderr}`).toBe(0);
    const parsedIso = JSON.parse(isoResult.stdout.trim()) as {
      rejected: boolean;
      code: string | null;
      message: string;
      causeCode: string | null;
      causeReason: string | null;
    };
    expect(parsedIso.rejected).toBe(true);
    expect(parsedIso.code).toBe("spawn_failed");
    expect(parsedIso.message).toContain("version_mismatch");
    expect(parsedIso.causeCode).toBe("daemon_not_found");
    expect(parsedIso.causeReason).toBe("version_mismatch");
    expect(existsSync(spawnMarker)).toBe(false);
  });

  it("OPUS-6: propagates NODETOOL_NODE and ELECTRON_RUN_AS_NODE=1 into daemon cold-start env under Electron-as-Node", async () => {
    const workDir = await makeTempDir("native-runtime-opus6-");
    const captureFile = join(workDir, "child-env.json");
    const dataDir = join(workDir, "data");
    await mkdir(dataDir, { recursive: true });

    const electronStub = join(workDir, "electron");
    await writeFile(electronStub, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await chmod(electronStub, 0o755);

    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        node: process.env.NODETOOL_NODE ?? null,
        runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) => p === stub.runner || p === stub.guest || p === stub.guestAssets,
      resolvePackageDir: () => null
    };

    const electronEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      NODETOOL_NODE: electronStub,
      ELECTRON_RUN_AS_NODE: "1"
    };
    expect(resolveGraphRunnerSidecarNode(electronEnv)).toMatchObject({
      status: "found",
      executable: electronStub,
      requiresRunAsNode: true
    });

    let observedDaemonEnv: Readonly<Record<string, string>> | undefined;
    const result = await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      dataDir,
      env: electronEnv,
      locatorOptions,
      ensureDaemon: async (ctx) => {
        observedDaemonEnv = ctx.daemonEnv;
      }
    });
    expect(result.status).toBe("completed");
    expect(observedDaemonEnv?.["NODETOOL_NODE"]).toBe(electronStub);
    expect(observedDaemonEnv?.["ELECTRON_RUN_AS_NODE"]).toBe("1");

    const captured = JSON.parse(await readFile(captureFile, "utf8")) as {
      node: string | null;
      runAsNode: string | null;
    };
    expect(captured.node).toBe(electronStub);
    expect(captured.runAsNode).toBe("1");

    // Electron binary without ELECTRON_RUN_AS_NODE=1 is still rejected before ensureDaemon/spawn
    await expect(
      runGraph({
        binary: stub.runner,
        graph: { nodes: [], edges: [] },
        dataDir,
        env: { PATH: process.env.PATH, NODETOOL_NODE: electronStub },
        locatorOptions,
        ensureDaemon: async () => {}
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
  });

  it("OPUS-12: preserves NODETOOL_DAEMON_ALLOW_DEV_ENV=1 and dev loader vars for daemon cold starts and strips them when unset or 0", async () => {
    const workDir = await makeTempDir("native-runtime-opus12-");
    const captureFile = join(workDir, "child-env.json");
    const dataDir = join(workDir, "data");
    await mkdir(dataDir, { recursive: true });

    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        allowDev: process.env.NODETOOL_DAEMON_ALLOW_DEV_ENV ?? null,
        ldLib: process.env.LD_LIBRARY_PATH ?? null,
        dyldLib: process.env.DYLD_LIBRARY_PATH ?? null,
        asan: process.env.ASAN_OPTIONS ?? null,
        testHook: process.env.NODETOOL_DAEMON_TEST_HOOK ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) => p === stub.runner || p === stub.guest || p === stub.guestAssets,
      resolvePackageDir: () => null
    };

    const devLoaderBaseEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      LD_LIBRARY_PATH: "/opt/dev/lib",
      DYLD_LIBRARY_PATH: "/opt/dev/dylib",
      ASAN_OPTIONS: "detect_leaks=0",
      NODETOOL_DAEMON_TEST_HOOK: "enabled",
      OPENAI_API_KEY: "sk-must-not-leak",
      NODETOOL_SIDECAR_TOKEN: "sidecar-must-not-leak"
    };

    // 1. NODETOOL_DAEMON_ALLOW_DEV_ENV="1" preserves the gate and dev/sanitizer/test vars on daemonEnv
    let allowOneDaemonEnv: Readonly<Record<string, string>> | undefined;
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      dataDir,
      env: { ...devLoaderBaseEnv, NODETOOL_DAEMON_ALLOW_DEV_ENV: "1" },
      locatorOptions,
      ensureDaemon: async (ctx) => {
        allowOneDaemonEnv = ctx.daemonEnv;
      }
    });
    expect(allowOneDaemonEnv?.["NODETOOL_DAEMON_ALLOW_DEV_ENV"]).toBe("1");
    expect(allowOneDaemonEnv?.["LD_LIBRARY_PATH"]).toBe("/opt/dev/lib");
    expect(allowOneDaemonEnv?.["DYLD_LIBRARY_PATH"]).toBe("/opt/dev/dylib");
    expect(allowOneDaemonEnv?.["ASAN_OPTIONS"]).toBe("detect_leaks=0");
    expect(allowOneDaemonEnv?.["NODETOOL_DAEMON_TEST_HOOK"]).toBe("enabled");
    expect(allowOneDaemonEnv?.["OPENAI_API_KEY"]).toBeUndefined();
    expect(allowOneDaemonEnv?.["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();

    // One-shot runner child still strips dev loader vars and the daemon dev gate
    const childCaptured = JSON.parse(await readFile(captureFile, "utf8")) as {
      allowDev: string | null;
      ldLib: string | null;
      dyldLib: string | null;
      asan: string | null;
      testHook: string | null;
    };
    expect(childCaptured).toEqual({
      allowDev: null,
      ldLib: null,
      dyldLib: null,
      asan: null,
      testHook: null
    });

    // 2. Unset NODETOOL_DAEMON_ALLOW_DEV_ENV strips the gate and all dev loader vars
    let unsetDaemonEnv: Readonly<Record<string, string>> | undefined;
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      dataDir,
      env: devLoaderBaseEnv,
      locatorOptions,
      ensureDaemon: async (ctx) => {
        unsetDaemonEnv = ctx.daemonEnv;
      }
    });
    expect(unsetDaemonEnv?.["NODETOOL_DAEMON_ALLOW_DEV_ENV"]).toBeUndefined();
    expect(unsetDaemonEnv?.["LD_LIBRARY_PATH"]).toBeUndefined();
    expect(unsetDaemonEnv?.["DYLD_LIBRARY_PATH"]).toBeUndefined();
    expect(unsetDaemonEnv?.["ASAN_OPTIONS"]).toBeUndefined();
    expect(unsetDaemonEnv?.["NODETOOL_DAEMON_TEST_HOOK"]).toBeUndefined();

    // 3. NODETOOL_DAEMON_ALLOW_DEV_ENV="0" strips the gate and all dev loader vars
    let zeroDaemonEnv: Readonly<Record<string, string>> | undefined;
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      dataDir,
      env: { ...devLoaderBaseEnv, NODETOOL_DAEMON_ALLOW_DEV_ENV: "0" },
      locatorOptions,
      ensureDaemon: async (ctx) => {
        zeroDaemonEnv = ctx.daemonEnv;
      }
    });
    expect(zeroDaemonEnv?.["NODETOOL_DAEMON_ALLOW_DEV_ENV"]).toBeUndefined();
    expect(zeroDaemonEnv?.["LD_LIBRARY_PATH"]).toBeUndefined();
    expect(zeroDaemonEnv?.["DYLD_LIBRARY_PATH"]).toBeUndefined();
    expect(zeroDaemonEnv?.["ASAN_OPTIONS"]).toBeUndefined();
    expect(zeroDaemonEnv?.["NODETOOL_DAEMON_TEST_HOOK"]).toBeUndefined();
  });
});

describe("OP-ARCH-16: cleanupTempDir transient retry with backoff", () => {
  it("retries transient EBUSY, EPERM, and EACCES errors with exponential backoff until removal succeeds", async () => {
    const delays: number[] = [];
    const transientCodes = ["EBUSY", "EPERM", "EACCES"] as const;
    let attempts = 0;

    const ok = await cleanupTempDir("/fake/temp-dir", {
      maxAttempts: 5,
      baseDelayMs: 10,
      remove: async () => {
        const code = transientCodes[attempts];
        attempts += 1;
        if (code !== undefined) {
          const err = new Error(`transient ${code}`) as NodeJS.ErrnoException;
          err.code = code;
          throw err;
        }
      },
      sleep: async (ms) => {
        delays.push(ms);
      }
    });

    expect(ok).toBe(true);
    expect(attempts).toBe(4);
    expect(delays).toEqual([10, 20, 40]);
  });

  it("stops after bounded maxAttempts on persistent transient errors and does not retry non-retryable errors", async () => {
    const persistentDelays: number[] = [];
    let persistentAttempts = 0;
    const persistentOk = await cleanupTempDir("/fake/locked-dir", {
      maxAttempts: 3,
      baseDelayMs: 5,
      remove: async () => {
        persistentAttempts += 1;
        const err = new Error("still busy") as NodeJS.ErrnoException;
        err.code = "EBUSY";
        throw err;
      },
      sleep: async (ms) => {
        persistentDelays.push(ms);
      }
    });
    expect(persistentOk).toBe(false);
    expect(persistentAttempts).toBe(3);
    expect(persistentDelays).toEqual([5, 10]);

    const nonRetryableDelays: number[] = [];
    let nonRetryableAttempts = 0;
    const nonRetryableOk = await cleanupTempDir("/fake/io-dir", {
      maxAttempts: 4,
      baseDelayMs: 5,
      remove: async () => {
        nonRetryableAttempts += 1;
        const err = new Error("i/o error") as NodeJS.ErrnoException;
        err.code = "EIO";
        throw err;
      },
      sleep: async (ms) => {
        nonRetryableDelays.push(ms);
      }
    });
    expect(nonRetryableOk).toBe(false);
    expect(nonRetryableAttempts).toBe(1);
    expect(nonRetryableDelays).toEqual([]);
  });

  it("removes a real temporary directory on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "native-runtime-cleanup-"));
    await writeFile(join(dir, "file.txt"), "hello", "utf8");
    const ok = await cleanupTempDir(dir);
    expect(ok).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it("F10/ASTRA-7: keeps retry sleep timers referenced in an isolated Node process until transient EBUSY retry deletes the dir", async () => {
    const targetDir = await mkdtemp(join(tmpdir(), "native-runtime-ref-cleanup-"));
    tempDirs.push(targetDir);
    await writeFile(join(targetDir, "secrets.json"), JSON.stringify({ TOKEN: "secret" }), "utf8");

    const graphRunnerUrl = pathToFileURL(
      fileURLToPath(new URL("../src/graph-runner.ts", import.meta.url))
    ).href;
    const childScript = `
      import { rm } from "node:fs/promises";
      import { cleanupTempDir } from ${JSON.stringify(graphRunnerUrl)};
      let attempts = 0;
      const ok = await cleanupTempDir(${JSON.stringify(targetDir)}, {
        maxAttempts: 3,
        baseDelayMs: 60,
        remove: async (target) => {
          attempts += 1;
          if (attempts === 1) {
            const err = new Error("transient lock");
            err.code = "EBUSY";
            throw err;
          }
          await rm(target, { recursive: true, force: true });
        }
      });
      process.stdout.write(JSON.stringify({ ok, attempts }) + "\\n");
    `;

    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", childScript],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolvePromise, rejectPromise) => {
        child.once("error", rejectPromise);
        child.once("close", (code, signal) => resolvePromise({ code, signal }));
      }
    );

    expect(exitResult, `stderr: ${stderr}`).toEqual({ code: 0, signal: null });
    expect(JSON.parse(stdout.trim())).toEqual({ ok: true, attempts: 2 });
    expect(existsSync(targetDir)).toBe(false);
  });

  it("ASTRA2-10: restricts priorityFiles to contained relative paths and rejects absolute, escaping, and symlink-parent paths", async () => {
    const outer = await makeTempDir("native-runtime-priority-outer-");
    const stagingDir = join(outer, "staging");
    const outsideDir = join(outer, "outside");
    await mkdir(stagingDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const outsideAbsTarget = join(outsideDir, "abs-target.txt");
    const outsideRelTarget = join(outer, "escape-target.txt");
    const outsideSymlinkTarget = join(outsideDir, "symlink-target.txt");
    await writeFile(outsideAbsTarget, "keep-abs", "utf8");
    await writeFile(outsideRelTarget, "keep-rel", "utf8");
    await writeFile(outsideSymlinkTarget, "keep-symlink", "utf8");
    await writeFile(join(stagingDir, "inside.txt"), "inside", "utf8");

    const removeSpy = vi.fn(async () => {});

    // 1. Absolute paths (POSIX & Windows), drive-relative, empty, NUL, and '.' rejected without touching targets.
    for (const invalidPath of [
      outsideAbsTarget,
      "/etc/passwd",
      "C:\\Windows\\secret.json",
      "C:/Windows/secret.json",
      "C:relative.json",
      "\\\\server\\share\\secret.json",
      "",
      "   ",
      "secrets\0.json",
      ".",
      "./inside.txt",
      "nested/",
      "nested//file.txt"
    ]) {
      await expect(
        cleanupTempDir(stagingDir, {
          priorityFiles: [invalidPath],
          removeFile: removeSpy,
          remove: removeSpy
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
    }
    expect(removeSpy).not.toHaveBeenCalled();
    expect(existsSync(outsideAbsTarget)).toBe(true);
    expect(await readFile(outsideAbsTarget, "utf8")).toBe("keep-abs");

    // 2. Parent traversal escaping staging dir rejected without touching targets.
    for (const traversalPath of [
      "../escape-target.txt",
      "..\\escape-target.txt",
      "sub/../../escape-target.txt",
      "sub/../inside.txt",
      ".."
    ]) {
      await expect(
        cleanupTempDir(stagingDir, {
          priorityFiles: [traversalPath],
          removeFile: removeSpy,
          remove: removeSpy
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
    }
    expect(removeSpy).not.toHaveBeenCalled();
    expect(existsSync(outsideRelTarget)).toBe(true);
    expect(await readFile(outsideRelTarget, "utf8")).toBe("keep-rel");

    // 3. Intermediate symlinked parent directory inside staging dir (and symlinked staging dir itself) rejected.
    if (process.platform !== "win32") {
      const linkedParent = join(stagingDir, "linked-parent");
      await symlink(outsideDir, linkedParent);

      await expect(
        cleanupTempDir(stagingDir, {
          priorityFiles: ["linked-parent/symlink-target.txt"]
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
      expect(existsSync(outsideSymlinkTarget)).toBe(true);
      expect(await readFile(outsideSymlinkTarget, "utf8")).toBe("keep-symlink");

      const realSub = join(stagingDir, "real-sub");
      await mkdir(realSub, { recursive: true });
      await symlink(outsideDir, join(realSub, "nested-link"));
      await expect(
        cleanupTempDir(stagingDir, {
          priorityFiles: ["real-sub/nested-link/symlink-target.txt"]
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
      expect(existsSync(outsideSymlinkTarget)).toBe(true);
      expect(await readFile(outsideSymlinkTarget, "utf8")).toBe("keep-symlink");

      const symlinkStaging = join(outer, "symlink-staging");
      await symlink(outsideDir, symlinkStaging);
      await expect(
        cleanupTempDir(`${symlinkStaging}/`, {
          priorityFiles: ["symlink-target.txt"]
        })
      ).rejects.toMatchObject({ code: "invalid_options" });
      expect(existsSync(outsideSymlinkTarget)).toBe(true);
      expect(await readFile(outsideSymlinkTarget, "utf8")).toBe("keep-symlink");
    }

    // 4. Valid relative paths strictly contained inside staging dir (including nested real dir) succeed.
    const validStaging = join(outer, "valid-staging");
    const nestedReal = join(validStaging, "nested");
    await mkdir(nestedReal, { recursive: true });
    await writeFile(join(validStaging, "secrets.json"), JSON.stringify({ TOKEN: "secret" }), "utf8");
    await writeFile(join(nestedReal, "extra.json"), "extra", "utf8");

    const removedOrder: string[] = [];
    const ok = await cleanupTempDir(validStaging, {
      priorityFiles: ["secrets.json", "nested/extra.json"],
      removeFile: async (target) => {
        removedOrder.push(target);
        await rm(target, { force: true });
      },
      remove: async (target) => {
        removedOrder.push(target);
        await rm(target, { recursive: true, force: true });
      }
    });
    expect(ok).toBe(true);
    expect(removedOrder).toEqual([
      join(validStaging, "secrets.json"),
      join(validStaging, "nested", "extra.json"),
      validStaging
    ]);
    expect(existsSync(validStaging)).toBe(false);

    // 5. runGraph rejects out-of-tree priorityFiles up front and still cleans default staged secrets.json cleanly.
    const okStub = await createNodeStubRunner(`
      process.stdout.write(JSON.stringify({
        type: "job_update",
        status: "completed",
        result: { outputs: { ok: [true] } }
      }) + "\\n");
    `);
    await expect(
      runGraph({
        binary: okStub.runner,
        graph: { nodes: [], edges: [] },
        secrets: { API_KEY: "secret" },
        noDaemon: true,
        cleanupOptions: { priorityFiles: [outsideAbsTarget] }
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
    await expect(
      runGraph({
        binary: okStub.runner,
        graph: { nodes: [], edges: [] },
        secrets: { API_KEY: "secret" },
        noDaemon: true,
        cleanupOptions: { priorityFiles: ["../escape-target.txt"] }
      })
    ).rejects.toMatchObject({ code: "invalid_options" });
    expect(existsSync(outsideAbsTarget)).toBe(true);
    expect(existsSync(outsideRelTarget)).toBe(true);

    const runResult = await runGraph({
      binary: okStub.runner,
      graph: { nodes: [], edges: [] },
      secrets: { API_KEY: "secret" },
      noDaemon: true
    });
    expect(runResult.status).toBe("completed");
  });
});

describe("PR2: resolveGraphRunnerSidecarNodeEnv", () => {
  it("validates explicit NODETOOL_NODE via resolveSidecarNode, prefers bundled Node, and refuses relative/invalid/Electron overrides", () => {
    // 1. Validated absolute executable NODETOOL_NODE override is preserved
    expect(
      resolveGraphRunnerSidecarNodeEnv(
        { NODETOOL_NODE: " /opt/node/bin/node " },
        {
          platform: "linux",
          isFile: (p) => p === "/opt/node/bin/node",
          isExecutable: (p) => p === "/opt/node/bin/node"
        }
      )
    ).toEqual({
      nodeExecutable: "/opt/node/bin/node",
      requiresRunAsNode: false
    });

    // 1b. Relative, bare, nonexistent, non-executable, and Electron NODETOOL_NODE overrides are rejected
    expect(
      resolveGraphRunnerSidecarNode(
        { NODETOOL_NODE: "./node" },
        { platform: "linux", isFile: () => true, isExecutable: () => true }
      )
    ).toMatchObject({ status: "invalid", source: "env", reason: "invalid_override" });
    expect(
      resolveGraphRunnerSidecarNodeEnv(
        { NODETOOL_NODE: "./node" },
        { platform: "linux", isFile: () => true, isExecutable: () => true }
      )
    ).toEqual({ nodeExecutable: null, requiresRunAsNode: false });

    expect(
      resolveGraphRunnerSidecarNode(
        { NODETOOL_NODE: "/opt/node/bin/not-exec" },
        {
          platform: "linux",
          isFile: (p) => p === "/opt/node/bin/not-exec",
          isExecutable: () => false
        }
      )
    ).toMatchObject({ status: "invalid", source: "env", reason: "not_executable" });

    expect(
      resolveGraphRunnerSidecarNode(
        { NODETOOL_NODE: "/Applications/Nodetool.app/Contents/MacOS/Nodetool" },
        {
          platform: "darwin",
          execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
          versions: { electron: "42.0.0" },
          isFile: () => true,
          isExecutable: () => true
        }
      )
    ).toMatchObject({ status: "invalid", source: "env", reason: "invalid_override" });

    expect(
      resolveGraphRunnerSidecarNodeEnv(
        {
          NODETOOL_NODE: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
          ELECTRON_RUN_AS_NODE: "1"
        },
        {
          platform: "darwin",
          execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
          versions: { electron: "42.0.0" },
          isFile: () => true,
          isExecutable: () => true
        }
      )
    ).toEqual({
      nodeExecutable: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
      requiresRunAsNode: true
    });

    // 2. Bundled backend runtime/node takes precedence over execPath
    expect(
      resolveGraphRunnerSidecarNodeEnv(
        { NT_BUNDLED_BACKEND_DIR: "/app/backend" },
        {
          platform: "linux",
          execPath: "/usr/bin/electron",
          versions: { electron: "42.0.0" },
          isFile: (p) => p === "/app/backend/runtime/node",
          isExecutable: (p) => p === "/app/backend/runtime/node"
        }
      )
    ).toEqual({
      nodeExecutable: "/app/backend/runtime/node",
      requiresRunAsNode: false
    });

    // 3. Electron without ELECTRON_RUN_AS_NODE=1 is refused
    expect(
      resolveGraphRunnerSidecarNodeEnv(
        {},
        {
          platform: "darwin",
          execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
          versions: { electron: "42.0.0" },
          isFile: () => true,
          isExecutable: () => true
        }
      )
    ).toEqual({
      nodeExecutable: null,
      requiresRunAsNode: false
    });

    // 4. Electron with ELECTRON_RUN_AS_NODE=1 is allowed and flags requiresRunAsNode
    expect(
      resolveGraphRunnerSidecarNodeEnv(
        { ELECTRON_RUN_AS_NODE: "1" },
        {
          platform: "darwin",
          execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
          versions: { electron: "42.0.0" },
          isFile: () => true,
          isExecutable: () => true
        }
      )
    ).toEqual({
      nodeExecutable: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
      requiresRunAsNode: true
    });

    // 5. Standard Node host uses execPath directly
    expect(
      resolveGraphRunnerSidecarNodeEnv(
        {},
        {
          platform: "linux",
          execPath: "/usr/local/bin/node",
          versions: { node: "24.0.0" },
          isFile: (p) => p === "/usr/local/bin/node",
          isExecutable: (p) => p === "/usr/local/bin/node"
        }
      )
    ).toEqual({
      nodeExecutable: "/usr/local/bin/node",
      requiresRunAsNode: false
    });
  });
});
