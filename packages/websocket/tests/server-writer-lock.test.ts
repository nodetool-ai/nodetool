/**
 * End-to-end single-writer lock & server.instance.json wire contract test for
 * the production Node server (`startServer`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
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
  release(): Promise<void>;
  kill(): Promise<void>;
}

/**
 * Acquire a genuine OS BSD `flock(fd, LOCK_EX | LOCK_NB)` from a separate
 * process, matching C++ `native/documents/src/writer_lock.cpp`.
 */
async function spawnExternalFlock(
  lockPath: string
): Promise<{ status: "locked"; holder: ExternalFlockHolder } | { status: "busy" }> {
  const script = `
    use strict;
    use warnings;
    use Fcntl qw(:DEFAULT :flock);
    my $path = $ARGV[0];
    sysopen(my $fh, $path, O_RDWR | O_CREAT, 0600) or die "open: $!";
    if (!flock($fh, LOCK_EX | LOCK_NB)) {
      print STDOUT "BUSY\\n";
      close($fh);
      exit 0;
    }
    select((select(STDOUT), $| = 1)[0]);
    print STDOUT "LOCKED\\n";
    my $line = <STDIN>;
    flock($fh, LOCK_UN);
    close($fh);
    exit 0;
  `;

  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn("/usr/bin/perl", ["-e", script, lockPath], {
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

async function waitForFile(filePath: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

describe("production server single-writer lock handshake (E-1, E-2, E-3)", () => {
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

  it("publishes server.instance.json & serves /ready before acquiring writer.lock, migrates under the lock, echoes /trpc proof, and releases on close", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-writer-lock-")));
    const customDbDir = join(tempDir, "custom-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "custom.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    // Ensure customDbDir exists so external holder can take writer.lock first
    const { mkdirSync } = await import("node:fs");
    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    const external = await spawnExternalFlock(lockPath);
    expect(external.status).toBe("locked");
    if (external.status !== "locked") return;
    holder = external.holder;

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
    setEnv("NODETOOL_WRITER_LOCK_TIMEOUT_MS", "10000");

    const { startServer } = await import("../src/server.js");
    const startPromise = startServer({ packSource: EMPTY_PACK_SOURCE });

    // 1. Server must publish server.instance.json into dirname(canonicalDbPath) BEFORE acquiring writer.lock
    await waitForFile(instancePath, 8000);
    expect(existsSync(join(xdgDir, "nodetool", SERVER_INSTANCE_FILE))).toBe(false);

    // SQLite DB must NOT have been opened or created yet while external holder holds writer.lock!
    expect(existsSync(dbPath)).toBe(false);

    const instanceJson = JSON.parse(readFileSync(instancePath, "utf8")) as {
      secret: string;
      schema_version: string;
      baseUrl: string;
      port: number;
      dbPath: string;
      instanceId: string;
    };
    expect(instanceJson.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(instanceJson.schema_version).toBeTruthy();
    expect(instanceJson.port).toBeGreaterThan(0);
    expect(instanceJson.baseUrl).toBe(`http://127.0.0.1:${instanceJson.port}`);
    expect(instanceJson.dbPath).toBe(dbPath);
    expect(instanceJson.instanceId).toBeTruthy();

    // 2. /ready answers 200 immediately with HMAC proof and db_path while writer.lock is still held externally
    const nonce = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const expectedProof = createHmac("sha256", instanceJson.secret)
      .update(nonce)
      .digest("hex");
    const readyRes = await fetch(`${instanceJson.baseUrl}/ready`, {
      headers: { [INSTANCE_NONCE_HEADER]: nonce }
    });
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get(INSTANCE_PROOF_HEADER)).toBe(expectedProof);
    expect(await readyRes.json()).toEqual({ status: "ok", db_path: dbPath });

    // 3. Release external writer.lock -> server acquires writer.lock, migrates, opens SQLite, and finishes startup
    await holder.release();
    holder = null;

    app = await startPromise;
    expect(existsSync(dbPath)).toBe(true);

    // 4. External flock probe must observe BUSY while server is running
    const probeWhileRunning = await spawnExternalFlock(lockPath);
    expect(probeWhileRunning.status).toBe("busy");

    // 5. /trpc/... request with x-nodetool-instance-nonce echoes x-nodetool-instance-proof
    const trpcNonce = "00112233445566778899aabbccddeeff";
    const expectedTrpcProof = createHmac("sha256", instanceJson.secret)
      .update(trpcNonce)
      .digest("hex");
    const trpcRes = await fetch(
      `${instanceJson.baseUrl}/trpc/workflows.list?input=${encodeURIComponent(JSON.stringify({}))}`,
      {
        headers: { [INSTANCE_NONCE_HEADER]: trpcNonce }
      }
    );
    expect(trpcRes.status).toBe(200);
    expect(trpcRes.headers.get(INSTANCE_PROOF_HEADER)).toBe(expectedTrpcProof);

    // 6. On server close: SQLite closes FIRST, writer.lock is released, server.instance.json is removed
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

  it("aborts a second server fast on the same DB_PATH without clobbering or unlinking the incumbent server.instance.json (FD-3)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-incumbent-")));
    const customDbDir = join(tempDir, "shared-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "shared.sqlite3");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    const { mkdirSync } = await import("node:fs");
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
    // Deliberately long lock timeout to prove server B fails fast via /ready probe, not by timing out
    setEnv("NODETOOL_WRITER_LOCK_TIMEOUT_MS", "15000");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    const incumbentRawBefore = readFileSync(instancePath, "utf8");
    const incumbentBefore = JSON.parse(incumbentRawBefore) as {
      secret: string;
      baseUrl: string;
      port: number;
      dbPath: string;
      instanceId: string;
    };
    expect(incumbentBefore.dbPath).toBe(dbPath);

    const startedAt = Date.now();
    await expect(
      startServer({ packSource: EMPTY_PACK_SOURCE })
    ).rejects.toThrow(/locked|live server|already owns/i);
    const elapsedMs = Date.now() - startedAt;

    // Must fail fast (well under the 15s writer lock timeout)
    expect(elapsedMs).toBeLessThan(8_000);

    // Incumbent server.instance.json must remain intact and unchanged
    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentRawBefore);

    // Incumbent server must still answer /ready with valid HMAC proof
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
  }, 30_000);

  it("keeps an existing server.instance.json untouched when /ready probe misses while writer.lock is BUSY (N5)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-probe-miss-")));
    const customDbDir = join(tempDir, "shared-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "shared.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    // Hold writer.lock externally AND place an incumbent server.instance.json
    // whose /ready endpoint does not answer (simulating a transient probe miss).
    const external = await spawnExternalFlock(lockPath);
    expect(external.status).toBe("locked");
    if (external.status !== "locked") return;
    holder = external.holder;

    const incumbentPayload = JSON.stringify({
      secret: "a".repeat(64),
      schema_version: "20261209_000001",
      baseUrl: "http://127.0.0.1:1",
      port: 1,
      dbPath,
      instanceId: "incumbent-busy-1"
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
    setEnv("NODETOOL_WRITER_LOCK_TIMEOUT_MS", "300");

    const { startServer } = await import("../src/server.js");
    await expect(
      startServer({ packSource: EMPTY_PACK_SOURCE })
    ).rejects.toThrow(/locked/i);

    // Incumbent server.instance.json must NOT have been overwritten or deleted
    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentPayload);
    expect(existsSync(dbPath)).toBe(false);
  }, 30_000);

  it("refuses to clobber a live incumbent server.instance.json in the same folder even for a different dbPath (N5)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-diff-db-")));
    const sharedDir = join(tempDir, "shared-folder");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPathA = join(sharedDir, "a.sqlite3");
    const dbPathB = join(sharedDir, "b.sqlite3");
    const instancePath = join(sharedDir, SERVER_INSTANCE_FILE);

    const { mkdirSync } = await import("node:fs");
    mkdirSync(sharedDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    setEnv("DB_PATH", dbPathA);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");
    setEnv("NODETOOL_WRITER_LOCK_TIMEOUT_MS", "15000");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    const incumbentRawBefore = readFileSync(instancePath, "utf8");

    // Start a second server pointing to a different SQLite filename in the same folder
    setEnv("DB_PATH", dbPathB);
    const startedAt = Date.now();
    await expect(
      startServer({ packSource: EMPTY_PACK_SOURCE })
    ).rejects.toThrow(/locked|live server|already owns/i);
    expect(Date.now() - startedAt).toBeLessThan(8_000);

    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentRawBefore);
    expect(existsSync(dbPathB)).toBe(false);
  }, 30_000);
});
