/**
 * End-to-end single-writer lock & server.instance.json contract test for
 * the production Node server (`startServer`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { WriterLockBusyError } from "@nodetool-ai/config/writer-lock";
import { getRawDb } from "@nodetool-ai/models";
import {
  INSTANCE_NONCE_HEADER,
  INSTANCE_PROOF_HEADER
} from "../src/routes/health.js";
import { SERVER_INSTANCE_FILE } from "../src/lib/server-instance.js";

const EMPTY_PACK_SOURCE = {
  register: () => undefined,
  setEnabled: () => undefined,
  unavailableReason: () => undefined,
  registerProviders: () => undefined
};

interface ExternalFlockHolder {
  pid: number;
  release(): Promise<void>;
  kill(): Promise<void>;
}

/**
 * Acquire a genuine OS BSD `flock(fd, LOCK_EX | LOCK_NB)` from a separate
 * process, matching C++ `native/documents/src/writer_lock.cpp`.
 */
async function spawnExternalFlock(
  lockPath: string,
  holderMeta?: Record<string, unknown>
): Promise<{ status: "locked"; holder: ExternalFlockHolder } | { status: "busy" }> {
  const script = `
    use strict;
    use warnings;
    use Fcntl qw(:DEFAULT :flock);
    my ($path, $meta) = @ARGV;
    sysopen(my $fh, $path, O_RDWR | O_CREAT, 0600) or die "open: $!";
    if (!flock($fh, LOCK_EX | LOCK_NB)) {
      print STDOUT "BUSY\\n";
      close($fh);
      exit 0;
    }
    if (defined $meta && length($meta) > 0) {
      truncate($fh, 0);
      sysseek($fh, 0, 0);
      syswrite($fh, $meta);
    }
    select((select(STDOUT), $| = 1)[0]);
    print STDOUT "LOCKED\\n";
    my $line = <STDIN>;
    truncate($fh, 0);
    flock($fh, LOCK_UN);
    close($fh);
    exit 0;
  `;

  const metaJson = holderMeta ? `${JSON.stringify(holderMeta)}\n` : "";

  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn("/usr/bin/perl", ["-e", script, lockPath, metaJson], {
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.includes("LOCKED\n")) {
        finish(() =>
          resolve({
            status: "locked",
            holder: {
              pid: child.pid ?? 0,
              release: () =>
                new Promise<void>((res) => {
                  child.once("exit", () => res());
                  child.stdin?.end();
                }),
              kill: () =>
                new Promise<void>((res) => {
                  child.once("exit", () => res());
                  child.kill("SIGKILL");
                })
            }
          })
        );
      } else if (stdout.includes("BUSY\n")) {
        finish(() => resolve({ status: "busy" }));
      }
    });

    child.once("error", (err) => finish(() => reject(err)));
    child.once("exit", (code) => {
      finish(() =>
        reject(new Error(`flock helper exited prematurely (${code}): ${stderr || stdout}`))
      );
    });
  });
}

describe("production server single-writer lock", () => {
  let tempDir: string | null = null;
  let app: FastifyInstance | null = null;
  let holder: ExternalFlockHolder | null = null;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) {
      savedEnv[key] = process.env[key];
    }
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  afterEach(async () => {
    if (holder) {
      await holder.kill().catch(() => undefined);
      holder = null;
    }
    if (app) {
      await app.close().catch(() => undefined);
      app = null;
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("fails immediately when another app holds writer.lock without touching SQLite or incumbent server.instance.json", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-busy-")));
    const customDbDir = join(tempDir, "custom-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "custom.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    const external = await spawnExternalFlock(lockPath, {
      pid: 98765,
      appName: "nodetool-timeline",
      instanceId: "native-1"
    });
    expect(external.status).toBe("locked");
    if (external.status !== "locked") return;
    holder = external.holder;

    const incumbentPayload = JSON.stringify({
      secret: "a".repeat(64),
      schema_version: "20261209_000001",
      baseUrl: "http://127.0.0.1:1",
      port: 1,
      dbPath,
      instanceId: "incumbent-1"
    });
    writeFileSync(instancePath, incumbentPayload, { mode: 0o600 });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    const startedAt = Date.now();
    let caught: unknown;
    try {
      await startServer({ packSource: EMPTY_PACK_SOURCE });
    } catch (err) {
      caught = err;
    }
    const elapsedMs = Date.now() - startedAt;

    expect(caught).toBeInstanceOf(WriterLockBusyError);
    expect((caught as Error).message).toBe(
      "Database is already open in another app (nodetool-timeline, PID 98765). Close the other app and try again."
    );
    expect(elapsedMs).toBeLessThan(8_000);

    // Must not touch SQLite or clobber/unlink incumbent server.instance.json
    expect(existsSync(dbPath)).toBe(false);
    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentPayload);
  }, 30_000);

  it("fails a second server immediately on the same DB while keeping the first server healthy, locked, and serving proofs", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-incumbent-")));
    const customDbDir = join(tempDir, "shared-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "shared.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(join(xdgDir, "nodetool", SERVER_INSTANCE_FILE))).toBe(false);

    const incumbentRawBefore = readFileSync(instancePath, "utf8");
    const incumbentBefore = JSON.parse(incumbentRawBefore) as {
      secret: string;
      baseUrl: string;
      port: number;
      dbPath: string;
      instanceId: string;
    };
    expect(incumbentBefore.dbPath).toBe(dbPath);

    // External flock probe must observe BUSY while server is running
    const probeWhileRunning = await spawnExternalFlock(lockPath);
    expect(probeWhileRunning.status).toBe("busy");

    // Starting a second server on the same DB fails immediately
    const startedAt = Date.now();
    await expect(
      startServer({ packSource: EMPTY_PACK_SOURCE })
    ).rejects.toThrow(
      `Database is already open in another app (nodetool-server, PID ${process.pid}). Close the other app and try again.`
    );
    expect(Date.now() - startedAt).toBeLessThan(8_000);

    // Incumbent server.instance.json must remain intact and unchanged
    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentRawBefore);

    // Incumbent server still answers /ready and /trpc with valid HMAC proof
    const nonce = "fedcba9876543210fedcba9876543210";
    const expectedProof = createHmac("sha256", incumbentBefore.secret)
      .update(nonce)
      .digest("hex");
    const readyRes = await fetch(`${incumbentBefore.baseUrl}/ready`, {
      headers: { [INSTANCE_NONCE_HEADER]: nonce }
    });
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get(INSTANCE_PROOF_HEADER)).toBe(expectedProof);
    expect(await readyRes.json()).toEqual({ status: "ok", db_path: dbPath });

    const trpcNonce = "00112233445566778899aabbccddeeff";
    const expectedTrpcProof = createHmac("sha256", incumbentBefore.secret)
      .update(trpcNonce)
      .digest("hex");
    const trpcRes = await fetch(
      `${incumbentBefore.baseUrl}/trpc/workflows.list?input=${encodeURIComponent(JSON.stringify({}))}`,
      {
        headers: { [INSTANCE_NONCE_HEADER]: trpcNonce }
      }
    );
    expect(trpcRes.status).toBe(200);
    expect(trpcRes.headers.get(INSTANCE_PROOF_HEADER)).toBe(expectedTrpcProof);
  }, 30_000);

  it("closes SQLite first, releases writer.lock, and removes server.instance.json cleanly on shutdown", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-close-")));
    const customDbDir = join(tempDir, "close-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "close.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(instancePath)).toBe(true);

    await app.close();
    app = null;

    expect(() => getRawDb()).toThrow(/not initialized/i);
    expect(existsSync(instancePath)).toBe(false);

    const probeAfterClose = await spawnExternalFlock(lockPath);
    expect(probeAfterClose.status).toBe("locked");
    if (probeAfterClose.status === "locked") {
      await probeAfterClose.holder.release();
    }
  }, 30_000);
});
