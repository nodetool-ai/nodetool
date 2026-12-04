/**
 * Local single-user DB bootstrap for CLI commands that run in-process rather
 * than against a running server. Mirrors the `setupDb` in nodetool.ts (secrets
 * commands) without pulling in the heavy deploy stack.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";
import { initMasterKey, isKeychainBackendMissing } from "@nodetool-ai/security";
import { getDefaultDbPath } from "@nodetool-ai/config";
import {
  WRITER_LOCK_FILE,
  WriterLockBusyError,
  acquireWriterLock,
  resolveCanonicalDbLocation,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";

/** Local single-user id used across the TS stack. */
export const LOCAL_USER_ID = "1";

const SERVER_INSTANCE_FILE = "server.instance.json";
const INSTANCE_NONCE_HEADER = "x-nodetool-instance-nonce";
const INSTANCE_PROOF_HEADER = "x-nodetool-instance-proof";
const LOWER_HEX_64 = /^[0-9a-f]{64}$/;

export interface SetupLocalDbOptions {
  /** Whether to also unlock the local secret store (default `true`). */
  unlockSecrets?: boolean;
}

let dbOpenReady: Promise<void> | null = null;
let ready: Promise<void> | null = null;
let heldWriterLock: WriterLockHandle | null = null;
let exitHookRegistered = false;

function isLoopbackBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

function constantTimeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

async function probeOwningLocalServer(
  dbDir: string,
  canonicalDbPath: string
): Promise<{ baseUrl: string } | null> {
  let raw: string;
  try {
    raw = readFileSync(join(dbDir, SERVER_INSTANCE_FILE), "utf8");
  } catch {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    const decoded: unknown = JSON.parse(raw);
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      return null;
    }
    parsed = decoded as Record<string, unknown>;
  } catch {
    return null;
  }

  const secret = typeof parsed["secret"] === "string" ? parsed["secret"] : "";
  if (!LOWER_HEX_64.test(secret)) return null;

  const rawBaseUrl =
    typeof parsed["baseUrl"] === "string"
      ? parsed["baseUrl"]
      : typeof parsed["port"] === "number" &&
          Number.isInteger(parsed["port"]) &&
          parsed["port"] > 0
        ? `http://127.0.0.1:${parsed["port"]}`
        : "";
  if (!rawBaseUrl || !isLoopbackBaseUrl(rawBaseUrl)) return null;

  const instanceDbPath =
    typeof parsed["dbPath"] === "string" ? parsed["dbPath"] : null;
  if (instanceDbPath && instanceDbPath !== canonicalDbPath) return null;

  const nonce = randomBytes(16).toString("hex");
  const expectedProof = createHmac("sha256", secret)
    .update(nonce, "utf8")
    .digest("hex");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const readyUrl = new URL("/ready", rawBaseUrl).toString();
    const res = await fetch(readyUrl, {
      method: "GET",
      headers: { [INSTANCE_NONCE_HEADER]: nonce },
      signal: controller.signal
    });
    if (!res.ok) return null;
    const actualProof = res.headers.get(INSTANCE_PROOF_HEADER)?.trim() ?? "";
    if (!actualProof || !constantTimeHexEqual(actualProof, expectedProof)) {
      return null;
    }
    const body = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (
      body &&
      typeof body["db_path"] === "string" &&
      body["db_path"] !== canonicalDbPath
    ) {
      return null;
    }
    return { baseUrl: rawBaseUrl };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function writerLockTimeoutMs(): number {
  const raw = Number.parseInt(
    process.env["NODETOOL_WRITER_LOCK_TIMEOUT_MS"] ?? "",
    10
  );
  return Number.isFinite(raw) && raw >= 0 ? raw : 15_000;
}

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("beforeExit", () => {
    void closeLocalDb();
  });
}

function openLocalSqliteDb(): Promise<void> {
  dbOpenReady ??= (async () => {
    const rawDbPath = getDefaultDbPath();
    const isSpecialSqlite =
      rawDbPath === ":memory:" || rawDbPath.startsWith("file:");

    let acquiredLock: WriterLockHandle | null = null;
    let effectiveDbPath = rawDbPath;

    if (!isSpecialSqlite) {
      const location = await resolveCanonicalDbLocation(rawDbPath);
      effectiveDbPath = location.dbPath;
      const owningServer = await probeOwningLocalServer(
        location.dbDir,
        location.dbPath
      );
      if (owningServer) {
        throw new WriterLockBusyError(
          join(location.dbDir, WRITER_LOCK_FILE),
          `live server already owns this database at ${owningServer.baseUrl}`
        );
      }
      acquiredLock = await acquireWriterLock(location.dbDir, {
        instanceId: `cli-local:${process.pid}`,
        timeoutMs: writerLockTimeoutMs()
      });
    }

    try {
      // initDb applies only the baseline schema. Migrate first, or a command
      // that writes an asset fails on a column added later.
      await migrateSqliteDb(effectiveDbPath);
      initDb(effectiveDbPath);
      heldWriterLock = acquiredLock;
      if (acquiredLock) {
        registerExitCleanup();
      }
    } catch (err) {
      if (acquiredLock) {
        await closeDb().catch(() => undefined);
        await acquiredLock.release().catch(() => undefined);
      }
      throw err;
    }
  })().catch((err) => {
    dbOpenReady = null;
    throw err;
  });
  return dbOpenReady;
}

async function unlockLocalSecrets(): Promise<void> {
  try {
    await initMasterKey();
  } catch (err) {
    // A missing keychain module matters only when a stored secret is read.
    if (err instanceof Error && isKeychainBackendMissing(err)) return;
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `Could not unlock the secret store: ${msg}\n` +
        `Tip: set SECRETS_MASTER_KEY or grant keychain access.\n`
    );
  }
}

/**
 * Initialize the local SQLite DB under `<dbDir>/writer.lock` and best-effort
 * unlock the secret store (needed for any provider that resolves API keys, e.g.
 * embeddings). If the store can't be unlocked it warns to stderr and still
 * resolves — a command that then needs a secret fails at that later point, so
 * the DB stays usable for commands that don't. Idempotent.
 */
export function setupLocalDb(options: SetupLocalDbOptions = {}): Promise<void> {
  if (options.unlockSecrets === false) {
    return openLocalSqliteDb();
  }
  ready ??= (async () => {
    await openLocalSqliteDb();
    await unlockLocalSecrets();
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

/**
 * Close the local SQLite database and release the held `writer.lock` in the
 * required order (close SQLite first while locked, then release `writer.lock`).
 */
export async function closeLocalDb(): Promise<void> {
  const lock = heldWriterLock;
  heldWriterLock = null;
  dbOpenReady = null;
  ready = null;
  await closeDb().catch(() => undefined);
  if (lock) {
    await lock.release().catch(() => undefined);
  }
}

/** Migrate a standalone command database before unlocking its local credentials. */
export async function setupCliDb(): Promise<void> {
  await setupLocalDb();
}
