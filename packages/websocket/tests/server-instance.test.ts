/**
 * `server.instance.json` and the nonce answers on `/ready`: how a native app
 * proves that the server it talks to uses the data folder the app reads.
 */
import { createHmac } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { migrations } from "@nodetool-ai/models";
import healthRoute, {
  FOLDER_NONCE_HEADER,
  FOLDER_PATH_HEADER,
  FOLDER_PROOF_HEADER,
  INSTANCE_NONCE_HEADER,
  INSTANCE_PROOF_HEADER
} from "../src/routes/health.js";
import {
  ReservedDbPathError,
  WRITER_LOCK_FILE,
  tryAcquireWriterLock
} from "@nodetool-ai/config/writer-lock";
import {
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE,
  createServerDiscoveryController,
  resolveServerInstanceLocation,
  startServerInstance,
  writeServerInstance,
  type ServerInstance
} from "../src/lib/server-instance.js";

const NONCE = "0123456789abcdef0123456789abcdef";

let folder: string;
let app: FastifyInstance | null;

beforeEach(async () => {
  folder = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "server-instance-ä "))
  );
  app = null;
});

afterEach(async () => {
  await app?.close();
  vi.unstubAllEnvs();
  await fs.rm(folder, { recursive: true, force: true });
});

const instanceFile = (dir = folder): string => path.join(dir, SERVER_INSTANCE_FILE);

async function readInstanceFile(
  dir = folder
): Promise<{
  secret: string;
  schema_version: string;
  baseUrl?: string;
  port?: number;
  dbPath?: string;
  instanceId?: string;
}> {
  return JSON.parse(await fs.readFile(instanceFile(dir), "utf8"));
}

/** The folder proof as a native client computes it from the file it read. */
function expectedFolderProof(secret: string, nonce: string, dir: string): string {
  const key = createHmac("sha256", secret).update("folder-v1").digest();
  return `v1 ${createHmac("sha256", key).update(`${nonce}\n${dir}`).digest("hex")}`;
}

async function serve(instance: ServerInstance | null): Promise<FastifyInstance> {
  app = Fastify({ logger: false });
  await app.register(healthRoute, { serverInstance: () => instance });
  return app;
}

function ready(
  server: FastifyInstance,
  headers: Record<string, string>,
  remoteAddress = "127.0.0.1"
) {
  return server.inject({ method: "GET", url: "/ready", headers, remoteAddress });
}

describe("server.instance.json", () => {
  it("holds a secret and the schema version, for the user only", async () => {
    await writeServerInstance(folder);
    const stored = await readInstanceFile();
    expect(stored.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.schema_version).toBe(
      migrations.map((m) => m.version).sort().at(-1)
    );
    if (process.platform !== "win32") {
      expect((await fs.stat(instanceFile())).mode & 0o777).toBe(0o600);
    }
    expect(await fs.readdir(folder)).toEqual([SERVER_INSTANCE_FILE]);
  });

  it("replaces the file a crashed server left, its mode included", async () => {
    await fs.writeFile(instanceFile(), '{"secret":"stale"}', { mode: 0o644 });
    await writeServerInstance(folder);
    expect((await readInstanceFile()).secret).not.toBe("stale");
    if (process.platform !== "win32") {
      expect((await fs.stat(instanceFile())).mode & 0o777).toBe(0o600);
    }
  });

  it.skipIf(process.platform === "win32")(
    "replaces a link instead of writing through it",
    async () => {
      const target = path.join(folder, "target");
      await fs.writeFile(target, "untouched");
      await fs.symlink(target, instanceFile());
      await writeServerInstance(folder);
      expect(await fs.readFile(target, "utf8")).toBe("untouched");
      expect((await fs.lstat(instanceFile())).isFile()).toBe(true);
    }
  );

  it("is removed at exit", async () => {
    const instance = await writeServerInstance(folder);
    instance.remove();
    await expect(fs.stat(instanceFile())).rejects.toThrow();
    instance.remove();
  });

  it("with two servers on one folder, only the second one proves it and only it removes the file", async () => {
    const first = await writeServerInstance(folder);
    const second = await writeServerInstance(folder);
    const { secret } = await readInstanceFile();
    const expected = expectedFolderProof(secret, NONCE, folder);
    expect(`v1 ${second.folderProof(NONCE)}`).toBe(expected);
    expect(`v1 ${first.folderProof(NONCE)}`).not.toBe(expected);

    first.remove();
    expect((await readInstanceFile()).secret).toBe(secret);
    second.remove();
    await expect(fs.stat(instanceFile())).rejects.toThrow();
  });
});

describe("startServerInstance", () => {
  let dataDir: string;

  beforeEach(() => {
    vi.stubEnv("XDG_DATA_HOME", folder);
    vi.stubEnv("APPDATA", folder);
    vi.stubEnv("NODETOOL_ENV", "development");
    vi.stubEnv("NODETOOL_STORAGE_BACKEND", "file");
    dataDir = path.join(folder, "nodetool");
  });

  it("writes the file into the data folder in local mode with file storage", async () => {
    const instance = await startServerInstance({ enforceAuth: false });
    expect(instance?.dataDir).toBe(dataDir);
    expect((await readInstanceFile(dataDir)).secret).toMatch(/^[0-9a-f]{64}$/);
  });

  it("writes server.instance.json into dirname(canonicalDbPath) with baseUrl, port, dbPath, and instanceId when DB_PATH overrides data dir", async () => {
    const customDir = path.join(folder, "custom-db-folder");
    const customDbPath = path.join(customDir, "override.sqlite3");
    vi.stubEnv("DB_PATH", customDbPath);

    const instance = await (startServerInstance as (opts: Record<string, unknown>) => Promise<ServerInstance | null>)({
      enforceAuth: false,
      port: 7777,
      baseUrl: "http://127.0.0.1:7777",
      instanceId: "inst-test-123"
    });
    expect(instance).not.toBeNull();
    const canonicalCustomDir = await fs.realpath(customDir);
    const canonicalDbPath = path.join(canonicalCustomDir, "override.sqlite3");
    expect(instance?.dataDir).toBe(canonicalCustomDir);
    await expect(fs.stat(instanceFile(dataDir))).rejects.toThrow();

    const stored = await readInstanceFile(canonicalCustomDir);
    expect(stored.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.baseUrl).toBe("http://127.0.0.1:7777");
    expect(stored.port).toBe(7777);
    expect(stored.dbPath).toBe(canonicalDbPath);
    expect(stored.instanceId).toBe("inst-test-123");

    const server = await serve(instance);
    const res = await ready(server, { [INSTANCE_NONCE_HEADER]: NONCE });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", db_path: canonicalDbPath });
    expect(res.headers[INSTANCE_PROOF_HEADER]).toBe(
      createHmac("sha256", stored.secret).update(NONCE).digest("hex")
    );
  });

  it("omits dbPath from server.instance.json and db_path from /ready when dbPath is null (Postgres mode, FD-4)", async () => {
    const instance = await startServerInstance({
      enforceAuth: false,
      dbPath: null,
      port: 7777,
      baseUrl: "http://127.0.0.1:7777",
      instanceId: "inst-postgres-1"
    });
    expect(instance).not.toBeNull();
    expect(instance?.dataDir).toBe(dataDir);
    expect(instance?.dbPath).toBeNull();

    const stored = await readInstanceFile(dataDir);
    expect(stored.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.baseUrl).toBe("http://127.0.0.1:7777");
    expect(stored.port).toBe(7777);
    expect("dbPath" in stored).toBe(false);
    expect(stored.dbPath).toBeUndefined();

    const server = await serve(instance);
    const res = await ready(server, { [INSTANCE_NONCE_HEADER]: NONCE });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    expect(res.headers[INSTANCE_PROOF_HEADER]).toBe(
      createHmac("sha256", stored.secret).update(NONCE).digest("hex")
    );
  });

  it.each([
    ["auth is enforced", true, {}],
    ["the server runs in production", false, { NODETOOL_ENV: "production" }],
    [
      "storage is not on files",
      false,
      {
        NODETOOL_STORAGE_BACKEND: "s3",
        ASSET_BUCKET: "bucket",
        S3_REGION: "eu-central-1"
      }
    ]
  ])("writes nothing when %s, and leaves a stale file alone", async (_name, enforceAuth, env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(await startServerInstance({ enforceAuth })).toBeNull();
    await expect(fs.stat(instanceFile(dataDir))).rejects.toThrow();

    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(instanceFile(dataDir), '{"secret":"stale"}');
    expect(await startServerInstance({ enforceAuth })).toBeNull();
    expect((await readInstanceFile(dataDir)).secret).toBe("stale");
  });

  it("rejects DB_PATH collisions with reserved lock/discovery files before touching them (A1R-1)", async () => {
    const customDir = path.join(folder, "collision-dir");
    await fs.mkdir(customDir, { recursive: true });

    for (const reserved of [WRITER_LOCK_FILE, SERVER_INSTANCE_LOCK_FILE, SERVER_INSTANCE_FILE]) {
      const collidingPath = path.join(customDir, reserved);
      await fs.writeFile(collidingPath, "sentinel-content", "utf8");

      await expect(
        resolveServerInstanceLocation({ enforceAuth: false, dbPath: collidingPath })
      ).rejects.toBeInstanceOf(ReservedDbPathError);
      await expect(
        startServerInstance({ enforceAuth: false, dbPath: collidingPath })
      ).rejects.toBeInstanceOf(ReservedDbPathError);

      const controller = createServerDiscoveryController();
      await expect(
        controller.publish({ enforceAuth: false, dbPath: collidingPath })
      ).rejects.toBeInstanceOf(ReservedDbPathError);
      await controller.close();

      expect(await fs.readFile(collidingPath, "utf8")).toBe("sentinel-content");
    }
  });

  it("rejects a second publish() on a live ServerDiscoveryController without leaking the first lock (A1R-14)", async () => {
    const dirA = path.join(folder, "dir-a");
    const dirB = path.join(folder, "dir-b");
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });

    const controller = createServerDiscoveryController();
    try {
      const first = await controller.publish({
        enforceAuth: false,
        dbPath: path.join(dirA, "a.sqlite3"),
        baseUrl: "http://127.0.0.1:7777",
        port: 7777,
        instanceId: "inst-a"
      });
      expect(first).not.toBeNull();
      expect(controller.published).toBe(true);

      await expect(
        controller.publish({
          enforceAuth: false,
          dbPath: path.join(dirB, "b.sqlite3"),
          baseUrl: "http://127.0.0.1:7778",
          port: 7778,
          instanceId: "inst-b"
        })
      ).rejects.toThrow(/already owns a live publication/i);

      // First publication and lock remain intact; second directory is untouched and unlocked
      expect((await readInstanceFile(dirA)).instanceId).toBe("inst-a");
      await expect(fs.stat(instanceFile(dirB))).rejects.toThrow();

      const lockCheckB = await tryAcquireWriterLock(dirB, {
        lockFileName: SERVER_INSTANCE_LOCK_FILE,
        instanceId: "probe-b"
      });
      expect(lockCheckB).not.toBeNull();
      await lockCheckB?.release();
    } finally {
      await controller.close();
    }

    // After close(), first directory lock is released cleanly
    const lockCheckA = await tryAcquireWriterLock(dirA, {
      lockFileName: SERVER_INSTANCE_LOCK_FILE,
      instanceId: "probe-a-after-close"
    });
    expect(lockCheckA).not.toBeNull();
    await lockCheckA?.release();
  });

  it.skipIf(process.platform === "win32")(
    "propagates non-ENOENT discovery unlink errors on close() and retries cleanly after recovery (A1R5-9)",
    async () => {
      if (typeof process.getuid === "function" && process.getuid() === 0) {
        return;
      }
      const roDir = path.join(folder, "ro-unlink-dir");
      await fs.mkdir(roDir, { recursive: true });
      const controller = createServerDiscoveryController({
        reconcileLockTimeoutMs: 100,
        reconcileRetryIntervalMs: 60_000
      });
      const published = await controller.publish({
        enforceAuth: false,
        dbPath: path.join(roDir, "ro.sqlite3"),
        baseUrl: "http://127.0.0.1:7799",
        port: 7799,
        instanceId: "inst-ro"
      });
      expect(published).not.toBeNull();
      expect((await readInstanceFile(roDir)).instanceId).toBe("inst-ro");

      // Make directory read+exec only so Perl/Python/Node helper unlink fails with EACCES
      await fs.chmod(roDir, 0o500);
      try {
        await expect(controller.close()).rejects.toThrow(/Discovery removal failed/i);
        expect(controller.pendingCleanupCount).toBe(1);
        expect((await readInstanceFile(roDir)).instanceId).toBe("inst-ro");
      } finally {
        await fs.chmod(roDir, 0o700);
      }

      // Once directory permissions are restored, retry removes server.instance.json cleanly
      await controller.flushPendingCleanups();
      expect(controller.pendingCleanupCount).toBe(0);
      await expect(fs.stat(instanceFile(roDir))).rejects.toThrow();
    }
  );
});

describe("GET /ready nonce answers", () => {
  it("proves the folder with its canonical path", async () => {
    const link = `${folder}-link`;
    await fs.symlink(folder, link, "junction");
    try {
      const server = await serve(await writeServerInstance(link));
      const res = await ready(server, { [FOLDER_NONCE_HEADER]: NONCE });
      expect(res.json()).toEqual({ status: "ok" });
      expect(decodeURIComponent(String(res.headers[FOLDER_PATH_HEADER]))).toBe(folder);
      const { secret } = await readInstanceFile();
      expect(res.headers[FOLDER_PROOF_HEADER]).toBe(
        expectedFolderProof(secret, NONCE, folder)
      );
      expect(res.headers[INSTANCE_PROOF_HEADER]).toBeUndefined();
      expect(JSON.stringify(res.headers) + res.payload).not.toContain(secret);
    } finally {
      await fs.unlink(link);
    }
  });

  it("gives another nonce another proof", async () => {
    const server = await serve(await writeServerInstance(folder));
    const { secret } = await readInstanceFile();
    const other = NONCE.replace("0", "f");
    const res = await ready(server, { [FOLDER_NONCE_HEADER]: other });
    expect(res.headers[FOLDER_PROOF_HEADER]).not.toBe(
      expectedFolderProof(secret, NONCE, folder)
    );
    expect(res.headers[FOLDER_PROOF_HEADER]).toBe(
      expectedFolderProof(secret, other, folder)
    );
  });

  it.each([
    ["missing", {}],
    ["short", { [FOLDER_NONCE_HEADER]: "abc", [INSTANCE_NONCE_HEADER]: "abc" }],
    [
      "the key label",
      { [FOLDER_NONCE_HEADER]: "folder-v1", [INSTANCE_NONCE_HEADER]: "folder-v1" }
    ],
    [
      "not lowercase hex",
      {
        [FOLDER_NONCE_HEADER]: NONCE.toUpperCase(),
        [INSTANCE_NONCE_HEADER]: NONCE.toUpperCase()
      }
    ]
  ])("answers no proof when the nonce is %s", async (_name, headers) => {
    const server = await serve(await writeServerInstance(folder));
    const res = await ready(server, headers);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    for (const header of [FOLDER_PROOF_HEADER, FOLDER_PATH_HEADER, INSTANCE_PROOF_HEADER]) {
      expect(res.headers[header]).toBeUndefined();
    }
  });

  it("answers no proof from a server without an instance", async () => {
    const server = await serve(null);
    const res = await ready(server, {
      [FOLDER_NONCE_HEADER]: NONCE,
      [INSTANCE_NONCE_HEADER]: NONCE
    });
    expect(res.statusCode).toBe(200);
    for (const header of [FOLDER_PROOF_HEADER, FOLDER_PATH_HEADER, INSTANCE_PROOF_HEADER]) {
      expect(res.headers[header]).toBeUndefined();
    }
  });

  it("keeps the folder path from another machine and from a rebound name", async () => {
    const server = await serve(await writeServerInstance(folder));
    const headers = { [FOLDER_NONCE_HEADER]: NONCE };
    const remote = await ready(server, headers, "192.168.1.20");
    const rebound = await ready(server, { ...headers, host: "evil.example" });
    for (const res of [remote, rebound]) {
      expect(res.headers[FOLDER_PATH_HEADER]).toBeUndefined();
      expect(res.headers[FOLDER_PROOF_HEADER]).toBeUndefined();
    }
  });

  it("answers the instance nonce with the HMAC of the nonce alone", async () => {
    const server = await serve(await writeServerInstance(folder));
    const { secret } = await readInstanceFile();
    const res = await ready(server, { [INSTANCE_NONCE_HEADER]: NONCE });
    expect(res.headers[INSTANCE_PROOF_HEADER]).toBe(
      createHmac("sha256", secret).update(NONCE).digest("hex")
    );
    expect(res.headers[FOLDER_PROOF_HEADER]).toBeUndefined();
  });

  it("lets a proof set on the raw response win, as a scratch server sets it", async () => {
    const server = await serve(await writeServerInstance(folder));
    server.addHook("onRequest", async (_req, reply) => {
      const writeHead = reply.raw.writeHead;
      reply.raw.writeHead = function (this: typeof reply.raw, ...args: never[]) {
        this.setHeader(INSTANCE_PROOF_HEADER, "scratch");
        return writeHead.apply(this, args);
      } as typeof writeHead;
    });
    await server.listen({ port: 0, host: "127.0.0.1" });
    const address = server.server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const res = await fetch(`http://127.0.0.1:${address.port}/ready`, {
      headers: { [INSTANCE_NONCE_HEADER]: NONCE }
    });
    expect(res.headers.get(INSTANCE_PROOF_HEADER)).toBe("scratch");
  });
});
