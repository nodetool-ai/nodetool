// Connect errors that the fake daemon cannot produce, through a node:net
// whose createConnection fails a set number of times.

import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { discover, handshake, requestRetire } from "../src/discovery.js";
import { endpointFor } from "../src/endpoint.js";
import { ClientErrorCode, DaemonClient, DaemonError } from "../src/index.js";
import { WIRE_VERSION } from "../src/messages.js";
import type { DaemonSocket } from "../src/windows-pipe.js";
import { makeDataDir, startFakeDaemon, type FakeDaemon } from "./fake-daemon.js";

const failures = vi.hoisted(() => ({ code: "", left: 0, redirectFrom: "", redirectTo: "" }));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return {
    ...actual,
    createConnection: (...args: Parameters<typeof actual.createConnection>) => {
      if (failures.left > 0) {
        failures.left -= 1;
        const socket = new actual.Socket();
        const error = Object.assign(new Error(`connect ${failures.code}`), { code: failures.code });
        process.nextTick(() => socket.emit("error", error));
        return socket;
      }
      if (
        failures.redirectFrom &&
        typeof args[0] === "object" &&
        args[0] !== null &&
        "path" in args[0] &&
        args[0].path === failures.redirectFrom
      ) {
        return actual.createConnection({ path: failures.redirectTo });
      }
      return actual.createConnection(...args);
    }
  };
});

const fakes: FakeDaemon[] = [];
const dirs: string[] = [];

async function stageDaemonCompanions(binaryPath: string): Promise<void> {
  const dir = dirname(binaryPath);
  const migrateExe = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
  await mkdir(join(dir, "modules"), { recursive: true });
  await writeFile(join(dir, "modules", "descriptors.json"), "{}");
  await writeFile(join(dir, "modules", "migrate.bin"), "");
  await writeFile(join(dir, migrateExe), "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") {
    await chmod(join(dir, migrateExe), 0o755);
  }
}

afterEach(async () => {
  vi.unstubAllEnvs();
  failures.left = 0;
  failures.redirectFrom = "";
  failures.redirectTo = "";
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("discovery", () => {
  // Linux answers a connect to a Unix socket whose listen backlog is full with EAGAIN.
  it("waits and connects again when the daemon's listen backlog is full", async () => {
    const daemon = await startFakeDaemon();
    fakes.push(daemon);
    failures.code = "EAGAIN";
    failures.left = 3;
    const client = await DaemonClient.connect({ dataDir: daemon.dataDir, identity: { kind: "trusted", name: "sidecar" }, start: false });
    expect(failures.left).toBe(0);
    expect((await client.call("daemon.status")).result).toEqual({ echo: "daemon.status" });
    await client.close();
  });

  // The wait for a draining holder counts toward neither limit, so it does not use up the start deadline.
  it("launches again after a drain wait that outlasted the start deadline", async () => {
    const root = await makeDataDir("daemon-client-drain");
    dirs.push(root);
    const dataDir = join(root, "data");
    const binary = join(root, "fake-daemon.sh");
    // The first launch finds a draining holder, the second a busy folder.
    await writeFile(
      binary,
      `#!/bin/sh\nif [ -e "$(dirname "$0")/launched" ]; then\n  printf '%s\\n' '{"result":"busy","holder":"other","pid":7}' >&3\nelse\n  touch "$(dirname "$0")/launched"\n  printf '%s\\n' '{"result":"lost_race","draining":true,"instanceId":"holder-1"}' >&3\nfi\n`
    );
    await chmod(binary, 0o755);
    await stageDaemonCompanions(binary);
    const endpoint = await endpointFor(dataDir);
    const lock = join(endpoint.dbDir, "writer.lock");
    await writeFile(lock, JSON.stringify({ pid: process.pid, instanceId: "holder-1" }));
    // The holder leaves after 600 ms, past the start deadline of 300 ms.
    setTimeout(() => void unlink(lock), 600);
    const hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: { name: "sidecar", version: "", pid: process.pid, daemonVersion: "" },
      database: endpoint.database,
      instance: "0".repeat(32),
      userId: "1",
      app: { kind: "trusted" as const, name: "sidecar" },
      want: []
    };
    let error: unknown;
    try {
      await discover({ endpoint, hello, start: true, daemonPath: binary, daemonArgs: [], startTimeoutMs: 300, maxLaunches: 5 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DaemonError);
    expect((error as DaemonError).code).toBe("writer_locked");
  });

  it("TSA1: handshake routes Windows named pipes strictly through the single-handle connector before sending hello", async () => {
    const daemon = await startFakeDaemon();
    fakes.push(daemon);
    const base = await endpointFor(daemon.dataDir);
    const pipePath = "\\\\.\\pipe\\nodetool-daemon-0123456789abcdef";
    const pipeEndpoint = {
      ...base,
      socketDir: base.socketDir,
      socket: pipePath
    };
    const hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: { name: "sidecar", version: "", pid: process.pid, daemonVersion: "" },
      database: base.database,
      instance: "0".repeat(32),
      userId: "1",
      app: { kind: "trusted" as const, name: "sidecar" },
      want: []
    };
    failures.redirectFrom = pipePath;
    failures.redirectTo = base.socket;
    // Fails closed when no single-handle pipe connector is injected on non-win32
    await expect(handshake(pipeEndpoint, hello)).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
    // Fails closed when the single-handle connector rejects ownership before returning a socket
    await expect(
      handshake(pipeEndpoint, hello, undefined, async () => {
        throw new DaemonError(ClientErrorCode.endpointDir, "pipe owned by another user", { subject: "pipe_owner" });
      })
    ).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
    // Neither failed attempt opened a connection or wrote `hello` onto the wire
    expect(daemon.connections).toHaveLength(0);
    // Succeeds when the single-handle connector returns a verified connected transport
    const connected = await handshake(pipeEndpoint, hello, undefined, async (requestedPipe) => {
      expect(requestedPipe).toBe(pipePath);
      return await new Promise((resolvePromise, rejectPromise) => {
        const sock = createConnection({ path: base.socket });
        sock.once("connect", () => resolvePromise(sock));
        sock.once("error", rejectPromise);
      });
    });
    expect(connected.welcome.protocol).toBe(WIRE_VERSION);
    expect(daemon.connections.at(-1)?.socket.bytesRead).toBeGreaterThan(0);
    connected.socket.destroy();
  });

  it("requestRetire treats missing socketDir as retired and retries or times out on BACKLOG_FULL without leaking internal codes", async () => {
    const missingRoot = await makeDataDir("daemon-client-retire-missing");
    dirs.push(missingRoot);
    const missingEndpoint = await endpointFor(join(missingRoot, "data"));
    // Remove socketDir so checkEndpointDir throws NOT_LISTENING.
    await rm(missingEndpoint.socketDir, { recursive: true, force: true });
    await expect(requestRetire(missingEndpoint, "1.0.0", 200)).resolves.toEqual({ outcome: "retired" });

    // Backlog full retries until the daemon accepts and retires.
    const daemon = await startFakeDaemon({
      onRetire: (_retire, conn) => {
        conn.socket.end();
      }
    });
    fakes.push(daemon);
    const endpoint = await endpointFor(daemon.dataDir);
    failures.code = "EAGAIN";
    failures.left = 2;
    await expect(requestRetire(endpoint, "1.0.0", 500)).resolves.toEqual({ outcome: "retired" });
    expect(failures.left).toBe(0);

    // Persistent backlog full returns { outcome: "timeout" } instead of throwing internal backlog_full.
    failures.code = "EAGAIN";
    failures.left = 50;
    await expect(requestRetire(endpoint, "1.0.0", 40)).resolves.toEqual({ outcome: "timeout" });
    failures.left = 0;
  });

  it("handshake and requestRetire fail fast on pre-aborted signals and already-destroyed sockets", async () => {
    const daemon = await startFakeDaemon();
    fakes.push(daemon);
    const endpoint = await endpointFor(daemon.dataDir);
    const hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: { name: "sidecar", version: "", pid: process.pid, daemonVersion: "" },
      database: endpoint.database,
      instance: "0".repeat(32),
      userId: "1",
      app: { kind: "trusted" as const, name: "sidecar" },
      want: []
    };

    const aborted = new AbortController();
    aborted.abort();

    const startHandshakeAbort = performance.now();
    await expect(handshake(endpoint, hello, aborted.signal)).rejects.toMatchObject({ code: ClientErrorCode.closed });
    expect(performance.now() - startHandshakeAbort).toBeLessThan(500);

    const startRetireAbort = performance.now();
    await expect(requestRetire(endpoint, "1.0.0", 75_000, aborted.signal)).rejects.toMatchObject({ code: ClientErrorCode.closed });
    expect(performance.now() - startRetireAbort).toBeLessThan(500);
    expect(daemon.connections).toHaveLength(0);

    // Already-destroyed socket returned by connector must not hang handshake (5s) or requestRetire (75s).
    const makeDestroyedSocket = (): DaemonSocket => {
      const sock = new EventEmitter() as DaemonSocket;
      Object.assign(sock, {
        destroyed: true,
        write: () => false,
        end: () => sock,
        pause: () => sock,
        resume: () => sock,
        cork: () => undefined,
        uncork: () => undefined,
        ref: () => sock,
        unref: () => sock,
        destroy: () => sock
      });
      return sock;
    };
    const pipeEndpoint = {
      ...endpoint,
      socket: "\\\\.\\pipe\\nodetool-daemon-fedcba9876543210"
    };

    const startHandshakeDestroyed = performance.now();
    await expect(
      handshake(pipeEndpoint, hello, undefined, async () => makeDestroyedSocket())
    ).rejects.toMatchObject({ code: ClientErrorCode.offline, retryable: true });
    expect(performance.now() - startHandshakeDestroyed).toBeLessThan(500);

    const startRetireDestroyed = performance.now();
    await expect(
      requestRetire(pipeEndpoint, "1.0.0", 75_000, undefined, async () => makeDestroyedSocket())
    ).resolves.toEqual({ outcome: "retired" });
    expect(performance.now() - startRetireDestroyed).toBeLessThan(500);

    // Signal aborted while connector is in flight must reject immediately before waiting on the socket.
    const midAbort = new AbortController();
    const startRetireMidAbort = performance.now();
    await expect(
      requestRetire(pipeEndpoint, "1.0.0", 75_000, midAbort.signal, async () => {
        const sock = await new Promise<DaemonSocket>((resolvePromise, rejectPromise) => {
          const realSock = createConnection({ path: endpoint.socket });
          realSock.once("connect", () => resolvePromise(realSock));
          realSock.once("error", rejectPromise);
        });
        midAbort.abort();
        return sock;
      })
    ).rejects.toMatchObject({ code: ClientErrorCode.closed });
    expect(performance.now() - startRetireMidAbort).toBeLessThan(500);
  });

  it("F3/SOL-2: never destroys active session or sends retire to a live older daemon when NODETOOL_DAEMON_PATH is nonexistent", async () => {
    const retireHeaders: Record<string, unknown>[] = [];
    const older = await startFakeDaemon({
      welcome: {
        daemon: { version: "0.2.0", pid: process.pid, instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
      },
      onRetire: (header, conn) => {
        retireHeaders.push(header);
        conn.socket.end();
      }
    });
    fakes.push(older);
    vi.stubEnv("NODETOOL_DAEMON_PATH", join(older.dataDir, "nonexistent-daemon"));

    const client = await DaemonClient.connect({
      dataDir: older.dataDir,
      identity: { kind: "trusted", name: "sidecar" },
      daemonVersion: "0.9.9"
    });
    try {
      expect(retireHeaders).toHaveLength(0);
      expect(older.connections).toHaveLength(1);
      expect(client.welcome.daemon.version).toBe("0.2.0");
      expect((await client.call("daemon.status")).result).toEqual({ echo: "daemon.status" });
    } finally {
      await client.close();
    }
  });

  it("F3/SOL-2: never destroys active session or sends retire to a live older daemon when replacement lacks migration assets", async () => {
    const retireHeaders: Record<string, unknown>[] = [];
    const older = await startFakeDaemon({
      welcome: {
        daemon: { version: "0.2.0", pid: process.pid, instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
      },
      onRetire: (header, conn) => {
        retireHeaders.push(header);
        conn.socket.end();
      }
    });
    fakes.push(older);

    const incompleteDir = await makeDataDir("daemon-client-missing-assets");
    dirs.push(incompleteDir);
    const incompleteDaemon = join(incompleteDir, "nodetool-daemon");
    await writeFile(incompleteDaemon, "#!/bin/sh\nexit 0\n");
    await chmod(incompleteDaemon, 0o755);
    await mkdir(join(incompleteDir, "modules"), { recursive: true });
    await writeFile(join(incompleteDir, "modules", "descriptors.json"), "{}");
    // Deliberately omit modules/migrate.bin and nodetool-migrate.

    const client = await DaemonClient.connect({
      dataDir: older.dataDir,
      identity: { kind: "trusted", name: "sidecar" },
      daemonPath: incompleteDaemon,
      daemonVersion: "0.9.9"
    });
    try {
      expect(retireHeaders).toHaveLength(0);
      expect(older.connections).toHaveLength(1);
      expect(client.welcome.daemon.version).toBe("0.2.0");
      expect((await client.call("daemon.status")).result).toEqual({ echo: "daemon.status" });
    } finally {
      await client.close();
    }
  });

  it("F3/SOL-2: sends zero retire frames to an incompatible daemon when replacement is invalid", async () => {
    const retireHeaders: Record<string, unknown>[] = [];
    const incompat = await startFakeDaemon({
      goodbye: {
        code: "incompatible",
        message: "no common protocol version",
        retryable: false,
        data: { daemonVersion: "0.1.0", daemon: { min: 1, max: 1 } }
      },
      onRetire: (header, conn) => {
        retireHeaders.push(header);
        conn.socket.end();
      }
    });
    fakes.push(incompat);

    await expect(
      DaemonClient.connect({
        dataDir: incompat.dataDir,
        identity: { kind: "trusted", name: "sidecar" },
        daemonPath: join(incompat.dataDir, "nonexistent-daemon"),
        daemonVersion: "0.9.9"
      })
    ).rejects.toMatchObject({ code: "incompatible" });
    expect(retireHeaders).toHaveLength(0);
  });

  it.skipIf(process.platform === "win32")(
    "F17/SOL-13/ASTRA2-17: sends zero retire frames on incompatible goodbye with missing, empty, incomplete, or invalid daemonVersion even when replacement is valid",
    async () => {
      const root = await makeDataDir("daemon-client-f17-unknown");
      dirs.push(root);
      const validDaemon = join(root, "nodetool-daemon");
      await writeFile(validDaemon, '#!/bin/sh\nprintf \'{"result":"serving"}\\n\' >&3\n', "utf8");
      await chmod(validDaemon, 0o755);
      await stageDaemonCompanions(validDaemon);

      for (const data of [
        { daemon: { min: 3, max: 3 } },
        { daemon: { min: 3, max: 3 }, daemonVersion: "" },
        { daemon: { min: 3, max: 3 }, daemonVersion: "not-a-semver" },
        { daemon: { min: 1, max: 1 }, daemonVersion: "0.1" },
        { daemon: { min: 1, max: 1 }, daemonVersion: "01.0.0" }
      ]) {
        const retireHeaders: Record<string, unknown>[] = [];
        const incompat = await startFakeDaemon({
          goodbye: {
            code: "incompatible",
            message: "no common protocol version",
            retryable: false,
            data
          },
          onRetire: (header, conn) => {
            retireHeaders.push(header);
            conn.socket.end();
          }
        });
        fakes.push(incompat);

        await expect(
          DaemonClient.connect({
            dataDir: incompat.dataDir,
            identity: { kind: "trusted", name: "sidecar" },
            daemonPath: validDaemon,
            daemonVersion: "0.9.9"
          })
        ).rejects.toMatchObject({ code: "incompatible" });
        expect(retireHeaders).toHaveLength(0);
      }
    }
  );

  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const localRealDaemon =
    [
      join(repoRoot, "native/daemon/build-asan/server/nodetool-daemon"),
      join(repoRoot, "native/daemon/build-release/server/nodetool-daemon"),
      join(repoRoot, "native/daemon/build/server/nodetool-daemon")
    ].find((candidate) => existsSync(candidate) && existsSync(join(dirname(candidate), "modules/descriptors.json"))) ?? "";

  it.runIf(process.platform !== "win32" && localRealDaemon.length > 0)(
    "F17/SOL-13: live nodetool-daemon incompatible goodbye includes running daemonVersion",
    async () => {
      const root = await makeDataDir("daemon-client-live-incompat");
      dirs.push(root);
      const dataDir = join(root, "data");
      vi.stubEnv("NODETOOL_DAEMON_ALLOW_DEV_ENV", "1");
      vi.stubEnv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");

      const live = await DaemonClient.connect({
        dataDir,
        identity: { kind: "trusted", name: "incompat-live-test" },
        daemonPath: localRealDaemon,
        daemonArgs: ["--disable-triggers", "--idle-timeout-ms", "2000"]
      });
      try {
        const liveVersion = live.welcome.daemon.version;
        expect(liveVersion.length).toBeGreaterThan(0);
        const endpoint = await endpointFor(dataDir);
        for (const badProto of [1, 99]) {
          let caught: unknown;
          try {
            const connected = await handshake(endpoint, {
              protocol: { min: badProto, max: badProto },
              client: { name: "incompat-probe", version: "0.0.1", pid: process.pid, daemonVersion: "0.0.1" },
              database: endpoint.database,
              instance: "c".repeat(32),
              userId: "1",
              app: { kind: "trusted", name: "incompat-probe" },
              want: []
            });
            connected.socket.destroy();
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(DaemonError);
          expect(caught).toMatchObject({
            code: "incompatible",
            details: {
              daemon: { min: WIRE_VERSION, max: WIRE_VERSION },
              daemonVersion: liveVersion
            }
          });
        }
        await live.call("daemon.stop");
      } finally {
        await live.close();
      }
    }
  );

  it("F3/SOL-3: rejects relative, bare, missing, and companion-incomplete overrides before spawning even with a CWD decoy executable", async () => {
    const root = await makeDataDir("daemon-client-decoy");
    dirs.push(root);
    const decoyDir = join(root, "cwd-decoy");
    const dataDir = join(root, "data");
    const markerFile = join(decoyDir, "decoy-spawned.marker");
    const exeName = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const decoyExe = join(decoyDir, exeName);
    await mkdir(decoyDir, { recursive: true });
    await writeFile(decoyExe, `#!/bin/sh\ntouch "${markerFile}"\nexit 0\n`);
    if (process.platform !== "win32") {
      await chmod(decoyExe, 0o755);
    }
    await stageDaemonCompanions(decoyExe);

    const prevCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      // 1. Relative NODETOOL_DAEMON_PATH rejected before spawn
      vi.stubEnv("NODETOOL_DAEMON_PATH", `./${exeName}`);
      await expect(
        DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" } })
      ).rejects.toMatchObject({
        code: ClientErrorCode.daemonNotFound,
        details: expect.objectContaining({
          subject: "invalid_daemon_installation",
          source: "env",
          reason: "invalid_override"
        })
      });

      // 2. Bare command name in NODETOOL_DAEMON_PATH rejected before spawn
      vi.stubEnv("NODETOOL_DAEMON_PATH", exeName);
      await expect(
        DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" } })
      ).rejects.toMatchObject({
        code: ClientErrorCode.daemonNotFound,
        details: expect.objectContaining({
          subject: "invalid_daemon_installation",
          source: "env",
          reason: "invalid_override"
        })
      });

      // 3. Relative explicit daemonPath rejected before spawn
      vi.unstubAllEnvs();
      await expect(
        DaemonClient.connect({
          dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          daemonPath: `./${exeName}`
        })
      ).rejects.toMatchObject({
        code: ClientErrorCode.daemonNotFound,
        details: expect.objectContaining({
          subject: "invalid_daemon_installation",
          source: "explicit",
          reason: "invalid_override"
        })
      });

      // 4. Absolute override missing migrate.bin surfaces structured missing_asset before spawn
      await rm(join(decoyDir, "modules", "migrate.bin"));
      await expect(
        DaemonClient.connect({
          dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          daemonPath: decoyExe
        })
      ).rejects.toMatchObject({
        code: ClientErrorCode.daemonNotFound,
        details: expect.objectContaining({
          subject: "invalid_daemon_installation",
          source: "explicit",
          reason: "missing_asset"
        })
      });

      expect(existsSync(markerFile)).toBe(false);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it.skipIf(process.platform === "win32")(
    "ASTRA2-3: threads immutable per-call env through DaemonClient.connect and discover without mutating process.env",
    async () => {
      const root = await makeDataDir("daemon-client-env-thread");
      dirs.push(root);

      const makeEnvRecordingDaemon = async (name: string): Promise<{
        binary: string;
        recordFile: string;
        dataDir: string;
      }> => {
        const sub = join(root, name);
        const dataDir = join(sub, "data");
        const binary = join(sub, "nodetool-daemon");
        const recordFile = join(sub, "observed-env.json");
        await mkdir(sub, { recursive: true });
        await writeFile(
          binary,
          [
            `#!${process.execPath}`,
            'const fs = require("node:fs");',
            `fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({`,
            "  masterKey: process.env.SECRETS_MASTER_KEY ?? null,",
            "  daemonPath: process.env.NODETOOL_DAEMON_PATH ?? null,",
            "  sidecarToken: process.env.NODETOOL_SIDECAR_TOKEN ?? null",
            "}));",
            'fs.writeSync(3, JSON.stringify({ result: "busy", holder: "env-probe", pid: process.pid }) + "\\n");'
          ].join("\n"),
          { encoding: "utf8", mode: 0o755 }
        );
        await chmod(binary, 0o755);
        await stageDaemonCompanions(binary);
        return { binary, recordFile, dataDir };
      };

      const targetA = await makeEnvRecordingDaemon("caller-a");
      const targetB = await makeEnvRecordingDaemon("caller-b");

      const prevMasterKey = process.env.SECRETS_MASTER_KEY;
      const prevDaemonPath = process.env.NODETOOL_DAEMON_PATH;
      const envA: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SECRETS_MASTER_KEY: "master-key-alpha",
        NODETOOL_DAEMON_PATH: targetA.binary,
        NODETOOL_SIDECAR_TOKEN: "should-be-stripped"
      };
      const envB: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SECRETS_MASTER_KEY: "master-key-beta",
        NODETOOL_DAEMON_PATH: targetB.binary
      };

      const [errA, errB] = await Promise.all([
        DaemonClient.connect({
          dataDir: targetA.dataDir,
          identity: { kind: "trusted", name: "caller-a" },
          daemonArgs: ["--disable-triggers"],
          env: envA
        }).catch((err: unknown) => err),
        DaemonClient.connect({
          dataDir: targetB.dataDir,
          identity: { kind: "trusted", name: "caller-b" },
          daemonArgs: ["--disable-triggers"],
          env: envB
        }).catch((err: unknown) => err)
      ]);

      expect(errA).toBeInstanceOf(DaemonError);
      expect((errA as DaemonError).code).toBe(ClientErrorCode.writerLocked);
      expect(errB).toBeInstanceOf(DaemonError);
      expect((errB as DaemonError).code).toBe(ClientErrorCode.writerLocked);

      expect(JSON.parse(readFileSync(targetA.recordFile, "utf8"))).toEqual({
        masterKey: "master-key-alpha",
        daemonPath: targetA.binary,
        sidecarToken: null
      });
      expect(JSON.parse(readFileSync(targetB.recordFile, "utf8"))).toEqual({
        masterKey: "master-key-beta",
        daemonPath: targetB.binary,
        sidecarToken: null
      });

      // Global process.env must never be mutated during or after concurrent connects.
      expect(process.env.SECRETS_MASTER_KEY).toBe(prevMasterKey);
      expect(process.env.NODETOOL_DAEMON_PATH).toBe(prevDaemonPath);
    }
  );

  it.skipIf(process.platform === "win32")(
    "OPUS-9: retires once and accepts relaunched compatible session without a second retire when resolved binary is older than client constant",
    async () => {
      const root = await makeDataDir("daemon-client-opus9-compat");
      dirs.push(root);
      const dataDir = join(root, "data");
      const launchCountFile = join(root, "launches.txt");
      const reqFile = join(root, "launch-req");
      const readyFile = join(root, "launch-ready");
      const launcherBin = join(root, "nodetool-daemon");

      await writeFile(
        launcherBin,
        [
          "#!/bin/sh",
          `echo 1 >> "${launchCountFile}"`,
          `touch "${reqFile}"`,
          "i=0",
          `while [ ! -f "${readyFile}" ] && [ "$i" -lt 250 ]; do`,
          "  sleep 0.02",
          "  i=$((i + 1))",
          "done",
          'printf \'{"result":"serving"}\\n\' >&3'
        ].join("\n"),
        "utf8"
      );
      await chmod(launcherBin, 0o755);
      await stageDaemonCompanions(launcherBin);

      let retireCount = 0;
      const initial = await startFakeDaemon({
        dataDir,
        welcome: {
          daemon: { version: "0.2.0", pid: process.pid, instanceId: "11111111111111111111111111111111" }
        },
        onRetire: (_header, conn) => {
          retireCount += 1;
          void initial.stop().then(() => conn.socket.end());
        }
      });
      fakes.push(initial);

      let startingReplacement = false;
      const watcher = setInterval(() => {
        if (startingReplacement || !existsSync(reqFile)) {
          return;
        }
        startingReplacement = true;
        void rm(reqFile, { force: true })
          .then(() =>
            startFakeDaemon({
              dataDir,
              welcome: {
                daemon: { version: "0.2.0", pid: process.pid, instanceId: "22222222222222222222222222222222" }
              },
              onRetire: (_header, conn) => {
                retireCount += 1;
                conn.socket.end();
              }
            })
          )
          .then(async (replacement) => {
            fakes.push(replacement);
            await writeFile(readyFile, "ok", "utf8");
          });
      }, 10);

      try {
        const client = await DaemonClient.connect({
          dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          daemonPath: launcherBin,
          daemonVersion: "0.9.0"
        });
        try {
          expect(client.welcome.daemon.version).toBe("0.2.0");
          expect(client.welcome.daemon.instanceId).toBe("22222222222222222222222222222222");
          expect(retireCount).toBe(1);
          const launchLines = readFileSync(launchCountFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
          expect(launchLines).toHaveLength(1);
        } finally {
          await client.close();
        }
      } finally {
        clearInterval(watcher);
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "OPUS-9: retires once and fails incompatible without a second retire when relaunched binary stays incompatible at the same version",
    async () => {
      const root = await makeDataDir("daemon-client-opus9-incompat");
      dirs.push(root);
      const dataDir = join(root, "data");
      const launchCountFile = join(root, "launches.txt");
      const reqFile = join(root, "launch-req");
      const readyFile = join(root, "launch-ready");
      const launcherBin = join(root, "nodetool-daemon");

      await writeFile(
        launcherBin,
        [
          "#!/bin/sh",
          `echo 1 >> "${launchCountFile}"`,
          `touch "${reqFile}"`,
          "i=0",
          `while [ ! -f "${readyFile}" ] && [ "$i" -lt 250 ]; do`,
          "  sleep 0.02",
          "  i=$((i + 1))",
          "done",
          'printf \'{"result":"serving"}\\n\' >&3'
        ].join("\n"),
        "utf8"
      );
      await chmod(launcherBin, 0o755);
      await stageDaemonCompanions(launcherBin);

      let retireCount = 0;
      const incompatGoodbye = {
        code: "incompatible",
        message: "daemon supports protocol 1..1",
        retryable: false,
        data: { daemonVersion: "0.1.0", daemon: { min: 1, max: 1 } }
      };
      const initial = await startFakeDaemon({
        dataDir,
        goodbye: incompatGoodbye,
        onRetire: (_header, conn) => {
          retireCount += 1;
          void initial.stop().then(() => conn.socket.end());
        }
      });
      fakes.push(initial);

      let startingReplacement = false;
      const watcher = setInterval(() => {
        if (startingReplacement || !existsSync(reqFile)) {
          return;
        }
        startingReplacement = true;
        void rm(reqFile, { force: true })
          .then(() =>
            startFakeDaemon({
              dataDir,
              goodbye: incompatGoodbye,
              onRetire: (_header, conn) => {
                retireCount += 1;
                conn.socket.end();
              }
            })
          )
          .then(async (replacement) => {
            fakes.push(replacement);
            await writeFile(readyFile, "ok", "utf8");
          });
      }, 10);

      try {
        await expect(
          DaemonClient.connect({
            dataDir,
            identity: { kind: "trusted", name: "sidecar" },
            daemonPath: launcherBin,
            daemonVersion: "0.9.0"
          })
        ).rejects.toMatchObject({ code: "incompatible" });
        expect(retireCount).toBe(1);
        const launchLines = readFileSync(launchCountFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
        expect(launchLines).toHaveLength(1);
      } finally {
        clearInterval(watcher);
      }
    }
  );
});
