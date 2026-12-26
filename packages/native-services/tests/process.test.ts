import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BoundedUtf8Buffer,
  buildChildToDaemonEnv,
  buildDaemonColdStartEnv,
  buildOneShotServiceEnv,
  buildWindowsDaemonWmiEnv,
  clampTimeoutMs,
  CleanupDirectoryError,
  cleanupDirectoryWithRetry,
  createLinePump,
  DAEMON_ABSOLUTE_PATH_ENV_KEYS,
  DAEMON_COLD_START_ENV_KEYS,
  DAEMON_COLD_START_ENV_KEY_SET,
  DAEMON_DEV_LOADER_ENV_KEYS,
  DEFAULT_MAX_LINE_BYTES,
  isDaemonAbsolutePathEnvKey,
  isDevLoaderEnvKey,
  isSidecarCredentialEnvKey,
  isValidAbsoluteEnvPath,
  MAX_TIMEOUT_MS,
  OneShotProcessError,
  runOneShotProcess,
  startOneShotProcess,
  WINDOWS_DAEMON_WMI_ENV_KEYS
} from "../src/process.js";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const DIST_PROCESS_URL = pathToFileURL(resolve(TESTS_DIR, "..", "dist", "process.js")).href;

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

  it("enforces maxLineBytes (default 16 MiB) in createLinePump error mode and caps lines cleanly in truncate mode", () => {
    expect(DEFAULT_MAX_LINE_BYTES).toBe(16 * 1024 * 1024);

    const streamedLines: string[] = [];
    const pump = createLinePump((line) => streamedLines.push(line));
    const longPayload = JSON.stringify({ type: "output_update", value: "🚀".repeat(2000) });
    const raw = Buffer.from(`${longPayload}\r\n{"type":"job_update","status":"completed"}\n`, "utf8");
    // Feed in odd byte chunks splitting multi-byte UTF-8 characters.
    for (let i = 0; i < raw.length; i += 7) {
      pump.push(raw.subarray(i, i + 7));
    }
    pump.flush();
    expect(pump.overflowed).toBe(false);
    expect(streamedLines).toEqual([
      longPayload,
      '{"type":"job_update","status":"completed"}'
    ]);

    // Strict error mode drops buffered bytes on overflow, calls onOverflow once, and discards remaining bytes
    const strictLines: string[] = [];
    const overflowCalls: Array<{ readonly limit: number; readonly observed: number }> = [];
    const strictPump = createLinePump(
      (line) => strictLines.push(line),
      {
        maxLineBytes: 16,
        overflowMode: "error",
        onOverflow: (limit, observed) => overflowCalls.push({ limit, observed })
      }
    );
    strictPump.push(Buffer.from("0123456789abcdef\r\n", "utf8")); // Exact 16-byte line succeeds
    expect(strictLines).toEqual(["0123456789abcdef"]);
    expect(strictPump.overflowed).toBe(false);

    strictPump.push(Buffer.from("1234567890", "utf8"));
    strictPump.push(Buffer.from("abcdefghij", "utf8")); // Exceeds 16 bytes across chunks
    strictPump.push(Buffer.from("more-ignored\nnext-ignored\n", "utf8"));
    strictPump.flush();
    expect(strictPump.overflowed).toBe(true);
    expect(overflowCalls).toEqual([{ limit: 16, observed: 20 }]);
    expect(strictLines).toEqual(["0123456789abcdef"]);

    // Invalid maxLineBytes rejected
    expect(() => createLinePump(() => {}, { maxLineBytes: 0, overflowMode: "error" })).toThrow(
      RangeError
    );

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

  it("OPUS-8: ignores late abort arriving during post-exit pipe drain after clean exit code 0", async () => {
    const controller = new AbortController();
    const script = [
      'const { spawn } = require("node:child_process");',
      'const grand = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000);"], {',
      '  detached: true,',
      '  stdio: ["ignore", process.stdout, process.stderr]',
      '});',
      'process.stdout.write("GRANDCHILD:" + grand.pid + "\\n");',
      'grand.unref();',
      'process.exit(0);'
    ].join("\n");

    let grandPid: number | null = null;
    let resolveGrandPid!: (pid: number) => void;
    const grandPidReady = new Promise<number>((res) => {
      resolveGrandPid = res;
    });

    const handle = startOneShotProcess({
      binary: process.execPath,
      args: ["-e", script],
      signal: controller.signal,
      postExitCloseGraceMs: 2_000,
      onStdoutLine: (line) => {
        const match = /^GRANDCHILD:(\d+)$/.exec(line);
        if (match?.[1] && grandPid === null) {
          grandPid = Number(match[1]);
          spawnedGrandchildPids.push(grandPid);
          resolveGrandPid(grandPid);
        }
      }
    });

    let settled = false;
    void handle.result.finally(() => {
      settled = true;
    });

    const pid = await grandPidReady;
    const childPid = handle.pid;
    expect(childPid).toBeDefined();

    // Wait until the direct child has exited and been reaped while the grandchild still holds stdout open.
    const deadline = Date.now() + 3_000;
    while (!settled && Date.now() < deadline) {
      let alive = true;
      try {
        process.kill(childPid!, 0);
      } catch {
        alive = false;
      }
      if (!alive) {
        break;
      }
      await new Promise<void>((r) => setTimeout(r, 10));
    }
    // Allow one event-loop turn for the child 'exit' handler to run before firing late abort.
    await new Promise<void>((r) => setTimeout(r, 30));
    expect(settled).toBe(false);

    controller.abort();
    await new Promise<void>((r) => setTimeout(r, 20));
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Grandchild already exited.
    }

    const res = await handle.result;
    expect(res.exitCode).toBe(0);
    expect(res.terminationReason).toBe("none");
    expect(res.aborted).toBe(false);
    expect(res.pipeCloseTimedOut).toBe(false);
    expect(res.stdout).toContain(`GRANDCHILD:${pid}`);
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

  it("never triggers unhandledRejection on synchronous spawn() errors when async cleanup runs before awaiting proc.result (F7)", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const tempDir = await mkdtemp(join(tmpdir(), "native-services-sync-spawn-"));
      tempDirs.push(tempDir);
      const secretsFile = join(tempDir, "secrets.json");
      await writeFile(secretsFile, '{"secret":"top-secret"}', "utf8");

      // NUL byte in cwd triggers a synchronous TypeError inside child_process.spawn().
      const proc = startOneShotProcess({
        binary: process.execPath,
        args: ["-e", "process.exit(0)"],
        cwd: `${tempDir}\0invalid`
      });
      expect(proc.spawned).toBe(false);

      // Perform multi-turn async filesystem cleanup BEFORE awaiting proc.result.
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
      const cleanup = await cleanupDirectoryWithRetry(tempDir, {
        priorityFiles: ["secrets.json"]
      });
      expect(cleanup.removed).toBe(true);
      expect(existsSync(tempDir)).toBe(false);

      // Awaiting proc.result must still reject with OneShotProcessError("spawn_failed").
      await expect(proc.result).rejects.toMatchObject({
        name: "OneShotProcessError",
        code: "spawn_failed"
      });
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("terminates child and discards remaining bytes on stdout single-line maxLineBytes overflow even when maxStdoutBytes is 0 (F14)", async () => {
    const seenLines: string[] = [];
    const script = [
      'process.stdout.write(JSON.stringify({ ok: 1 }) + "\\n");',
      'const chunk = "A".repeat(128);',
      'const timer = setInterval(() => { process.stdout.write(chunk); }, 5);',
      'setTimeout(() => { clearInterval(timer); process.exit(0); }, 5000);'
    ].join("\n");

    const res = await runOneShotProcess({
      binary: process.execPath,
      args: ["-e", script],
      maxStdoutBytes: 0,
      maxLineBytes: 256,
      killGraceMs: 150,
      onStdoutLine: (line) => seenLines.push(line)
    });

    expect(seenLines).toEqual(['{"ok":1}']);
    expect(res.terminationReason).toBe("line_overflow");
    expect(res.lineOverflowed).toBe(true);
    expect(res.protocolError?.message).toContain("maxLineBytes (256 bytes)");
    expect(res.stdout).toBe("");

    // Valid multi-chunk UTF-8 record under maxLineBytes succeeds with maxStdoutBytes: 0
    const validLines: string[] = [];
    const validPayload = JSON.stringify({ ok: true, emoji: "🚀".repeat(50) });
    const validRes = await runOneShotProcess({
      binary: process.execPath,
      args: [
        "-e",
        `const buf = Buffer.from(${JSON.stringify(`${validPayload}\n`)}, "utf8");
         for (let i = 0; i < buf.length; i += 11) { process.stdout.write(buf.subarray(i, i + 11)); }`
      ],
      maxStdoutBytes: 0,
      maxLineBytes: 1024,
      onStdoutLine: (line) => validLines.push(line)
    });
    expect(validRes.exitCode).toBe(0);
    expect(validRes.lineOverflowed).toBe(false);
    expect(validRes.terminationReason).toBe("none");
    expect(validLines).toEqual([validPayload]);

    expect(() =>
      startOneShotProcess({
        binary: process.execPath,
        args: [],
        maxLineBytes: 0
      })
    ).toThrow(RangeError);
  });
});

describe("cleanupDirectoryWithRetry", () => {
  it("retries transient EBUSY, EPERM, and EACCES with bounded backoff and returns structured outcome", async () => {
    const transient = ["EBUSY", "EPERM", "EACCES"];
    let calls = 0;
    const delays: number[] = [];

    const result = await cleanupDirectoryWithRetry("/tmp/fake-locked-dir", {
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

    expect(result).toEqual({ removed: true, failedTargets: [], attempts: 4 });
    expect(calls).toBe(4);
    expect(delays).toEqual([10, 20, 25]);
  });

  it("unlinks contained relative priorityFiles before recursive deletion and returns or throws sanitized failures (F11 / ASTRA2-11)", async () => {
    const order: string[] = [];
    const okResult = await cleanupDirectoryWithRetry("/tmp/secret-stage-dir", {
      priorityFiles: ["secrets.json", "nested/token.json"],
      rmFileFn: async (target) => {
        order.push(`file:${target}`);
      },
      rmFn: async (target) => {
        order.push(`dir:${target}`);
      }
    });
    expect(okResult).toEqual({ removed: true, failedTargets: [], attempts: 1 });
    expect(order).toEqual([
      `file:${join("/tmp/secret-stage-dir", "secrets.json")}`,
      `file:${join("/tmp/secret-stage-dir", "nested", "token.json")}`,
      "dir:/tmp/secret-stage-dir"
    ]);

    const stagingCanary = "/Users/alice/private-tenant/stage-99";
    const secretFileCanary = "tenant-secret-canary-42.json";
    const nestedRawCauseCanary = "RAW_CAUSE_SECRET_TOKEN_XYZ";

    const makeLeakyFsError = (code: string, targetDesc: string): NodeJS.ErrnoException => {
      const innerCause = new Error(
        `nested raw cause for ${stagingCanary}/${secretFileCanary} (${nestedRawCauseCanary})`
      );
      const err = new Error(
        `${code}: unlink '${targetDesc}' (${nestedRawCauseCanary})`,
        { cause: innerCause }
      ) as NodeJS.ErrnoException & { extraDetail?: string };
      err.code = code;
      err.path = targetDesc;
      err.syscall = "unlink";
      err.extraDetail = `${stagingCanary}/${secretFileCanary}`;
      return err;
    };

    const collectStringsRecursively = (root: unknown): string[] => {
      const seen = new Set<unknown>();
      const collected: string[] = [];
      const visit = (value: unknown): void => {
        if (typeof value === "string") {
          collected.push(value);
          return;
        }
        if (value === null || (typeof value !== "object" && typeof value !== "function")) {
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
        for (const val of Object.values(value)) {
          visit(val);
        }
        for (const key of Reflect.ownKeys(value)) {
          if (typeof key === "string") {
            collected.push(key);
          }
          const desc = Object.getOwnPropertyDescriptor(value, key);
          if (desc && "value" in desc) {
            visit(desc.value);
          }
        }
      };
      visit(root);
      return collected;
    };

    const assertNoCanaryLeak = (target: unknown, errObj: CleanupDirectoryError): void => {
      expect(errObj.cause).toBeUndefined();
      expect("cause" in errObj).toBe(false);
      expect(Object.keys(errObj).sort()).toEqual(["attempts", "code", "failedTargets", "name"]);

      const allStrings = [
        errObj.message,
        JSON.stringify(errObj),
        JSON.stringify(target),
        ...Object.values(errObj).map((v) => JSON.stringify(v)),
        ...collectStringsRecursively(target)
      ].join("\n");

      for (const forbidden of [
        stagingCanary,
        "/Users/alice",
        "private-tenant",
        "stage-99",
        secretFileCanary,
        nestedRawCauseCanary
      ]) {
        expect(allStrings).not.toContain(forbidden);
      }
    };

    // Persistent EBUSY reports sanitized fields only (never leaks dirPath, secret filename, or raw causes)
    const failedResult = await cleanupDirectoryWithRetry(stagingCanary, {
      maxAttempts: 2,
      priorityFiles: [secretFileCanary],
      sleepFn: async () => {},
      rmFileFn: async () => {
        throw makeLeakyFsError("EBUSY", `${stagingCanary}/${secretFileCanary}`);
      },
      rmFn: async () => {
        throw makeLeakyFsError("EBUSY", stagingCanary);
      }
    });
    expect(failedResult.removed).toBe(false);
    expect(failedResult.failedTargets).toEqual(["priority_file", "staging_dir"]);
    expect(failedResult.attempts).toBe(2);
    expect(failedResult.code).toBe("EBUSY");
    expect(failedResult.error).toBeInstanceOf(CleanupDirectoryError);
    expect(failedResult.error?.code).toBe("EBUSY");
    expect(failedResult.error?.attempts).toBe(2);
    expect(failedResult.error?.failedTargets).toEqual(["priority_file", "staging_dir"]);
    expect(failedResult.error?.message).toContain("EBUSY");
    assertNoCanaryLeak(failedResult, failedResult.error!);

    // throwOnFailure: true throws sanitized CleanupDirectoryError with no raw cause chain
    let thrownError: unknown = null;
    try {
      await cleanupDirectoryWithRetry(stagingCanary, {
        maxAttempts: 2,
        priorityFiles: [secretFileCanary],
        throwOnFailure: true,
        sleepFn: async () => {},
        rmFileFn: async () => {
          throw makeLeakyFsError("EPERM", `${stagingCanary}/${secretFileCanary}`);
        },
        rmFn: async () => {
          throw makeLeakyFsError("EPERM", stagingCanary);
        }
      });
    } catch (error) {
      thrownError = error;
    }
    expect(thrownError).toBeInstanceOf(CleanupDirectoryError);
    const cleanupErr = thrownError as CleanupDirectoryError;
    expect(cleanupErr.code).toBe("EPERM");
    expect(cleanupErr.attempts).toBe(2);
    expect(cleanupErr.failedTargets).toEqual(["priority_file", "staging_dir"]);
    expect(cleanupErr.message).toContain("EPERM");
    assertNoCanaryLeak(cleanupErr, cleanupErr);

    // When only directory removal fails (no priority file failure), failedTargets is ["staging_dir"]
    const dirOnlyFail = await cleanupDirectoryWithRetry(stagingCanary, {
      maxAttempts: 1,
      rmFn: async () => {
        throw makeLeakyFsError("/Users/alice/bad-code-leak", stagingCanary);
      }
    });
    expect(dirOnlyFail.removed).toBe(false);
    expect(dirOnlyFail.failedTargets).toEqual(["staging_dir"]);
    expect(dirOnlyFail.code).toBeUndefined();
    expect(dirOnlyFail.error).toBeInstanceOf(CleanupDirectoryError);
    expect(dirOnlyFail.error?.code).toBeUndefined();
    assertNoCanaryLeak(dirOnlyFail, dirOnlyFail.error!);
  });

  it("ASTRA2-10: restricts priorityFiles to contained relative paths and rejects absolute, traversal, and symlinked parent paths", async () => {
    const outer = await mkdtemp(join(tmpdir(), "native-services-priority-outer-"));
    tempDirs.push(outer);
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

    const rmFileSpy = vi.fn(async () => {});
    const rmDirSpy = vi.fn(async () => {});

    // 1. Absolute paths (outside or inside staging dir), drive-relative, UNC, empty, NUL, and '.' rejected
    for (const invalidPath of [
      outsideAbsTarget,
      join(stagingDir, "inside.txt"),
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
        cleanupDirectoryWithRetry(stagingDir, {
          priorityFiles: [invalidPath],
          rmFileFn: rmFileSpy,
          rmFn: rmDirSpy
        })
      ).rejects.toThrow(RangeError);
    }
    expect(rmFileSpy).not.toHaveBeenCalled();
    expect(rmDirSpy).not.toHaveBeenCalled();
    expect(existsSync(outsideAbsTarget)).toBe(true);
    expect(await readFile(outsideAbsTarget, "utf8")).toBe("keep-abs");

    // 2. Parent traversal escaping staging dir rejected without touching external targets
    for (const traversalPath of [
      "../escape-target.txt",
      "..\\escape-target.txt",
      "sub/../../escape-target.txt",
      "sub/../inside.txt",
      ".."
    ]) {
      await expect(
        cleanupDirectoryWithRetry(stagingDir, {
          priorityFiles: [traversalPath],
          rmFileFn: rmFileSpy,
          rmFn: rmDirSpy
        })
      ).rejects.toThrow(RangeError);
    }
    expect(rmFileSpy).not.toHaveBeenCalled();
    expect(rmDirSpy).not.toHaveBeenCalled();
    expect(existsSync(outsideRelTarget)).toBe(true);
    expect(await readFile(outsideRelTarget, "utf8")).toBe("keep-rel");

    // 3. Intermediate symlinked parent directories and symlinked staging directory rejected before unlinking
    if (process.platform !== "win32") {
      const linkedParent = join(stagingDir, "linked-parent");
      await symlink(outsideDir, linkedParent);

      await expect(
        cleanupDirectoryWithRetry(stagingDir, {
          priorityFiles: ["linked-parent/symlink-target.txt"]
        })
      ).rejects.toThrow(RangeError);
      expect(existsSync(outsideSymlinkTarget)).toBe(true);
      expect(await readFile(outsideSymlinkTarget, "utf8")).toBe("keep-symlink");

      const realSub = join(stagingDir, "real-sub");
      await mkdir(realSub, { recursive: true });
      await symlink(outsideDir, join(realSub, "nested-link"));
      await expect(
        cleanupDirectoryWithRetry(stagingDir, {
          priorityFiles: ["real-sub/nested-link/symlink-target.txt"]
        })
      ).rejects.toThrow(RangeError);
      expect(existsSync(outsideSymlinkTarget)).toBe(true);
      expect(await readFile(outsideSymlinkTarget, "utf8")).toBe("keep-symlink");

      const symlinkStaging = join(outer, "symlink-staging");
      await symlink(outsideDir, symlinkStaging);
      await expect(
        cleanupDirectoryWithRetry(`${symlinkStaging}/`, {
          priorityFiles: ["symlink-target.txt"]
        })
      ).rejects.toThrow(RangeError);
      expect(existsSync(outsideSymlinkTarget)).toBe(true);
      expect(await readFile(outsideSymlinkTarget, "utf8")).toBe("keep-symlink");
    }

    // 4. Valid relative paths strictly contained inside a real staging dir succeed
    const validStaging = join(outer, "valid-staging");
    const nestedReal = join(validStaging, "nested");
    await mkdir(nestedReal, { recursive: true });
    await writeFile(join(validStaging, "secrets.json"), '{"k":"v"}', "utf8");
    await writeFile(join(nestedReal, "extra.json"), "extra", "utf8");

    const realOk = await cleanupDirectoryWithRetry(validStaging, {
      priorityFiles: ["secrets.json", "nested/extra.json"]
    });
    expect(realOk).toEqual({ removed: true, failedTargets: [], attempts: 1 });
    expect(existsSync(validStaging)).toBe(false);
    expect(existsSync(outsideAbsTarget)).toBe(true);
    expect(existsSync(outsideRelTarget)).toBe(true);
    expect(existsSync(outsideSymlinkTarget)).toBe(true);
  });

  it("keeps cleanup retry timers referenced so short-lived CLI processes complete transient retries before exiting (F10)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "native-services-ref-timer-"));
    tempDirs.push(dir);
    await writeFile(join(dir, "secrets.json"), '{"k":"v"}', "utf8");

    const script = [
      `import { rm } from "node:fs/promises";`,
      `import { cleanupDirectoryWithRetry } from ${JSON.stringify(DIST_PROCESS_URL)};`,
      `let tries = 0;`,
      `const res = await cleanupDirectoryWithRetry(${JSON.stringify(dir)}, {`,
      `  maxAttempts: 4,`,
      `  initialDelayMs: 60,`,
      `  rmFn: async (target, opts) => {`,
      `    tries += 1;`,
      `    if (tries === 1) {`,
      `      const err = new Error("transient busy");`,
      `      err.code = "EBUSY";`,
      `      throw err;`,
      `    }`,
      `    await rm(target, opts);`,
      `  }`,
      `});`,
      `process.stdout.write(JSON.stringify({ tries, removed: res.removed }) + "\\n");`
    ].join("\n");

    const run = await runOneShotProcess({
      binary: process.execPath,
      args: ["--input-type=module", "-e", script],
      timeoutMs: 10_000
    });
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({ tries: 2, removed: true });
    expect(existsSync(dir)).toBe(false);
  });

  it("treats ENOENT as success, fails fast on non-transient errors, and removes real directories", async () => {
    let enoentCalls = 0;
    const enoentRes = await cleanupDirectoryWithRetry("/tmp/already-gone", {
      rmFn: async () => {
        enoentCalls += 1;
        const err = new Error("missing") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
    });
    expect(enoentRes).toEqual({ removed: true, failedTargets: [], attempts: 1 });
    expect(enoentCalls).toBe(1);

    let fatalCalls = 0;
    await expect(
      cleanupDirectoryWithRetry("/tmp/read-only", {
        maxAttempts: 5,
        throwOnFailure: true,
        sleepFn: async () => {},
        rmFn: async () => {
          fatalCalls += 1;
          const err = new Error("read-only fs") as NodeJS.ErrnoException;
          err.code = "EROFS";
          throw err;
        }
      })
    ).rejects.toMatchObject({
      name: "CleanupDirectoryError",
      code: "EROFS"
    });
    expect(fatalCalls).toBe(1);

    // Exhausted retries return structured outcome when bestEffort: true (even with throwOnFailure: true)
    const bestEffortRes = await cleanupDirectoryWithRetry("/tmp/still-busy", {
      maxAttempts: 2,
      throwOnFailure: true,
      bestEffort: true,
      sleepFn: async () => {},
      rmFn: async () => {
        const err = new Error("busy") as NodeJS.ErrnoException;
        err.code = "EBUSY";
        throw err;
      }
    });
    expect(bestEffortRes.removed).toBe(false);
    expect(bestEffortRes.code).toBe("EBUSY");

    // Real filesystem cleanup with relative priorityFiles
    const dir = await mkdtemp(join(tmpdir(), "native-services-cleanup-"));
    const stagedSecret = join(dir, "secrets.json");
    await writeFile(stagedSecret, '{"api_key":"secret"}', "utf8");
    await writeFile(join(dir, "file.txt"), "data", "utf8");
    const realRes = await cleanupDirectoryWithRetry(dir, { priorityFiles: ["secrets.json"] });
    expect(realRes.removed).toBe(true);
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

  it("OPUS-6: allowlists ELECTRON_RUN_AS_NODE through buildDaemonColdStartEnv", () => {
    expect(DAEMON_COLD_START_ENV_KEYS).toContain("ELECTRON_RUN_AS_NODE");
    expect(DAEMON_COLD_START_ENV_KEY_SET.has("ELECTRON_RUN_AS_NODE")).toBe(true);

    const fromBase = buildDaemonColdStartEnv({
      baseEnv: {
        PATH: "/usr/bin:/bin",
        ELECTRON_RUN_AS_NODE: "1",
        NODETOOL_NODE: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
        OPENAI_API_KEY: "sk-must-not-leak"
      },
      platform: "darwin"
    });
    expect(fromBase["ELECTRON_RUN_AS_NODE"]).toBe("1");
    expect(fromBase["NODETOOL_NODE"]).toBe("/Applications/Nodetool.app/Contents/MacOS/Nodetool");
    expect(fromBase["OPENAI_API_KEY"]).toBeUndefined();

    const fromOverride = buildDaemonColdStartEnv({
      baseEnv: { PATH: "/usr/bin:/bin" },
      platform: "linux",
      overrides: {
        ELECTRON_RUN_AS_NODE: "1",
        NODETOOL_NODE: "/opt/nodetool/nodetool"
      }
    });
    expect(fromOverride["ELECTRON_RUN_AS_NODE"]).toBe("1");
    expect(fromOverride["NODETOOL_NODE"]).toBe("/opt/nodetool/nodetool");

    const winCaseInsensitive = buildDaemonColdStartEnv({
      baseEnv: {
        Path: "C:\\Windows\\System32",
        electron_run_as_node: "1"
      },
      platform: "win32"
    });
    expect(winCaseInsensitive["electron_run_as_node"]).toBe("1");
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

  it("gates dev/loader/sanitizer/test vars behind allowDevLoaderEnv and rejects relative runtime path overrides (F16)", () => {
    for (const wmiKey of WINDOWS_DAEMON_WMI_ENV_KEYS) {
      expect(DAEMON_COLD_START_ENV_KEY_SET.has(wmiKey.toUpperCase())).toBe(true);
    }
    expect(DAEMON_COLD_START_ENV_KEYS).toContain("SECRETS_MASTER_KEY");
    expect(DAEMON_COLD_START_ENV_KEYS).toContain("NODETOOL_DISABLE_TRIGGERS");
    expect(DAEMON_ABSOLUTE_PATH_ENV_KEYS).toContain("NODETOOL_SCHEDULER_PATH");
    expect(DAEMON_ABSOLUTE_PATH_ENV_KEYS).toContain("NODETOOL_GRAPH_RUNNER_PATH");
    expect(DAEMON_ABSOLUTE_PATH_ENV_KEYS).toContain("NODETOOL_GUEST_BUNDLE");
    expect(DAEMON_DEV_LOADER_ENV_KEYS).toContain("LD_LIBRARY_PATH");
    expect(isDevLoaderEnvKey("LD_LIBRARY_PATH")).toBe(true);
    expect(isDevLoaderEnvKey("DYLD_FALLBACK_LIBRARY_PATH")).toBe(true);
    expect(isDevLoaderEnvKey("ASAN_OPTIONS")).toBe(true);
    expect(isDevLoaderEnvKey("NODETOOL_DAEMON_TEST_KEY_STORE")).toBe(true);
    expect(isDevLoaderEnvKey("SECRETS_MASTER_KEY")).toBe(false);
    expect(isDaemonAbsolutePathEnvKey("NODETOOL_SCHEDULER_PATH")).toBe(true);
    expect(isValidAbsoluteEnvPath("/opt/bin/nodetool-scheduler", "linux")).toBe(true);
    expect(isValidAbsoluteEnvPath("./nodetool-scheduler", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("nodetool-scheduler", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("/opt/bad\0path", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("C:\\Program Files\\nodetool-daemon.exe", "win32")).toBe(true);
    expect(isValidAbsoluteEnvPath("C:relative.exe", "win32")).toBe(false);
    expect(isValidAbsoluteEnvPath("\\drive-relative.exe", "win32")).toBe(false);

    const devAndRelativeEnv: Record<string, string> = {
      PATH: "/usr/bin:/bin",
      HOME: "/Users/alice",
      LC_MESSAGES: "en_US.UTF-8",
      SECRETS_MASTER_KEY: "master-123",
      NODETOOL_DISABLE_TRIGGERS: "1",
      NODETOOL_SCHEDULER_PATH: "./relative-scheduler",
      NODETOOL_GRAPH_RUNNER_PATH: "bare-graph-runner",
      NODETOOL_GUEST_BUNDLE: "/opt/valid/guest.bin",
      LD_LIBRARY_PATH: "/tmp/evil-libs",
      DYLD_LIBRARY_PATH: "/tmp/evil-dylibs",
      DYLD_FALLBACK_LIBRARY_PATH: "/tmp/evil-fallback",
      ASAN_OPTIONS: "detect_leaks=0",
      UBSAN_OPTIONS: "print_stacktrace=1",
      LSAN_OPTIONS: "verbosity=1",
      TSAN_OPTIONS: "halt_on_error=0",
      NODETOOL_DAEMON_TEST_KEY_STORE: "none",
      NODETOOL_DAEMON_CRASH_RECOVERY_MARKER: "/tmp/marker",
      NODETOOL_SIDECAR_TOKEN: "sidecar-secret",
      OPENAI_API_KEY: "sk-secret"
    };

    // Default production mode: strips dev/loader/sanitizer/test vars AND rejects relative/bare path overrides
    const prodEnv = buildDaemonColdStartEnv({
      baseEnv: devAndRelativeEnv,
      platform: "linux",
      allowExtraKeys: ["LD_LIBRARY_PATH", "NODETOOL_DAEMON_TEST_KEY_STORE"],
      overrides: {
        ASAN_OPTIONS: "override-blocked",
        NODETOOL_GUEST_BUNDLE: "../relative-override/guest.js"
      }
    });
    expect(prodEnv["SECRETS_MASTER_KEY"]).toBe("master-123");
    expect(prodEnv["NODETOOL_DISABLE_TRIGGERS"]).toBe("1");
    expect(prodEnv["LC_MESSAGES"]).toBe("en_US.UTF-8");
    expect(prodEnv["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
    expect(prodEnv["NODETOOL_GRAPH_RUNNER_PATH"]).toBeUndefined();
    // Invalid relative override cleared the previously valid baseEnv entry instead of keeping stale value
    expect(prodEnv["NODETOOL_GUEST_BUNDLE"]).toBeUndefined();
    expect(prodEnv["LD_LIBRARY_PATH"]).toBeUndefined();
    expect(prodEnv["DYLD_LIBRARY_PATH"]).toBeUndefined();
    expect(prodEnv["DYLD_FALLBACK_LIBRARY_PATH"]).toBeUndefined();
    expect(prodEnv["ASAN_OPTIONS"]).toBeUndefined();
    expect(prodEnv["UBSAN_OPTIONS"]).toBeUndefined();
    expect(prodEnv["LSAN_OPTIONS"]).toBeUndefined();
    expect(prodEnv["TSAN_OPTIONS"]).toBeUndefined();
    expect(prodEnv["NODETOOL_DAEMON_TEST_KEY_STORE"]).toBeUndefined();
    expect(prodEnv["NODETOOL_DAEMON_CRASH_RECOVERY_MARKER"]).toBeUndefined();
    expect(prodEnv["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(prodEnv["OPENAI_API_KEY"]).toBeUndefined();

    // Explicit allowDevLoaderEnv: true forwards loader/sanitizer/test vars while keeping sidecar/API/relative-path blocks
    const devEnv = buildDaemonColdStartEnv({
      baseEnv: devAndRelativeEnv,
      platform: "linux",
      allowDevLoaderEnv: true
    });
    expect(devEnv["LD_LIBRARY_PATH"]).toBe("/tmp/evil-libs");
    expect(devEnv["DYLD_LIBRARY_PATH"]).toBe("/tmp/evil-dylibs");
    expect(devEnv["DYLD_FALLBACK_LIBRARY_PATH"]).toBe("/tmp/evil-fallback");
    expect(devEnv["ASAN_OPTIONS"]).toBe("detect_leaks=0");
    expect(devEnv["UBSAN_OPTIONS"]).toBe("print_stacktrace=1");
    expect(devEnv["LSAN_OPTIONS"]).toBe("verbosity=1");
    expect(devEnv["TSAN_OPTIONS"]).toBe("halt_on_error=0");
    expect(devEnv["NODETOOL_DAEMON_TEST_KEY_STORE"]).toBe("none");
    expect(devEnv["NODETOOL_DAEMON_CRASH_RECOVERY_MARKER"]).toBe("/tmp/marker");
    expect(devEnv["NODETOOL_GUEST_BUNDLE"]).toBe("/opt/valid/guest.bin");
    expect(devEnv["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
    expect(devEnv["NODETOOL_GRAPH_RUNNER_PATH"]).toBeUndefined();
    expect(devEnv["NODETOOL_SIDECAR_TOKEN"]).toBeUndefined();
    expect(devEnv["OPENAI_API_KEY"]).toBeUndefined();
  });

  it("ASTRA2-18: rejects leading and trailing whitespace consistently across POSIX, Windows, and WMI absolute path env overrides", () => {
    // Direct validator rejects surrounding whitespace while keeping interior spaces valid
    expect(isValidAbsoluteEnvPath(" /opt/bin/nodetool-scheduler", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("/opt/bin/nodetool-scheduler ", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("\t/opt/bin/nodetool-graph-runner", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("/opt/bin/guest.js\n", "linux")).toBe(false);
    expect(isValidAbsoluteEnvPath("/opt/My Apps/nodetool-scheduler", "linux")).toBe(true);

    expect(isValidAbsoluteEnvPath(" C:\\nodetool\\nodetool-scheduler.exe", "win32")).toBe(false);
    expect(isValidAbsoluteEnvPath("C:\\nodetool\\nodetool-graph-runner.exe ", "win32")).toBe(false);
    expect(isValidAbsoluteEnvPath("\tC:\\nodetool\\guest.js\r\n", "win32")).toBe(false);
    expect(isValidAbsoluteEnvPath("C:\\Program Files\\NodeTool\\nodetool-scheduler.exe", "win32")).toBe(true);

    // POSIX direct cold-start env drops whitespace-padded paths from both baseEnv and overrides
    const posixWhitespaceEnv = buildDaemonColdStartEnv({
      platform: "linux",
      baseEnv: {
        PATH: "/usr/bin:/bin",
        NODETOOL_SCHEDULER_PATH: " /opt/bin/nodetool-scheduler",
        NODETOOL_GRAPH_RUNNER_PATH: "/opt/bin/nodetool-graph-runner ",
        NODETOOL_GUEST_BUNDLE: "\t/opt/bin/guest.js\n",
        NODETOOL_DAEMON_PATH: "/opt/bin/nodetool-daemon"
      },
      overrides: {
        NODETOOL_DAEMON_PATH: " /opt/bin/nodetool-daemon"
      }
    });
    expect(posixWhitespaceEnv["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
    expect(posixWhitespaceEnv["NODETOOL_GRAPH_RUNNER_PATH"]).toBeUndefined();
    expect(posixWhitespaceEnv["NODETOOL_GUEST_BUNDLE"]).toBeUndefined();
    expect(posixWhitespaceEnv["NODETOOL_DAEMON_PATH"]).toBeUndefined();

    // Windows direct cold-start env AND WMI helper agree identically on surrounding whitespace vs valid paths
    const winInput: Record<string, string> = {
      PATH: "C:\\Windows\\System32",
      SYSTEMROOT: "C:\\Windows",
      SECRETS_MASTER_KEY: "win-secret-key",
      NODETOOL_SCHEDULER_PATH: " C:\\NodeTool\\nodetool-scheduler.exe",
      NODETOOL_GRAPH_RUNNER_PATH: "C:\\NodeTool\\nodetool-graph-runner.exe ",
      NODETOOL_GUEST_BUNDLE: "\tC:\\NodeTool\\guest.js\t"
    };
    const winDirect = buildDaemonColdStartEnv({ baseEnv: winInput, platform: "win32" });
    const winWmi = buildWindowsDaemonWmiEnv(winInput);

    expect(winDirect["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
    expect(winDirect["NODETOOL_GRAPH_RUNNER_PATH"]).toBeUndefined();
    expect(winDirect["NODETOOL_GUEST_BUNDLE"]).toBeUndefined();
    expect(winWmi).toEqual([
      "PATH=C:\\Windows\\System32",
      "SYSTEMROOT=C:\\Windows",
      "SECRETS_MASTER_KEY=win-secret-key"
    ]);

    // Valid Windows paths with interior spaces pass both direct and WMI identically
    const winValidInput: Record<string, string> = {
      PATH: "C:\\Windows\\System32",
      NODETOOL_SCHEDULER_PATH: "C:\\Program Files\\NodeTool\\nodetool-scheduler.exe",
      NODETOOL_GRAPH_RUNNER_PATH: "C:\\Program Files\\NodeTool\\nodetool-graph-runner.exe",
      NODETOOL_GUEST_BUNDLE: "C:\\Program Files\\NodeTool\\guest.js"
    };
    const winValidDirect = buildDaemonColdStartEnv({ baseEnv: winValidInput, platform: "win32" });
    const winValidWmi = buildWindowsDaemonWmiEnv(winValidInput);
    expect(winValidDirect["NODETOOL_SCHEDULER_PATH"]).toBe(
      "C:\\Program Files\\NodeTool\\nodetool-scheduler.exe"
    );
    expect(winValidDirect["NODETOOL_GRAPH_RUNNER_PATH"]).toBe(
      "C:\\Program Files\\NodeTool\\nodetool-graph-runner.exe"
    );
    expect(winValidDirect["NODETOOL_GUEST_BUNDLE"]).toBe(
      "C:\\Program Files\\NodeTool\\guest.js"
    );
    expect(winValidWmi).toEqual([
      "PATH=C:\\Windows\\System32",
      "NODETOOL_SCHEDULER_PATH=C:\\Program Files\\NodeTool\\nodetool-scheduler.exe",
      "NODETOOL_GRAPH_RUNNER_PATH=C:\\Program Files\\NodeTool\\nodetool-graph-runner.exe",
      "NODETOOL_GUEST_BUNDLE=C:\\Program Files\\NodeTool\\guest.js"
    ]);

    // One-shot and child-to-daemon builders also reject whitespace-padded path arguments
    const oneShot = buildOneShotServiceEnv({
      platform: "linux",
      baseEnv: { PATH: "/usr/bin", NODETOOL_GUEST_BUNDLE: " /opt/guest.js" },
      nodeBinary: "/usr/local/bin/node "
    });
    expect(oneShot["NODETOOL_GUEST_BUNDLE"]).toBeUndefined();
    expect(oneShot["NODETOOL_NODE"]).toBeUndefined();

    const childToDaemon = buildChildToDaemonEnv({
      platform: "linux",
      baseEnv: { PATH: "/usr/bin", NODETOOL_SCHEDULER_PATH: " /opt/scheduler" },
      daemonPath: " /opt/nodetool-daemon",
      nodeBinary: "\t/usr/local/bin/node"
    });
    expect(childToDaemon["NODETOOL_SCHEDULER_PATH"]).toBeUndefined();
    expect(childToDaemon["NODETOOL_DAEMON_PATH"]).toBeUndefined();
    expect(childToDaemon["NODETOOL_NODE"]).toBeUndefined();
  });
});
