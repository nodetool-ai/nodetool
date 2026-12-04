/**
 * `server.instance.json`: the file a native app on this machine reads to prove
 * that the server it talks to uses the same SQLite database folder. A loopback
 * address proves nothing, because it can be a tunnel or a container.
 *
 * The secret in the file never goes over the wire. `/ready` and `/trpc/...`
 * answer a nonce with an HMAC instead (routes/health.ts, server.ts).
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createLogger,
  getDefaultDbPath,
  getNodetoolDataDir
} from "@nodetool-ai/config";
import { resolveCanonicalDbLocation } from "@nodetool-ai/config/writer-lock";
import { migrations } from "@nodetool-ai/models";
import { externalAssetsAvailable } from "./external-assets.js";
import { getInstanceId } from "./instance-id.js";
import { isObjectLike } from "./wire-values.js";

const log = createLogger("nodetool.websocket.server-instance");

export const SERVER_INSTANCE_FILE = "server.instance.json";

/** 64 hex characters. Its UTF-8 bytes are the HMAC key. */
const newSecret = (): string => randomBytes(32).toString("hex");

export interface ServerInstanceMetadata {
  /** Loopback base URL the server bound to (e.g. `http://127.0.0.1:7777`). */
  baseUrl?: string;
  /** Bound TCP port. */
  port?: number;
  /**
   * Canonical realpath of the opened SQLite database file, or `null` when
   * the server does not own a SQLite file (e.g. PostgreSQL mode).
   */
  dbPath?: string | null;
  /** Stable identifier of this server instance. */
  instanceId?: string;
}

export interface ServerInstance {
  /** Canonical path of the folder that holds `server.instance.json` (dirname of canonical DB path). */
  readonly dataDir: string;
  /** Canonical realpath of the SQLite database file, or null when unspecified. */
  readonly dbPath: string | null;
  /** Loopback base URL, or null when unspecified. */
  readonly baseUrl: string | null;
  /** Bound TCP port, or null when unspecified. */
  readonly port: number | null;
  /** Stable server instance ID, or null when unspecified. */
  readonly instanceId: string | null;
  /** HMAC-SHA256 of the nonce alone, as `ServerIdentity` expects, in hex. */
  instanceProof(nonce: string): string;
  /**
   * HMAC-SHA256 of `<nonce>\n<dataDir>` in hex. The key is the 32 raw bytes of
   * HMAC-SHA256(secret, "folder-v1").
   */
  folderProof(nonce: string): string;
  /** Delete the file, unless another server has replaced it. */
  remove(): void;
}

function hmac(key: string | Buffer, message: string): Buffer {
  return createHmac("sha256", key).update(message, "utf8").digest();
}

/** The secret of the instance file at `file`, or null. */
function storedSecret(file: string): string | null {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  const secret = isObjectLike(parsed) ? parsed["secret"] : null;
  return typeof secret === "string" ? secret : null;
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const LOWER_HEX_64 = /^[0-9a-f]{64}$/;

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

/**
 * Probe an existing `server.instance.json` in `folder` by sending a fresh
 * nonce to its `/ready` endpoint and verifying the HMAC proof (and matching
 * `db_path` when `expectedDbPath` is provided). Returns `{ baseUrl }` if a
 * live server answers, or `null` when missing/stale/unreachable.
 */
export async function probeLiveServerInstance(
  folder: string,
  expectedDbPath?: string
): Promise<{ baseUrl: string } | null> {
  let raw: string;
  try {
    raw = readFileSync(join(folder, SERVER_INSTANCE_FILE), "utf8");
  } catch {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    const decoded: unknown = JSON.parse(raw);
    if (!isObjectLike(decoded)) return null;
    parsed = decoded;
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
  if (expectedDbPath && instanceDbPath && instanceDbPath !== expectedDbPath) {
    return null;
  }

  const nonce = randomBytes(16).toString("hex");
  const expectedProof = hmac(secret, nonce).toString("hex");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const readyUrl = new URL("/ready", rawBaseUrl).toString();
    const res = await fetch(readyUrl, {
      method: "GET",
      headers: { "x-nodetool-instance-nonce": nonce },
      signal: controller.signal
    });
    if (!res.ok) return null;
    const actualProof = res.headers.get("x-nodetool-instance-proof")?.trim() ?? "";
    if (!actualProof || !sameSecret(actualProof, expectedProof)) return null;

    const body = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (
      expectedDbPath &&
      body &&
      typeof body["db_path"] === "string" &&
      body["db_path"] !== expectedDbPath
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

async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      // Windows refuses to replace a file that a reader holds open.
      const code = (error as NodeJS.ErrnoException).code;
      if (
        process.platform !== "win32" ||
        attempt === 10 ||
        (code !== "EPERM" && code !== "EACCES")
      ) {
        throw error;
      }
      await delay(10 * (attempt + 1));
    }
  }
}

/**
 * Write a new instance file into `folder`, in place of one that a crashed or
 * older server left. Only the user can read it.
 */
export async function writeServerInstance(
  folder: string,
  metadata: ServerInstanceMetadata = {}
): Promise<ServerInstance> {
  await mkdir(folder, { recursive: true });
  const dataDir = await realpath(folder);
  const file = join(dataDir, SERVER_INSTANCE_FILE);
  const secret = newSecret();
  const schemaVersion = migrations
    .map((migration) => migration.version)
    .sort()
    .at(-1);

  const canonicalDbPath =
    typeof metadata.dbPath === "string"
      ? (await resolveCanonicalDbLocation(metadata.dbPath)).dbPath
      : null;

  const payload: Record<string, unknown> = {
    secret,
    schema_version: schemaVersion
  };
  if (metadata.baseUrl !== undefined) payload["baseUrl"] = metadata.baseUrl;
  if (metadata.port !== undefined) payload["port"] = metadata.port;
  if (canonicalDbPath !== null) payload["dbPath"] = canonicalDbPath;
  if (metadata.instanceId !== undefined) payload["instanceId"] = metadata.instanceId;

  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(payload));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }

  const folderKey = hmac(secret, "folder-v1");
  return {
    dataDir,
    dbPath: canonicalDbPath,
    baseUrl: metadata.baseUrl ?? null,
    port: metadata.port ?? null,
    instanceId: metadata.instanceId ?? null,
    instanceProof: (nonce) => hmac(secret, nonce).toString("hex"),
    folderProof: (nonce) =>
      hmac(folderKey, `${nonce}\n${dataDir}`).toString("hex"),
    remove: () => {
      try {
        const stored = storedSecret(file);
        if (stored !== null && sameSecret(stored, secret)) unlinkSync(file);
      } catch {
        // Already gone or unreadable: a file nobody answers for proves nothing.
      }
    }
  };
}

export interface StartServerInstanceOptions extends ServerInstanceMetadata {
  enforceAuth: boolean;
}

/**
 * The instance of a server in local mode with file storage, or null for any
 * other server. Written into `dirname(canonicalDbPath)` so `DB_PATH` overrides
 * place `server.instance.json` beside the actual SQLite database.
 */
export async function startServerInstance(
  options: StartServerInstanceOptions
): Promise<ServerInstance | null> {
  if (options.enforceAuth || !externalAssetsAvailable()) return null;
  try {
    let folder: string;
    let canonicalDbPath: string | null = null;
    if (options.dbPath === null) {
      folder = getNodetoolDataDir();
    } else {
      const rawDbPath = options.dbPath ?? getDefaultDbPath();
      const isSpecialSqlite =
        rawDbPath === ":memory:" || rawDbPath.startsWith("file:");
      if (isSpecialSqlite) {
        folder = getNodetoolDataDir();
      } else {
        const location = await resolveCanonicalDbLocation(rawDbPath);
        folder = location.dbDir;
        canonicalDbPath = location.dbPath;
      }
    }
    const instanceId = options.instanceId ?? getInstanceId() ?? randomUUID();
    return await writeServerInstance(folder, {
      baseUrl: options.baseUrl,
      port: options.port,
      dbPath: canonicalDbPath,
      instanceId
    });
  } catch (error) {
    log.warn("Could not write the server instance file", {
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}
