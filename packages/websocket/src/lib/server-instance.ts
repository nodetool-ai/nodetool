/**
 * `server.instance.json`: the file a native app on this machine reads to prove
 * that the server it talks to uses the same data folder. A loopback address
 * proves nothing, because it can be a tunnel or a container.
 *
 * The secret in the file never goes over the wire. `/ready` answers a nonce
 * with an HMAC instead (routes/health.ts).
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLogger, getNodetoolDataDir } from "@nodetool-ai/config";
import { migrations } from "@nodetool-ai/models";
import { externalAssetsAvailable } from "./external-assets.js";
import { isObjectLike } from "./wire-values.js";

const log = createLogger("nodetool.websocket.server-instance");

export const SERVER_INSTANCE_FILE = "server.instance.json";

/** 64 hex characters. Its UTF-8 bytes are the HMAC key. */
const newSecret = (): string => randomBytes(32).toString("hex");

export interface ServerInstance {
  /** Canonical path of the data folder that holds the file. */
  readonly dataDir: string;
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
  folder: string
): Promise<ServerInstance> {
  await mkdir(folder, { recursive: true });
  const dataDir = await realpath(folder);
  const file = join(dataDir, SERVER_INSTANCE_FILE);
  const secret = newSecret();
  const schemaVersion = migrations
    .map((migration) => migration.version)
    .sort()
    .at(-1);
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(
        JSON.stringify({ secret, schema_version: schemaVersion })
      );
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

/**
 * The instance of a server in local mode with file storage, or null for any
 * other server. A file from an earlier server then stays, and no server
 * answers for it.
 */
export async function startServerInstance(options: {
  enforceAuth: boolean;
}): Promise<ServerInstance | null> {
  if (options.enforceAuth || !externalAssetsAvailable()) return null;
  try {
    return await writeServerInstance(getNodetoolDataDir());
  } catch (error) {
    log.warn("Could not write the server instance file", {
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}
