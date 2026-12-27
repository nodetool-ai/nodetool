import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pack } from "msgpackr";
import { describe, expect, test } from "vitest";
import {
  buildIsolatedServerEnv,
  buildTimelineEnv,
  createTestTimelineDocument,
  decodeWsFrame,
  extractJsonLines,
  extractTimelineDocument,
  findOrphanedProcesses,
  hasRequiredDaemonModules,
  hasWriterLockError,
  matchesTimelineResourceChange,
  parseArgs,
  parseJsonLine,
  queryDaemonStatus,
  runInterop
} from "../daemon-web-native-interop.mjs";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOCAL_DAEMON = path.join(
  ROOT_DIR,
  "native",
  "daemon",
  "build-release",
  "server",
  "nodetool-daemon"
);
const LOCAL_BACKEND = path.join(ROOT_DIR, "packages", "websocket", "dist", "server.js");
const LOCAL_TIMELINE_CANDIDATES = [
  path.join(ROOT_DIR, "native", "timeline", "build-release", "nodetool-timeline"),
  path.join(ROOT_DIR, "native", "timeline", "build-ci", "nodetool-timeline"),
  path.join(ROOT_DIR, "native", "timeline", "build", "nodetool-timeline")
];

function findLocalTimeline() {
  return LOCAL_TIMELINE_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runStopDaemon(daemonBinary, dbPath, env) {
  return new Promise((resolve) => {
    const child = spawn(daemonBinary, ["stop", "--database", dbPath], {
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.once("close", (code) => resolve(code));
    child.once("error", () => resolve(-1));
  });
}

describe("daemon-web-native-interop CLI parsing", () => {
  test("parses required and optional flags", () => {
    const parsed = parseArgs([
      "node",
      "script.mjs",
      "--daemon",
      "/tmp/nodetool-daemon",
      "--timeline",
      "/tmp/nodetool-timeline",
      "--backend",
      "/tmp/server.js",
      "--timeout-ms",
      "45000"
    ]);
    expect(parsed).toEqual({
      daemonPath: path.resolve("/tmp/nodetool-daemon"),
      timelinePath: path.resolve("/tmp/nodetool-timeline"),
      backendPath: path.resolve("/tmp/server.js"),
      timeoutMs: 45_000
    });
  });

  test("defaults backend entry and timeout", () => {
    const parsed = parseArgs([
      "node",
      "script.mjs",
      "--daemon",
      "/tmp/nodetool-daemon",
      "--timeline",
      "/tmp/nodetool-timeline"
    ]);
    expect(parsed.backendPath).toBe(LOCAL_BACKEND);
    expect(parsed.timeoutMs).toBe(90_000);
  });

  test("rejects missing required flags, missing values, unknown flags, and bad timeouts", () => {
    expect(() => parseArgs(["node", "script.mjs"])).toThrow("--daemon is required");
    expect(() =>
      parseArgs(["node", "script.mjs", "--daemon", "/tmp/nodetool-daemon"])
    ).toThrow("--timeline is required");
    expect(() =>
      parseArgs([
        "node",
        "script.mjs",
        "--daemon",
        "--timeline",
        "/tmp/nodetool-timeline"
      ])
    ).toThrow("--daemon requires a value");
    expect(() =>
      parseArgs([
        "node",
        "script.mjs",
        "--daemon",
        "/tmp/nodetool-daemon",
        "--timeline",
        "/tmp/nodetool-timeline",
        "--timeout-ms",
        "0"
      ])
    ).toThrow("positive number");
    expect(() =>
      parseArgs([
        "node",
        "script.mjs",
        "--daemon",
        "/tmp/nodetool-daemon",
        "--timeline",
        "/tmp/nodetool-timeline",
        "--bogus"
      ])
    ).toThrow("Unknown argument: --bogus");
  });
});

describe("headless nodetool-timeline JSON-line parser", () => {
  test("parses JSON object lines and ignores logs, blanks, arrays, and primitives", () => {
    expect(parseJsonLine("")).toBeNull();
    expect(parseJsonLine("qt.core: log line")).toBeNull();
    expect(parseJsonLine("[1, 2, 3]")).toBeNull();
    expect(parseJsonLine('"hello"')).toBeNull();
    expect(parseJsonLine("{broken")).toBeNull();
    expect(parseJsonLine('{"loaded":"2026-01-01T00:00:00.000Z","instance":"abc"}')).toEqual({
      loaded: "2026-01-01T00:00:00.000Z",
      instance: "abc"
    });
  });

  test("extracts only complete newline-terminated JSON object lines", () => {
    const text = [
      "diagnostic banner",
      '{"loaded":"t0","instance":"0123456789abcdef0123456789abcdef"}',
      "[1,2]",
      '{"ok":true,"updatedAt":"t1"}',
      '{"partial":true'
    ].join("\n");
    expect(extractJsonLines(text)).toEqual([
      { loaded: "t0", instance: "0123456789abcdef0123456789abcdef" },
      { ok: true, updatedAt: "t1" }
    ]);
  });
});

describe("WebSocket frame decoding and resource_change matching", () => {
  const timelineId = "0123456789abcdef0123456789abcdef";
  const writerInstance = "fedcba9876543210fedcba9876543210";

  test("decodes MsgPack binary frames and JSON text frames", () => {
    const payload = {
      type: "resource_change",
      resource_type: "timelinesequence",
      event: "updated",
      resource: { id: timelineId, updated_at: "2026-01-01T00:00:01.000Z" },
      writer_instance: writerInstance
    };
    const packed = pack(payload);
    const arrayBuffer = packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength);

    expect(decodeWsFrame(packed)).toEqual(payload);
    expect(decodeWsFrame(arrayBuffer)).toEqual(payload);
    expect(decodeWsFrame(JSON.stringify(payload))).toEqual(payload);
    expect(decodeWsFrame("not json")).toBeNull();
    expect(decodeWsFrame(new Uint8Array([0xc1]))).toBeNull();
    expect(decodeWsFrame(new Uint8Array([0x92, 0x01]))).toBeNull();
  });

  test("matches timeline resource_change frames strictly", () => {
    const frame = {
      type: "resource_change",
      resource_type: "timelinesequence",
      event: "updated",
      resource: { id: timelineId, updated_at: "rev-2" },
      writer_instance: writerInstance
    };

    expect(
      matchesTimelineResourceChange(frame, {
        timelineId,
        expectedUpdatedAt: "rev-2",
        expectedWriterInstance: writerInstance,
        expectedEvent: "updated"
      })
    ).toBe(true);

    expect(
      matchesTimelineResourceChange(
        { ...frame, resource_type: "timeline" },
        { timelineId, expectedUpdatedAt: "rev-2" }
      )
    ).toBe(true);

    expect(
      matchesTimelineResourceChange(frame, {
        timelineId: "other-id",
        expectedUpdatedAt: "rev-2"
      })
    ).toBe(false);

    expect(
      matchesTimelineResourceChange(frame, {
        timelineId,
        expectedUpdatedAt: "rev-1"
      })
    ).toBe(false);

    expect(
      matchesTimelineResourceChange(frame, {
        timelineId,
        expectedWriterInstance: "other-instance"
      })
    ).toBe(false);

    expect(
      matchesTimelineResourceChange(
        { ...frame, event: "deleted" },
        { timelineId, expectedEvent: "updated" }
      )
    ).toBe(false);
  });

  test("detects writer.lock failure output without flagging normal startup logs", () => {
    expect(hasWriterLockError("Daemon-backed SQLite database ready")).toBe(false);
    expect(hasWriterLockError("before acquiring writer.lock")).toBe(false);
    expect(hasWriterLockError("error: writer_locked by another process")).toBe(true);
    expect(hasWriterLockError("SQLite writer.lock lost unexpectedly")).toBe(true);
    expect(hasWriterLockError("ServerOwnsFolder: http://127.0.0.1:7777")).toBe(true);
  });

  test("builds isolated server and timeline environments", () => {
    const baseEnv = {
      PATH: "/usr/bin",
      DATABASE_URL: "postgres://should-be-cleared",
      NODETOOL_DAEMON: "0",
      NODETOOL_SERVER_URL: "http://example.invalid"
    };
    const serverEnv = buildIsolatedServerEnv({
      port: 12345,
      dataDir: "/tmp/interop-test",
      daemonBinary: "/tmp/nodetool-daemon",
      baseEnv
    });
    expect(serverEnv.PORT).toBe("12345");
    expect(serverEnv.XDG_DATA_HOME).toBe("/tmp/interop-test");
    expect(serverEnv.NODETOOL_DAEMON).toBe("1");
    expect(serverEnv.NODETOOL_DAEMON_PATH).toBe("/tmp/nodetool-daemon");
    expect(serverEnv.DATABASE_URL).toBeUndefined();
    expect(serverEnv.SECRETS_MASTER_KEY).toBeTruthy();

    const timelineEnv = buildTimelineEnv({
      cacheDir: "/tmp/interop-cache",
      daemonBinary: "/tmp/nodetool-daemon",
      baseEnv
    });
    expect(timelineEnv.QT_QPA_PLATFORM).toBe("offscreen");
    expect(timelineEnv.NODETOOL_DAEMON).toBe("1");
    expect(timelineEnv.NODETOOL_DAEMON_PATH).toBe("/tmp/nodetool-daemon");
    expect(timelineEnv.NODETOOL_SERVER_URL).toBeUndefined();
    expect(timelineEnv.NODETOOL_LOCAL_USER_ID).toBe("1");
  });
});

const hasLivePrereqs =
  fs.existsSync(LOCAL_DAEMON) &&
  hasRequiredDaemonModules(LOCAL_DAEMON) &&
  fs.existsSync(LOCAL_BACKEND);

describe.skipIf(!hasLivePrereqs)("live Node backend + nodetool-daemon smoke", () => {
  test(
    "boots backend on isolated daemon, serves timeline CRUD + WS, and shuts down cleanly",
    async () => {
      const timelineBin = findLocalTimeline();
      if (timelineBin) {
        const result = await runInterop({
          daemonPath: LOCAL_DAEMON,
          timelinePath: timelineBin,
          backendPath: LOCAL_BACKEND,
          timeoutMs: 90_000
        });
        expect(result.daemonPid).toBeGreaterThan(0);
        expect(result.qtUpdatedAt).not.toBe(result.nodeUpdatedAt);
        return;
      }

      const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "nodetool-interop-smoke-"));
      const dbDir = path.join(dataDir, "nodetool");
      const dbPath = path.join(dbDir, "nodetool.sqlite3");
      const port = await freePort();
      const baseUrl = `http://127.0.0.1:${port}`;
      const env = buildIsolatedServerEnv({
        port,
        dataDir,
        daemonBinary: LOCAL_DAEMON
      });

      const backend = spawn(process.execPath, [LOCAL_BACKEND], {
        cwd: path.dirname(LOCAL_BACKEND),
        env,
        stdio: ["ignore", "pipe", "pipe"]
      });
      const output = [];
      backend.stdout.on("data", (chunk) => output.push(chunk.toString()));
      backend.stderr.on("data", (chunk) => output.push(chunk.toString()));

      let ws = null;
      let daemonPid = null;

      try {
        const deadline = Date.now() + 60_000;
        let healthy = false;
        while (Date.now() < deadline && backend.exitCode === null) {
          try {
            const res = await fetch(`${baseUrl}/health`, {
              signal: AbortSignal.timeout(3_000)
            });
            if (res.ok) {
              const payload = await res.json();
              if (payload?.services?.database === "ok") {
                healthy = true;
                break;
              }
            }
          } catch {
            // Still booting.
          }
          await sleep(300);
        }
        expect(healthy, `Backend failed to become healthy:\n${output.join("")}`).toBe(true);

        const status = await queryDaemonStatus(LOCAL_DAEMON, dbPath, env);
        expect(status.ok, status.detail).toBe(true);
        daemonPid = status.pid;

        ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        ws.binaryType = "arraybuffer";
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("WS open timed out")), 10_000);
          ws.addEventListener(
            "open",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
          ws.addEventListener(
            "error",
            () => {
              clearTimeout(timer);
              reject(new Error("WS open failed"));
            },
            { once: true }
          );
        });

        const projectRes = await fetch(`${baseUrl}/trpc/projects.create`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "interop-smoke-project" })
        });
        expect(projectRes.ok).toBe(true);
        const project = (await projectRes.json()).result.data;

        const createRes = await fetch(`${baseUrl}/trpc/timeline.create`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Interop smoke timeline",
            projectId: project.id,
            fps: 30,
            width: 1920,
            height: 1080,
            document: createTestTimelineDocument("Initial")
          })
        });
        const createText = await createRes.text();
        expect(createRes.ok, createText).toBe(true);
        const created = JSON.parse(createText).result.data;

        const getRes = await fetch(
          `${baseUrl}/trpc/timeline.get?input=${encodeURIComponent(JSON.stringify({ id: created.id }))}`
        );
        expect(getRes.ok).toBe(true);
        const fetched = (await getRes.json()).result.data;
        expect(fetched.id).toBe(created.id);

        const fetchedDoc = extractTimelineDocument(fetched);
        const nextDoc = {
          ...fetchedDoc,
          clips: fetchedDoc.clips.map((clip) =>
            clip.id === "c1" ? { ...clip, name: "from Node" } : clip
          )
        };
        const updateRes = await fetch(`${baseUrl}/trpc/timeline.update`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: created.id,
            baseUpdatedAt: fetched.updatedAt,
            document: nextDoc
          })
        });
        const updateText = await updateRes.text();
        expect(updateRes.ok, updateText).toBe(true);
        const updated = JSON.parse(updateText).result.data;
        expect(updated.updatedAt).not.toBe(fetched.updatedAt);

        const rereadRes = await fetch(
          `${baseUrl}/trpc/timeline.get?input=${encodeURIComponent(JSON.stringify({ id: created.id }))}`
        );
        const reread = (await rereadRes.json()).result.data;
        expect(extractTimelineDocument(reread).clips[0].name).toBe("from Node");
      } finally {
        if (ws && ws.readyState !== WebSocket.CLOSED) {
          ws.close();
        }
        if (backend.exitCode === null) {
          backend.kill("SIGTERM");
          await new Promise((resolve) => {
            const timer = setTimeout(() => {
              backend.kill("SIGKILL");
              resolve();
            }, 10_000);
            backend.once("close", () => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        if (daemonPid) {
          await runStopDaemon(LOCAL_DAEMON, dbPath, env);
        }
        const orphans = await findOrphanedProcesses(dataDir);
        expect(orphans).toEqual([]);
        expect(hasWriterLockError(output.join(""))).toBe(false);
        await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    },
    90_000
  );
});
