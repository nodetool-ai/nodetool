import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonCapability, DaemonClient, DaemonError } from "@nodetool-ai/daemon-client";
import { FeatureInitializationError } from "@nodetool-ai/server-features";
import {
  isServerFeature,
  parseConfiguredFeatures,
  parseListenHost,
  parseListenPort,
  startMinimalServerMain
} from "../src/main.js";

const tokenOne = "fixture-token-1-00000000000000000000000000";
const masterKey = "fixture-key-00000000000000000000000000000";

function createStubDaemonClient(): { client: DaemonClient; closeCount: () => number } {
  let closes = 0;
  const client = {
    async sqlQuery() {
      return { columns: [], rows: [] };
    },
    async sqlExec() {
      return { changes: 0, lastInsertRowid: 0 };
    },
    async sqlTxBegin() {
      return { txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 };
    },
    async sqlTxSavepoint() {
      return undefined;
    },
    async sqlTxCommit() {
      return undefined;
    },
    async sqlTxRollback() {
      return undefined;
    },
    async call(method: string) {
      if (method === "secrets.list") {
        return { result: { secrets: [] } };
      }
      throw new DaemonError("not_found", `unexpected method ${method}`);
    },
    async close() {
      closes += 1;
    }
  };
  return {
    client: client as unknown as DaemonClient,
    closeCount: () => closes
  };
}

describe("minimal server main entrypoint", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "minimal-server-main-"));
    dirs.push(dir);
    return dir;
  }

  it("normalizes empty or whitespace HOST to 127.0.0.1 and validates PORT", () => {
    expect(parseListenHost(undefined)).toBe("127.0.0.1");
    expect(parseListenHost("")).toBe("127.0.0.1");
    expect(parseListenHost("   ")).toBe("127.0.0.1");
    expect(parseListenHost(" 0.0.0.0 ")).toBe("0.0.0.0");

    expect(parseListenPort(undefined)).toBe(7777);
    expect(parseListenPort("")).toBe(7777);
    expect(parseListenPort("   ")).toBe(7777);
    expect(parseListenPort("0")).toBe(0);
    expect(parseListenPort(" 8080 ")).toBe(8080);
    expect(parseListenPort("65535")).toBe(65535);

    for (const badPort of ["abc", "-1", "65536", "7777.5", "0x10", "1e3", "NaN", "Infinity"]) {
      expect(() => parseListenPort(badPort)).toThrow(/PORT must be a whole number from 0 to 65535/);
    }
  });

  it("binds 127.0.0.1 when HOST is empty or whitespace and rejects invalid PORT before listening", async () => {
    const directory = await tempDir();
    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");

    await expect(
      startMinimalServerMain({
        NODETOOL_DATA_DIR: directory,
        NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "alice" }),
        SECRETS_MASTER_KEY: masterKey,
        HOST: "",
        PORT: "not-a-port"
      })
    ).rejects.toThrow(/PORT must be a whole number from 0 to 65535/);

    expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);

    for (const emptyHost of ["", "   "]) {
      const app = await startMinimalServerMain({
        NODETOOL_DATA_DIR: directory,
        NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "alice" }),
        SECRETS_MASTER_KEY: masterKey,
        HOST: emptyHost,
        PORT: "0"
      });
      try {
        const address = app.server.address();
        expect(typeof address).toBe("object");
        expect(address).not.toBeNull();
        if (typeof address === "object" && address !== null) {
          expect(address.address).toBe("127.0.0.1");
          expect(address.port).toBeGreaterThan(0);
        }
      } finally {
        await app.close();
      }
    }
  });

  it("forwards env.NODETOOL_DAEMON_PATH to DaemonClient.connect and ignores whitespace-only paths", async () => {
    const directory = await tempDir();
    const daemonDir = join(directory, "daemon");
    const modulesDir = join(daemonDir, "modules");
    const exeSuffix = process.platform === "win32" ? ".exe" : "";
    const daemonPath = join(daemonDir, `nodetool-daemon${exeSuffix}`);
    const migratePath = join(daemonDir, `nodetool-migrate${exeSuffix}`);
    await mkdir(modulesDir, { recursive: true });
    await Promise.all([
      writeFile(daemonPath, ""),
      writeFile(migratePath, ""),
      writeFile(join(modulesDir, "descriptors.json"), "{}"),
      writeFile(join(modulesDir, "migrate.bin"), "")
    ]);
    if (process.platform !== "win32") {
      await Promise.all([chmod(daemonPath, 0o755), chmod(migratePath, 0o755)]);
    }

    const stub = createStubDaemonClient();
    const connectSpy = vi.spyOn(DaemonClient, "connect").mockResolvedValue(stub.client);

    const app = await startMinimalServerMain({
      NODETOOL_DATA_DIR: directory,
      NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "1" }),
      NODETOOL_DAEMON_PATH: daemonPath,
      HOST: "127.0.0.1",
      PORT: "0"
    });
    try {
      expect(connectSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          daemonPath,
          want: [DaemonCapability.sql, DaemonCapability.secrets]
        })
      );
    } finally {
      await app.close();
    }
    expect(stub.closeCount()).toBe(1);

    connectSpy.mockClear();
    const whitespaceDaemonApp = await startMinimalServerMain({
      NODETOOL_DATA_DIR: directory,
      NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "1" }),
      NODETOOL_DAEMON: "1",
      NODETOOL_DAEMON_PATH: "   ",
      HOST: "127.0.0.1",
      PORT: "0"
    });
    try {
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(connectSpy.mock.calls[0]?.[0]).not.toHaveProperty("daemonPath");
    } finally {
      await whitespaceDaemonApp.close();
    }
  });

  it("removes SIGINT and SIGTERM listeners when app.close() is called", async () => {
    const directory = await tempDir();
    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");

    const app = await startMinimalServerMain({
      NODETOOL_DATA_DIR: directory,
      NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "alice" }),
      SECRETS_MASTER_KEY: masterKey,
      HOST: "127.0.0.1",
      PORT: "0"
    });
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1);

    await app.close();
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);

    // Callback form of app.close() must also remove signal listeners.
    const appWithCallback = await startMinimalServerMain({
      NODETOOL_DATA_DIR: directory,
      NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "alice" }),
      SECRETS_MASTER_KEY: masterKey,
      HOST: "127.0.0.1",
      PORT: "0"
    });
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1);

    await new Promise<void>((resolve, reject) => {
      appWithCallback.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
  });

  it("rejects path traversal and malformed package specifiers in NODETOOL_FEATURES", () => {
    for (const invalid of [
      "evil=pkg/..",
      "evil=pkg/../escape",
      "evil=@nodetool-ai/pkg/../../etc/passwd",
      "evil=pkg/./sub",
      "evil=pkg/.",
      "evil=pkg//sub",
      "evil=pkg/",
      "evil=./local.js",
      "evil=../local.js",
      "evil=/abs/path.js",
      "evil=node:fs",
      "evil=file:///etc/passwd"
    ]) {
      expect(() => parseConfiguredFeatures(invalid)).toThrow("Features must name explicitly installed npm packages");
    }

    const valid = parseConfiguredFeatures(
      "sandbox=@nodetool-ai/server-feature-sandbox,sub=@nodetool-ai/pkg/sub/entry.js,plain=my-feature"
    );
    expect(valid.map((entry) => entry.id)).toEqual(["sandbox", "sub", "plain"]);
  });

  it("validates default export shape for configured features instead of crashing with TypeError", async () => {
    expect(isServerFeature(undefined)).toBe(false);
    expect(isServerFeature(null)).toBe(false);
    expect(isServerFeature(() => undefined)).toBe(false);
    expect(isServerFeature({})).toBe(false);
    expect(isServerFeature({ descriptor: null, activate: () => undefined })).toBe(false);
    expect(isServerFeature({ descriptor: { id: "x", apiVersion: 1 } })).toBe(false);
    expect(isServerFeature({ descriptor: { id: "x", apiVersion: 1 }, activate: "not-a-fn" })).toBe(false);
    expect(
      isServerFeature({ descriptor: { id: "x", apiVersion: 1, requires: "not-an-array" }, activate: () => undefined })
    ).toBe(false);
    expect(
      isServerFeature({ descriptor: { id: "x", apiVersion: 1, nodeTypes: [123] }, activate: () => undefined })
    ).toBe(false);
    expect(
      isServerFeature({
        descriptor: { id: "x", apiVersion: 1, packId: null, capabilities: ["cap"] },
        activate: () => undefined
      })
    ).toBe(true);

    const directory = await tempDir();
    // Package with a truthy non-feature default export (fastify exports a function as default).
    let caughtFunctionDefault: unknown;
    try {
      await startMinimalServerMain({
        NODETOOL_DATA_DIR: directory,
        NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "alice" }),
        SECRETS_MASTER_KEY: masterKey,
        NODETOOL_FEATURES: "bad=fastify",
        HOST: "127.0.0.1",
        PORT: "0"
      });
    } catch (error) {
      caughtFunctionDefault = error;
    }
    expect(caughtFunctionDefault).toBeInstanceOf(FeatureInitializationError);
    expect(caughtFunctionDefault).toMatchObject({
      code: "FEATURE_INITIALIZATION_FAILED",
      cause: expect.objectContaining({
        message: "Configured feature bad must export a default server feature with descriptor and activate"
      })
    });

    // Package with no default export at all.
    let caughtMissingDefault: unknown;
    try {
      await startMinimalServerMain({
        NODETOOL_DATA_DIR: directory,
        NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "alice" }),
        SECRETS_MASTER_KEY: masterKey,
        NODETOOL_FEATURES: "missing=@nodetool-ai/auth",
        HOST: "127.0.0.1",
        PORT: "0"
      });
    } catch (error) {
      caughtMissingDefault = error;
    }
    expect(caughtMissingDefault).toBeInstanceOf(FeatureInitializationError);
    expect(caughtMissingDefault).toMatchObject({
      code: "FEATURE_INITIALIZATION_FAILED",
      cause: expect.objectContaining({
        message: "Configured feature missing must export a default server feature with descriptor and activate"
      })
    });
  });
});
