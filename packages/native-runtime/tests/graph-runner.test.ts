import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

async function createNodeStubRunner(body: string): Promise<{ dir: string; runner: string; guest: string }> {
  const dir = await makeTempDir("native-runtime-stub-");
  const runner = join(dir, "nodetool-graph-runner");
  const guest = join(dir, "guest.js");
  await writeFile(guest, "// stub guest bundle\n", "utf8");
  const script = `#!${process.execPath}\n${body}\n`;
  await writeFile(runner, script, { encoding: "utf8", mode: 0o755 });
  await chmod(runner, 0o755);
  return { dir, runner, guest };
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

  it("resolves runner and guest bundle together via resolveGraphRunnerRuntime", () => {
    const pkgDir = "/app/node_modules/@nodetool-ai/native-runtime-linux-x64";
    const hostDir = "/app/node_modules/@nodetool-ai/native-runtime";
    const runner = `${pkgDir}/bin/nodetool-graph-runner`;
    const guest = `${hostDir}/modules/guest.js`;
    const files = new Set([runner, guest]);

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

    await expect(
      runGraph({
        binary: "/custom/nodetool-graph-runner",
        graph: { nodes: [], edges: [] },
        locatorOptions: emptyLocator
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
      graph: { nodes: [], edges: [] }
    });
    expect(failedResult.status).toBe("failed");
    expect(failedResult.exitCode).toBe(1);
    expect(failedResult.error).toBe("bad input");

    const usageErr = await createNodeStubRunner(`
      process.stderr.write("error: unknown flag --bogus\\n");
      process.exit(2);
    `);
    await expect(
      runGraph({ binary: usageErr.runner, graph: { nodes: [], edges: [] } })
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

  it("CA6: discovers NODETOOL_DAEMON_PATH in default daemon mode, preserves explicit env override, and omits when noDaemon", async () => {
    const captureDir = await makeTempDir("native-runtime-daemon-env-");
    const captureFile = join(captureDir, "captured.json");
    const stub = await createNodeStubRunner(`
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
        daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null
      }));
      process.stdout.write(JSON.stringify({ type: "job_update", status: "completed" }) + "\\n");
    `);

    const daemonPkgDir = `/opt/@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const daemonBin = join(daemonPkgDir, "bin", daemonExe);
    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      exists: (p: string) => p === daemonBin || p === stub.guest,
      resolvePackageDir: (name: string) =>
        name === `@nodetool-ai/daemon-${process.platform}-${process.arch}` ? daemonPkgDir : null
    };

    // 1. Default daemon mode injects discovered NODETOOL_DAEMON_PATH
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({ daemonPath: daemonBin });

    // 2. Explicit env NODETOOL_DAEMON_PATH is preserved
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH, NODETOOL_DAEMON_PATH: "/explicit/nodetool-daemon" },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: "/explicit/nodetool-daemon"
    });

    // 3. noDaemon omits NODETOOL_DAEMON_PATH injection
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      noDaemon: true,
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({ daemonPath: null });

    // 4. Co-located daemon beside the runner is left to native discovery
    const colocatedDaemon = join(dirname(stub.runner), daemonExe);
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: {
        ...locatorOptions,
        exists: (p: string) => p === daemonBin || p === colocatedDaemon || p === stub.guest
      }
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({ daemonPath: null });

    // 5. modelsDb and NODETOOL_DAEMON=0 omit NODETOOL_DAEMON_PATH injection
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      sqliteDir: "/tmp/sqlite",
      modelsDb: "models.sqlite3",
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({ daemonPath: null });

    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH, NODETOOL_DAEMON: "0" },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({ daemonPath: null });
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
    const daemonPkgDir = `/opt/@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const daemonBin = join(daemonPkgDir, "bin", daemonExe);
    const locatorOptions = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/usr/bin/node",
      packageRoot: hostPkgDir,
      exists: (p: string) => p === daemonBin || p === stub.runner || p === hostGuest,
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

    // 1. Default daemon mode injects package-discovered NODETOOL_GRAPH_RUNNER_PATH alongside NODETOOL_DAEMON_PATH
    await runGraph({
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: daemonBin,
      runnerPath: stub.runner,
      guestBundle: hostGuest
    });

    // 2. Preserves explicit NODETOOL_GRAPH_RUNNER_PATH in child env
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH, NODETOOL_GRAPH_RUNNER_PATH: "/explicit/runner" },
      locatorOptions
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      daemonPath: daemonBin,
      runnerPath: "/explicit/runner",
      guestBundle: hostGuest
    });

    // 3. Co-located daemon beside the runner skips NODETOOL_GRAPH_RUNNER_PATH injection
    const colocatedDaemon = join(dirname(stub.runner), daemonExe);
    await runGraph({
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: {
        ...locatorOptions,
        exists: (p: string) =>
          p === daemonBin || p === colocatedDaemon || p === stub.runner || p === hostGuest
      }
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
    await writeFile(callerGuest, "// caller\n", "utf8");
    await writeFile(locatorGuest, "// locator\n", "utf8");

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
    await writeFile(customGuest, "// one-shot custom guest\n", "utf8");

    const daemonPkgDir = `/opt/@nodetool-ai/daemon-${process.platform}-${process.arch}`;
    const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const daemonBin = join(daemonPkgDir, "bin", daemonExe);
    const runtimePkgDir = `/opt/@nodetool-ai/native-runtime-${process.platform}-${process.arch}`;
    const runnerExe = process.platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";
    const defaultRunnerBin = join(runtimePkgDir, "bin", runnerExe);
    const defaultHostDir = "/opt/@nodetool-ai/native-runtime";
    const defaultGuest = join(defaultHostDir, "modules", "guest.js");

    const noDefaultsLocator = {
      platform: process.platform,
      arch: process.arch,
      execPath: "/missing-node/node",
      packageRoot: "/missing-host",
      exists: (p: string) => p === daemonBin || p === stub.guest || p === customGuest,
      resolvePackageDir: (name: string) =>
        name === `@nodetool-ai/daemon-${process.platform}-${process.arch}` ? daemonPkgDir : null
    };

    // 1. Custom binary + custom guestBundle with no installed defaults: --bundle passed, env not polluted
    const handle1 = await startGraphRun({
      binary: stub.runner,
      guestBundle: customGuest,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: noDefaultsLocator
    });
    expect(handle1.binary).toBe(stub.runner);
    expect(handle1.guestBundle).toBe(customGuest);
    await handle1.result;
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: customGuest,
      daemonPath: daemonBin,
      runnerPath: null,
      guestBundle: null
    });

    // 2. Custom binary only (adjacent guest.js): neither custom binary nor adjacent guest leaks into daemon env
    await runGraph({
      binary: stub.runner,
      graph: { nodes: [], edges: [] },
      env: { PATH: process.env.PATH },
      locatorOptions: noDefaultsLocator
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: stub.guest,
      daemonPath: daemonBin,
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
        p === stub.guest ||
        p === customGuest,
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
      locatorOptions: withDefaultsLocator
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: customGuest,
      daemonPath: daemonBin,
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
      locatorOptions: noDefaultsLocator
    });
    expect(JSON.parse(await readFile(captureFile, "utf8"))).toEqual({
      bundleArg: customGuest,
      daemonPath: daemonBin,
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
});
