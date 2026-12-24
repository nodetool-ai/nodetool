import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BoundedUtf8Buffer,
  buildChildToDaemonEnv,
  buildDaemonColdStartEnv,
  buildOneShotServiceEnv,
  clampTimeoutMs,
  cleanupDirectoryWithRetry,
  createLinePump,
  isSidecarCredentialEnvKey,
  MAX_TIMEOUT_MS,
  OneShotProcessError,
  runOneShotProcess,
  startOneShotProcess,
  WINDOWS_DAEMON_WMI_ENV_KEYS
} from "../src/process.js";

const tempDirs: string[] = [];
const spawnedGrandchildPids: number[] = [];

afterEach(async () => {
  for (const pid of spawnedGrandchildPids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Grandchild already exited.
    }
  }
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe("clampTimeoutMs", () => {
  it("clamps oversized finite timeouts to 2^31 - 1 and preserves disabled semantics", () => {
    expect(clampTimeoutMs(undefined)).toBeUndefined();
    expect(clampTimeoutMs(0)).toBeUndefined();
    expect(clampTimeoutMs(-500)).toBeUndefined();
    expect(clampTimeoutMs(Number.NaN)).toBeUndefined();
    expect(clampTimeoutMs(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(clampTimeoutMs(Number.NEGATIVE_INFINITY)).toBeUndefined();
    expect(clampTimeoutMs(500)).toBe(500);
    expect(clampTimeoutMs(MAX_TIMEOUT_MS)).toBe(2_147_483_647);
    expect(clampTimeoutMs(MAX_TIMEOUT_MS + 1)).toBe(2_147_483_647);
    expect(clampTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(2_147_483_647);
  });
});

describe("BoundedUtf8Buffer and createLinePump", () => {
  it("retains the UTF-8 tail without orphaned leading continuation bytes across multi-byte boundaries", () => {
    // Each rocket emoji is 4 UTF-8 bytes (F0 9F 9A 80).
    for (let cap = 1; cap <= 12; cap += 1) {
      const buf = new BoundedUtf8Buffer(cap);
      buf.push("abc🚀def中é🚀end");
      const text = buf.toString();
      expect(buf.byteLength).toBeLessThanOrEqual(cap);
      expect(buf.truncated).toBe(true);
      expect(text).not.toContain("\uFFFD");
      expect(text.endsWith("end") || cap < 3).toBe(true);
    }

    // Zero-byte cap discards input and records truncation cleanly
    const zero = new BoundedUtf8Buffer(0);
    zero.push("hello");
    expect(zero.byteLength).toBe(0);
    expect(zero.truncated).toBe(true);
    expect(zero.toString()).toBe("");
  });

  it("preserves arbitrary-length NDJSON lines in unbounded mode and caps lines cleanly in bounded mode", () => {
    const unboundedLines: string[] = [];
    const pump = createLinePump((line) => unboundedLines.push(line));
    const longPayload = JSON.stringify({ type: "output_update", value: "🚀".repeat(2000) });
    const raw = Buffer.from(`${longPayload}\r\n{"type":"job_update","status":"completed"}\n`, "utf8");
    // Feed in odd byte chunks splitting multi-byte UTF-8 characters.
    for (let i = 0; i < raw.length; i += 7) {
      pump.push(raw.subarray(i, i + 7));
    }
    pump.flush();
    expect(unboundedLines).toEqual([
      longPayload,
      '{"type":"job_update","status":"completed"}'
    ]);

    const boundedLines: string[] = [];
    const boundedPump = createLinePump((line) => boundedLines.push(line), 7);
    // 2 ASCII bytes + two 4-byte emojis = 10 bytes; cap at 7 trims trailing partial emoji cleanly.
    boundedPump.push(Buffer.from("ab🚀🚀\n", "utf8"));
    boundedPump.flush();
    expect(boundedLines).toEqual(["ab🚀"]);
    expect(boundedLines[0]).not.toContain("\uFFFD");
  });
});

describe("runOneShotProcess / startOneShotProcess fake-child matrix", () => {
  it("clamps oversized timeout > 2^31 - 1 instead of firing immediately", async () => {
    const res = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", "setTimeout(() => { process.stdout.write('ok\\n'); process.exit(0); }, 80);"],
      timeoutMs: 3_000_000_000
    });
    expect(res.spawned).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.terminationReason).toBe("none");
    expect(res.timedOut).toBe(false);
    expect(res.stdout).toBe("ok\n");
  });

  it("caps post-exit pipe wait and destroys lingering streams when a grandchild holds stdout open", async () => {
    const script = [
      'const { spawn } = require("node:child_process");',
      'const grand = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000);"], {',
      '  detached: true,',
      '  stdio: ["ignore", process.stdout, process.stderr]',
      '});',
      'process.stdout.write("GRANDCHILD:" + grand.pid + "\\n");',
      'grand.unref();',
      'process.exit(0);'
    ].join("\n");

    const startedAt = Date.now();
    const res = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", script],
      postExitCloseGraceMs: 250
    });
    const elapsedMs = Date.now() - startedAt;

    const match = /GRANDCHILD:(\d+)/.exec(res.stdout);
    if (match?.[1]) {
      spawnedGrandchildPids.push(Number(match[1]));
    }

    expect(res.exitCode).toBe(0);
    expect(res.pipeCloseTimedOut).toBe(true);
    expect(res.stdout).toContain("GRANDCHILD:");
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("streams lossless NDJSON stdout lines while bounding multi-byte UTF-8 stdout and stderr tails", async () => {
    const streamedStdout: string[] = [];
    const streamedStderr: string[] = [];
    const script = [
      'const payload = "🚀".repeat(400);',
      'for (let i = 0; i < 40; i += 1) {',
      '  process.stdout.write(JSON.stringify({ idx: i, data: payload }) + "\\n");',
      '  process.stderr.write("err-" + i + "-" + "中".repeat(120) + "\\n");',
      '}'
    ].join("\n");

    const res = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", script],
      maxStdoutBytes: 512,
      maxStderrBytes: 256,
      onStdoutLine: (line) => streamedStdout.push(line),
      onStderrLine: (line) => streamedStderr.push(line)
    });

    expect(res.exitCode).toBe(0);
    expect(streamedStdout).toHaveLength(40);
    for (let i = 0; i < 40; i += 1) {
      const parsed = JSON.parse(streamedStdout[i] ?? "") as { idx: number; data: string };
      expect(parsed.idx).toBe(i);
      expect(parsed.data).toBe("🚀".repeat(400));
    }
    expect(streamedStderr).toHaveLength(40);
    expect(res.stdoutTruncated).toBe(true);
    expect(res.stderrTruncated).toBe(true);
    expect(Buffer.byteLength(res.stdout, "utf8")).toBeLessThanOrEqual(512);
    expect(Buffer.byteLength(res.stderr, "utf8")).toBeLessThanOrEqual(256);
    expect(res.stdout).not.toContain("\uFFFD");
    expect(res.stderr).not.toContain("\uFFFD");
  });

  it.skipIf(process.platform === "win32")(
    "escalates ignored SIGTERM to SIGKILL on timeout",
    async () => {
      const script = [
        'process.on("SIGTERM", () => { process.stderr.write("ignored-sigterm\\n"); });',
        'process.stdout.write("ready\\n");',
        'setInterval(() => {}, 1000);'
      ].join("\n");

      const res = await runOneShotProcess({
        binary: process.execPath,
        args: ["-e", script],
        timeoutMs: 120,
        killGraceMs: 150
      });

      expect(res.spawned).toBe(true);
      expect(res.terminationReason).toBe("timeout");
      expect(res.timedOut).toBe(true);
      expect(res.aborted).toBe(false);
      expect(res.signal).toBe("SIGKILL");
      expect(res.stderr).toContain("ignored-sigterm");
    }
  );

  it("supports cooperative stdin-close shutdown with grace before forced signals", async () => {
    const controller = new AbortController();
    const script = [
      'process.stdin.resume();',
      'process.stdin.on("end", () => {',
      '  process.stdout.write("graceful-stdin-eof\\n");',
      '  process.exit(0);',
      '});',
      'process.stdout.write("ready\\n");'
    ].join("\n");

    const res = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", script],
      signal: controller.signal,
      cooperativeShutdown: true,
      cooperativeGraceMs: 1_000,
      killGraceMs: 500,
      onStdoutLine: (line) => {
        if (line === "ready") {
          controller.abort();
        }
      }
    });

    expect(res.terminationReason).toBe("abort");
    expect(res.aborted).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.signal).toBeNull();
    expect(res.stdout).toContain("graceful-stdin-eof");
  });

  it.skipIf(process.platform === "win32")(
    "escalates cooperative shutdown to SIGTERM -> SIGKILL when child ignores stdin close, and preserves first timeout reason on late abort",
    async () => {
      const controller = new AbortController();
      const script = [
        'process.stdin.resume();',
        'process.stdin.on("end", () => { process.stderr.write("ignored-stdin-eof\\n"); });',
        'process.on("SIGTERM", () => { process.stderr.write("ignored-sigterm\\n"); });',
        'process.stdout.write("ready\\n");',
        'setInterval(() => {}, 1000);'
      ].join("\n");

      const handle = startOneShotProcess({
        binary: process.execPath,
        args: ["-e", script],
        signal: controller.signal,
        timeoutMs: 80,
        cooperativeShutdown: true,
        cooperativeGraceMs: 120,
        killGraceMs: 120,
        onStderrLine: (line) => {
          // Abort AFTER timeout has already started shutdown; first reason ("timeout") must win.
          if (line === "ignored-stdin-eof") {
            controller.abort();
          }
        }
      });

      const res = await handle.result;
      expect(res.terminationReason).toBe("timeout");
      expect(res.timedOut).toBe(true);
      expect(res.aborted).toBe(false);
      expect(res.signal).toBe("SIGKILL");
      expect(res.stderr).toContain("ignored-stdin-eof");
      expect(res.stderr).toContain("ignored-sigterm");
    }
  );

  it("supports handle.cancel() and records terminationReason: cancel", async () => {
    const handle = startOneShotProcess({
      binary: process.execPath,
      args: ["-e", 'process.stdout.write("alive\\n"); setInterval(() => {}, 1000);'],
      killGraceMs: 150,
      onStdoutLine: (line) => {
        if (line === "alive") {
          void handle.cancel(150);
        }
      }
    });
    const res = await handle.result;
    expect(res.spawned).toBe(true);
    expect(res.terminationReason).toBe("cancel");
    expect(res.cancelled).toBe(true);
    expect(res.aborted).toBe(false);
    expect(res.timedOut).toBe(false);
  });

  it("does not spawn child on pre-launch AbortSignal and tracks first termination reason on mid-run abort", async () => {
    const dir = await mkdtemp(join(tmpdir(), "native-services-abort-"));
    tempDirs.push(dir);
    const markerFile = join(dir, "spawned.txt");

    // Pre-launch abort
    const preAborted = new AbortController();
    preAborted.abort();
    const preResult = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(markerFile)}, "ran");`],
      signal: preAborted.signal
    });
    expect(preResult.spawned).toBe(false);
    expect(preResult.terminationReason).toBe("abort");
    expect(preResult.aborted).toBe(true);
    expect(existsSync(markerFile)).toBe(false);

    // Mid-run abort fires first; subsequent timeout does not overwrite terminationReason
    const midController = new AbortController();
    const midHandle = startOneShotProcess({
      binary: process.execPath,
      args: [
        "-e",
        'process.on("SIGTERM", () => {}); process.stdout.write("go\\n"); setInterval(() => {}, 1000);'
      ],
      signal: midController.signal,
      timeoutMs: 300,
      killGraceMs: 150,
      onStdoutLine: (line) => {
        if (line === "go") {
          midController.abort();
        }
      }
    });
    const midResult = await midHandle.result;
    expect(midResult.spawned).toBe(true);
    expect(midResult.terminationReason).toBe("abort");
    expect(midResult.aborted).toBe(true);
    expect(midResult.timedOut).toBe(false);
  });

  it("records callback_error and terminates the child when onStdoutLine throws", async () => {
    const res = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", 'process.stdout.write("boom\\n"); setInterval(() => {}, 1000);'],
      killGraceMs: 150,
      onStdoutLine: () => {
        throw new Error("parser exploded");
      }
    });

    expect(res.terminationReason).toBe("callback_error");
    expect(res.callbackError?.message).toBe("parser exploded");
  });

  it("rejects with OneShotProcessError(binary_not_found) when binary does not exist", async () => {
    await expect(
      runOneShotProcess({
        binary: "/nonexistent/nodetool-missing-binary-for-test",
        args: []
      })
    ).rejects.toMatchObject({
      name: "OneShotProcessError",
      code: "binary_not_found"
    });
    try {
      await runOneShotProcess({
        binary: "/nonexistent/nodetool-missing-binary-for-test",
        args: []
      });
    } catch (error) {
      expect(error).toBeInstanceOf(OneShotProcessError);
    }
  });
});

describe("cleanupDirectoryWithRetry", () => {
  it("retries transient EBUSY, EPERM, and EACCES with bounded backoff and succeeds", async () => {
    const transient = ["EBUSY", "EPERM", "EACCES"];
    let calls = 0;
    const delays: number[] = [];

    await cleanupDirectoryWithRetry("/tmp/fake-locked-dir", {
      maxAttempts: 5,
      initialDelayMs: 10,
      maxDelayMs: 25,
      backoffFactor: 2,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
      rmFn: async () => {
        const code = transient[calls];
        calls += 1;
        if (code !== undefined) {
          const err = new Error(`transient ${code}`) as NodeJS.ErrnoException;
          err.code = code;
          throw err;
        }
      }
    });

    expect(calls).toBe(4);
    expect(delays).toEqual([10, 20, 25]);
  });

  it("treats ENOENT as success, fails fast on non-transient errors, and removes real directories", async () => {
    let enoentCalls = 0;
    await cleanupDirectoryWithRetry("/tmp/already-gone", {
      rmFn: async () => {
        enoentCalls += 1;
        const err = new Error("missing") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
    });
    expect(enoentCalls).toBe(1);

    let fatalCalls = 0;
    await expect(
      cleanupDirectoryWithRetry("/tmp/read-only", {
        maxAttempts: 5,
        sleepFn: async () => {},
        rmFn: async () => {
          fatalCalls += 1;
          const err = new Error("read-only fs") as NodeJS.ErrnoException;
          err.code = "EROFS";
          throw err;
        }
      })
    ).rejects.toThrow("read-only fs");
    expect(fatalCalls).toBe(1);

    // Exhausted retries propagate by default and succeed quietly when bestEffort: true
    await expect(
      cleanupDirectoryWithRetry("/tmp/still-busy", {
        maxAttempts: 2,
        sleepFn: async () => {},
        rmFn: async () => {
          const err = new Error("busy") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        }
      })
    ).rejects.toThrow("busy");

    await expect(
      cleanupDirectoryWithRetry("/tmp/still-busy", {
        maxAttempts: 2,
        bestEffort: true,
        sleepFn: async () => {},
        rmFn: async () => {
          const err = new Error("busy") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        }
      })
    ).resolves.toBeUndefined();

    // Real filesystem cleanup
    const dir = await mkdtemp(join(tmpdir(), "native-services-cleanup-"));
    await writeFile(join(dir, "file.txt"), "data", "utf8");
    await cleanupDirectoryWithRetry(dir);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("per-service environment allowlist builders", () => {
  const pollutedEnv: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/alice",
    TMPDIR: "/tmp",
    LANG: "en_US.UTF-8",
    SECRETS_MASTER_KEY: "super-secret-master-key",
    NODETOOL_DATA_DIR: "/Users/alice/.local/share/nodetool",
    PROJECTS_DIR: "/Users/alice/projects",
    VECTORSTORE_DB_PATH: "/Users/alice/vectors.db",
    NODETOOL_GRAPH_RUNNER_PATH: "/opt/nodetool-graph-runner",
    NODETOOL_GUEST_BUNDLE: "/opt/guest.js",
    NODETOOL_DAEMON_PATH: "/opt/nodetool-daemon",
    NODETOOL_SIDECAR_TOKEN: "sidecar-bearer-token-secret",
    NODETOOL_SIDECAR_URL: "http://127.0.0.1:41234",
    NODETOOL_SIDECAR_FAL_ORIGIN: "http://127.0.0.1:49999",
    OPENAI_API_KEY: "sk-live-secret",
    ANTHROPIC_API_KEY: "sk-ant-secret",
    FAL_KEY: "fal-secret",
    DISPLAY: ":0",
    WGPU_BACKEND: "vulkan"
  };

  it("keeps SECRETS_MASTER_KEY for daemon cold starts and strips NODETOOL_SIDECAR_* and provider keys", () => {
    expect(WINDOWS_DAEMON_WMI_ENV_KEYS).toHaveLength(12);
    expect(isSidecarCredentialEnvKey("NODETOOL_SIDECAR_TOKEN")).toBe(true);
    expect(isSidecarCredentialEnvKey("nodetool_sidecar_url")).toBe(true);
    expect(isSidecarCredentialEnvKey("NODETOOL_DATA_DIR")).toBe(false);

    const env = buildDaemonColdStartEnv({
      baseEnv: pollutedEnv,
      platform: "linux",
      allowExtraKeys: ["NODETOOL_SIDECAR_TOKEN"],
      overrides: {
        NODETOOL_SIDECAR_URL: "http://127.0.0.1:9999",
        NODETOOL_NODE: "/usr/local/bin/node"
      }
    });

    expect(env["SECRETS_MASTER_KEY"]).toBe("super-secret-master-key");
    expect(env["PATH"]).toBe("/usr/bin:/bin");
    expect(env["NODETOOL_DATA_DIR"]).toBe("/Users/alice/.local/share/nodetool");
    expect(env["PROJECTS_DIR"]).toBe("/Users/alice/projects");
    expect(env["VECTORSTORE_DB_PATH"]).toBe("/Users/alice/vectors.db");
    expect(env["NODETOOL_NODE"]).toBe("/usr/local/bin/node");

    expect(env["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(env["NODETOOL_SIDECAR_URL"]).toBeUndefined();
    expect(env["NODETOOL_SIDECAR_FAL_ORIGIN"]).toBeUndefined();
    expect(env["OPENAI_API_KEY"]).toBeUndefined();
    expect(env["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(env["FAL_KEY"]).toBeUndefined();
  });

  it("builds narrow one-shot service env excluding SECRETS_MASTER_KEY and inherited sidecar creds unless explicitly granted", () => {
    const envDefault = buildOneShotServiceEnv({
      baseEnv: pollutedEnv,
      platform: "linux",
      nodeBinary: "/usr/local/bin/node"
    });
    expect(envDefault["PATH"]).toBe("/usr/bin:/bin");
    expect(envDefault["DISPLAY"]).toBe(":0");
    expect(envDefault["WGPU_BACKEND"]).toBe("vulkan");
    expect(envDefault["NODETOOL_NODE"]).toBe("/usr/local/bin/node");
    expect(envDefault["SECRETS_MASTER_KEY"]).toBeUndefined();
    expect(envDefault["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(envDefault["NODETOOL_SIDECAR_URL"]).toBeUndefined();
    expect(envDefault["OPENAI_API_KEY"]).toBeUndefined();

    const envWithJobSidecar = buildOneShotServiceEnv({
      baseEnv: pollutedEnv,
      platform: "linux",
      sidecarToken: "job-scoped-token",
      sidecarUrl: "http://127.0.0.1:45555"
    });
    expect(envWithJobSidecar["NODETOOL_SIDECAR_TOKEN"]).toBe("job-scoped-token");
    expect(envWithJobSidecar["NODETOOL_SIDECAR_URL"]).toBe("http://127.0.0.1:45555");
    expect(envWithJobSidecar["NODETOOL_SIDECAR_FAL_ORIGIN"]).toBeUndefined();
    expect(envWithJobSidecar["SECRETS_MASTER_KEY"]).toBeUndefined();
  });

  it("builds child-to-daemon env excluding sidecar credentials and clearing NODETOOL_DAEMON_PATH when daemon is disabled", () => {
    const active = buildChildToDaemonEnv({
      baseEnv: pollutedEnv,
      platform: "linux",
      daemonPath: "/managed/nodetool-daemon",
      nodeBinary: "/usr/local/bin/node"
    });
    expect(active["NODETOOL_DAEMON_PATH"]).toBe("/managed/nodetool-daemon");
    expect(active["NODETOOL_NODE"]).toBe("/usr/local/bin/node");
    expect(active["SECRETS_MASTER_KEY"]).toBeUndefined();
    expect(active["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(active["OPENAI_API_KEY"]).toBeUndefined();

    // Opt-in master key when child may cold-start daemon
    const withMasterKey = buildChildToDaemonEnv({
      baseEnv: pollutedEnv,
      platform: "linux",
      includeMasterKey: true
    });
    expect(withMasterKey["SECRETS_MASTER_KEY"]).toBe("super-secret-master-key");
    expect(withMasterKey["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();

    // DATABASE_URL or NODETOOL_DAEMON=0 clears NODETOOL_DAEMON_PATH
    const disabledByDbUrl = buildChildToDaemonEnv({
      baseEnv: { ...pollutedEnv, DATABASE_URL: "postgres://user:pass@localhost/nodetool" },
      platform: "linux",
      daemonPath: "/managed/nodetool-daemon"
    });
    expect(disabledByDbUrl["NODETOOL_DAEMON"]).toBe("0");
    expect(disabledByDbUrl["NODETOOL_DAEMON_PATH"]).toBeUndefined();

    // Windows case-insensitive matching strips lowercase sidecar creds and keeps Path/SystemRoot
    const winEnv = buildDaemonColdStartEnv({
      baseEnv: {
        Path: "C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        secrets_master_key: "win-master",
        nodetool_sidecar_token: "leaked",
        OPENAI_API_KEY: "sk-win"
      },
      platform: "win32"
    });
    expect(winEnv["Path"]).toBe("C:\\Windows\\System32");
    expect(winEnv["SystemRoot"]).toBe("C:\\Windows");
    expect(winEnv["secrets_master_key"]).toBe("win-master");
    expect(winEnv["nodetool_sidecar_token"]).toBeUndefined();
    expect(winEnv["OPENAI_API_KEY"]).toBeUndefined();
  });
});
